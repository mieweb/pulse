"""Run two real Bonjour/TLS helpers on one Mac, with ephemeral synthetic credentials."""
import json
import pathlib
import queue
import secrets
import subprocess
import tempfile
import threading
import time

module = pathlib.Path(__file__).resolve().parents[1]
events = queue.Queue()


def collect(name, stream):
    for line in stream:
        event = json.loads(line)
        events.put((name, event["channel"], event["type"], event.get("data")))


def command(name, channel, op, **fields):
    process = peers[name]
    line = json.dumps(dict(op=op, channel=channel, **fields))
    process.stdin.write(line + "\n")
    process.stdin.flush()


def wait_for(*expected, timeout=35):
    remaining = list(expected)
    deadline = time.monotonic() + timeout
    while remaining:
        try:
            event = events.get(timeout=max(0, deadline - time.monotonic()))
        except queue.Empty:
            raise AssertionError("Timeout waiting for " + str([(n, t) for n, _, t, _ in remaining]))
        if event in remaining:
            remaining.remove(event)
        elif event[2] != "error":
            raise AssertionError("Unexpected " + event[0] + " " + event[2])


def expect_open(channel):
    wait_for(("a", channel, "open", None), ("b", channel, "open", None))


with tempfile.TemporaryDirectory() as tmp:
    binary = pathlib.Path(tmp) / "nearby"
    subprocess.run(["swiftc", module / "ios/NearbyTransport.swift", module / "macos/main.swift",
                    "-o", binary], check=True)
    peers = {}
    try:
        for name in ("a", "b"):
            p = subprocess.Popen([binary], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                 text=True, encoding="utf-8")
            peers[name] = p
            threading.Thread(target=collect, args=(name, p.stdout), daemon=True).start()
        first, second = secrets.token_hex(16), secrets.token_hex(16)
        key, other = secrets.token_hex(32), secrets.token_hex(32)
        command("a", first, "start", listen=True, secret=key)
        command("b", first, "start", listen=False, secret=other)
        # A bad key must fail more than once and must never emit an open or message.
        wait_for(*[("b", first, "error", None)] * 2)
        command("b", first, "start", listen=False, secret=key)
        expect_open(first)
        command("a", second, "start", listen=False, secret=other)
        command("b", second, "start", listen=True, secret=other)
        expect_open(second)
        limit = 2 * 1024 * 1024
        for channel, text in [(first, ""), (second, "字幕\n🎥"), (first, "🎥" * (limit // 4))]:
            command("b", channel, "send", data=text)
            wait_for(("a", channel, "message", text))
        command("a", second, "send", data="x" * (limit + 1))
        wait_for(("a", second, "error", None))
        command("a", first, "stop")
        wait_for(("b", first, "close", None))
        command("a", first, "start", listen=True, secret=key)
        expect_open(first)
        command("b", first, "send", data="accepted")
        command("b", first, "stop")
        wait_for(("a", first, "message", "accepted"), ("a", first, "close", None))
        command("b", first, "send", data="stopped")
        command("a", second, "send", data="still active")
        wait_for(("b", second, "message", "still active"))
        # Joining, leaving and revoking all send a final notice immediately before stop.
        # Exercise several real sockets together to expose cancellations racing queued writes.
        channels = [secrets.token_hex(16) for _ in range(12)]
        for channel in channels:
            secret = secrets.token_hex(32)
            command("a", channel, "start", listen=True, secret=secret)
            command("b", channel, "start", listen=False, secret=secret)
        wait_for(*[(peer, ch, "open", None) for ch in channels for peer in ("a", "b")])
        for channel in channels:
            command("b", channel, "send", data="accepted")
            command("b", channel, "stop")
        wait_for(*[("a", ch, "message", "accepted") for ch in channels],
                 *[("a", ch, "close", None) for ch in channels])
        print("Wrong PSK rejected. Bidirectional channels, frame bounds, restart and final notices passed.")
    finally:
        for p in peers.values():
            p.stdin.close()
            try:
                p.wait(timeout=3)
            except subprocess.TimeoutExpired:
                p.kill()
                p.wait()
