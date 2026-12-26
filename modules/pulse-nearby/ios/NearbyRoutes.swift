import Foundation
import Network

// The adapter only browses devices the OS has already paired. It returns
// unstarted connections on the caller's queue. Stopping discovery or a pending
// request must leave handed-off connections alive.
protocol NearbyAwareRouting: AnyObject {
  func publish(service: String, id: String, name: String?, parameters: NWParameters,
               queue: DispatchQueue, accept: @escaping (NWConnection) -> Void) -> () -> Void
  func browse(service: String, queue: DispatchQueue,
              update: @escaping ([String: String]) -> Void) -> () -> Void
  func connect(service: String, id: String, parameters: NWParameters, queue: DispatchQueue,
               complete: @escaping (NWConnection?) -> Void) -> () -> Void
}

// Each new outbound connection gets a fresh search. A broader browser can also
// report the LAN result, so only a LAN-only browser counts as evidence for it.
struct NearbyRoutePlan {
  enum Path: Int, CaseIterable { case lan, apple, aware }
  static let appleDelay = 1.5
  static let awareDelay = 4.0
  var through: Path = .lan
  private(set) var tried = Set<Path>()

  mutating func next(_ visible: Set<Path>) -> Path? {
    for path in Path.allCases where path.rawValue <= through.rawValue && visible.contains(path) {
      if tried.insert(path).inserted { return path }
    }
    return nil
  }

  mutating func deferAware() {
    tried.remove(.aware)
  }
}

// One passive registration avoids duplicate service names. The connecting
// device determines the path. Aware publication has a separate lifetime so a
// Bonjour error cannot tear down a working Aware channel.
final class NearbyPublisher {
  private var server: NWListener?
  private var cancelAware: (() -> Void)?
  private var publishAware: (() -> () -> Void)?
  private var registration = UUID()
  private var busy = false
  private var stopped = false

  var waiting: Bool {
    if case .waiting = server?.state { return true }
    return false
  }

  func start(service: String, id: String, name: String?, offerVersion: String = "1", parameters: NWParameters,
             queue: DispatchQueue, aware: NearbyAwareRouting?,
             ready: @escaping () -> Void, failed: @escaping () -> Void,
             accept: @escaping (NWConnection) -> Void) {
    let receive: (NWConnection) -> Void = { [weak self] peer in
      guard let self, !self.stopped else { peer.cancel(); return }
      accept(peer)
    }
    if let aware {
      queue.asyncAfter(deadline: .now() + NearbyRoutePlan.awareDelay) { [weak self] in
        guard let self, !self.stopped else { return }
        self.publishAware = { [weak self] in
          let token = self?.registration
          return aware.publish(service: service, id: id, name: name,
                               parameters: parameters.copy(), queue: queue) { [weak self] peer in
            guard let self, token == self.registration else { peer.cancel(); return }
            receive(peer)
          }
        }
        if !self.busy { self.setBusy(false) }
      }
    }
    let options = parameters.copy()
    options.includePeerToPeer = true
    #if targetEnvironment(simulator)
    // The simulator cannot apply the device's inbound local-link filter.
    options.requiredInterfaceType = .loopback
    options.acceptLocalOnly = false
    #else
    options.acceptLocalOnly = true
    #endif
    func listen() {
      guard !stopped else { return }
      let listener: NWListener
      do { listener = try NWListener(using: options.copy()) }
      catch { retry(); return }
      server = listener
      var ad = NWListener.Service(name: id, type: service, domain: "local.",
                                  txtRecord: name.map { NWTXTRecord(["v": offerVersion, "name": $0]).data })
      ad.noAutoRename = true
      listener.service = ad
      listener.newConnectionHandler = { [weak self, weak listener] peer in
        guard let self, let listener, self.server === listener else { peer.cancel(); return }
        receive(peer)
      }
      listener.stateUpdateHandler = { [weak self, weak listener] state in
        guard let self, let listener, self.server === listener else { return }
        switch state {
        case .ready: ready()
        case .failed, .cancelled:
          self.server = nil
          listener.cancel()
          retry()
        case .waiting:
          queue.asyncAfter(deadline: .now() + 3) { [weak self, weak listener] in
            guard let self, let listener, self.server === listener, case .waiting = listener.state else { return }
            self.server = nil
            listener.cancel()
            if aware != nil { listen() } else { failed() }
          }
        default: break
        }
      }
      listener.start(queue: queue)
    }
    func retry() {
      guard aware != nil else { failed(); return }
      // Preserve a possible Aware connection while restoring LAN advertising.
      queue.asyncAfter(deadline: .now() + 3) { listen() }
    }
    listen()
  }

