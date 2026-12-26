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
        data = event.get("data")
        if event["type"] == "open" and ("binary" in event or "presence" in event):
            data = (event.get("binary"), event.get("presence"))
        if event["type"] in ("progress", "received", "sent"):
            data = (event["transfer"], event["offset"])
        events.put((name, event["channel"], event["type"], data))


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
        elif event[2] not in ("error", "progress"):
            raise AssertionError("Unexpected " + event[0] + " " + event[2])


def expect_open(channel):
    wait_for(("a", channel, "open", None), ("b", channel, "open", None))


def media_link(server="startMedia", client="startMedia", presence=(False, False)):
    channel, key = secrets.token_hex(16), secrets.token_hex(32)
    command("a", channel, server, listen=True, secret=key, presence=presence[0])
    command("b", channel, client, listen=False, secret=key, presence=presence[1])
    mode = ("1", "1" if all(presence) else None) if client == server == "startMedia" else None
    wait_for(*[(name, channel, "open", mode) for name in ("a", "b")])
    return channel


def close_link(channel):
    command("b", channel, "stop")
    wait_for(("a", channel, "close", None))
    command("a", channel, "stop")


def check_media(root, limit):
    for server, client in [("start", "startMedia"), ("startMedia", "start")]:
        channel = media_link(server, client)
        command("b", channel, "send", data="legacy")
        wait_for(("a", channel, "message", "legacy"))
        close_link(channel)

    # Legacy text-only and media-only clients must still exchange edits with a
    # newer listener and vice versa. Only a mutual opt-in allows presence.
    for server, client, flags in [
        ("start", "startMedia", (False, True)),
        ("startMedia", "start", (True, False)),
        ("startMedia", "startMedia", (True, False)),
        ("startMedia", "startMedia", (False, True)),
    ]:
        channel = media_link(server, client, flags)
        command("a", channel, "send", data="edit")
        wait_for(("b", channel, "message", "edit"))
        close_link(channel)

    folder = root / "drafts" / secrets.token_hex(16) / "media"
    folder.mkdir(parents=True)
    channel = media_link(presence=(True, True))
    # Keep the full legacy frame limit, including its empty-message case.
    for text in ("", "🎥" * (limit // 4)):
        command("a", channel, "send", data=text)
        wait_for(("b", channel, "message", text))

    transfers = []
    expected = []
    block = 128 * 1024
    for sender, receiver, offset in [("a", "b", 0), ("b", "a", block + 17)]:
        src = folder / (secrets.token_hex(32) + ".mp4")
        dst = folder / (src.name + ".part")
        src.write_bytes(secrets.token_bytes(40 * block + 33))
        dst.write_bytes(src.read_bytes()[:offset])
        token, total = secrets.token_hex(16), str(src.stat().st_size)
        params = dict(transfer=token, offset=str(offset), total=total)
        command(receiver, channel, "receiveMedia", uri=dst.as_uri(), **params)
        command(receiver, channel, "send", data="ready")
        wait_for((sender, channel, "message", "ready"))
        transfers.append((sender, src, dst, params))
        expected.extend([(receiver, channel, "progress", (token, str(offset + block))),
                         (receiver, channel, "received", (token, total)),
                         (sender, channel, "sent", (token, total)),
                         (receiver, channel, "message", "during")])
    for sender, src, _, params in transfers:
        command(sender, channel, "sendMedia", uri=src.as_uri(), expires="0", **params)
        command(sender, channel, "send", data="during")
    wait_for(*expected)
    for _, src, dst, _ in transfers:
        assert dst.read_bytes() == src.read_bytes()
    close_link(channel)

    # Stop a real writer partway through a file. Only the on-disk prefix
    # survives, and a newly negotiated channel can append with a fresh token.
    _, src, dst, params = transfers[0]
    with src.open("ab") as file:
        file.truncate(32 * 1024 * 1024 + 1)
    dst.write_bytes(b"")
    total = str(src.stat().st_size)
    for interrupt in (True, False):
        channel = media_link()
        token, saved = secrets.token_hex(16), dst.stat().st_size
        params = dict(transfer=token, offset=str(saved), total=total)
        command("b", channel, "receiveMedia", uri=dst.as_uri(), **params)
        command("b", channel, "send", data="ready")
        wait_for(("a", channel, "message", "ready"))
        command("a", channel, "sendMedia", uri=src.as_uri(), expires="0", **params)
        if interrupt:
            wait_for(("b", channel, "progress", (token, str(block))))
        else:
            wait_for(("b", channel, "received", (token, total)),
                     ("a", channel, "sent", (token, total)))
        close_link(channel)
        if interrupt:
            assert 0 < dst.stat().st_size < src.stat().st_size
    assert dst.read_bytes() == src.read_bytes()

    # Fail closed without touching a wrong or stale target. A replacement
    # connection must not inherit any stream state from its predecessor.
    params = dict(transfer=secrets.token_hex(16), offset="0", total=total)
    alias = folder / (secrets.token_hex(32) + ".mp4.part")
    alias.symlink_to(dst)
    for reason in ("token", "offset", "length", "expiry", "symlink", "legacy"):
        channel = media_link(client="start" if reason == "legacy" else "startMedia")
        dst.write_bytes(b"")
        other = params.copy()
        if reason == "token":
            other["transfer"] = secrets.token_hex(16)
        if reason == "offset":
            other["offset"] = "1"
        if reason == "length":
            other["total"] = "1"
        if reason != "legacy":
            target = alias if reason == "symlink" else dst
            command("b", channel, "receiveMedia", uri=target.as_uri(), **other)
            command("b", channel, "send", data="ready")
            wait_for(("a", channel, "message", "ready"))
        command("a", channel, "sendMedia", uri=src.as_uri(),
                expires="1" if reason == "expiry" else "0", **params)
        wait_for(("a", channel, "close", None), ("b", channel, "close", None))
        command("b", channel, "stop")
        command("a", channel, "stop")
        assert dst.stat().st_size == 0, reason
    print("Media and presence negotiation, legacy fallback, full duplex, resume, bounds and rejection passed.")


with tempfile.TemporaryDirectory() as tmp:
    binary = pathlib.Path(tmp) / "nearby"
    subprocess.run(["swiftc", module / "ios/NearbyMedia.swift", module / "ios/NearbyRoutes.swift",
                    module / "ios/NearbyTransport.swift", module / "macos/main.swift",
                    "-o", binary], check=True)
    peers = {}
    try:
        for name in ("a", "b"):
            p = subprocess.Popen([binary, tmp], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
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
        check_media(pathlib.Path(tmp), limit)
    finally:
        for p in peers.values():
            p.stdin.close()
            try:
                p.wait(timeout=3)
            except subprocess.TimeoutExpired:
                p.kill()
                p.wait()
