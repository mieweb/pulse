import Foundation

// Access records have no compare-and-swap. Only one service may own a library.
final class LibraryLock: @unchecked Sendable {
  private let descriptor: Int32

  init(root: URL) throws {
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true,
                                            attributes: [.posixPermissions: 0o700])
    let fd = open(root.appendingPathComponent(".writer.lock").path,
                  O_CREAT | O_RDWR | O_NOFOLLOW | O_CLOEXEC, 0o600)
    guard fd >= 0 else { throw CocoaError(.fileWriteNoPermission) }
    guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
      close(fd)
      throw CocoaError(.fileWriteFileExists)
    }
    descriptor = fd
  }

  deinit { close(descriptor) }
}
