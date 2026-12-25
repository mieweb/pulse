import CryptoKit
import ExpoModulesCore
import Foundation
import UIKit

public final class PulseNearbyModule: Module {
  private lazy var transport = NearbyTransport { [weak self] event in
    self?.sendEvent("onNearby", event)
  }
  private lazy var offers = NearbyOffers { [weak self] event in
    self?.sendEvent("onNearbyOffer", event)
  }
  private var foreground: NSObjectProtocol?
  private var background: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("PulseNearby")
    Events("onNearby", "onNearbyOffer")
    Function("offerNearby") { (session: String, name: String) in
      self.offers.offerNearby(session: session, name: name)
    }
    Function("browseNearby") { (session: String) in self.offers.browseNearby(session: session) }
    Function("requestNearby") { (session: String, offer: String, name: String) in
      self.offers.requestNearby(session: session, offer: offer, name: name)
    }
    Function("approveNearby") { (session: String, request: String, invitation: String) in
      self.offers.approveNearby(session: session, request: request, invitation: invitation)
    }
    Function("declineNearby") { (session: String, request: String) in
      self.offers.declineNearby(session: session, request: request)
    }
    Function("stopNearby") { (session: String) in self.offers.stopNearby(session: session) }
    Function("start") { (channel: String, secret: String, listen: Bool) in
      self.transport.start(channel: channel, secret: secret, listen: listen)
    }
    Function("stop") { (channel: String) in self.transport.stop(channel: channel) }
    Function("send") { (channel: String, data: String) in self.transport.send(channel: channel, data: data) }
    AsyncFunction("hashFile") { (uri: String) throws -> String in
      try NearbyFile.digest(uri)
    }
    OnCreate {
      let transport = self.transport
      self.foreground = NotificationCenter.default.addObserver(
        forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
      ) { [weak transport] _ in transport?.resume() }
      let offers = self.offers
      self.background = NotificationCenter.default.addObserver(
        forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
      ) { [weak offers] _ in offers?.end() }
    }
    OnDestroy {
      if let token = self.foreground { NotificationCenter.default.removeObserver(token) }
      if let token = self.background { NotificationCenter.default.removeObserver(token) }
      self.offers.end()
      self.transport.stopAll()
    }
  }
}

enum NearbyFile: Error {
  case unreadable

  // Resolve the container's /var alias and then disallow symlinks in every component
  // at open time. Only regular local files under this app's own roots are eligible.
  static func digest(_ uri: String) throws -> String {
    guard let url = URL(string: uri), url.isFileURL, (url.host ?? "").isEmpty else { throw unreadable }
    let manager = FileManager.default
    let roots = manager.urls(for: .documentDirectory, in: .userDomainMask)
      + manager.urls(for: .cachesDirectory, in: .userDomainMask) + [manager.temporaryDirectory]
    func canonical(_ url: URL) -> String? {
      guard let resolved = realpath(url.path, nil) else { return nil }
      defer { free(resolved) }
      return String(validatingUTF8: resolved)
    }
    guard let path = canonical(url),
          roots.compactMap(canonical).contains(where: { path.hasPrefix($0 + "/") })
    else { throw unreadable }
    let fd = open(path, O_RDONLY | O_NOFOLLOW_ANY | O_NONBLOCK | O_CLOEXEC)
    guard fd >= 0 else { throw unreadable }
    defer { close(fd) }
    var info = stat()
    guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG else { throw unreadable }
    var sha = SHA256()
    var buffer = [UInt8](repeating: 0, count: 256 * 1024)
    while true {
      let count = buffer.withUnsafeMutableBytes { read(fd, $0.baseAddress, $0.count) }
      if count < 0 && errno == EINTR { continue }
      guard count >= 0 else { throw unreadable }
      if count == 0 { break }
      buffer.withUnsafeBytes { sha.update(bufferPointer: UnsafeRawBufferPointer(rebasing: $0[..<count])) }
    }
    return sha.finalize().map { String(format: "%02x", $0) }.joined()
  }
}
