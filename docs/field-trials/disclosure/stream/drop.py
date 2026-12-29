"""Observe a real local import. Relay only its outcome between two test peers."""
import asyncio
import json
import os
from pathlib import Path
import socket
import sys
from tempfile import TemporaryDirectory
import time

import aiortc
from playwright.async_api import async_playwright

# This trial has no access to the host's network. Never use existing cases.
assert {name for _, name in socket.if_nameindex()} == {"lo", "demo", "stub"}


async def drop(page, path, cancel=False, after_hover=None):
    client = await page.context.new_cdp_session(page)
    box = await page.locator("#drop").bounding_box()
    assert box
    payload = dict(x=box["x"] + 20, y=box["y"] + 20,
                   data=dict(items=[], files=[str(path)], dragOperationsMask=1))

    async def dispatch(event):
        await client.send("Input.dispatchDragEvent", dict(type=event, **payload))

    await dispatch("dragEnter")
    await dispatch("dragOver")
    if after_hover:
        await after_hover()
    if cancel:
        await dispatch("dragCancel")
        return b"C"
    async with page.expect_response(lambda r: r.url.endswith("/import")) as started:
        await dispatch("drop")
    ack = await started.value
    if not ack.ok:
        assert 400 <= ack.status < 500
        return b"R"
    row = await ack.json()
    await page.locator("#jobs .row").filter(has_text=path.name).first.wait_for(state="attached")
    assert row["id"] == await page.locator("#jobs .row").first.get_attribute("id")
    return b"I"


async def channel():
    cfg = aiortc.RTCConfiguration(iceServers=[])
    a, b = aiortc.RTCPeerConnection(cfg), aiortc.RTCPeerConnection(cfg)
    tx = a.createDataChannel("drop")
    ready, acks = asyncio.Event(), asyncio.Queue()
    received = []
    tx.on("open", ready.set)
    tx.on("message", acks.put_nowait)

    @b.on("datachannel")
    def accept(rx):
        @rx.on("message")
        def outcome(data):
            assert data in (b"C", b"R", b"I")
            received.append(data)
            rx.send(data)

    try:
        await a.setLocalDescription(await a.createOffer())
        await b.setRemoteDescription(a.localDescription)
        await b.setLocalDescription(await b.createAnswer())
        await a.setRemoteDescription(b.localDescription)
        await asyncio.wait_for(ready.wait(), 10)
        return a, b, tx, received, acks
    except BaseException:
        await a.close()
        await b.close()
        raise


async def switch_trial(page, valid, invalid, guard):
    # Use a new ordered data channel even when rejoining the same peer.
    # A disconnected gesture must not inherit the new peer's authorization.
    peers = []
    async def replace():
        if peers:
            for pc in peers[-1][:2]:
                await pc.close()
        peers.append(await channel())

    async def report(origin, code):
        current = peers[-1]
        if guard and current is not origin:
            return False
        current[2].send(code)
        assert await asyncio.wait_for(current[4].get(), 5) == code
        return True

    try:
        await replace()
        first = peers[-1]
        assert await report(first, await drop(page, valid, cancel=True))
        # Switch recipient A -> B with the file still under the pointer.
        rejected = await drop(page, invalid, after_hover=replace)
        assert rejected == b"R"
        assert await report(first, rejected) == (not guard)
        second = peers[-1]
        # The old result is retried when B reconnects in another session.
        imported = await drop(page, valid)
        assert imported == b"I"
        await replace()
        assert await report(second, imported) == (not guard)
        # The active connection must remain usable.
        await page.locator("#back:visible").wait_for()
        await page.locator("#back").click()
        assert await report(peers[-1], await drop(page, valid, cancel=True))
        actual = [b"".join(p[3]).decode() for p in peers]
        assert actual == (["C", "", "C"] if guard else ["C", "R", "IC"])
        assert all(not pc.getTransceivers() for p in peers for pc in p[:2])
        return dict(byConnection=actual, staleDelivered=sum(code in actual[i] for i,code in [(1,"R"),(2,"I")]),
                    issuedBytes=sum(map(len,actual)), mediaTransceivers=0)
    finally:
        for pair in peers:
            for pc in pair[:2]:
                await pc.close()


