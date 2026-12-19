import ExpoModulesCore
import Foundation

public final class PulseRevisionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PulseRevision")
    Function("commit") { (uri: String, expected: String?, next: String, files: [String]) -> Int32 in
      guard let url = URL(string: uri), url.isFileURL, (url.host ?? "").isEmpty,
            url.path.hasPrefix("/"), !url.path.utf8.contains(0) else { return -EINVAL }
      return pulseCommitRevision(url.path, expected, next, files.joined(separator: "\n"))
    }
  }
}
