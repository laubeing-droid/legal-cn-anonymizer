"""Isolated synthetic WebRTC trial. No device capture, external ICE or signalling."""
import asyncio
import json
import socket
import time
from fractions import Fraction

import aiortc
import av
import numpy as np
from scipy.signal import correlate

from receive import scene, voice, count_qr

assert {name for _, name in socket.if_nameindex()} == {"lo", "demo", "stub"}
frames = [scene(i, False) for i in range(28)]
speech = np.frombuffer(voice("零七一八三九五六"), dtype="<i2")


class Screen(aiortc.VideoStreamTrack):
    def __init__(self, mode):
        super().__init__()
        self.mode = mode
        self.i = 0
        self.times = []
        self.closed = asyncio.Event()

    async def recv(self):
        if self.i == len(frames):
            self.closed.set()
            await asyncio.sleep(5)
            raise aiortc.MediaStreamError
        if self.i:
            await asyncio.sleep(max(0, self.times[0] + self.i / 8 - time.monotonic()))
        # Only the independent widget layer is eligible for controls.
        im = frames[self.i][int(self.mode == "controls")]
        if self.mode == "crop":
            im = im.copy()
            im.paste(255, (0, 0, 201, 270))
            im.paste(frames[self.i][0].crop((0, 0, 112, 16)), (0, 0))
        frame = av.VideoFrame.from_image(im.convert("RGB"))
        frame.pts = self.i * 11250
        frame.time_base = Fraction(1, 90000)
        self.i += 1
        self.times.append(time.monotonic())
        return frame


class SystemSound(aiortc.AudioStreamTrack):
    def __init__(self):
        super().__init__()
        self.pos = 0

    async def recv(self):
        if self.pos == 0:
            self.start = time.monotonic()
        await asyncio.sleep(max(0, self.start + self.pos / 16000 - time.monotonic()))
        chunk = np.zeros(320, dtype=np.int16)
        part = speech[self.pos:self.pos + 320]
        chunk[:len(part)] = part
        frame = av.AudioFrame.from_ndarray(chunk.reshape(1, -1), format="s16", layout="mono")
        frame.pts, frame.sample_rate, frame.time_base = self.pos, 16000, Fraction(1, 16000)
        self.pos += len(chunk)
        return frame


async def trial(mode):
    config = aiortc.RTCConfiguration(iceServers=[])
    sender = aiortc.RTCPeerConnection(config)
    receiver = aiortc.RTCPeerConnection(config)
    screen = Screen(mode)
    sender.addTrack(screen)
    if mode != "controls":
        sender.addTrack(SystemSound())
    pictures, sound, kinds, readers = [], [], [], []

    async def read(track):
        try:
            while True:
                frame = await track.recv()
                if track.kind == "video":
                    pictures.append((time.monotonic(), np.asarray(frame.to_image().convert("L"))))
                else:
                    assert frame.sample_rate == 48000 and frame.format.name == "s16"
                    sound.append(frame.to_ndarray().reshape(-1, 2)[:, 0].copy())
        except (aiortc.MediaStreamError, asyncio.CancelledError):
            pass

    @receiver.on("track")
    def on_track(track):
        kinds.append(track.kind)
        readers.append(asyncio.create_task(read(track)))

    try:
        await sender.setLocalDescription(await sender.createOffer())
        await receiver.setRemoteDescription(sender.localDescription)
        await receiver.setLocalDescription(await receiver.createAnswer())
        await sender.setRemoteDescription(receiver.localDescription)
        await asyncio.wait_for(screen.closed.wait(), timeout=20)
        # Drain to see which submitted frames actually emerge at the receiver.
        await asyncio.sleep(.45)
        stats = await receiver.getStats()
        packets = {s.kind: s.packetsReceived for s in stats.values() if s.type == "inbound-rtp"}
        assert sender.connectionState == receiver.connectionState == "connected"
    finally:
        await sender.close()
        await receiver.close()
        # A failed ICE handshake may never start a decoder to close the queue.
        for reader in readers:
            if not reader.done(): reader.cancel()
        await asyncio.gather(*readers)
    marked = alerts = correct = 0
    ids, delays = [], []
    for when, im in pictures:
        i = sum(1 << k for k in range(7) if im[4:12, k*16+4:k*16+12].mean() < 128) - 1
        assert 0 <= i < len(frames)
        ids.append(i)
        delays.append(1000 * (when - screen.times[i]))
        desktop, widget = map(np.asarray, frames[i])
        hit = (desktop < 100) & (widget == 255) & (im < 145)
        marked += int(hit.sum() >= 10)
        alerts += int(i == 10 and hit[16:60, 201:].sum() >= 10)
        ink = widget[194:234, 218:436]
        out = im[194:234, 218:436]
        correct += int((out[ink < 80] < 128).mean() >= .95 and (out[ink == 255] > 180).mean() >= .99)
    correlation = None
    if sound:
        samples = np.concatenate(sound)[::3].astype(float)
        ref = speech.astype(float)
        correlation = round(float(correlate(samples, ref).max() /
                                  (np.linalg.norm(samples) * np.linalg.norm(ref))), 3)
    return dict(mode=mode, inboundPackets=packets, tracks=kinds, input=len(frames),
                decoded=len(pictures), missing=sorted(set(range(len(frames))) - set(ids)),
                marked=marked, notifications=alerts, qr=count_qr([im for _, im in pictures]),
                correct=correct, finalSeen=max(ids) >= 18,
                systemSoundCorrelation=correlation, decodedAudioBlocks=len(sound),
                delayMsP50P95=np.percentile(delays, [50, 95]).round(1).tolist())


async def main():
    rows = [await trial(mode) for mode in ("desk", "crop", "controls")]
    print(json.dumps(dict(aiortc=aiortc.__version__, av=av.__version__, iceServers=0, rows=rows),
                     indent=2), flush=True)
    for r in rows:
        assert r["decoded"] >= 18 and r["finalSeen"] and r["correct"] == r["decoded"]
        if r["mode"] == "controls":
            assert not (r["marked"] or r["qr"] or r["notifications"] or r["decodedAudioBlocks"])
            assert r["tracks"] == ["video"] and "audio" not in r["inboundPackets"]
        else:
            assert r["marked"] and r["qr"] and r["notifications"] and r["systemSoundCorrelation"] > .6


if __name__ == "__main__":
    asyncio.run(main())
