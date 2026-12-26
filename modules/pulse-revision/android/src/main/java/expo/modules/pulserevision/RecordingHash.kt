package expo.modules.pulserevision

import java.io.File
import java.net.URI
import java.security.MessageDigest

internal fun recordingHash(uri: String, roots: List<File>): String {
  val file = File(URI(uri)).canonicalFile
  require(file.isFile && roots.any { file.path.startsWith(it.canonicalPath + File.separator) })
  val size = file.length()
  val hash = MessageDigest.getInstance("SHA-256")
  val buffer = ByteArray(256 * 1024)
  var total = 0L
  file.inputStream().use { stream ->
    while (true) {
      val count = stream.read(buffer)
      if (count < 0) break
      hash.update(buffer, 0, count)
      total += count
    }
  }
  check(total == size)
  return hash.digest().joinToString("") { "%02x".format(it) }
}
