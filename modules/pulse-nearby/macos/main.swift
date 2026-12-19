import Foundation

private struct Command: Decodable {
  let op: String
  let channel: String
  var secret: String?
  var listen: Bool?
  var data: String?
}

private let transport = NearbyTransport { event in
  guard var line = try? JSONSerialization.data(withJSONObject: event) else { return }
  line.append(0x0a)
  try? FileHandle.standardOutput.write(contentsOf: line)
}

while let line = readLine() {
  guard let command = try? JSONDecoder().decode(Command.self, from: Data(line.utf8)) else { continue }
  switch command.op {
  case "start":
    guard let key = command.secret, let listen = command.listen else { continue }
    transport.start(channel: command.channel, secret: key, listen: listen)
  case "stop": transport.stop(channel: command.channel)
  case "send":
    if let data = command.data { transport.send(channel: command.channel, data: data) }
  default: break
  }
}
transport.stopAll()
