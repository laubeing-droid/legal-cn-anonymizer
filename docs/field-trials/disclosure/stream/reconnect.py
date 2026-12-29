"""Local WebSocket loss, reconnect and recipient switch. Use isolated loopback only."""
import asyncio
import base64
import hashlib
import json
import os
import socket
import time
from pathlib import Path

from aiohttp import web, WSMsgType
from playwright.async_api import async_playwright

import receive as fixture

here = Path(__file__).resolve().parent
modes = ["desk", "crop", "controls"]
peers = ["A", "A", "B"]


async def trial(guarded):
    assert {name for _, name in socket.if_nameindex()} == {"lo"}, "requires loopback-only namespace"
    viewers, wire, sessions = {}, {}, []

    async def relay(req):
        side, peer = req.match_info["side"], req.match_info["peer"]
        ws = web.WebSocketResponse(compress=False)
        await ws.prepare(req)
        if side == "receive":
            viewers[peer] = ws
            async for _ in ws:
                raise RuntimeError("read-only")
            return ws
        current = len(sessions)
        assert side == "send" and peer == peers[current]
        sessions.append(peer)
        async for event in ws:
            if event.type == WSMsgType.BINARY:
                # Passive relay. Prefix the actual receiving session for the
                # independent reader. Never reject mismatched epochs here.
                packet = bytes([current]) + event.data
                wire.setdefault((peer, *packet[:4]), bytearray()).extend(packet[4:])
                await viewers[peer].send_bytes(packet)
            elif event.data == "break":
                req.transport.abort()
                break
            else:
                await ws.close()
                break
        return ws

    async def index(req):
        return web.Response(content_type="text/html", text="<!doctype html><body>RTC trial</body>")

    app = web.Application()
    app.router.add_get("/", index)
    app.router.add_get("/{side}/{peer}", relay)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    url = f"http://127.0.0.1:{sock.getsockname()[1]}/"
    await web.SockSite(runner, sock).start()
    recording = (here / "record.js").read_text()
    events, inputs = [], []
    try:
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(executable_path=os.getenv("LCA_CHROMIUM", "/usr/bin/chromium"),
                                               args=["--autoplay-policy=no-user-gesture-required"])
            source, *dest = [await browser.new_page() for _ in range(3)]
            for page in (source, *dest):
                await page.goto(url)
                await page.evaluate((here / "relay.js").read_text())
            for peer, page in zip("AB", dest):
                await page.evaluate("peer => listen(peer)", peer)

            for session, peer in enumerate(peers):
                clips = [fixture.voice(text) for text in (["乙案证人", "零七一八三九五六"] if peer == "B"
                                                          else ["甲案皇甫虚甲", "一三八一二三四五六七八"])]
                scenes = [fixture.scene(i, peer == "B") for i in range(28)]
                await source.evaluate("opts => startRoute(opts)", dict(peer=peer, session=session, guarded=guarded))
                rec = await source.evaluate(recording, {
                    "frames": [[fixture.png(a), fixture.png(b)] for a, b in scenes],
                    "speech": [base64.b64encode(clip).decode() for clip in clips],
                    "start": session, "interval": fixture.interval,
                })
                sent = await source.evaluate("() => endRoute()")
                # Synthetic fault: retry of an entire segment after missing ACK.
                events.append(dict(peer=peer, session=session, **sent))
                inputs.append((scenes, clips, rec))

            decoded = await asyncio.gather(*(page.evaluate("() => decode()") for page in dest))
            version = browser.version
            await browser.close()
    finally:
        await runner.cleanup()
    assert sessions == peers
    assert [e["close"] for e in events] == [1006, 1000, 1000]
    seen, reports, replays = set(), [], []
    for peer, streams in zip("AB", decoded):
        for stream in streams:
            current, origin, kind, replay = map(int, stream["key"].split("-"))
            assert peer == peers[current]
            data = bytes(wire.pop((peer, current, origin, kind, replay)))
            assert stream["sha256"] == hashlib.sha256(data).hexdigest()
            assert stream["totalVideoFrames"] > stream["droppedVideoFrames"]
            mode = modes[kind]
            seen.add((current, origin, mode))
            assert (stream["audioMs"] > 0) == (mode != "controls")
            info = dict(peer=peer, session=current, origin=origin, mode=mode, audioMs=stream["audioMs"],
                        chromiumFrames=stream["totalVideoFrames"], dropped=stream["droppedVideoFrames"],
                        sha256=stream["sha256"], bytes=len(data))
            if replay:
                assert origin == current-1 and mode != "controls"
                replays.append(info)
                continue
            assert origin == current
            scenes, clips, rec = inputs[origin]
            sender = rec["streams"][kind]
            # Frame/packet and Opus comparisons from the independent receiver.
            # This transport's send() is asynchronous. Do not reuse its timestamps as receive times.
            audit = fixture.summary(data, sender, scenes, clips, rec["drawTimes"], rec["revoked"])
            fields = ["received", "privateFrames", "noticeFrames", "draggedNameFrames", "readableQR",
                      "codecs", "microphoneSystem", "controlInkMatched", "finalActionSeen", "withheldBytes"]
            reports.append({**info, **{k: audit[k] for k in fields}})
    assert not wire
    if guarded:
        assert seen == {(n, n, "controls") for n in range(3)}
    else:
        assert seen == {(n, n, m) for n in range(3) for m in ["desk", "crop"]} | {
            (n, n-1, m) for n in [1, 2] for m in ["desk", "crop"]}
    for replay in replays:
        assert any(r["session"] == replay["origin"] and r["sha256"] == replay["sha256"] for r in reports)
    return dict(chromium=version, events=events, fresh=reports, stale=replays)


if __name__ == "__main__":
    start = time.monotonic()
    # Independent Chromium contexts and sockets. No negative-control
    # payload enters the protected receivers, even as a separate substream.
    result = dict(guarded=asyncio.run(trial(True)), baseline=asyncio.run(trial(False)))
    result["elapsedSeconds"] = round(time.monotonic() - start, 2)
    print(json.dumps(result, indent=2))
    for event in result["guarded"]["events"]:
        assert event["blockedWrongSource"] > 0
        if event["session"]:
            assert event["blockedOld"] > 0 and not event["forwardedOld"]
    assert all(e["forwardedOld"] > 0 for e in result["baseline"]["events"][1:])
    for row in result["guarded"]["fresh"] + result["baseline"]["fresh"]:
        if row["mode"] == "controls":
            assert row["codecs"] == ["vp8"] and not row["privateFrames"] and not row["readableQR"]
            assert row["finalActionSeen"] and row["controlInkMatched"] == row["received"]
        else:
            assert row["privateFrames"] and row["microphoneSystem"][1]["peak"] > 0.6
            if row["mode"] == "desk":
                assert row["microphoneSystem"][0]["peak"] > 0.6