async def run(browser, root, switch=None):
    base = Path(root)
    valid = base / "合成承办人甲案.txt"
    invalid = base / "合成乙案.unsupported"
    sample = "合成收条，原告季千帆于2025年7月2日支付8300元。".encode()
    for file in (valid, invalid):
        file.write_bytes(sample)
    proc = await asyncio.create_subprocess_exec(
        "node", os.getenv("LCA_TEST_CLI", "packages/engine/dist/cli/lca.js"), "studio",
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        env=dict(os.environ, LCA_NO_BROWSER="1", LCA_VAULT_ROOT=str(base / "vault")))
    try:
        url = (await asyncio.wait_for(proc.stdout.readline(), 30)).decode().split()[-1]
        assert url.startswith("http://127.0.0.1:")
        page = await browser.new_page()
        page.set_default_timeout(30000)
        imports, outside = [], []
        page.on("response", lambda r: imports.append(r.status) if r.url.endswith("/import") else None)
        page.on("request", lambda r: outside.append(1) if r.url.startswith("http") and
                not r.url.startswith("http://127.0.0.1:") else None)
        await page.goto(url)
        await page.locator("#jobs > *").first.wait_for()
        if switch is not None:
            result = await switch_trial(page,valid,invalid,switch)
            assert imports == [415,201] and not outside
            assert await page.locator("#jobs .row").count() == 1
            assert all(f.read_bytes() == sample for f in (valid,invalid))
            return dict(chromium=browser.version, aiortc=aiortc.__version__, localImportStatus=imports,
                        localRows=1, originalsUnchanged=True, nonLoopbackHTTP=len(outside), **result)
        peers = await channel()
        a, b, tx, received, acks = peers
        timings = []
        try:
            for file, expected in [(valid, b"C"), (invalid, b"R"), (valid, b"I")]:
                actual = await drop(page, file, expected == b"C")
                assert actual == expected
                if actual != b"I":
                    assert await page.locator("#jobs .row").count() == 0
                start = time.monotonic()
                tx.send(actual)
                assert await asyncio.wait_for(acks.get(), 5) == expected
                timings.append(round(1000 * (time.monotonic() - start), 1))
            assert received == [b"C", b"R", b"I"]
            assert not a.getTransceivers() and not b.getTransceivers()
            assert len(imports) == 2 and not outside
            assert await page.locator("#jobs .row").count() == 1
            assert all(file.read_bytes() == sample for file in (valid, invalid))
            return dict(chromium=browser.version, aiortc=aiortc.__version__, localImportStatus=imports,
                        localRows=1, originalsUnchanged=True, nonLoopbackHTTP=len(outside),
                        received=[v.decode() for v in received], ackMs=timings,
                        applicationBytes=sum(map(len, received)), echoBytes=3, mediaTransceivers=0)
        finally:
            await a.close()
            await b.close()
    finally:
        if proc.returncode is None:
            proc.terminate()
            await proc.wait()


async def main():
    with TemporaryDirectory() as root:
        async with async_playwright() as p:
            browser = await p.chromium.launch(executable_path=os.getenv("LCA_CHROMIUM", "/usr/bin/chromium"))
            try:
                if "--switch" in sys.argv:
                    records = {}
                    for guard, key in [(False,"control"), (True,"bound")]:
                        with TemporaryDirectory(dir=root) as work:
                            records[key] = await run(browser, work, guard)
                    print(json.dumps(records, indent=2))
                else:
                    print(json.dumps(await run(browser, root), indent=2))
            finally:
                await browser.close()


if __name__ == "__main__":
    asyncio.run(main())
