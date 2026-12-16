#!/usr/bin/env bash
# Run the production UIKit scanner's first layout without opening a camera or installing an app.
set -euo pipefail
module=$(cd "$(dirname "$0")/.." && pwd)
scratch=$(mktemp -d)
sim=
cleanup() {
  if [[ -n "$sim" ]]; then
    xcrun simctl shutdown "$sim" >/dev/null 2>&1 || true
    xcrun simctl delete "$sim"
  fi
  rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

cat > "$scratch/check.swift" <<'SWIFT'
import AVFoundation
import UIKit

@main @MainActor struct Check {
  static func fail(_ message: String) -> Never {
    print("Scanner layout failed: \(message)")
    exit(1)
  }

  static func hierarchy(_ root: UIView) -> [UIView] {
    [root] + root.subviews.flatMap(hierarchy)
  }

  static func main() {
    // Bypass scan() and its permission request. The controller has no scan continuation.
    let scanner = DesktopInviteScanner()
    let root = scanner.view!
    for size in [CGSize(width: 375, height: 667), CGSize(width: 430, height: 932)] {
      root.frame = CGRect(origin: .zero, size: size)
      root.layoutIfNeeded() // A second layout pass can hide the original zero-size preview bug.
      let views = hierarchy(root)
      guard let viewport = views.first(where: { $0.layer is AVCaptureVideoPreviewLayer }) else {
        fail("The camera preview must be the view's backing layer.")
      }
      let preview = viewport.convert(viewport.bounds, to: root).intersection(root.bounds)
      guard !viewport.isHidden, viewport.alpha > 0, preview.width >= size.width / 2,
            preview.height >= size.height / 3 else { fail("Preview \(preview) at \(size)") }
      guard let cancel = views.compactMap({ $0 as? UIButton }).first(where: {
        $0.configuration?.title == "Cancel" || $0.currentTitle == "Cancel"
      }) else { fail("Missing Cancel button") }
      let frame = cancel.convert(cancel.bounds, to: root)
      let center = CGPoint(x: frame.midX, y: frame.midY)
      guard cancel.isEnabled, root.bounds.contains(frame), frame.height >= 44,
            frame.midY > root.bounds.midY, root.hitTest(center, with: nil) === cancel else {
        fail("Cancel is unreachable at \(size)")
      }
      print("Scanner \(size): preview \(preview.size), Cancel reachable")
    }
  }
}
SWIFT

xcrun --sdk iphonesimulator swiftc -target "$(uname -m)-apple-ios16.4-simulator" \
  -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" \
  "$module/ios/DesktopInviteScanner.swift" "$scratch/check.swift" -o "$scratch/check"
sim=$(xcrun simctl create "Pulse scanner layout" com.apple.CoreSimulator.SimDeviceType.iPhone-14)
xcrun simctl bootstatus "$sim" -b >/dev/null
xcrun simctl spawn "$sim" "$scratch/check"
