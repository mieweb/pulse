#!/usr/bin/env bash
# Exercise the iPhone importer against synthetic MP4s. No microphone or playback.
set -euo pipefail
module=$(cd "$(dirname "$0")/.." && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cd "$scratch"

cat > verify.swift <<'SWIFT'
import AVFoundation
@main struct Verify {
  // Use the edited playback range. Raw AAC packet durations include encoder priming.
  static func playbackBounds(_ url: URL) async throws -> [Double] {
    let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
    let audio = try await asset.loadTracks(withMediaType: .audio).first!
    let media = try await audio.load(.segments).first(where: { !$0.isEmpty })!.timeMapping.target
    return [media.start.seconds, media.end.seconds, try await asset.load(.duration).seconds]
  }

  static func main() async throws {
    try await DesktopNarrationMix.render(video: URL(fileURLWithPath: "screen.mp4"),
                                         audio: URL(fileURLWithPath: "voice.caf"), lead: 0.12,
                                         output: URL(fileURLWithPath: "phone.mp4"))
    for (name, enabled, status) in [
      ("screen", true, "missing"), ("silent", true, "silent"), ("noise", true, "quiet"),
      ("healthy", true, "ok"), ("speech", false, "ok"), ("stereo", true, "ok"),
      ("speech", true, "boosted"), ("low", true, "boosted"), ("phone", true, "boosted")
    ] {
      let input = URL(fileURLWithPath: name + ".mp4")
      let result = try await DesktopClipAudio.prepare(input, improveQuietMic: enabled)
      guard result.status == status, (result.url != input) == (status == "boosted") else {
        fatalError("\(name) expected \(status), received \(result.status)")
      }
      if result.url != input {
        let before = try await playbackBounds(input)
        let after = try await playbackBounds(result.url)
        precondition(zip(before, after).allSatisfy { abs($0 - $1) < 0.002 }, "\(before) vs \(after)")
        try FileManager.default.moveItem(at: result.url, to: URL(fileURLWithPath: name + "-louder.mp4"))
      }
    }
  }
}
SWIFT
xcrun swiftc -suppress-warnings "$module/ios/DesktopNarrationMix.swift" "$module/ios/DesktopClipAudio.swift" \
  verify.swift -o verify

ffmpeg -v error -f lavfi -i 'testsrc2=s=180x320:r=30:d=2' -c:v libx264 -bf 3 -pix_fmt yuv420p screen.mp4
ffmpeg -v error -f lavfi -i 'sine=frequency=440:sample_rate=48000:d=2' -c:a pcm_s16le voice.caf
for name in silent noise healthy stereo speech low; do
  channels=1; delay=0; volume=1
  case "$name" in
    silent) volume=0 ;;
    noise) volume=0.01 ;;
    healthy) volume=5 ;;
    stereo) channels=2 ;;
    speech) delay=0.3 ;;
    low) volume=0.2 ;;
  esac
  ffmpeg -v error -i screen.mp4 -itsoffset "$delay" -f lavfi -i 'sine=frequency=440:sample_rate=48000:d=1.4' \
    -c:v copy -af "volume=$volume" -ac "$channels" -c:a aac "$name.mp4"
done
shasum -a 256 ./*.mp4 > originals
./verify
shasum -a 256 -c originals >/dev/null

python3 <<'PY'
import array, json, math, subprocess

def check(*args):
    return subprocess.check_output(args)

def probe(file):
    data = json.loads(check('ffprobe', '-v', 'error', '-of', 'json', '-show_streams', file))
    streams = {s['codec_type']: s for s in data['streams']}
    video = streams['video']
    if not file.startswith('phone'):
        assert video['has_b_frames'] and video['nb_frames'] == '60', video
    audio = streams['audio']
    assert audio['channels'] == 1 and audio['sample_rate'] == '48000', audio
    frames = json.loads(check('ffprobe', '-v', 'error', '-of', 'json', '-select_streams', 'v', '-show_packets',
                              '-show_entries', 'packet=pts_time,dts_time,duration_time,data_hash', '-show_data_hash', 'sha256', file))
    # The final phone frame can run beyond the movie's edit. Compare its visible duration.
    for packet in frames['packets']:
        remaining = float(video['duration']) - float(packet['pts_time'])
        packet['duration_time'] = round(min(remaining, float(packet['duration_time'])), 6)
    samples = array.array('h', check('ffmpeg', '-v', 'error', '-i', file, '-vn', '-f', 's16le', '-'))
    return frames, audio, 20 * math.log10(max(map(abs, samples)) / 32768)

for name in ['speech', 'low', 'phone']:
    before, source, initial = probe(name + '.mp4')
    after, output, final = probe(name + '-louder.mp4')
    assert before == after, (before['packets'][0], after['packets'][0])
    assert abs(float(source['start_time']) - float(output['start_time'])) < 0.002
    assert abs(final - min(-6, initial + 15)) < 1.5, (initial, final)
    print(f'{name}: peak {initial:.1f} to {final:.1f} dBFS, start {source["start_time"]} to {output["start_time"]} s')
print('Audio classification, gain limit, passthrough video, sync, and original file checks passed.')
PY
