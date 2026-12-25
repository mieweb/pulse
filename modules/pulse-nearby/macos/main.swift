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
}

private let root = CommandLine.arguments.dropFirst().first.map { URL(fileURLWithPath: $0, isDirectory: true) }
private let transport = NearbyTransport(mediaRoot: root) { event in
  guard var line = try? JSONSerialization.data(withJSONObject: event) else { return }
  line.append(0x0a)
  try? FileHandle.standardOutput.write(contentsOf: line)
}

while let line = readLine() {
  guard let command = try? JSONDecoder().decode(Command.self, from: Data(line.utf8)) else { continue }
  switch command.op {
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
