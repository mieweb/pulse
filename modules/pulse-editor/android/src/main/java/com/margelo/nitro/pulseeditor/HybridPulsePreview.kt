package com.margelo.nitro.pulseeditor

import android.graphics.SurfaceTexture
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Surface
import android.view.TextureView
import android.view.View
import androidx.annotation.RequiresApi
import android.view.PixelCopy
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.common.util.Size
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.video.VideoFrameMetadataListener
import androidx.media3.transformer.Composition
import androidx.media3.transformer.CompositionPlayer
import com.facebook.proguard.annotations.DoNotStrip
import com.facebook.react.uimanager.ThemedReactContext
import com.margelo.nitro.core.Promise
import com.margelo.nitro.pulseeditor.media.PulseExtractorsFactory
import com.margelo.nitro.pulseeditor.merge.Merge
import com.margelo.nitro.pulseeditor.merge.MergePlan
import com.margelo.nitro.pulseeditor.preview.DragLayer
import com.margelo.nitro.pulseeditor.preview.PreviewComposition
import com.margelo.nitro.pulseeditor.preview.PreviewRate
import com.margelo.nitro.pulseeditor.preview.PreviewFrames
import com.margelo.nitro.pulseeditor.preview.PreviewProgress
import com.margelo.nitro.pulseeditor.preview.PreviewPlayback
import com.margelo.nitro.pulseeditor.preview.PreviewSource
import com.margelo.nitro.pulseeditor.preview.SourceFrameProbe
import com.margelo.nitro.pulseeditor.preview.SourceFrameWindow
import com.margelo.nitro.pulseeditor.preview.confirmsSeek
import com.margelo.nitro.pulseeditor.preview.holdEndUs
import com.margelo.nitro.pulseeditor.preview.nextMotionUs
import com.margelo.nitro.pulseeditor.preview.previewClockMs
import com.margelo.nitro.pulseeditor.voiceover.VoiceoverHost
import com.margelo.nitro.pulseeditor.voiceover.VoiceoverRecorder
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import com.margelo.nitro.pulseeditor.voiceover.NarrationStep
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The preview (prototype): one long-lived Media3 CompositionPlayer drawing into a TextureView,
 * playing the composition merge would export (PreviewComposition), at the view's size. A new
 * clip list rebuilds the composition and swaps it in at the current position. Everything that
 * touches the player runs on the main looper, where the player lives.
 *
 * A TextureView rather than a SurfaceView: CompositionPlayer's frame callback fires before its
 * effects run (rotate, crop...), so it can't tell when an edited frame is on screen; the
 * TextureView reports every frame that reaches it. Drafts are SDR (conform), which a TextureView
 * shows as well as a SurfaceView.
 *
 * Drags show through a plain player on top (DragLayer) until the composition shows the frame the
 * drag ended on.
 */
@OptIn(UnstableApi::class)
@DoNotStrip
class HybridPulsePreview(private val context: ThemedReactContext) : HybridPulsePreviewSpec() {
  private val texture = PreviewTexture(context)
  /** Drags show the clip under the finger through a plain player on top (DragLayer). */
  private val drag = DragLayer(context, { clip, ptsUs, releaseNs -> onDragFrame(clip, ptsUs, releaseNs) }, { onLayerFailed() })
  private val root = Container(context).apply {
    val full = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    addView(texture, full)
    addView(drag.box, FrameLayout.LayoutParams(full))
  }
  override val view: View = root
  private var videoSurface: Surface? = null
  /** The surface the player draws into (CompositionPlayer only clears the one it was given). */
  private var attachedSurface: Surface? = null
  /**
   * The view's SurfaceTexture while the view is off the window (a full-screen screen over the
   * editor: react-native-screens detaches the covered screen's views). Kept, with the player still
   * on its Surface, and given back to the view as it reattaches, so the frame it holds shows at
   * once: a new SurfaceTexture stays blank (the theme background) until the paused player draws
   * again (#374). Released in onDropView.
   */
  private var keptTexture: SurfaceTexture? = null
  private var dropped = false

  private val main = Handler(Looper.getMainLooper())
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
  private var player: CompositionPlayer? = null
  /** Probed clips and narration takes, by URI (narration takes are probed in parallel on the IO pool). */
  private val probes = java.util.concurrent.ConcurrentHashMap<String, ProbeResult>()
  private var build: Job? = null
  private var compositionAtRate: ((PreviewRate) -> Composition)? = null
  private var selectedRate = PreviewRate.NORMAL
  private var playbackRate = PreviewRate.NORMAL
  private var compositionGeneration = 0
  private var changingRate = false
  /** Voiceover preparation may need to wait for a retimed picture to return to its draft clock. */
  private var normalRateFrame: CompletableDeferred<Unit>? = null
  private var changed = false
  private var durationMs = 0.0
  /** Each clip's place on the timeline and its frame grid, for frame-exact seeks; for the drag
   * layer, the clip itself, its upright size, and whether the layer can draw it as the composition does. */
  private class Slot(
    val startMs: Double, val durationMs: Double, val trimStartMs: Double, val speed: Double, val fps: Double,
    val clip: MergeClip, val size: VideoSize?, val layerOk: Boolean,
  ) {
    val motionMs = durationMs - MergePlan.holdMs(clip)
  }
  private var slots: List<Slot> = emptyList()
  private fun clipStartsMs() = DoubleArray(slots.size) { slots[it].startMs }
  private var ready = false

  override var clips: Array<MergeClip> = emptyArray()
    set(value) { field = value; changed = true }
  override var options: MergeOptions = MergeOptions(1080.0, 1920.0, 30.0, 5_000_000.0, MergeAudio(48_000.0, 2.0), null, null, null)
    set(value) { field = value; changed = true }
  override var automaticPictureInPicture = false // iOS AVKit only.
  override var onTime: (timeMs: Double, playing: Boolean) -> Unit = { _, _ -> }
  override var onStatus: (status: PreviewStatus) -> Unit = {}

  // Measurements (stats()).
  private var firstFrameMs = -1.0
  private var lastSeekMs = -1.0
  private var lastSwapMs = -1.0
  private var framesShown = 0.0
  private var framesDropped = 0.0
  private var compositionSetNs = 0L
  private var awaitingFirstFrame = false
  private var awaitingSwap = false
  private var warnedUnmatched = false
  private var playback: PreviewPlayback? = null
  private var bufferingNs: Long? = null
  private var probeJob: Job? = null
  private var seekWindow: SourceFrameWindow? = null
  private var holdWindow: SourceFrameWindow? = null

  /** Frames on their way to the view (timeline time and release time), oldest first. */
  private val inFlight = ArrayDeque<Pair<Long, Long>>()

