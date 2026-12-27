import Foundation

private struct Command: Decodable {
  let op: String
  let channel: String
  var secret: String?
  var listen: Bool?
  var presence: Bool?
  var data: String?
  var transfer: String?
  var uri: String?
  var offset: String?
  var total: String?
  var expires: String?
  var name: String?
  var request: String?
  var invitation: String?
}

// Offers and ongoing transfers have separate dispatch queues. Keep even a
// large project frame on its own line when an offer arrives at the same time.
private let outputLock = NSLock()
private func emit(_ event: [String: Any]) {
  guard var line = try? JSONSerialization.data(withJSONObject: event) else { return }
  line.append(0x0a)
  outputLock.lock()
  defer { outputLock.unlock() }
  try? FileHandle.standardOutput.write(contentsOf: line)
}

#if PULSE_DESKTOP
// DeviceLinks uses synchronous agreement calls on all three platforms. Only
// this one-shot process reads the private key, via its inherited stdin pipe.
if CommandLine.arguments.dropFirst().first == "--device-agreement" {
  guard let line = readLine(), let args = try? JSONDecoder().decode([String].self, from: Data(line.utf8))
    else { exit(1) }
  do {
    let data: Data
    switch args.count {
    case 1: data = try JSONEncoder().encode(DeviceAgreement.publicKey(args[0]))
    case 4: data = try JSONEncoder().encode(DeviceAgreement.pair(args[0], args[1], args[2], args[3]))
    default: exit(1)
    }
    try FileHandle.standardOutput.write(contentsOf: data)
    exit(0)
  } catch { exit(1) }
}
private let offers = NearbyOffers(emit: emit)
#endif

private let root = CommandLine.arguments.dropFirst().first.map { URL(fileURLWithPath: $0, isDirectory: true) }
private let transport = NearbyTransport(mediaRoot: root) { emit($0) }

while let line = readLine() {
  guard let command = try? JSONDecoder().decode(Command.self, from: Data(line.utf8)) else { continue }
  switch command.op {
  #if PULSE_DESKTOP
  case "offerDevice":
    if let name = command.name { offers.offerDevice(session: command.channel, name: name) }
  case "approveNearby":
    guard let request = command.request, let invitation = command.invitation else { continue }
    offers.approveNearby(session: command.channel, request: request, invitation: invitation)
  case "declineNearby":
    if let request = command.request { offers.declineNearby(session: command.channel, request: request) }
  case "stopNearby": offers.stopNearby(session: command.channel)
  #if PULSE_TEST
  case "browseDevices": offers.browseDevices(session: command.channel)
  case "requestNearby":
    guard let offer = command.request, let name = command.name else { continue }
    offers.requestNearby(session: command.channel, offer: offer, name: name)
  #endif
  #endif
  case "start", "startMedia":
    guard let key = command.secret, let listen = command.listen else { continue }
    transport.start(channel: command.channel, secret: key, listen: listen,
                    media: command.op == "startMedia", presence: command.presence == true)
  case "receiveMedia", "sendMedia":
    guard let token = command.transfer, let uri = command.uri, let offset = command.offset,
          let total = command.total else { continue }
    transport.media(channel: command.channel, transfer: token, uri: uri, offset: offset,
                    total: total, expires: command.op == "sendMedia" ? command.expires ?? "" : nil)
  case "stop": transport.stop(channel: command.channel)
  case "send":
    if let data = command.data { transport.send(channel: command.channel, data: data) }
  default: break
  }
}
transport.stopAll()