  func setBusy(_ busy: Bool) {
    self.busy = busy
    if busy {
      registration = UUID()
      cancelAware?()
      cancelAware = nil
    } else if cancelAware == nil { cancelAware = publishAware?() }
  }

  func stop() {
    stopped = true
    server?.cancel()
    server = nil
    cancelAware?()
    cancelAware = nil
    publishAware = nil
  }
}

// Search both Bonjour scopes independently. Earlier paths stay live while we
// look farther afield. Only one connection is allowed to begin a handshake.
final class NearbyRoutes {
  private typealias Path = NearbyRoutePlan.Path
  private final class AwareRequest {
    var cancel: (() -> Void)?
  }
  private let service: String
  private let offerVersion: String
  private let queue: DispatchQueue
  private let aware: NearbyAwareRouting?
  private let parameters: NWParameters
  private let makeBrowser: (NWBrowser.Descriptor, NWParameters) -> NWBrowser
  private var browsers: [Path: NWBrowser] = [:]
  private var results: [Path: [String: NWBrowser.Result]] = [:]
  private var labels: [Path: [String: String]] = [:]
  private var plan = NearbyRoutePlan()
  private var cancelBrowse: (() -> Void)?
  private var pending: AwareRequest?
  private var update: (([String: String]) -> Void)?
  private var failure: (() -> Void)?
  private var target: (id: String, label: String, attach: (NWConnection) -> Void)?
  private var active: Path?
  private var stopped = false
  private var retryPending = false
  private var fallbackReady: DispatchTime?

  // A direct Wi-Fi interface can still be coming up after Bonjour finds the
  // peer. Keep the pending connection through .waiting until its deadline.
  var waitsForPeerPath: Bool { active == .apple }

  var connectTimeout: TimeInterval {
    switch active {
    case .lan: return 3
    case .apple: return 5
    default: return 10
    }
  }

  init(service: String, offerVersion: String = "1", parameters: NWParameters, queue: DispatchQueue,
       aware: NearbyAwareRouting?,
       makeBrowser: @escaping (NWBrowser.Descriptor, NWParameters) -> NWBrowser = NWBrowser.init(for:using:)) {
    self.service = service
    self.offerVersion = offerVersion
    self.parameters = parameters
    self.queue = queue
    self.aware = aware
    self.makeBrowser = makeBrowser
  }

  func start(update: (([String: String]) -> Void)? = nil, failed: @escaping () -> Void) {
    self.update = update
    failure = failed
    browse(.lan)
    queue.asyncAfter(deadline: .now() + NearbyRoutePlan.appleDelay) { [weak self] in
      guard let self, !self.stopped else { return }
      self.plan.through = .apple
      self.browse(.apple)
      self.drive()
    }
    if let aware {
      queue.asyncAfter(deadline: .now() + NearbyRoutePlan.awareDelay) { [weak self] in
        guard let self, !self.stopped else { return }
        self.plan.through = .aware
        self.cancelBrowse = aware.browse(service: self.service, queue: self.queue) { [weak self] names in
          guard let self, !self.stopped else { return }
          self.labels[.aware] = names
          self.changed()
        }
        self.drive()
      }
    }
  }

  func stop() {
    stopped = true
    browsers.values.forEach { $0.cancel() }
    browsers.removeAll()
    cancelBrowse?()
    cancelBrowse = nil
    pending?.cancel?()
    pending = nil
    target = nil
    failure = nil
    update = nil
  }

  func select(id: String, label: String = "", attach: @escaping (NWConnection) -> Void) {
    guard !stopped, target == nil else { return }
    target = (id, label, attach)
    drive()
  }

  // Only a connection which has not started exchanging application data can
  // fall through to another route. Established sessions restart from LAN.
  func attemptFailed() {
    active = nil
    drive()
  }

