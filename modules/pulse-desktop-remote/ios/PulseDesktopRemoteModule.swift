import CryptoKit
import ExpoModulesCore
import Foundation
import ImageIO
import Security

private struct RemoteFailure: LocalizedError {
  let message: String
  init(_ message: String) { self.message = message }
  var errorDescription: String? { message }
}

// A session talks to one literal LAN address. The QR identifies its exact TLS certificate.
// No global trust setting or cookie can affect another connection.
private final class PinnedDesktop: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  let host: String
  let fingerprint: String
  init(host: String, fingerprint: String) {
    self.host = host
    self.fingerprint = fingerprint
  }

  func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                  completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
          challenge.protectionSpace.host == host,
          let trust = challenge.protectionSpace.serverTrust,
          let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first else {
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }
    let digest = SHA256.hash(data: SecCertificateCopyData(leaf) as Data)
      .map { String(format: "%02x", $0) }.joined()
    guard digest == fingerprint else {
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }
    completionHandler(.useCredential, URLCredential(trust: trust))
  }

  func urlSession(_ session: URLSession, task: URLSessionTask,
                  willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                  completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }
}

public final class PulseDesktopRemoteModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PulseDesktopRemote")
    AsyncFunction("scanInvitation") { [weak appContext] () async throws -> String? in
      let context = appContext
      return try await DesktopInviteScanner.scan { context?.utilities?.currentViewController() }
    }
    AsyncFunction("discover") { (pin: String) async -> [String: Any]? in
      await DesktopDiscovery.discover(pin: pin)
    }
    AsyncFunction("request") { (host: String, port: Int, pin: String, action: String,
                                credential: String, takeId: String?, phoneMic: Bool) async throws -> String in
      let ip = host.split(separator: ".", omittingEmptySubsequences: false).compactMap { UInt8($0) }
      guard ip.count == 4, ip.map(String.init).joined(separator: ".") == host,
            ip[0] == 10 || (ip[0] == 192 && ip[1] == 168) ||
              (ip[0] == 172 && (16...31).contains(ip[1])),
            (1...65535).contains(port), pin.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
            credential.range(of: "^[A-Za-z0-9_-]{24,256}$", options: .regularExpression) != nil else {
        throw RemoteFailure("Invalid desktop pairing information.")
      }

      var path = action
      var payload: [String: Any] = [:]
      switch action {
      case "pair": payload["invite"] = credential
      case "start", "stop", "ack", "clip":
        guard let takeId, UUID(uuidString: takeId) != nil else { throw RemoteFailure("Invalid take.") }
        payload["takeId"] = takeId
        if action == "start" && phoneMic { payload["phoneMic"] = true }
        if action == "clip" { path = "clips/\(takeId)" }
      case "heartbeat", "probe", "disconnect", "preview": break
      default: throw RemoteFailure("Unknown desktop command.")
      }

      var parts = URLComponents()
      parts.scheme = "https"
      parts.host = host
      parts.port = port
      parts.path = "/" + path
      guard let url = parts.url else { throw RemoteFailure("Invalid desktop address.") }
      var request = URLRequest(url: url)
      request.httpMethod = (action == "clip" || action == "preview") ? "GET" : "POST"
      switch action {
      case "heartbeat", "probe", "preview": request.timeoutInterval = 3
      case "clip": request.timeoutInterval = 60
      case "pair": request.timeoutInterval = 45
      case "stop": request.timeoutInterval = 30
      default: request.timeoutInterval = 8
      }
      if action != "pair" { request.setValue("Bearer " + credential, forHTTPHeaderField: "Authorization") }
      if request.httpMethod == "POST" {
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: payload)
      }

      let config = URLSessionConfiguration.ephemeral
      config.allowsCellularAccess = false
      config.httpShouldSetCookies = false
      config.urlCache = nil
      config.urlCredentialStorage = nil
      config.connectionProxyDictionary = [:]
      let session = URLSession(configuration: config, delegate: PinnedDesktop(host: host, fingerprint: pin),
                               delegateQueue: nil)
      defer { session.finishTasksAndInvalidate() }

      if action == "preview" {
        // Keep short-lived monitor frames out of the file store and URL cache.
        // Use the same session-level pin and redirect policy as the shutter requests.
        let (frame, response) = try await session.data(for: request)
        switch (response as? HTTPURLResponse)?.statusCode {
        case 404: return "unsupported"
        case 409: return "unavailable"
        default: try Self.verify(response)
        }
        guard response.mimeType == "image/jpeg", frame.count <= 256 * 1024,
              frame.starts(with: [0xff, 0xd8]),
              let source = CGImageSourceCreateWithData(frame as CFData, nil),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int,
              (1...540).contains(width), (1...960).contains(height) else {
          throw RemoteFailure("Invalid Mac preview.")
        }
        return "data:image/jpeg;base64," + frame.base64EncodedString()
      }
      if action == "clip" {
        let (file, response) = try await session.download(for: request)
        try Self.verify(response)
        guard response.mimeType == "video/mp4" else { throw RemoteFailure("The desktop returned an invalid clip.") }
        let folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
          .appendingPathComponent("pulse-desktop-takes", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let target = folder.appendingPathComponent(UUID().uuidString + ".mp4")
        try FileManager.default.moveItem(at: file, to: target)
        return target.absoluteString
      }
      let (data, response) = try await session.data(for: request)
      // Only an explicit rejection from the pinned Mac can invalidate a saved link.
      if (action == "heartbeat" || action == "probe"), let http = response as? HTTPURLResponse,
         http.statusCode == 401 || http.statusCode == 403 {
        return #"{"revoked":true}"#
      }
      // The paired Mac rejected Start before arming the recorder. Distinguish a definite
      // rejection from a lost response, which still requires Stop and take recovery.
      if action == "start", (response as? HTTPURLResponse)?.statusCode == 409 {
        let details = data.count <= 8192 ? (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] : nil
        let reason = String((details?["error"] as? String ?? "Check the capture region on your Mac.").prefix(240))
        let result = try JSONSerialization.data(withJSONObject: ["refused": reason])
        return String(decoding: result, as: UTF8.self)
      }
      try Self.verify(response)
      guard data.count <= 8192, let text = String(data: data, encoding: .utf8) else {
        throw RemoteFailure("The desktop returned an invalid response.")
      }
      return text
    }
  }

  private static func verify(_ response: URLResponse) throws {
    guard let http = response as? HTTPURLResponse else { throw RemoteFailure("Invalid desktop response.") }
    switch http.statusCode {
    case 200: return
    case 401, 403: throw RemoteFailure("This Mac no longer recognizes this iPhone. Forget the pairing and scan a new code.")
    case 404: throw RemoteFailure("The Mac could not find this take.")
    case 409: throw RemoteFailure("The Mac is busy or the capture region is not ready.")
    default: throw RemoteFailure("Desktop request failed (\(http.statusCode)).")
    }
  }
}
