import CryptoKit
import Foundation

// Hash only app-owned files. The embedded shell stores its working files in Library/PulseKit.
func recordingHash(_ uri: String) throws -> String {
  let unreadable = CocoaError(.fileReadUnknown)
  guard let url = URL(string: uri), url.isFileURL, (url.host ?? "").isEmpty,
        url.path.hasPrefix("/"), !url.path.utf8.contains(0) else { throw unreadable }
  let manager = FileManager.default
  let roots = manager.urls(for: .documentDirectory, in: .userDomainMask)
    + manager.urls(for: .cachesDirectory, in: .userDomainMask)
    + manager.urls(for: .libraryDirectory, in: .userDomainMask).map { $0.appendingPathComponent("PulseKit") }
    + [manager.temporaryDirectory]
  // Foundation can keep the /var alias even after resolvingSymlinksInPath().
  // Resolve it before opening with O_NOFOLLOW_ANY.
  func canonical(_ url: URL) -> String? {
    guard let resolved = realpath(url.path, nil) else { return nil }
    defer { free(resolved) }
    return String(validatingUTF8: resolved)
  }
  guard let path = canonical(url),
        roots.compactMap(canonical).contains(where: { path.hasPrefix($0 + "/") })
  else { throw unreadable }
  let fd = open(path, O_RDONLY | O_NONBLOCK | O_NOFOLLOW_ANY | O_CLOEXEC)
  guard fd >= 0 else { throw unreadable }
  defer { close(fd) }
  var info = stat()
  guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG else { throw unreadable }
  var hash = SHA256()
  var buffer = [UInt8](repeating: 0, count: 256 * 1024)
  var total: off_t = 0
  while true {
    let count = buffer.withUnsafeMutableBytes { read(fd, $0.baseAddress, $0.count) }
    if count < 0 && errno == EINTR { continue }
    guard count >= 0 else { throw unreadable }
    if count == 0 { break }
    total += off_t(count)
    buffer.withUnsafeBytes { hash.update(bufferPointer: UnsafeRawBufferPointer(rebasing: $0[..<count])) }
  }
  guard total == info.st_size else { throw unreadable }
  return hash.finalize().map { String(format: "%02x", $0) }.joined()
}