  // Seeks: the latest target, its start, and every caller still waiting for a frame.
  private var seekTargetUs = C.TIME_UNSET
  private var lastFrameUs = C.TIME_UNSET
  /** The release time of the frame on screen, and when the composition was last sent elsewhere
   * (a seek, a new timeline): a frame released before that isn't where the composition is going. */
  private var lastFrameReleaseNs = C.TIME_UNSET
  private var compositionMovedNs = 0L
  private var seekStartNs = 0L
  private val pendingSeeks = mutableListOf<Promise<Double>>()
  /** The millisecond last passed to the player's seekTo (or setComposition), to keep seeks real. */
  private var lastSentMs = C.TIME_UNSET
  /** A drag is on (setScrubbing): seeks go to the drag layer. */
  private var scrubbing = false
  /** This drag runs on the composition in Media3's scrubbing mode: the layer failed, or can't draw a clip it reached. */
  private var compositionScrub = false
  /** The drag layer is up (from a drag's start until the composition shows where it ended). */
  private var dragging = false
  /** The drag layer's latest target: its clip, the source frame asked for, and that frame's timeline time. */
  private var dragClip = -1
  private var dragSourceUs = C.TIME_UNSET
  private var dragTimelineMs = 0.0
  /** The frame the drag layer last drew (its clip and source time). */
  private var layerClip = -1
  private var layerPtsUs = C.TIME_UNSET
  // The final seek can supersede the last drag position. After release, reporting that old
  // position makes JS retry the same seek and leaves the drag layer blocking narration.
  private val seekTimeout = Runnable {
    val positionMs = playbackRate.toTimeline(player?.currentPosition ?: 0L)
    val onLayer = scrubbing && dragging
    val target = if (onLayer) (dragTimelineMs * 1000).roundToLong() else seekTargetUs
    context.logPreviewDiagnostic("seekTimeout targetUs=$target shownUs=$lastFrameUs positionMs=$positionMs " +
      "layerUs=$layerPtsUs fresh=${lastFrameReleaseNs > seekStartNs} scrubbing=$scrubbing dragging=$dragging " +
      "playing=${player?.isPlaying == true} state=${player?.playbackState ?: -1}")
    finishSeeks(PreviewFrames.timeoutPositionMs(scrubbing, dragging, dragTimelineMs, positionMs))
  }

  // A held picture can outlast many progress updates. Sample the player independently.
  private val progress = PreviewProgress()
  private val ticker = object : Runnable {
    fun schedule() {
      main.postAtTime(this, progress.nextAt(SystemClock.uptimeMillis(), voiceover.active))
    }

    override fun run() {
      val p = player ?: return
      if (p.isPlaying) {
        val position = timelinePosition(p)
        if (playback?.probeDue(System.nanoTime(), position, voiceover.active) == true) {
          // A paused exact seek may already have shown a future sample. At recording startup
          // look up its successor, not the picture already drawn ahead of the player clock.
          val at = if (voiceover.waitingForMotion && lastFrameUs >= 0) lastFrameUs else position * 1000
          probeSource(at, seek = false)
        }
        val ms = clockMs(p)
        if (progress.shouldReport(ms, voiceover.active)) onTime(ms, true)
        schedule()
      }
    }
  }

  private val listener = object : Player.Listener {
    override fun onIsPlayingChanged(isPlaying: Boolean) {
      val p = player ?: return
      if (isPlaying) startPlayback(p) else endPlayback()
      voiceover.onPlayingChanged(isPlaying)
      main.removeCallbacks(ticker)
      texture.playing = isPlaying
      // Replacing the composition can buffer briefly. It still intends to play at the new rate.
      if (isPlaying || !waitingForRate(p)) {
        val ms = clockMs(p)
        if (isPlaying) {
          progress.start(SystemClock.uptimeMillis(), ms)
          ticker.schedule()
        }
        onTime(ms, isPlaying)
      }
    }

    override fun onPlaybackStateChanged(playbackState: Int) {
      val p = player ?: return
      if (playbackState == Player.STATE_BUFFERING) {
        if (p.playWhenReady) bufferingNs = System.nanoTime()
      } else {
        bufferingNs?.let {
          context.logPreviewDiagnostic("buffering positionMs=${timelinePosition(p)} elapsedMs=${(System.nanoTime() - it) / 1_000_000} state=$playbackState")
        }
        bufferingNs = null
        if (playbackState == Player.STATE_READY) checkSparseSeek()
      }
    }

    override fun onEvents(player: Player, events: Player.Events) {
      val p = this@HybridPulsePreview.player ?: return
      finishRateRestore()
      if (!changingRate) return
      if (p.isPlaying && !awaitingSwap) changingRate = false
      else if (!p.isPlaying && !waitingForRate(p)) {
        // A real pause/end during buffering may not raise another isPlaying change.
        changingRate = false
        onTime(clockMs(p), false)
      }
    }

    override fun onPlayerError(error: PlaybackException) {
      normalRateFrame?.completeExceptionally(error)
      normalRateFrame = null
      context.logPreviewDiagnostic("playerError code=${error.errorCode} shownUs=$lastFrameUs")
      Log.w("PulseEditor", "Preview failed: ${error.errorCodeName}", error)
      onStatus(PreviewStatus(durationMs, clipStartsMs(), ready, error.message ?: error.errorCodeName))
    }
  }

  // Called on the playback thread as each frame is released into the effects pipeline, on its
  // way to the view.
  private fun waitingForRate(p: CompositionPlayer): Boolean = changingRate && p.playWhenReady &&
    p.playbackState != Player.STATE_ENDED && p.playbackState != Player.STATE_IDLE &&
    p.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE

  private fun framesForRate(rate: PreviewRate, generation: Int) = VideoFrameMetadataListener { presentationTimeUs, releaseTimeNs, _, _ ->
    if (presentationTimeUs == C.TIME_UNSET) return@VideoFrameMetadataListener
    main.post {
      if (generation != compositionGeneration) return@post
      val timelineUs = rate.toTimeline(presentationTimeUs)
      playback?.release(timelineUs, releaseTimeNs)
      inFlight.addLast(timelineUs to releaseTimeNs)
      while (inFlight.size > 16) inFlight.removeFirst()
      voiceover.onFrame(timelineUs, releaseTimeNs)
    }
  }

  init {
    texture.surfaceTextureListener = object : TextureView.SurfaceTextureListener {
      override fun onSurfaceTextureAvailable(st: SurfaceTexture, width: Int, height: Int) {
        videoSurface = Surface(st)
        attachSurface()
      }

      override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, width: Int, height: Int) {
        attachSurface()
      }

      override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean {
        // Off the window, not dropped: keep it (false = this class releases it, onDropView).
        if (!dropped) {
          keptTexture = st
          return false
        }
        attachedSurface?.let { player?.clearVideoSurface(it) }
        attachedSurface = null
        videoSurface?.release()
        videoSurface = null
        return true
      }

      // A new frame reached the view: it's drawn in this frame. The view takes it after this
      // callback (the texture's timestamp here is still the previous frame's on the S24), so the
      // frame is looked up once this draw is done.
      override fun onSurfaceTextureUpdated(st: SurfaceTexture) {
        main.post { onShown(st.timestamp) }
      }
    }
    // Before the reattached view draws (and makes a new SurfaceTexture), give it the kept one.
    // onSurfaceTextureAvailable isn't called for it: the player is still on its Surface.
    texture.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
      override fun onViewAttachedToWindow(v: View) {
        val kept = keptTexture ?: return
        keptTexture = null
        texture.setSurfaceTexture(kept)
      }

