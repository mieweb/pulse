package expo.modules.pulsenearby

import java.io.Closeable
import java.io.File
import java.net.URI
import java.nio.ByteBuffer
import java.nio.channels.FileChannel

// Only the local room supplies a URI. The wire identifies a transfer by a random
// token and absolute offset, never by a file name. Never create or truncate here.
internal class MediaFiles(
  private val documents: File,
  private val openFile: (File, Boolean) -> FileChannel,
) {
  private val original = Regex("""drafts/[0-9a-f]{32}/media/[0-9a-f]{64}\.[a-z0-9]{1,10}""")

  fun open(uri: String, receiving: Boolean): FileChannel {
    val file = File(URI(uri))
    val prefix = documents.absolutePath + "/"
    require(file.path.startsWith(prefix))
    val name = file.path.substring(prefix.length)
    if (receiving) require(name.endsWith(".part"))
    require(original.matches(if (receiving) name.dropLast(5) else name))
    val path = File(documents.canonicalFile, name)
    require(path.canonicalFile == path)
    return openFile(path, receiving)
  }
}

// File operations, including close on cancellation, run in order on the disk
// worker. An interrupted write can leave a short prefix for the room to resume.
internal class MediaTransfer(
  val transfer: String,
  private val uri: String,
  offset: String,
  total: String,
  expires: String,
) : Closeable {
  private fun number(value: String): Long {
    return value.toLong().also { require(it in 0..9_007_199_254_740_991L && it.toString() == value) }
  }

  private val token: ByteArray
  private var position = number(offset)
  val length = number(total)
  private val expiry = number(expires)
  private var file: FileChannel? = null
  private val writeLock = Any()
  @Volatile private var cancelled = false

  init {
    require(NearbyWire.channelPattern.matches(transfer) && position < length)
    token = ByteArray(16) { transfer.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
  }

  private fun channel(files: MediaFiles, receiving: Boolean): FileChannel {
    check(!cancelled)
    val channel = file ?: files.open(uri, receiving).also {
      file = it
      // The receiver opens with O_APPEND. Only the source needs a seek.
      if (!receiving) it.position(position)
    }
    check(channel.size() == if (receiving) position else length)
    return channel
  }

  private fun count() = minOf(NearbyWire.MEDIA_CHUNK.toLong(), length - position).toInt()

  fun canSend(): Boolean {
    if (cancelled) return false
    check(expiry == 0L || System.currentTimeMillis() < expiry)
    return true
  }

  // A replacement room can inspect the saved prefix immediately on disconnect.
  // Wait only for an already-started append, never for file open or network I/O.
  fun cancel() = synchronized(writeLock) { cancelled = true }

  class Block(val frame: ByteArray, val end: Long)

  fun read(files: MediaFiles): Block {
    check(canSend())
    val source = channel(files, false)
    val count = count()
    val size = NearbyWire.MEDIA_HEADER + count
    val frame = ByteBuffer.allocate(size + 4)
    frame.putInt(Int.MIN_VALUE or size).put(token).putLong(position)
    while (frame.hasRemaining()) check(!cancelled && source.read(frame) > 0)
    position += count
    if (position == length) close()
    return Block(frame.array(), position)
  }

  fun append(files: MediaFiles, body: ByteBuffer): Long {
    val id = ByteArray(16)
    body.get(id)
    require(id.contentEquals(token) && body.long == position && body.remaining() == count())
    val target = channel(files, true)
    val count = body.remaining()
    synchronized(writeLock) {
      check(!cancelled)
      while (body.hasRemaining()) check(target.write(body) > 0)
      position += count
    }
    check(target.size() == position)
    if (position == length) close()
    return position
  }

  override fun close() {
    file?.close()
    file = null
  }
}
