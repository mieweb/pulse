#!/usr/bin/env bash
# Compile the iOS encoder against macOS AVFoundation and inspect actual decoded MP4 frames.
set -euo pipefail
module_dir=$(cd "$(dirname "$0")/.." && pwd)
scratch=$(mktemp -d)
trap 'rm -r "$scratch"' EXIT
cd "$scratch"

ffmpeg -v error -f lavfi -i color=c=black:s=160x96:r=30:d=2 \
  -f lavfi -i sine=frequency=440:duration=2 -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest base.mp4
ffmpeg -v error -f lavfi -i color=c=black:s=160x96:r=1:d=2 \
  -f lavfi -i sine=frequency=440:duration=2 -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest held.mp4
ffmpeg -v error -display_rotation 90 -i base.mp4 -c copy rotated.mp4
ffmpeg -v error -f lavfi -i color=c=red:s=16x24 -frames:v 1 -update 1 -pix_fmt rgba red.png
ffmpeg -v error -f lavfi -i color=c=lime:s=12x12 -frames:v 1 -update 1 -pix_fmt rgba green.png
xcrun swiftc -O -suppress-warnings -parse-as-library "$module_dir/ios/OverlayMovie.swift" "$module_dir/tests/Encode.swift" -o encode
./encode

python3 - <<'PY'
import array
import subprocess

for name, width, height in [('upright', 160, 96), ('portrait', 96, 160), ('still', 160, 96)]:
    movie = name + '.mp4'
    def decode(*args):
        return subprocess.check_output(['ffmpeg', '-v', 'error', '-i', movie, *args, '-'])

    raw = decode('-map', '0:v:0', '-f', 'rawvideo', '-pix_fmt', 'rgb24')
    count = len(raw) // (width * height * 3)
    assert count == 60, (name, count)

    def pixel(frame, x, y):
        start = ((frame * height + y) * width + x) * 3
        return tuple(raw[start:start + 3])

    for frame in range(count):
        red = pixel(frame, 20, 23)
        green = pixel(frame, 66, 65)
        if 15 <= frame < 30:
            assert red[0] > 180 and red[1] < 60, (name, frame, red)
        else:
            assert max(red) < 55, (name, frame, red)
        if 30 <= frame < 45:
            assert green[1] > 185 and green[0] < 65, (name, frame, green)
        else:
            assert max(green) < 55, (name, frame, green)
        assert max(pixel(frame, 3, 3)) < 55, (name, frame)

    sound = array.array('h', decode('-map', '0:a:0', '-ac', '1', '-ar', '8000', '-f', 's16le'))
    assert 15800 < len(sound) < 16500, (name, len(sound))
    zero_crossings = sum(a < 0 <= b for a, b in zip(sound[200:-201], sound[201:-200]))
    assert 820 < zero_crossings < 900, (name, zero_crossings)
    print(f'{name} verified both PNG positions and timing over {count} decoded MP4 frames with 440 Hz audio.')

movie = 'locked.mp4'
locked = decode('-map', '0:v:0', '-f', 'rawvideo', '-pix_fmt', 'rgb24')
assert len(locked) == 160 * 96 * 3 * 60
for i in range(15, 45):
    k = ((i * 96 + 32) * 160 + 32) * 3
    red, green, blue = locked[k:k+3]
    assert (red > 180 and green < 60) if i < 30 else (green > 180 and red < 60), (i, red, green)
print('Stabilization held both landmarks at (32, 32) across the transform change.')
PY