  private func browse(_ path: Path) {
    let options = NWParameters.tcp
    options.includePeerToPeer = path == .apple
    options.prohibitedInterfaceTypes = [.cellular]
    let offers = update != nil
    let descriptor: NWBrowser.Descriptor = offers
      ? .bonjourWithTXTRecord(type: service, domain: "local.")
      : .bonjour(type: service, domain: "local.")
    let browser = makeBrowser(descriptor, options)
    browsers[path] = browser
    browser.stateUpdateHandler = { [weak self, weak browser] state in
      guard let self, let browser, self.browsers[path] === browser else { return }
      switch state {
      case .failed, .cancelled:
        self.browsers[path] = nil
        browser.cancel()
        self.labels[path] = nil
        self.results[path] = nil
        self.changed()
        self.queue.asyncAfter(deadline: .now() + 3) { [weak self] in
          guard let self, !self.stopped else { return }
          self.browse(path)
        }
      case .waiting:
        self.queue.asyncAfter(deadline: .now() + 3) { [weak self, weak browser] in
          guard let self, let browser, self.browsers[path] === browser, case .waiting = browser.state else { return }
          if self.aware == nil && self.active == nil && self.browsers.values.allSatisfy({
            if case .waiting = $0.state { return true }
            return false
          }) {
            self.failure?()
            return
          }
          self.browsers[path] = nil
          browser.cancel()
          self.labels[path] = nil
          self.results[path] = nil
          self.browse(path)
          self.changed()
        }
      default: break
      }
    }
    browser.browseResultsChangedHandler = { [weak self, weak browser] matches, _ in
      guard let self, let browser, self.browsers[path] === browser else { return }
      var names: [String: String] = [:]
      var found: [String: NWBrowser.Result] = [:]
      for result in matches {
        guard case let .service(id, _, _, _) = result.endpoint else { continue }
        if offers {
          guard case let .bonjour(txt) = result.metadata, txt["v"] == self.offerVersion,
                let name = txt["name"] else { continue }
          names[id] = name
        } else if id == self.target?.id { names[id] = "" }
        else { continue }
        found[id] = result
      }
      self.labels[path] = names
      self.results[path] = found
      self.changed()
    }
    browser.start(queue: queue)
  }

  private func changed() {
    if target == nil, let update {
      var merged: [String: String] = [:]
      for path in Path.allCases { merged.merge(labels[path] ?? [:]) { first, _ in first } }
      update(merged)
    }
    if let target, let pending,
       [Path.lan, .apple].contains(where: { !plan.tried.contains($0) && labels[$0]?[target.id] == target.label }) {
      // A better route appeared while the system was still establishing the
      // Aware path. No connection has been handed off or sent any data yet.
      self.pending = nil
      active = nil
      plan.deferAware()
      pending.cancel?()
    }
    drive()
  }

  private func drive() {
    guard !stopped, active == nil else { return }
    if plan.through == .apple && aware == nil && browsers.isEmpty { failure?(); return }
    guard let target else { return }
    let paths = Set(Path.allCases.filter { labels[$0]?[target.id] == target.label })
    if plan.tried.isEmpty, !paths.isEmpty, !paths.contains(.lan) {
      // A new peer may appear long after all browsers started. Let concurrent
      // LAN results catch up if a fallback browser reported that peer first.
      if fallbackReady == nil {
        let ready = DispatchTime.now() + .milliseconds(400)
        fallbackReady = ready
        queue.asyncAfter(deadline: ready) { [weak self] in self?.drive() }
      }
      if let fallbackReady, DispatchTime.now() < fallbackReady { return }
    }
    guard let path = plan.next(paths) else {
      // Allow a newly started browser to produce its first snapshot. With no
      // known peer, keep browsing indefinitely for the next nearby host.
      if !retryPending && !plan.tried.isEmpty && plan.through == (aware == nil ? .apple : .aware) {
        retryPending = true
        queue.asyncAfter(deadline: .now() + 1) { [weak self] in
          guard let self, !self.stopped else { return }
          self.retryPending = false
          if self.active == nil { self.failure?() }
        }
      }
      return
    }
    active = path
    let options = parameters.copy()
    options.includePeerToPeer = path == .apple
    if path == .aware, let aware {
      let request = AwareRequest()
      pending = request
      request.cancel = aware.connect(service: service, id: target.id, parameters: options,
                                     queue: queue) { [weak self, weak request] peer in
        guard let self, !self.stopped, let request, self.pending === request
        else { peer?.cancel(); return }
        self.pending = nil
        if let peer { target.attach(peer) } else { self.attemptFailed() }
      }
      queue.asyncAfter(deadline: .now() + 8) { [weak self, weak request] in
        guard let self, let request, self.pending === request else { return }
        self.pending = nil
        request.cancel?()
        self.attemptFailed()
      }
      return
    }
    guard let result = results[path]?[target.id] else { attemptFailed(); return }
    var endpoint = result.endpoint
    // Scope local test peers to loopback. If the second browser found an
    // additional interface, do not let resolution pick the failed LAN again.
    let lan = results[.lan]?[target.id]?.interfaces ?? []
    let preferred = path == .lan ? result.interfaces.first { $0.type == .loopback }
      : result.interfaces.first { !lan.isEmpty && !lan.contains($0) }
    if let preferred {
      options.requiredInterface = preferred
      endpoint = .service(name: target.id, type: service, domain: "local.", interface: preferred)
    }
    target.attach(NWConnection(to: endpoint, using: options))
  }
}
