import Foundation
import Network
import UIKit
#if canImport(WiFiAware) && canImport(DeviceDiscoveryUI) && !targetEnvironment(macCatalyst)
import DeviceDiscoveryUI
import WiFiAware
#endif

// Pairing is only initiated by an explicit action in Sharing. Discovery never
// presents UI, and no Wi-Fi Aware device IDs or credentials are persisted here.
final class NearbyAwareDevice {
  private(set) var routes: NearbyAware?
  private var devices: Task<Void, Never>?
  private enum Failure: Error { case unavailable }

  init() {
    #if canImport(WiFiAware) && canImport(DeviceDiscoveryUI) && !targetEnvironment(macCatalyst)
    if #available(iOS 26, *), let radio = DeviceRadio() {
      let adapter = NearbyAware(radio: radio)
      routes = adapter
      devices = Task {
        do {
          for try await peers in WAPairedDevice.allDevices {
            if Task.isCancelled { return }
            adapter.devicesChanged(available: !peers.isEmpty)
          }
        } catch { adapter.devicesChanged(available: false) }
      }
    }
    #endif
  }

  deinit {
    devices?.cancel()
    routes?.devicesChanged(available: false)
  }

  @MainActor static func pair(publish: Bool, from presenter: UIViewController?) throws {
    #if canImport(WiFiAware) && canImport(DeviceDiscoveryUI) && !targetEnvironment(macCatalyst)
    if #available(iOS 26, *), let radio = DeviceRadio(),
       let presenter, presenter.viewIfLoaded?.window != nil, presenter.presentedViewController == nil {
      let screen: UIViewController
      if publish {
        let provider = radio.publisher(.userSpecifiedDevices)
        guard DDDevicePairingViewController.isSupported(provider) else { throw Failure.unavailable }
        screen = DDDevicePairingViewController(listenerProvider: provider, access: .permanent)
      } else {
        let provider = radio.subscriber(.userSpecifiedDevices)
        guard let picker = DDDevicePickerViewController(
          browseDescriptor: provider.makeDescriptor(),
          parameters: provider.configureParameters(nil), access: .permanent
        ) else { throw Failure.unavailable }
        picker.modalPresentationStyle = .fullScreen
        screen = picker
      }
      presenter.present(screen, animated: true)
      return
    }
    #endif
    throw Failure.unavailable
  }
}

#if canImport(WiFiAware) && canImport(DeviceDiscoveryUI) && !targetEnvironment(macCatalyst)
@available(iOS 26, *)
private struct DeviceRadio: AwareRadio {
  private let publishing: WAPublishableService
  private let subscribing: WASubscribableService

  init?() {
    let service = "_pulse-nearby._tcp"
    guard WACapabilities.supportedFeatures.contains(.wifiAware),
          let publishing = WAPublishableService.allServices[service],
          let subscribing = WASubscribableService.allServices[service] else { return nil }
    self.publishing = publishing
    self.subscribing = subscribing
  }

  func publisher(_ devices: WAPublisherListener.Devices) -> WAPublisherListener {
    .wifiAware(.connecting(to: publishing, from: devices))
  }

  func subscriber(_ devices: WASubscriberBrowser.Devices) -> WASubscriberBrowser {
    .wifiAware(.connecting(to: devices, from: subscribing))
  }

  func listen() throws -> NWListener {
    let provider = publisher(.allPairedDevices)
    let options = NWParameters.tcp
    provider.configureParameters(options)
    return try NWListener(service: provider.service, using: options)
  }

  func browse() -> NWBrowser {
    let provider = subscriber(.allPairedDevices)
    return NWBrowser(for: provider.makeDescriptor(), using: provider.configureParameters(nil))
  }

  func connect(_ endpoint: NWEndpoint) -> NWConnection {
    NWConnection(to: endpoint, using: .tcp)
  }

  func permits(_ connection: NWConnection) async -> Bool {
    (try? await connection.currentPath?.wifiAware) != nil
  }
}
#endif