      override fun onViewDetachedFromWindow(v: View) {}
    })
  }

  private fun attachSurface() {
    val s = videoSurface ?: return
    val p = player ?: return
    if (texture.width <= 0 || texture.height <= 0) return
    p.setVideoSurface(s, Size(texture.width, texture.height))
    attachedSurface = s
  }

  override fun afterUpdate() {
    if (!changed) return
    changed = false
    rebuild()
  }

  /** Probe new clips (once each), build the composition and swap it in at the current position. */
  private fun rebuild() {
    voiceover.onRebuild()
    val list = clips.map { if (options.sourceMuted == true) it.copy(muted = true) else it }
    val size = renderSize()
    build?.cancel()
    build = scope.launch {
      try {
        val media = withContext(Dispatchers.IO) {
          list.map { clip -> probe(clip.uri) }.also(::logDecoders)
        }
        // Narration lanes, as merge mixes them (none when muted); each take file probed once.
        val pictureUs = list.zip(media).sumOf { (c, m) -> (MergePlan.timelineMs(c, m) * 1000).roundToLong() }
        val narration = Merge.narration(context, options, pictureUs) { probe(it) }
        val fileDurationsUs = narration.flatten().filterIsInstance<NarrationStep.Play>().map { it.part.uri }.distinct()
          .associateWith { uri -> ((probes[uri]?.durationMs ?: -1.0) * 1000).roundToLong() }.filterValues { it > 0 }
        val makeComposition = PreviewComposition.prepare(context, list, media, size.first, size.second, options.fps, narration, fileDurationsUs)
        var at = 0.0
        slots = list.zip(media).map { (c, m) ->
          val length = MergePlan.timelineMs(c, m)
          val trimStartMs = MergePlan.windowUs(c, m)?.let { it.first / 1000.0 } ?: 0.0
          val v = m.video
          // The layer is a plain player on a TextureView: no tone mapping (HDR, 10-bit), quarter turns only.
          val layerOk = (c.holdEndMs ?: 0.0) <= 0 && v != null && v.transfer == Transfer.SDR && v.bitDepth <= 8 && c.rotation.roundToInt() % 90 == 0
          val upright = v?.let {
            if (it.rotation.roundToInt() % 180 == 90) VideoSize(it.height.toInt(), it.width.toInt()) else VideoSize(it.width.toInt(), it.height.toInt())
          }
          Slot(at, length, trimStartMs, c.speed, v?.fps?.takeIf { it > 0 } ?: options.fps, c, upright, layerOk)
            .also { at += length }
        }
        durationMs = at
        drag.setCanvas(options.width, options.height)
        // The layer loads its clip again on its next seek. Over a hand-off it stays up until the
        // composition shows that frame (taking it down now would flash the frame before the drag).
        if (!scrubbing) {
          if (dragging) drag.forget() else drag.invalidate()
          layerClip = -1
        }
        val p = ensurePlayer()
        compositionAtRate = makeComposition
        setComposition(p, makeComposition(playbackRate), playbackRate, playbackRate.toTimeline(p.currentPosition))
        framesShown = 0.0
        framesDropped = 0.0
        onStatus(PreviewStatus(durationMs, clipStartsMs(), ready, null))
      } catch (e: Exception) {
        if (e is kotlinx.coroutines.CancellationException) throw e
        Log.w("PulseEditor", "Preview couldn't load the clips", e)
        onStatus(PreviewStatus(0.0, DoubleArray(0), false, e.message ?: e.javaClass.simpleName))
      }
    }
  }

  private fun setComposition(p: CompositionPlayer, composition: Composition, rate: PreviewRate, timelineMs: Long) {
    endPlayback()
    clearProbe()
    val first = p.playbackState == Player.STATE_IDLE
    inFlight.clear()
    compositionSetNs = System.nanoTime()
    compositionMovedNs = compositionSetNs
    if (rate != playbackRate) {
      normalRateFrame?.cancel()
      normalRateFrame = if (rate == PreviewRate.NORMAL) CompletableDeferred() else null
    }
    playbackRate = rate
    val generation = ++compositionGeneration
    // At or past the end, show the last frame: Media3 can read past a trimmed clip at its end.
    val lastFrameMs = kotlin.math.floor(frameStartMs(maxOf(0.0, durationMs - 0.001))).toLong()
    val position = rate.toPlayer(min(timelineMs, lastFrameMs))
    if (first) awaitingFirstFrame = true else awaitingSwap = true
    lastSentMs = position
    p.setComposition(composition, position)
    p.setVideoFrameMetadataListener(framesForRate(rate, generation))
    if (p.playbackState == Player.STATE_IDLE) p.prepare()
    if (p.isPlaying && playback == null) startPlayback(p)
    // Replacing the composition invalidates the old probe but may retain the same paused seek.
    else probePausedSeek(p)
  }

  override fun setPlaybackRate(rate: Double) {
    val next = PreviewRate.from(rate)
    main.post {
      if (dropped || voiceover.active) return@post
      selectedRate = next
      val p = player ?: return@post
      if (!scrubbing && p.playWhenReady && p.playbackState != Player.STATE_ENDED) applyRate(p, next)
    }
  }

  /** Only the composition plays at the selected rate. Paused seeks and microphone capture
   * need the original millisecond grid for exact clip starts and source-frame selection. */
  private fun applyRate(p: CompositionPlayer, next: PreviewRate): Boolean {
    if (next == playbackRate) return true
    val make = compositionAtRate ?: return false
    // ENDED can still have playWhenReady=true; swapping its last frame must not restart playback.
    if (p.playbackState == Player.STATE_ENDED) p.pause()
    val timelineMs = if (seekTargetUs != C.TIME_UNSET) seekTargetUs / 1000 else playbackRate.toTimeline(p.currentPosition)
    val previous = playbackRate
    return try {
      changingRate = p.playWhenReady
      setComposition(p, make(next), next, timelineMs)
      true
    } catch (e: Exception) {
      changingRate = false
      playbackRate = previous
      normalRateFrame?.completeExceptionally(e)
      normalRateFrame = null
      p.setVideoFrameMetadataListener(framesForRate(previous, ++compositionGeneration))
      p.pause()
      onTime(timelineMs.toDouble(), false)
      onStatus(PreviewStatus(durationMs, clipStartsMs(), ready, e.message ?: "Could not change preview speed."))
      false
    }
  }

  /** A clip or narration take, probed once. */
  private suspend fun probe(uri: String): ProbeResult = probes[uri] ?: Probe.read(context, uri).also { probes[uri] = it }

  /**
   * Bench: the decoder ExoPlayer's default selector puts first for each clip codec, once per
   * rebuild. This is the first candidate its
   * video renderer tries (MediaCodecSelector.DEFAULT), not a report of the one that initialised.
   */
  private fun logDecoders(media: List<ProbeResult>) {
    for (codec in media.mapNotNull { it.video?.codec }.distinct()) {
      val mime = when (codec) {
        "h264" -> MimeTypes.VIDEO_H264
        "hevc" -> MimeTypes.VIDEO_H265
        else -> "video/$codec"
      }
      val names = try {
        MediaCodecSelector.DEFAULT.getDecoderInfos(mime, false, false).map { it.name }
      } catch (e: Exception) {
        emptyList()
      }
      Log.i("PulseEditor", "preview decoder $mime: ${names.firstOrNull() ?: "none"} (ExoPlayer default selector, ${names.size} candidates)")
    }
  }

  /** The preview draws at the view's size (the canvas's shape, fitted inside it), never larger
   * than the canvas; half the canvas before the view is laid out. */
  private fun renderSize(): Pair<Int, Int> {
    val w = options.width
    val h = options.height
    val vw = texture.width.toDouble()
    val vh = texture.height.toDouble()
    val scale = if (vw > 0 && vh > 0) min(1.0, min(vw / w, vh / h)) else 0.5
    return ((w * scale / 2).roundToInt() * 2).coerceAtLeast(2) to ((h * scale / 2).roundToInt() * 2).coerceAtLeast(2)
  }

  private fun ensurePlayer(): CompositionPlayer = player ?: CompositionPlayer.Builder(context.applicationContext)
    .setLooper(Looper.getMainLooper())
    // Media3's extractors plus CAF (narration takes from iOS).
    .setMediaSourceFactory(PulseExtractorsFactory.mediaSourceFactory(context.applicationContext))
    // Local files: start after 100 ms of media instead of the default second.
    .setLoadControl(DefaultLoadControl.Builder().setBufferDurationsMs(500, 3_000, 100, 200).build())
    .build()
    .also { p ->
      p.addListener(listener)
      p.addAnalyticsListener(PreviewAnalytics(context))
      player = p
      attachSurface()
    }

  /**
   * A frame reached the view (its SurfaceTexture timestamp is the release time it was rendered
   * with). Which frame: the one released at that time, else the oldest still on its way. Whatever
   * waits for it (first frame, an edit, a seek) is told one screen refresh later, when it's up.
   */
  private fun onShown(timestampNs: Long) {
    // Every frame that reaches the view counts, known or not (scrubbing may skip the metadata).
    framesShown++
    val match = inFlight.indexOfFirst { it.second == timestampNs }
    if (match < 0) {
      // Matched by order (no texture timestamp): frames a scrub released but never drew would be
      // taken for this one. A frame reaches the view within a refresh or two of its release time,
      // and one released before the last seek (or timeline) that hasn't by now was flushed by it
      // (frames released just before a pause, then a seek: else the seek's frame is taken for one
      // of those and its seek waits). Not the latest one: frames are released into the effects
      // pipeline, so later ones can be on their way behind the one drawn.
      val now = System.nanoTime()
      val stale = now - STALE_FRAME_MS * 1_000_000
      val flushed = minOf(compositionMovedNs, now - FLUSHED_FRAME_MS * 1_000_000)
      while (inFlight.size > 1 && (inFlight.first().second < stale || inFlight.first().second < flushed)) inFlight.removeFirst()
    }
    val (presentationTimeUs, releaseTimeNs) = when {
      match >= 0 -> inFlight[match].also {
        // Released before this one and never drawn: the view keeps only the newest frame. Counted
        // while playing (a seek flushes frames too); frames matched by order can't be counted.
        if (player?.isPlaying == true) framesDropped += match
        repeat(match + 1) { inFlight.removeFirst() }
      }
      inFlight.isNotEmpty() -> inFlight.removeFirst()
      else -> {
        playback?.draw(System.nanoTime(), match, null)
        return
      }
    }
    if (match < 0 && !warnedUnmatched) {
      warnedUnmatched = true
      Log.i("PulseEditor", "Preview frames matched by order (texture timestamp $timestampNs, release $releaseTimeNs)")
    }
    val generation = compositionGeneration
    lastFrameUs = presentationTimeUs
    lastFrameReleaseNs = releaseTimeNs
    val shownNs = System.nanoTime()
    playback?.draw(shownNs, match, presentationTimeUs)
    val afterShown = REFRESH_MARGIN_MS
    if (awaitingFirstFrame) {
      awaitingFirstFrame = false
      firstFrameMs = (shownNs - compositionSetNs) / 1e6
      main.postDelayed({
        ready = true
        if (generation == compositionGeneration) finishRateRestore()
        onStatus(PreviewStatus(durationMs, clipStartsMs(), true, null))
      }, afterShown)
    }
    // A frame the old timeline released before the swap can still arrive: wait for a newer one,
    // and report it once it's on screen.
    if (awaitingSwap && releaseTimeNs > compositionSetNs) {
      awaitingSwap = false
      finishRateRestore()
      if (player?.isPlaying == true) changingRate = false
      val swapMs = (shownNs - compositionSetNs) / 1e6
      main.postDelayed({ lastSwapMs = swapMs }, afterShown)
    }
    if (seekTargetUs != C.TIME_UNSET && (!dragging || releaseTimeNs > seekStartNs) &&
      matchesSeek(seekTargetUs, presentationTimeUs)) {
      lastSeekMs = (shownNs - seekStartNs) / 1e6
      val target = seekTargetUs
      val started = seekStartNs
      // Bench: the split of this seek (released = Media3's release time of the matched frame, in
      // the System.nanoTime domain; shown = when it reached the view).
      val releasedMs = if (releaseTimeNs == C.TIME_UNSET) "?" else "${((releaseTimeNs - seekStartNs) / 1e6).roundToInt()}"
      Log.i("PulseEditor", "preview seek target=${target / 1000} released=+$releasedMs shown=+${lastSeekMs.roundToInt()}")
      // Told once it's up, unless a newer seek replaced the target meanwhile.
      main.postDelayed({
        // Recheck the paused window if the drag ended while this frame was reaching the screen.
        if (generation == compositionGeneration && seekTargetUs == target && seekStartNs == started &&
          matchesSeek(target, presentationTimeUs))
          finishSeeks(presentationTimeUs / 1000.0)
      }, afterShown)
    }
    checkSparseSeek()
    // A frame that reaches the view while paused with no seek waiting (released before a pause and
    // drawn after it, or an edit swapped in): the reported time follows the picture, so the playhead
    // doesn't sit a frame or two behind it until the next seek or play. Not under the drag layer:
    // the time is the layer's then.
    if (seekTargetUs == C.TIME_UNSET && player?.isPlaying != true && !dragging) {
      main.postDelayed({
        val p = player
        if (generation == compositionGeneration && p != null && !p.isPlaying && !waitingForRate(p) &&
          seekTargetUs == C.TIME_UNSET && !dragging) onTime(clockMs(p), false)
      }, afterShown)
    }
  }

  private fun matchesSeek(targetUs: Long, shownUs: Long, reuse: Boolean = false): Boolean {
    val slot = slotAt(targetUs / 1000.0) ?: return false
    val endUs = ((slot.startMs + slot.durationMs) * 1000).roundToLong()
    return PreviewFrames.matchesSeek(targetUs, shownUs, endUs, slot.fps, slot.speed, options.fps, reuse,
      paused = !scrubbing && player?.playWhenReady != true)
  }

  /**
   * Where the frame showing at `timeMs` starts on the timeline. What plays (and what merge
   * exports) at a time is the frame that started at or before it; Media3's exact seek shows the
   * first frame starting at or after the seek position, so seeks go to that start. Source frames
   * are taken to be on the clip's average frame rate. A clip's window starts on a frame and its
   * timeline length is whole ms (MergePlan.windowUs), so every clip starts on a whole ms with its
   * first frame there: the seek to that start resolves to the clip itself, at its first sample,
   * and shows it. (A start inside a ms can't be hit: a seek below it shows the previous clip's
   * last frame, one above it skips the first frame as decode-only.)
   */
  private fun frameStartMs(timeMs: Double): Double {
    val slot = slots.lastOrNull { it.startMs <= timeMs + 0.001 } ?: return timeMs
    // Sped past the canvas rate: on the canvas's grid, at most the clip's last frame start (PreviewFrames).
    return PreviewFrames.frameStartMs(timeMs, slot.startMs, slot.durationMs, slot.trimStartMs, slot.speed, slot.fps, options.fps)
  }

  private fun finishSeeks(timeMs: Double) {
    main.removeCallbacks(seekTimeout)
    if (seekTargetUs != C.TIME_UNSET && playback == null) clearProbe()
    seekTargetUs = C.TIME_UNSET
    // Once the finger is up, even a timed-out seek belongs to the composition. Retire the
    // overlay before waking callers so the recorder can use the same clock as the preview.
    if (dragging && !scrubbing) {
      dragging = false
      drag.hide()
    }
    val waiting = pendingSeeks.toList()
    pendingSeeks.clear()
    waiting.forEach { it.resolve(timeMs) }
    val p = player
    onTime(if (p?.isPlaying == true) clockMs(p) else timeMs, p != null && (p.isPlaying || waitingForRate(p)))
  }

  private fun timelinePosition(p: CompositionPlayer) = playbackRate.toTimeline(p.currentPosition)

  private fun clockMs(p: CompositionPlayer): Double =
    previewClockMs(timelinePosition(p), lastFrameUs, durationMs, p.isPlaying, p.playbackState == Player.STATE_ENDED)

  private fun startPlayback(p: CompositionPlayer) {
    clearProbe()
    playback = PreviewPlayback(timelinePosition(p), System.nanoTime())
  }

  private fun endPlayback() {
    val segment = playback ?: return
    playback = null
    val p = player ?: return
    context.logPreviewDiagnostic(segment.summary(timelinePosition(p), System.nanoTime(), playbackRate, p.playbackState))
    clearProbe()
  }

  private fun clearProbe() {
    probeJob?.cancel()
    probeJob = null
    seekWindow = null
    holdWindow = null
  }

  private fun probePausedSeek(p: CompositionPlayer) {
    if (seekTargetUs != C.TIME_UNSET && !p.playWhenReady && !scrubbing) probeSource(seekTargetUs, seek = true)
  }

  /** Only probe a slow seek or a long gap. No I/O on the UI thread, no decoding, no file names
   * in the log. A newer seek, play period, composition or view disposal invalidates this read. */
  private fun probeSource(targetUs: Long, seek: Boolean) {
    val index = slotIndexAt(targetUs / 1000.0)
    val slot = slots.getOrNull(index) ?: return
    if (slot.size == null) return
    val source = PreviewSource(slot.startMs, slot.motionMs, slot.trimStartMs, slot.speed)
    val sourceUs = source.sourceUs(targetUs) ?: return
    probeJob?.cancel()
    probeJob = scope.launch {
      if (seek) delay(180)
      val window = withContext(Dispatchers.IO) { SourceFrameProbe.read(context.applicationContext, slot.clip.uri, sourceUs) }
      val timeline = window?.let(source::timeline)
      val p = player ?: return@launch
      context.logPreviewDiagnostic("sampleWindow clip=$index seek=$seek targetUs=$targetUs sourceUs=$sourceUs " +
        "fps=${slot.fps} speed=${slot.speed} sourceBeforeUs=${window?.beforeUs ?: -1} sourceAfterUs=${window?.afterUs ?: -1} " +
        "sourceEndUs=${window?.endUs ?: -1} beforeUs=${timeline?.beforeUs ?: -1} afterUs=${timeline?.afterUs ?: -1} " +
        "shownUs=$lastFrameUs positionMs=${timelinePosition(p)} fresh=${lastFrameReleaseNs > seekStartNs}")
      if (seek) {
        seekWindow = timeline
        checkSparseSeek()
      } else {
        holdWindow = timeline
      }
    }
  }

  private fun checkSparseSeek() {
    val window = seekWindow ?: return
    val p = player ?: return
    val target = seekTargetUs
    if (scrubbing || p.playWhenReady || p.playbackState != Player.STATE_READY || target == C.TIME_UNSET ||
      !window.confirmsSeek(target, timelinePosition(p), lastFrameUs, lastFrameReleaseNs > seekStartNs) ||
      slotAt(lastFrameUs / 1000.0) !== slotAt(target / 1000.0)) return
    val started = seekStartNs
    val generation = compositionGeneration
    seekWindow = null
    main.postDelayed({
      if (generation == compositionGeneration && seekTargetUs == target && seekStartNs == started &&
        !p.playWhenReady && !scrubbing && p.playbackState == Player.STATE_READY &&
        window.confirmsSeek(target, timelinePosition(p), lastFrameUs, lastFrameReleaseNs > started)) {
        lastSeekMs = (System.nanoTime() - started) / 1e6
        context.logPreviewDiagnostic("sampleSeek targetUs=$target shownUs=$lastFrameUs elapsedMs=${lastSeekMs.roundToInt()}")
        finishSeeks(target / 1000.0)
      }
    }, REFRESH_MARGIN_MS)
  }

  /**
   * The composition shows the frame a seek to `target` ms lands on (the first frame starting at or
   * after it, matched as onShown matches a seek's frame), released after it was last sent anywhere,
   * and no seek is on its way: a seek there would draw nothing new. In a clip sped past the canvas
   * rate, within one of its source frames: two can start inside one canvas frame, and the later one
   * (the clip's last frame, drawn by a rebuild at the end) isn't the one the seek lands on (#32).
   */
  private fun compositionShows(p: CompositionPlayer, target: Long): Boolean {
    val shown = lastFrameUs
    // A seek inside a gap may already show this picture with the player clock still far earlier.
    if (!scrubbing && !p.playWhenReady && abs(timelinePosition(p) - target) > 1) return false
    return seekTargetUs == C.TIME_UNSET && shown != C.TIME_UNSET && lastFrameReleaseNs != C.TIME_UNSET &&
      lastFrameReleaseNs > compositionMovedNs && matchesSeek(target * 1000, shown, reuse = true)
  }

  private fun startSeek(p: CompositionPlayer, target: Long) {
    // Already showing that frame, with no seek on its way: nothing new will be drawn (and the drag
    // layer over it, showing the same frame, can come down).
    if (!p.isPlaying && compositionShows(p, target)) {
      lastSeekMs = 0.0
      finishSeeks(lastFrameUs / 1000.0)
      return
    }
    endPlayback()
    clearProbe()
    seekTargetUs = target * 1000
    seekStartNs = System.nanoTime()
    compositionMovedNs = seekStartNs
    main.removeCallbacks(seekTimeout)
    main.postDelayed(seekTimeout, SEEK_TIMEOUT_MS)
    // The millisecond last sent again: ExoPlayer skips a seek to the millisecond it's at, so the
    // earlier seek's frame would be the only one coming, and after a drag it can be lost (the settle
    // seek after a drag timed out on the trims draft). A throwaway seek to another millisecond right
    // before makes the one to the target real. The throwaway stays inside the target's clip: 1 ms
    // earlier at a clip's start is in the previous clip (there it goes a canvas frame later, past the
    // resolve window), where a paused player doesn't draw the
    // next clip's first frame, and in scrubbing mode the target's seek would queue behind it.
    // While dragging too, so letting go works whichever of setScrubbing(false) and the settle seek
    // comes first.
    val position = playbackRate.toPlayer(target)
    if (lastSentMs == position) {
      val before = playbackRate.toTimeline(position - 1)
      val other = if (position > 0 && slotAt(before.toDouble()) === slotAt(target.toDouble())) position - 1
        else position + playbackRate.toPlayer(kotlin.math.ceil(1_000.0 / options.fps.coerceAtLeast(1.0)).toLong()).coerceAtLeast(1)
      p.seekTo(other)
    }
    lastSentMs = position
    p.seekTo(position)
    if (p.isPlaying && playback == null) startPlayback(p)
    else probePausedSeek(p)
  }

  private fun slotAt(timeMs: Double): Slot? = slots.lastOrNull { it.startMs <= timeMs + 0.001 }

  override fun play() {
    // A drag holds the picture.
    main.post {
      val p = player ?: return@post
      if (!scrubbing && !voiceover.holdingPicture && applyRate(p, selectedRate)) p.play()
    }
  }

  // Voiceover recording: voiceover/VoiceoverRecorder.kt holds the take. The preview forwards these
  // four methods and its events (frames released, playing changes, pause, seek, drag, rebuild, drop).
  private val voiceoverHost = object : VoiceoverHost {
    override val player: Player? get() = this@HybridPulsePreview.player
    override val durationMs: Double get() = this@HybridPulsePreview.durationMs
    override val fps: Double get() = options.fps
    override fun sourceHoldEndUs(framePtsUs: Long) = holdWindow?.holdEndUs(framePtsUs)
    override fun nextMotionUs(startMs: Double): Long? {
      if (lastFrameReleaseNs <= compositionMovedNs || slotAt(startMs) !== slotAt(lastFrameUs / 1000.0)) return null
      return holdWindow?.nextMotionUs(lastFrameUs)
    }
    override fun logDiagnostic(line: String) = context.logPreviewDiagnostic(line)
    override fun recordingBlocker(): String? = when {
      playbackRate != PreviewRate.NORMAL -> "Restoring normal speed."
      !ready || build?.isActive == true || changed || awaitingSwap -> "Loading the edited picture."
      scrubbing || dragging || seekTargetUs != C.TIME_UNSET -> "Waiting for the selected frame."
      player?.playbackState == Player.STATE_BUFFERING -> "Buffering video."
      player?.playbackState != Player.STATE_READY && player?.playbackState != Player.STATE_ENDED -> "Player unavailable."
      else -> null
    }
    override fun time(timeMs: Double, playing: Boolean) = onTime(timeMs, playing)
    override fun status(error: String?) = onStatus(PreviewStatus(durationMs, clipStartsMs(), ready, error))
  }
  private val voiceover = VoiceoverRecorder(context, main, voiceoverHost) { Merge.outputFile(context, "voiceover", "wav") }

  private fun finishRateRestore() {
    val frame = normalRateFrame ?: return
    val state = player?.playbackState
    if (ready && !awaitingSwap && !awaitingFirstFrame && (state == Player.STATE_READY || state == Player.STATE_ENDED)) {
      normalRateFrame = null
      frame.complete(Unit)
    }
  }

  private fun restoreVoiceoverRate(): Boolean {
    selectedRate = PreviewRate.NORMAL
    val p = player ?: return true
    return applyRate(p, PreviewRate.NORMAL)
  }

  override fun prepareVoiceover(): Promise<Unit> {
    val promise = Promise<Unit>()
    main.post {
      if (!restoreVoiceoverRate()) {
        promise.reject(IllegalStateException("Could not restore normal speed for voiceover."))
        return@post
      }
      val frame = normalRateFrame
      voiceover.prepare { error ->
        if (error != null) promise.reject(error)
        else if (frame == null) promise.resolve(Unit)
        else scope.launch(start = CoroutineStart.UNDISPATCHED) {
          // The microphone can warm before the normal-speed picture returns. Arm the UI only
          // after it does, so a press immediately following prepare can use the capture clock.
          try {
            val restored = withTimeoutOrNull(SEEK_TIMEOUT_MS) { frame.await() }
            check(restored != null && playbackRate == PreviewRate.NORMAL) { "Wait for the normal-speed preview to finish loading before recording." }
            promise.resolve(Unit)
          } catch (e: Exception) {
            promise.reject(e)
          }
        }
      }
    }
    return promise
  }

  override fun startVoiceover(allowEndOverrun: Boolean?, holdPicture: Boolean?): Promise<Double> {
    val promise = Promise<Double>()
    main.post {
      if (!restoreVoiceoverRate()) {
        promise.reject(IllegalStateException("Could not restore normal speed for voiceover."))
        return@post
      }
      voiceover.start(allowEndOverrun == true, holdPicture == true) { result ->
        result.fold({ promise.resolve(it) }, { promise.reject(it) })
      }
    }
    return promise
  }

  override fun stopVoiceover(): Promise<VoiceoverTake> {
    val promise = Promise<VoiceoverTake>()
    main.post {
      voiceover.stop { result ->
        result.fold({ taken ->
          val t = taken.take
          promise.resolve(VoiceoverTake(taken.uri, t.startMs, t.endMs, t.durationMs, t.sourceStartMs, t.pressToPlaybackMs,
            t.pressToCaptureMs, t.stopAlignmentMs, t.audioVideoOffsetMs))
        }, { promise.reject(it) })
      }
    }
    return promise
  }

  override fun cancelVoiceover() {
    main.post { voiceover.cancel() }
  }

  override fun pause() {
    main.post {
      voiceover.onPause()
      player?.pause()
    }
  }

  override fun seek(timeMs: Double): Promise<Double> {
    val promise = Promise<Double>()
    main.post {
      voiceover.onPlayheadMoved()
      val p = player
      if (p == null) {
        promise.resolve(0.0)
        return@post
      }
      if ((!p.playWhenReady || p.playbackState == Player.STATE_ENDED) && !applyRate(p, PreviewRate.NORMAL)) {
        promise.reject(IllegalStateException("Could not restore the timeline for seeking."))
        return@post
      }
      val t = timeMs.coerceIn(0.0, maxOf(0.0, durationMs - 1))
      if (scrubbing && slots.isNotEmpty()) {
        pendingSeeks += promise
        if (compositionScrub || !layerCan(t)) {
          scrubOnComposition(p)
          startSeek(p, kotlin.math.floor(frameStartMs(t)).toLong())
        } else dragSeek(t)
        return@post
      }
      // Keep the canvas's last drawable frame and generated stills on their existing grids.
      val frameMs = kotlin.math.floor(frameStartMs(t)).toLong()
      val slot = slotAt(t)
      val target = if (!p.playWhenReady && slot?.size != null && !spedPastCanvas(slot) && t < slot.startMs + slot.motionMs)
        PreviewFrames.pausedTargetMs(t, frameMs) else frameMs
      // Every seek goes to the player at once (in scrubbing mode it keeps only the latest);
      // callers all resolve when the latest target is on screen.
      pendingSeeks += promise
      startSeek(p, target)
    }
    return promise
  }

  override fun setScrubbing(scrubbing: Boolean) {
    main.post {
      if (scrubbing) voiceover.onPlayheadMoved()
      val p = player
      if (scrubbing == this.scrubbing || p == null || slots.isEmpty()) {
        this.scrubbing = scrubbing && p != null && slots.isNotEmpty()
        return@post
      }
      this.scrubbing = scrubbing
      if (scrubbing) {
        // The drag starts on the frame on screen (the layer's, if it's still up after the last
        // drag), so the layer comes up without a jump.
        if (p.playWhenReady) p.pause()
        if (!applyRate(p, PreviewRate.NORMAL)) {
          this.scrubbing = false
          return@post
        }
        val from = if (dragging) dragTimelineMs else clockMs(p)
        if (layerCan(from)) {
          // A composition seek on its way (the last drag's hand-off) would land mid-drag: the drag replaces it.
          clearProbe()
          seekTargetUs = C.TIME_UNSET
          dragging = true
          drag.arm()
          dragSeek(from)
        } else {
          val layerUp = dragging
          scrubOnComposition(p)
          if (layerUp) startSeek(p, kotlin.math.floor(frameStartMs(from)).toLong())
        }
      } else {
        // Let go: the composition goes to where the drag ended (a seek() that follows replaces
        // this target), also when the layer's first frame never came; the layer stays up until
        // that frame is on screen.
        if (compositionScrub) {
          compositionScrub = false
          compositionMovedNs = System.nanoTime()
          p.setScrubbingModeEnabled(false)
          // A seek sent during the drag skipped the probe. The final seek can be queued behind it.
          probePausedSeek(p)
        } else startSeek(p, kotlin.math.floor(frameStartMs(dragTimelineMs)).toLong())
      }
    }
  }

  /** The rest of this drag runs on the composition, in Media3's scrubbing mode (as before the drag layer). */
  private fun scrubOnComposition(p: CompositionPlayer) {
    if (compositionScrub) return
    compositionScrub = true
    dragging = false
    drag.hide()
    p.setScrubbingModeEnabled(true)
  }

  /** The drag layer's player failed: the rest of the drag goes to the composition. */
  private fun onLayerFailed() {
    val p = player ?: return
    if (!scrubbing) return
    scrubOnComposition(p)
    startSeek(p, kotlin.math.floor(frameStartMs(dragTimelineMs)).toLong())
  }

  private fun slotIndexAt(timeMs: Double): Int = slots.indexOfLast { it.startMs <= timeMs + 0.001 }.coerceAtLeast(0)

  /** The clip's frames come faster than the canvas's (sped up, or a higher frame rate): it plays on the canvas's grid. */
  private fun spedPastCanvas(s: Slot) = PreviewFrames.spedPastCanvas(s.fps, s.speed, options.fps)

  /** The drag layer can draw the clip under `timeMs` as the composition does. */
  private fun layerCan(timeMs: Double): Boolean = drag.usable && slots.getOrNull(slotIndexAt(timeMs))?.layerOk == true

  /** Where the source frame the timeline shows at `timeMs` starts in slot `s`'s file, in ms. */
  private fun sourceFrameMs(s: Slot, timeMs: Double): Double {
    val frameMs = 1000 / s.fps
    val first = kotlin.math.ceil(s.trimStartMs / frameMs - 1e-6)
    val frame = if (spedPastCanvas(s)) {
      // On the canvas's grid: after a seek to a canvas frame the composition shows the first
      // source frame at or after it (the frame merge keeps there), not the one before.
      val sourceMs = s.trimStartMs + (frameStartMs(timeMs) - s.startMs) * s.speed
      maxOf(first, kotlin.math.ceil(sourceMs / frameMs - 1e-6))
    } else {
      val sourceMs = s.trimStartMs + (timeMs - s.startMs) * s.speed
      maxOf(first, kotlin.math.floor(sourceMs / frameMs + 1e-6))
    }
    return frame * frameMs
  }

  /**
   * A drag seek: the source frame of the clip under `timeMs` (the frame the timeline shows
   * there), through the drag layer's player. Callers resolve when it's on the layer.
   */
  private fun dragSeek(timeMs: Double) {
    val index = slotIndexAt(timeMs)
    val slot = slots[index]
    val frameStart = sourceFrameMs(slot, timeMs)
    val sourceUs = (frameStart * 1000).toLong()
    val frameUs = (1_000_000 / slot.fps).toLong()
    // Already the layer's target and on it: ExoPlayer would drop the seek (it's at that position),
    // so no frame would come; the callers are told now.
    val onLayer = drag.shown && index == dragClip && sourceUs == dragSourceUs && layerClip == index &&
      layerPtsUs >= sourceUs - 1_000 && layerPtsUs < sourceUs + frameUs
    dragClip = index
    dragSourceUs = sourceUs
    dragTimelineMs = slot.startMs + (frameStart - slot.trimStartMs) / slot.speed
    if (onLayer) {
      lastSeekMs = 0.0
      finishSeeks(dragTimelineMs)
      return
    }
    seekStartNs = System.nanoTime()
    main.removeCallbacks(seekTimeout)
    main.postDelayed(seekTimeout, SEEK_TIMEOUT_MS)
    drag.seek(index, slot.clip, slot.size, kotlin.math.floor(frameStart).toLong(), frameUs)
  }

  /** A frame reached the drag layer: show the layer, report its time, resolve the drag's seeks. */
  private fun onDragFrame(clip: Int, ptsUs: Long, releaseNs: Long) {
    layerClip = clip
    layerPtsUs = ptsUs
    // Only while a drag is on the layer: a late frame after letting go isn't the picture (and must
    // not resolve a seek that came after).
    if (!dragging || clip != dragClip || !scrubbing) return
    framesShown++
    val slot = slots.getOrNull(clip) ?: return
    val timeMs = slot.startMs + (ptsUs / 1000.0 - slot.trimStartMs) / slot.speed
    if (!drag.shown) drag.show()
    onTime(timeMs, false)
    val frameUs = (1_000_000 / slot.fps).toLong()
    if (ptsUs >= dragSourceUs - 1_000 && ptsUs < dragSourceUs + frameUs) {
      lastSeekMs = (System.nanoTime() - seekStartNs) / 1e6
      val releasedMs = if (releaseNs == C.TIME_UNSET) "?" else "${((releaseNs - seekStartNs) / 1e6).roundToInt()}"
      Log.i("PulseEditor", "preview drag seek target=${dragTimelineMs.roundToInt()} released=+$releasedMs shown=+${lastSeekMs.roundToInt()}")
      val target = dragSourceUs
      val started = seekStartNs
      main.postDelayed({
        if (dragging && scrubbing && seekStartNs == started && dragClip == clip &&
          dragSourceUs == target && pendingSeeks.isNotEmpty()) finishSeeks(timeMs)
      }, REFRESH_MARGIN_MS)
    }
  }

  override fun snapshot(): Promise<String> {
    val promise = Promise<String>()
    main.post {
      // PixelCopy (API 26) copies the screen with the drag layer on top; below that the snapshot
      // is the composition's own frame, without the layer.
      if (drag.shown && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        snapshotScreen(promise)
        return@post
      }
      // The frame the view shows now.
      val bitmap = texture.bitmap
      if (bitmap == null) {
        promise.reject(IllegalStateException("No frame on screen yet."))
        return@post
      }
      scope.launch(Dispatchers.IO) {
        val file = Merge.outputFile(context, "frame", "jpg")
        file.parentFile?.mkdirs()
        file.outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG, 92, it) }
        promise.resolve(Uri.fromFile(file).toString())
      }
    }
    return promise
  }

  /** What the preview shows on screen (the drag layer is a view on top: TextureView.getBitmap
   * of the composition wouldn't have it). */
  @RequiresApi(Build.VERSION_CODES.O)
  private fun snapshotScreen(promise: Promise<String>) {
    val window = context.currentActivity?.window
    if (window == null || root.width <= 0 || root.height <= 0) {
      promise.reject(IllegalStateException("No window to copy the frame from."))
      return
    }
    val at = IntArray(2).also { root.getLocationInWindow(it) }
    val bitmap = android.graphics.Bitmap.createBitmap(root.width, root.height, android.graphics.Bitmap.Config.ARGB_8888)
    PixelCopy.request(window, android.graphics.Rect(at[0], at[1], at[0] + root.width, at[1] + root.height), bitmap, { result ->
      if (result != PixelCopy.SUCCESS) {
        promise.reject(IllegalStateException("Couldn't copy the frame ($result)."))
        return@request
      }
      scope.launch(Dispatchers.IO) {
        val file = Merge.outputFile(context, "frame", "jpg")
        file.parentFile?.mkdirs()
        file.outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG, 92, it) }
        promise.resolve(Uri.fromFile(file).toString())
      }
    }, main)
  }

  override fun stats(): PreviewStats = PreviewStats(firstFrameMs, lastSeekMs, lastSwapMs, framesShown, framesDropped)

  override fun onDropView() {
    main.post {
      dropped = true
      endPlayback()
      normalRateFrame?.cancel()
      normalRateFrame = null
      voiceover.onDrop()
      main.removeCallbacks(ticker)
      main.removeCallbacks(seekTimeout)
      scope.cancel()
      // Nothing more will be drawn: whoever still waits gets the time on screen.
      val waiting = pendingSeeks.toList()
      pendingSeeks.clear()
      val at = if (dragging) dragTimelineMs else if (lastFrameUs != C.TIME_UNSET) lastFrameUs / 1000.0 else 0.0
      waiting.forEach { it.resolve(at) }
      drag.release()
      player?.release()
      player = null
      texture.playing = false
      // Dropped while off the window: the view won't destroy the texture it no longer has.
      keptTexture?.let {
        keptTexture = null
        videoSurface?.release()
        videoSurface = null
        attachedSurface = null
        it.release()
      }
    }
  }

  private companion object {
    const val SEEK_TIMEOUT_MS = 3_000L
    /** A screen refresh and a bit: from a frame reaching the view to it being on screen. */
    const val REFRESH_MARGIN_MS = 20L
    /** Older than this since its release time, a frame matched by order is one that never drew. */
    const val STALE_FRAME_MS = 300L
    /** Released before the last seek and this long ago without being drawn: that seek flushed it. */
    const val FLUSHED_FRAME_MS = 50L
  }
}

