package expo.modules.pulserevision

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.net.URI

class PulseRevisionModule : Module() {
  companion object {
    init { System.loadLibrary("pulse_revision") }
  }

  private external fun publish(directory: ByteArray, expected: ByteArray?, next: ByteArray, staged: ByteArray): Int

  override fun definition() = ModuleDefinition {
    Name("PulseRevision")
    Function("hashFileSync") { uri: String ->
      val context = requireNotNull(appContext.reactContext)
      recordingHash(uri, listOf(context.filesDir, context.cacheDir))
    }
    Function("commit") { uri: String, expected: String?, next: String, files: List<String> ->
      val directory = runCatching { File(URI(uri)).path }.getOrNull()
      // JNI's modified UTF-8 would alter supplementary characters in titles and paths.
      if (directory == null || directory.contains('\u0000')) -22
      else publish(directory.toByteArray(), expected?.toByteArray(), next.toByteArray(),
                   files.joinToString("\n").toByteArray())
    }
  }
}
