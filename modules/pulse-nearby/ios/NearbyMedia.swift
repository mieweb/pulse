import Foundation

// pulse-media/1 keeps the original text framing. The length's high bit marks a
// binary body: 16 token bytes, an absolute big-endian UInt64 offset, then data.
final class NearbyMedia {
  static let flag: UInt32 = 1 << 31
  static let header = 24
  private static let chunk = 128 * 1024
  private enum Failure: Error { case invalid }

  let transfer: String
  let total: Int64
  private let token: Data
  private let expires: Int64
  private let root: URL
  private let uri: String

  // Only the link's state queue advances these counters.
  var offset: Int64
  var reading = false
  var pending = 0
  var nextProgress = DispatchTime.now()
  var count: Int { min(Self.chunk, Int(total - offset)) }
  var expired: Bool { expires > 0 && Date().timeIntervalSince1970 * 1000 >= Double(expires) }

  // A single operation per direction may touch its descriptor at a time.
  let io = DispatchQueue(label: "com.mieweb.pulse.nearby.file", qos: .utility)
  private var file: FileHandle?
  private let writeLock = NSLock()
  private var cancelled = false

  init?(root: URL?, transfer: String, uri: String, offset: String, total: String, expires: String) {
    func decimal(_ text: String) -> Int64? {
      guard let n = Int64(text), n >= 0, n <= 9_007_199_254_740_991, String(n) == text else { return nil }
      return n
    }
    guard let root, let start = decimal(offset), let size = decimal(total), start < size,
          let deadline = decimal(expires), transfer.utf8.count == 32,
          transfer.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { return nil }
    self.root = root
    self.transfer = transfer
    self.uri = uri
    self.offset = start
    self.total = size
    self.expires = deadline
    token = Data(stride(from: 0, to: 32, by: 2).map { UInt8(transfer.dropFirst($0).prefix(2), radix: 16)! })
  }

  // Called on drop/replacement. Finish at most the current bounded write before
  // allowing a new owner to inspect or reopen this same partial.
  func cancel() {
    writeLock.withLock { cancelled = true }
    io.async { [self] in
      try? file?.close()
      file = nil
    }
  }

  // URL.resolvingSymlinksInPath can still return the /var alias on Apple systems.
  static func canonical(_ url: URL) -> String? {
    guard let resolved = realpath(url.path, nil) else { return nil }
    defer { free(resolved) }
    return String(validatingUTF8: resolved)
  }

  // Only the local app supplies a URI. Canonicalize the sandbox root (e.g. /var
  // on iOS), then forbid symlink traversal anywhere below it, even at open time.
  private func openFile(writing: Bool, at start: Int64) throws -> FileHandle {
    func validate(_ handle: FileHandle) throws {
      var info = stat()
      guard fstat(handle.fileDescriptor, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG,
            info.st_size == (writing ? start : total) else { throw Failure.invalid }
    }
    if let file { try validate(file); return file }
    guard let url = URL(string: uri), url.isFileURL, (url.host ?? "").isEmpty,
          url.path.hasPrefix("/"), !url.path.utf8.contains(0) else { throw Failure.invalid }
    let tail = Array(url.pathComponents.suffix(4))
    let name = tail.joined(separator: "/")
    let original = #"\Adrafts/[0-9a-f]{32}/media/[0-9a-f]{64}\.[a-z0-9]{1,10}"#
    guard name.range(of: original + (writing ? #"\.part\z"# : #"\z"#),
                     options: .regularExpression) != nil else { throw Failure.invalid }
    let parent = tail.reduce(url) { path, _ in path.deletingLastPathComponent() }
    guard let base = Self.canonical(root), Self.canonical(parent) == base else { throw Failure.invalid }
    let path = base + "/" + name
    let mode = writing ? O_WRONLY | O_APPEND : O_RDONLY
    let fd = open(path, mode | O_NOFOLLOW_ANY | O_NONBLOCK | O_CLOEXEC)
    guard fd >= 0 else { throw Failure.invalid }
    let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    try validate(handle)
    if !writing { try handle.seek(toOffset: UInt64(start)) }
    file = handle
    return handle
  }

  func readFrame(at start: Int64, count: Int) throws -> Data {
    let handle = try openFile(writing: false, at: start)
    guard let bytes = try handle.read(upToCount: count), bytes.count == count else { throw Failure.invalid }
    if start + Int64(count) == total { try handle.close() }
    var size = (Self.flag | UInt32(Self.header + count)).bigEndian
    var position = UInt64(start).bigEndian
    var frame = Data(capacity: 4 + Self.header + count)
    withUnsafeBytes(of: &size) { frame.append(contentsOf: $0) }
    frame.append(token)
    withUnsafeBytes(of: &position) { frame.append(contentsOf: $0) }
    frame.append(bytes)
    return frame
  }

  func writeBody(_ body: Data, at start: Int64) throws {
    guard body.starts(with: token),
          body[16..<Self.header].reduce(UInt64(0), { ($0 << 8) | UInt64($1) }) == UInt64(start)
    else { throw Failure.invalid }
    let handle = try openFile(writing: true, at: start)
    try writeLock.withLock {
      guard !cancelled else { throw Failure.invalid }
      try handle.write(contentsOf: body.dropFirst(Self.header))
      let end = start + Int64(body.count - Self.header)
      guard try handle.offset() == UInt64(end) else { throw Failure.invalid }
      if end == total { try handle.close() }
    }
  }
}
