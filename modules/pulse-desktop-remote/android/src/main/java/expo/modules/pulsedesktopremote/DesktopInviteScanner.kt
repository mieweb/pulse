package expo.modules.pulsedesktopremote

import android.app.Activity
import android.app.Dialog
import android.view.View
import androidx.camera.core.CameraSelector
import androidx.camera.core.CameraState
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LiveData
import androidx.lifecycle.Observer
import com.google.zxing.BinaryBitmap
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.util.concurrent.Executors
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.suspendCancellableCoroutine

internal suspend fun scanDesktopInvitation(activity: Activity): String? =
  suspendCancellableCoroutine { result -> DesktopInviteScanner(activity, result).show() }

// The QR contains a one-use credential. Decode it in-process and pass only desktop
// links to the shared invitation validator. No system intent, history or frame files.
private class DesktopInviteScanner(
  private val activity: Activity,
  private val result: CancellableContinuation<String?>,
) : LifecycleEventObserver {
  private val owner = activity as LifecycleOwner
  private val dialog = Dialog(activity, android.R.style.Theme_Material_NoActionBar)
  private val executor = Executors.newSingleThreadExecutor()
  private val preview = Preview.Builder().build()
  private val analysis = ImageAnalysis.Builder()
    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
    .build()
  private var provider: ProcessCameraProvider? = null
  private var cameraState: LiveData<CameraState>? = null
  private val observer = Observer<CameraState> { state ->
    if (state.error != null) finish(Result.failure(IllegalStateException("Camera unavailable.")))
  }
  private var closed = false

  fun show() {
    if (!owner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) return finish()
    try {
      owner.lifecycle.addObserver(this)
      dialog.setContentView(R.layout.pulse_desktop_scanner)
      dialog.setOnCancelListener { finish() }
      dialog.findViewById<View>(R.id.pulse_desktop_cancel).setOnClickListener { finish() }
      dialog.show()
      result.invokeOnCancellation { activity.mainExecutor.execute { finish() } }
      val view = dialog.findViewById<PreviewView>(R.id.pulse_desktop_preview)
      preview.setSurfaceProvider(view.surfaceProvider)
      val future = ProcessCameraProvider.getInstance(activity)
      future.addListener({
        if (closed) return@addListener
        try {
          val cameras = future.get()
          provider = cameras
          val camera = cameras.bindToLifecycle(owner, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis)
          analysis.setAnalyzer(executor, DesktopQrAnalyzer { link ->
            activity.mainExecutor.execute { finish(Result.success(link)) }
          })
          cameraState = camera.cameraInfo.cameraState
          cameraState?.observe(owner, observer)
        } catch (error: Exception) {
          finish(Result.failure(error))
        }
      }, activity.mainExecutor)
    } catch (error: Exception) {
      finish(Result.failure(error))
    }
  }

  override fun onStateChanged(source: LifecycleOwner, event: Lifecycle.Event) {
    if (event == Lifecycle.Event.ON_STOP) finish()
  }

  private fun finish(outcome: Result<String?> = Result.success(null)) {
    if (closed) return
    closed = true
    owner.lifecycle.removeObserver(this)
    cameraState?.removeObserver(observer)
    analysis.clearAnalyzer()
    provider?.unbind(preview, analysis)
    executor.shutdown()
    dialog.dismiss()
    if (result.isActive) result.resumeWith(outcome)
  }
}

private class DesktopQrAnalyzer(private val onCode: (String) -> Unit) : ImageAnalysis.Analyzer {
  private val decoder = DesktopQrDecoder()

  override fun analyze(image: ImageProxy) {
    try {
      // CameraX's YUV_420_888 luminance plane may have padding beyond each visible row.
      val plane = image.planes[0]
      val buffer = plane.buffer.duplicate()
      val bytes = ByteArray(buffer.remaining())
      buffer.get(bytes)
      decoder.decode(bytes, plane.rowStride, image.width, image.height)?.let(onCode)
    } finally {
      image.close()
    }
  }
}

internal class DesktopQrDecoder {
  private val reader = QRCodeReader()
  private val desktop = Regex("^pulsecam://desktop(?:[/?#]|$)", RegexOption.IGNORE_CASE)

  fun decode(luma: ByteArray, stride: Int, width: Int, height: Int): String? {
    val source = PlanarYUVLuminanceSource(luma, stride, height, 0, 0, width, height, false)
    return try {
      reader.decode(BinaryBitmap(HybridBinarizer(source))).text.takeIf(desktop::containsMatchIn)
    } catch (_: ReaderException) {
      null // No readable QR in this frame.
    }
  }
}
