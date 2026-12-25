package expo.modules.pulsedesktopremote

import android.Manifest.permission.RECORD_AUDIO
import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.Uri
import android.util.AtomicFile
import expo.modules.interfaces.permissions.PermissionsStatus
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.net.URI
import java.util.UUID
import kotlin.concurrent.thread

class PulsePhoneNarrationModule : Module() {
  private val context get() = requireNotNull(appContext.reactContext).applicationContext
  private val mic = PhoneMicrophone()

  private fun folder(id: String) = File(context.noBackupFilesDir, "PulseDesktopNarration/${UUID.fromString(id)}")

  private fun clip(uri: String): File {
    val file = File(URI(uri)).canonicalFile
    require(file.isFile && file.parentFile == File(context.cacheDir, "pulse-desktop-takes").canonicalFile) {
      "Missing desktop clip."
    }
    return file
  }

  override fun definition() = ModuleDefinition {
    Name("PulsePhoneNarration")
    AsyncFunction("enable") { promise: Promise ->
      requireNotNull(appContext.permissions).askForPermissions({ permissions ->
        if (permissions[RECORD_AUDIO]?.status == PermissionsStatus.GRANTED) promise.resolve(null)
        else promise.reject("E_MIC_PERMISSION", "Allow microphone access in Settings to narrate on the phone.", null)
      }, RECORD_AUDIO)
    }
    AsyncFunction("start") { id: String -> mic.start(context, folder(id)) }
    AsyncFunction("markVideoStarted") { id: String -> mic.mark(folder(id)) }
    AsyncFunction("stop") { id: String -> mic.stop(folder(id)) }
    AsyncFunction("mix") { id: String, video: String ->
      val take = folder(id)
      mic.stop(take)
      val lead = runCatching { AtomicFile(File(take, "lead")).readFully().decodeToString().toLong() }.getOrDefault(0L)
      Uri.fromFile(DesktopAudio.mix(clip(video), File(take, "voice.pcm"), lead)).toString()
    }
    AsyncFunction("prepareAudio") { video: String, microphone: Boolean ->
      val (file, status) = DesktopAudio.prepare(clip(video), microphone)
      mapOf("uri" to Uri.fromFile(file).toString(), "status" to status)
    }
    AsyncFunction("clear") { id: String ->
      val take = folder(id)
      mic.stop(take)
      check(!take.exists() || take.deleteRecursively()) { "Could not remove the saved narration." }
    }
    OnActivityEntersBackground { mic.stop() }
    OnDestroy { mic.stop() }
  }
}

// Raw mono PCM needs no final header. A killed process leaves every completed
// write available for Retry, even when the Mac has already stopped the take.
internal class PhoneMicrophone {
  private class Take(val folder: File, val recorder: AudioRecord) {
    @Volatile var stopping = false
    @Volatile var samples = 0L
    @Volatile var failure: Exception? = null
    lateinit var worker: Thread
  }

  private var active: Take? = null

  @Synchronized
  @SuppressLint("MissingPermission")
  fun start(context: Context, folder: File) {
    if (active?.folder == folder && active?.worker?.isAlive == true) return
    check(active == null) { "Another take is using the microphone." }
    check(context.checkSelfPermission(RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED) {
      "Allow microphone access in Settings to narrate on the phone."
    }
    folder.mkdirs()
    val voice = File(folder, "voice.pcm")
    val min = AudioRecord.getMinBufferSize(DesktopAudio.RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
    check(min > 0) { "No microphone is available." }
    val recorder = AudioRecord(MediaRecorder.AudioSource.MIC, DesktopAudio.RATE, AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT, maxOf(min * 2, 19200))
    try {
      check(voice.createNewFile()) { "This take already has phone narration." }
      val take = Take(folder, recorder)
      recorder.startRecording()
      check(recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) { "Could not start the microphone." }
      take.worker = thread(name = "Pulse desktop microphone") {
        try {
          voice.outputStream().use { output ->
            val buffer = ByteArray(1920)
            while (!take.stopping) {
              val count = recorder.read(buffer, 0, buffer.size)
              if (count <= 0 && take.stopping) break
              check(count > 0) { "Microphone recording stopped unexpectedly." }
              output.write(buffer, 0, count)
              take.samples += count / 2
            }
            output.fd.sync()
          }
        } catch (error: Exception) {
          take.failure = error
        } finally {
          recorder.release()
        }
      }
      active = take
    } catch (error: Exception) {
      recorder.release()
      throw error
    }
  }

  @Synchronized
  fun mark(folder: File) {
    val take = active?.takeIf { it.folder == folder } ?: return
    val lead = AtomicFile(File(folder, "lead"))
    val out = lead.startWrite()
    try {
      out.write((take.samples * 1_000_000 / DesktopAudio.RATE).toString().encodeToByteArray())
      lead.finishWrite(out)
    } catch (error: Exception) {
      lead.failWrite(out)
      throw error
    }
  }

  @Synchronized
  fun stop(folder: File? = null) {
    val take = active ?: return
    if (folder != null && take.folder != folder) return
    take.stopping = true
    runCatching { take.recorder.stop() }
    take.worker.join(1500)
    if (take.worker.isAlive) {
      check(folder == null) { "The microphone is still stopping. Try again." }
      return
    }
    active = null
    if (folder != null) take.failure?.let { throw it }
  }
}
