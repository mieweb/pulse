import Darwin
import Foundation

// DNS-SD locates an address only. The request delegate still verifies the full
// certificate fingerprint from the original scan before sending credentials.
enum DesktopDiscovery {
  static func discover(pin: String) async -> [String: Any]? {
    guard pin.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
          let endpoint = await Resolver.lookup(name: "Pulse-" + pin.prefix(24)) else { return nil }
    return ["host": endpoint.host, "port": endpoint.port]
  }

  private struct Endpoint: Sendable {
    let host: String
    let port: Int
  }

  @MainActor
  private final class Resolver: NSObject, @preconcurrency NetServiceDelegate {
    private var result: CheckedContinuation<Endpoint?, Never>?

    static func lookup(name: String) async -> Endpoint? {
      // Resolve just the remembered service, without listing other devices.
      let service = NetService(domain: "local.", type: "_pulsecam-ptt._tcp.", name: name)
      let resolver = Resolver()
      service.delegate = resolver
      defer {
        service.delegate = nil
        service.stop()
      }
      return await withTaskCancellationHandler {
        await withCheckedContinuation { continuation in
          resolver.result = continuation
          if Task.isCancelled {
            resolver.finish(nil)
            return
          }
          service.resolve(withTimeout: 3)
          // A successful resolution can report only IPv6. Don't wait indefinitely
          // for a usable IPv4 address if no further delegate calls arrive.
          DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak resolver] in
            resolver?.finish(nil)
          }
        }
      } onCancel: {
        Task { @MainActor in resolver.finish(nil) }
      }
    }

    private func finish(_ endpoint: Endpoint?) {
      let continuation = result
      result = nil
      continuation?.resume(returning: endpoint)
    }

    func netService(_ sender: NetService, didNotResolve errorDict: [String: NSNumber]) {
      finish(nil)
    }

    func netServiceDidResolveAddress(_ sender: NetService) {
      guard (1...65535).contains(sender.port) else { return }
      for data in sender.addresses ?? [] {
        if let host = DesktopDiscovery.privateIPv4(data) {
          finish(Endpoint(host: host, port: sender.port))
          return
        }
      }
    }
  }

  static func privateIPv4(_ data: Data) -> String? {
    guard data.count >= MemoryLayout<sockaddr_in>.size else { return nil }
    let addr = data.withUnsafeBytes { $0.loadUnaligned(as: sockaddr_in.self) }
    guard addr.sin_family == AF_INET else { return nil }
    let ip = withUnsafeBytes(of: addr.sin_addr.s_addr) { Array($0) }
    guard ip[0] == 10 || (ip[0] == 192 && ip[1] == 168) ||
            (ip[0] == 172 && (16...31).contains(ip[1])) else { return nil }
    return ip.map(String.init).joined(separator: ".")
  }
}