/**
 * The composition's view. While playing it asks to draw at the display's high rate. Left alone, the
 * player's Surface.setFrameRate(30) becomes this view's requested rate (TextureView forwards it,
 * API 35+), the app then draws every 33 ms, and two frames released with jitter often land in one
 * draw: the older is never shown (Pixel 6a trace, 2026-10-13: ~23 of 30 fps).
 */
private class PreviewTexture(context: android.content.Context) : TextureView(context) {
  var playing = false
    set(value) {
      field = value
      if (Build.VERSION.SDK_INT >= 35) super.setRequestedFrameRate(if (value) REQUESTED_FRAME_RATE_CATEGORY_HIGH else REQUESTED_FRAME_RATE_CATEGORY_DEFAULT)
    }

  // The player's rate, forwarded by TextureView: held off while playing.
  override fun setRequestedFrameRate(frameRate: Float) {
    super.setRequestedFrameRate(if (playing) REQUESTED_FRAME_RATE_CATEGORY_HIGH else frameRate)
  }
}

/** React Native lays out only the views it manages: a child shown later (the drag layer) would
 * stay unmeasured, so the container measures and lays itself out again when a child asks. */
private class Container(context: android.content.Context) : FrameLayout(context) {
  // Nullable: FrameLayout's constructor can ask for a layout before this is set.
  private val relayout: Runnable? = Runnable {
    measure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY))
    layout(left, top, right, bottom)
  }

  override fun requestLayout() {
    super.requestLayout()
    relayout?.let {
      removeCallbacks(it)
      post(it)
    }
  }
}
