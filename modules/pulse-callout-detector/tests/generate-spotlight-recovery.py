"""Generate public recovery fixtures and source-PTS labels with Python 3 and FFmpeg/libx264."""
from functools import lru_cache
import json
import math
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
WIDTH, HEIGHT = 320, 240
# Positions in the encoded luma plane. Clockwise display rotation makes larger Y move left.
# None is an absent target; a matching flash in those pictures is an impostor.
TARGET = [(45, 65), (204, 148), None, None, (72, 160), (74, 166), (76, 194),
          (78, 224), None, None, None, None, (110, 38), (114, 40), (118, 44),
          None, None, None, None]
IMPOSTOR = {10: (120, 52), 18: (188, 68)}


def sprite(frame, center, twin=False):
    cx, cy = center
    for dy in range(-12, 13):
        for dx in range(-12, 13):
            if abs(dx) > 9 and abs(dy) > 9:
                continue
            value = 230 if max(abs(dx), abs(dy)) in (10, 11) else 32
            if abs(dx) < 2 or abs(dy) < 2 or abs(dx - dy if twin else dx + dy) < 2:
                value = 240
            frame[(cy + dy) * WIDTH + cx + dx] = value


frames = bytearray()
labels = []
for i, target in enumerate(TARGET):
    frame = bytearray([180 if i == 0 else 160]) * (WIDTH * HEIGHT)
    sprite(frame, (260, 70), twin=True)  # Remains in place before, during and after both exits.
    # This exact double is visible before the last loss and stays while the target is gone.
    if 14 <= i <= 17:
        sprite(frame, (232, 156))
    if target:
        sprite(frame, target)
        x, y = target
    elif i in IMPOSTOR:
        sprite(frame, IMPOSTOR[i])
    # A small independent clock keeps missing pictures distinct; freeze it on the first hold.
    frame[5 * WIDTH + 16 + (2 if i == 3 else i)] = 24
    frames.extend(frame)
    labels.append([200 * i, round(1 - y / HEIGHT, 8), round(x / WIDTH, 8), target is not None])

with tempfile.TemporaryDirectory() as tmp:
    encoded = str(Path(tmp) / 'raw.mp4')
    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s',
                    f'{WIDTH}x{HEIGHT}', '-r', '5', '-i', '-', '-c:v', 'libx264', '-crf', '16',
                    '-pix_fmt', 'yuv420p', '-g', '1', encoded], input=frames, check=True)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-display_rotation', '-90', '-i', encoded,
                    '-c', 'copy', str(HERE / 'spotlight-jump.mp4')], check=True)
# In this remux picture 4 and picture 5 share PTS 1000, but contain different positions.
# Picture 5 is the final picture at that PTS. Only picture 6 (1200 ms) can confirm it.
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(HERE / 'spotlight-jump.mp4'),
                '-frames:v', '7', '-c', 'copy', '-bsf:v',
                r'setts=pts=if(eq(N\,4)\,PTS+DURATION\,PTS):dts=DTS',
                str(HERE / 'spotlight-duplicate-pts.mp4')], check=True)

# The same two landmarks share a PTS in two B pictures. Decoding either requires
# neighboring reference pictures, so the all-keyframe fixture alone cannot cover it.
with tempfile.TemporaryDirectory() as tmp:
    encoded = str(Path(tmp) / 'inter.mp4')
    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'gray',
                    '-s', f'{WIDTH}x{HEIGHT}', '-r', '5', '-i', '-', '-c:v', 'libx264',
                    '-crf', '16', '-pix_fmt', 'yuv420p', '-g', '30', '-bf', '2',
                    '-x264-params', 'b-adapt=0:scenecut=0', encoded],
                   input=frames[:7 * WIDTH * HEIGHT], check=True)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-copyts', '-display_rotation', '-90',
                    '-i', encoded, '-c', 'copy', '-bsf:v',
                    r'setts=pts=if(eq(PTS\,4*DURATION)\,5*DURATION\,PTS):dts=DTS',
                    str(HERE / 'spotlight-duplicate-pts-bframes.mp4')], check=True)


def write_labels(name, rows, duration, width=HEIGHT, height=WIDTH):
    body = ',\n    '.join(json.dumps(row) for row in rows)
    header = json.dumps(dict(width=width, height=height, durationMs=duration, referenceMs=0), indent=2)
    (HERE / f'{name}-labels.json').write_text(header[:-2] + ',\n  "frames": [\n    ' + body + '\n  ]\n}\n')


write_labels('spotlight-jump', labels, 200 * len(TARGET))
write_labels('spotlight-duplicate-pts', [labels[i] for i in (0, 1, 2, 3, 5, 6)], 1400)


@lru_cache(maxsize=None)
def tabletop(x, y, target_visible):
    """Grayscale procedural scene with two patterned signs, independent of any footage."""
    x += 0.5
    y += 0.5
    value = 43 + 12 * ((int(x // 48) + int(y // 39)) % 3)
    if -70 < y < 65 and x % 130 < 81:
        value = 80 + 20 * (int(x // 14) % 2)
    if 9 < y % 54 < 11 or x % 83 < 2:
        value = 132
    if -56 < x < 75 and 19 < y < 24:
        value = 204
    if -62 < x < -57 and -46 < y < 39:
        value = 172
    if 29 < x < 33 and -42 < y < 36:
        value = 183
    if 55 < x < 73 and -53 < y < -19:
        value = 126

    for center, visible in [(0, target_visible), (-68, True)]:
        dx = x - center
        if not visible or abs(dx) >= 22 or abs(y) >= 17:
            continue
        if abs(dx) > 18 or abs(y) > 13:
            return 19
        if abs(dx) > 15 or abs(y) > 10:
            return 210
        if y <= -6:
            return 189 if dx < 0 else 78
        if center != 0:
            return 218 if abs(dx) + abs(y) < 8 else 82
        if abs(y) < 3 or -2 < dx < 3:
            return 238
        if dx + y > 11:
            return 31
        return 94 if dx < 0 else 118
    return value


@lru_cache(maxsize=None)
def zoom_picture(scale, cx, cy, target_visible):
    # Supersample while moving the camera. Every held return picture uses the same pixels.
    return bytes(sum(tabletop(math.floor((x - cx + dx) / scale),
                              math.floor((y - cy + dy) / scale), target_visible)
                     for dx in (-0.25, 0.25) for dy in (-0.25, 0.25)) // 4
                 for y in range(HEIGHT) for x in range(WIDTH))


poses = [(1, 211, 148, True), (1, 208, 149, True)]
poses += [(1, 205, 150, False)] * 3 + [(0.62, 80, 65, True)] * 10
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s',
                f'{WIDTH}x{HEIGHT}', '-r', '10', '-i', '-', '-c:v', 'libx264', '-preset',
                'veryslow', '-g', '1', '-qp', '16', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
                '-metadata', 'creation_time=1970-01-01T00:00:00Z', str(HERE / 'spotlight-held-zoom.mp4')],
               input=b''.join(zoom_picture(*pose) for pose in poses), check=True)
zoom_labels = []
for i, (_, cx, cy, visible) in enumerate(poses):
    if visible:
        x, y = cx, cy
    row = [i * 100, x / WIDTH, y / HEIGHT, visible]
    if 5 <= i < 8:
        row.append(True)  # May still hold while the matcher searches a new scale.
    zoom_labels.append(row)
write_labels('spotlight-held-zoom', zoom_labels, 1500, WIDTH, HEIGHT)
