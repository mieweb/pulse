#!/usr/bin/env bash
# Exercise the same AVFoundation composition used on iPhone with generated pictures and sound.
set -euo pipefail
module=$(cd "$(dirname "$0")/.." && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

cat > "$scratch/verify.swift" <<'SWIFT'
import Foundation
@main struct Verify {
  static func main() async throws {
    let dir = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    try await DesktopNarrationMix.render(video: dir.appendingPathComponent("screen.mp4"),
                                         audio: dir.appendingPathComponent("voice.caf"),
                                         lead: 0.4, output: dir.appendingPathComponent("mixed.mp4"))
  }
}
SWIFT
xcrun swiftc -suppress-warnings "$module/ios/DesktopNarrationMix.swift" "$scratch/verify.swift" -o "$scratch/verify"
ffmpeg -v error -f lavfi -i 'color=red:s=180x320:r=30:d=0.5' \
  -f lavfi -i 'color=blue:s=180x320:r=30:d=0.5' -f lavfi -i 'anullsrc=r=48000:cl=mono' \
  -filter_complex '[0:v][1:v]concat=n=2:v=1:a=0[picture]' -map '[picture]' -map 2:a \
  -t 1 -c:v libx264 -pix_fmt yuv420p -c:a aac "$scratch/screen.mp4"
ffmpeg -v error -f lavfi -i 'sine=frequency=440:duration=2:sample_rate=48000' -c:a pcm_s16le "$scratch/voice.caf"
"$scratch/verify" "$scratch"
python3 - "$scratch/mixed.mp4" <<'PY'
import array, json, subprocess, sys
path = sys.argv[1]
def ffmpeg(*arguments):
    return subprocess.check_output(['ffmpeg', '-v', 'error', '-i', path, *arguments, '-'])
info = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_streams', '-of', 'json', path]))
streams = {s['codec_type']: s for s in info['streams']}
assert set(streams) == {'audio', 'video'}, streams
for stream in streams.values():
    assert abs(float(stream['duration']) - 2) < 0.08, stream
for timestamp, channel in [('0.05', 0), ('0.70', 0), ('1.10', 2), ('1.85', 2)]:
    pixel = ffmpeg('-ss', timestamp, '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24')
    assert pixel[channel] > 160 and pixel[2-channel] < 50, (timestamp, list(pixel))
for timestamp in ['0.05', '1.85']:
    pcm = ffmpeg('-ss', timestamp, '-t', '0.05', '-vn', '-f', 's16le', '-ac', '1')
    assert max(array.array('h', pcm)) > 1000, f'Missing phone narration at {timestamp}s'
print('Narrated MP4 passed start, middle, tail, and microphone checks.')
PY
