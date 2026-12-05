#!/bin/bash
# Mac fixture check. Requires Xcode command-line tools and ffmpeg.
set -eu
module=$(cd "$(dirname "$0")/.." && pwd)
fixtures=$(mktemp -d)
trap 'rm -r "$fixtures"' EXIT
cd "$fixtures"

# A small outlined button at (96, 80), a blinking timer elsewhere, and three kinds of change.
clip() {
  local visible="$1" file="$2"
  ffmpeg -hide_banner -loglevel error -f lavfi -i 'color=c=gray:s=320x240:r=30:d=2' \
    -vf "drawbox=x=88:y=72:w=16:h=16:color=white:t=3:enable='$visible',drawbox=x=96:y=75:w=3:h=10:color=black:t=fill:enable='$visible',drawbox=x=220:y=140:w=15:h=15:color=blue:t=fill:enable='lt(mod(t,0.3),0.15)'" \
    -c:v libx264 -pix_fmt yuv420p "$file.mp4"
}
clip 'lt(t,1)' departure
clip '1' stable
clip 'not(eq(n,30))' blink
ffmpeg -hide_banner -loglevel error -f lavfi -i 'color=c=gray:s=320x240:r=30:d=2' \
  -f lavfi -i 'color=c=gray:s=16x16:r=30:d=2' \
  -filter_complex "[1:v]drawbox=x=0:y=0:w=16:h=16:color=white:t=3,drawbox=x=8:y=3:w=3:h=10:color=black:t=fill[button];[0:v][button]overlay=x=88:y='72-max(0,t-1)*80'" \
  -c:v libx264 -pix_fmt yuv420p scroll.mp4
ln -s "$module/../../assets/callouts/bookmarks.mp4" bookmarks.mp4
# Only three distinct frames over six seconds. Tap between the first two, then stop the beat
# before the third. Both the reference and the sustained departure must work during long holds.
ffmpeg -hide_banner -loglevel error -i bookmarks.mp4 -vf "select='eq(n,0)+eq(n,90)+eq(n,179)'" \
  -fps_mode vfr -c:v libx264 -bf 0 -pix_fmt yuv420p hold.mp4

cat > main.swift <<'SWIFT'
import Foundation

func check(_ file: String, _ x: Double, _ y: Double, _ expected: Double?, start: Double = 415, end: Double = 1800) {
  let result = CalloutDeparture.find(in: URL(fileURLWithPath: file + ".mp4"),
    startMs: start, endMs: end, x: x, y: y, current: { true })
  if let expected, let result {
    precondition(abs(result - expected) < 1, "\(file) expected \(expected), got \(result)")
  } else {
    precondition(result == nil && expected == nil, "\(file) expected \(String(describing: expected)), got \(String(describing: result))")
  }
}

check("departure", 0.30, 1.0 / 3, 1000)
check("departure", 0.30, 1.0 / 3, nil, end: 930)
check("departure", 0.75, 0.75, nil) // indistinct tap
check("stable", 0.30, 1.0 / 3, nil)
check("blink", 0.30, 1.0 / 3, nil)
check("hold", 0.186, 0.433, 3000, start: 1500, end: 5500)
check("hold", 0.186, 0.433, nil, start: 1500, end: 3050)
let scroll = CalloutDeparture.find(in: URL(fileURLWithPath: "scroll.mp4"), startMs: 415,
  endMs: 1800, x: 0.30, y: 1.0 / 3, current: { true })
// The button begins scrolling at 1 s. It is still visible elsewhere in the same frame.
precondition(scroll.map { (1000...1200).contains($0) } == true, "scroll departure: \(String(describing: scroll))")
for start in [0.0, 415.0] {
  check("bookmarks", 0.186, 0.433, 3000, start: start, end: 6000)
  check("bookmarks", 0.30, 0.435, 3000, start: start, end: 6000)
  check("bookmarks", 0.86, 0.118, nil, start: start, end: 6000)
}
print("Callout departure fixture checks passed")
SWIFT
xcrun swiftc -O -suppress-warnings "$module/ios/CalloutDeparture.swift" main.swift -o check
./check
