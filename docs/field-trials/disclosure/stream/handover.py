"""Run beside rtc.py in its isolated veth namespace. Synthetic status widgets and TTS only."""
import asyncio
from collections import Counter
from dataclasses import dataclass
from fractions import Fraction
import json
import time

import aiortc
import av
import numpy as np
from scipy.signal import correlate

import rtc
from PIL import Image, ImageDraw
from receive import font

# The first two slots can contain replays. The third slot has the new action.
labels = ["接收成功", "取消", "完成", "过期信息"]
voices = [np.frombuffer(rtc.voice(text), dtype="<i2") for text in labels]
assert all(len(v) < 16000 for v in voices)
masks = []
for text in labels:
    target = Image.new("L", (218, 40), 255)
    ImageDraw.Draw(target).text((42, 4), text, font=font, fill=0)
    masks.append(np.asarray(target) < 120)


@dataclass(frozen=True)
class Clip:
    connection: aiortc.RTCPeerConnection
    content: int
    expires: float


class Output(aiortc.MediaStreamTrack):
    def __init__(self, kind, sender, queue, bound):
        super().__init__()
        self.kind, self.sender, self.queue, self.bound = kind, sender, queue, bound
        self.rate = 8 if kind == "video" else 50
        self.i = 0
        self.rejections = Counter()

    async def recv(self):
        if not self.i:
            self.start = time.monotonic()
        await asyncio.sleep(max(0, self.start + self.i/self.rate - time.monotonic()))
        slot, offset = divmod(self.i, self.rate)
        entry = self.queue[slot] if slot < len(self.queue) else None
        if self.bound and entry:
            # Check after waiting. A clip accepted into a queue can expire in it.
            if entry.connection is not self.sender:
                self.rejections["oldConnection"] += 1
                entry = None
            elif time.monotonic() >= entry.expires:
                self.rejections["expired"] += 1
                entry = None
        if self.kind == "video":
            # The timing marker is part of the image. No side-channel to readers.
            index = entry.content + 1 if entry else 0
            im = rtc.frames[index][1].copy()
            im.paste(255, (218, 194, 436, 234))
            if entry:
                ImageDraw.Draw(im).text((260, 198), labels[entry.content], font=font, fill=0)
            frame = av.VideoFrame.from_image(im.convert("RGB"))
            frame.pts, frame.time_base = self.i*11250, Fraction(1, 90000)
        else:
            pcm = np.zeros(320, dtype=np.int16)
            if entry:
                part = voices[entry.content][offset*320:(offset+1)*320]
                pcm[:len(part)] = part
            frame = av.AudioFrame.from_ndarray(pcm[None], format="s16", layout="mono")
            frame.sample_rate = 16000
            frame.pts, frame.time_base = self.i*320, Fraction(1, 16000)
        self.i += 1
        return frame


def matching_blocks(samples, signal):
    """Locate a known synthetic phrase in the actual decoded output and count correlated blocks."""
    x, y = samples.astype(float), signal.astype(float)
    score = correlate(x, y, method="fft", mode="valid")
    start = int(score.argmax())
    heard = x[start:start+len(y)]
    count = 0
    for j in range(0, len(y)-319, 320):
        a, b = heard[j:j+320], y[j:j+320]
        if np.linalg.norm(b) > 1800 and a @ b > .60 * np.linalg.norm(a) * np.linalg.norm(b):
            count += 1
    score = (heard @ y) / max(1, np.linalg.norm(heard) * np.linalg.norm(y))
    return round(float(score), 3), count


async def session(n, previous, bound):
    cfg = aiortc.RTCConfiguration(iceServers=[])
    sender, receiver = aiortc.RTCPeerConnection(cfg), aiortc.RTCPeerConnection(cfg)
    fresh = Clip(sender, n, time.monotonic()+30)
    # The last link also queues a status from this connection while valid.
    # It will expire before its planned playout at second 1.
    expiring = Clip(sender, 3, time.monotonic()+.5) if n == 2 else None
    queue = [previous, expiring, fresh]
    tracks = [Output(k, sender, queue, bound) for k in ("video", "audio")]
    for track in tracks:
        sender.addTrack(track)
    video, sound, readers = [], [], []
    drained = asyncio.Event()

    async def read(track):
        try:
            while True:
                f = await track.recv()
                if track.kind == "video":
                    im = np.asarray(f.to_image().convert("L"))
                    code = sum(1 << i for i in range(7) if im[4:12, i*16+4:i*16+12].mean() < 128) - 1
                    assert code in range(5)
                    ink = im[194:234, 218:436] < 120
                    if code:
                        truth = masks[code-1]
                        assert (ink & truth).sum() > .8*(ink | truth).sum()
                    else:
                        assert ink.sum() < 5
                    video.append(code)
                else:
                    assert f.sample_rate == 48000 and f.format.name == "s16"
                    sound.append(f.to_ndarray().reshape(-1, 2)[:, 0].copy())
                if len(video) >= 26 and len(sound) >= 160:
                    drained.set()
        except (aiortc.MediaStreamError, asyncio.CancelledError):
            pass

    @receiver.on("track")
    def accept(track):
        readers.append(asyncio.create_task(read(track)))

    cut = None
    try:
        await sender.setLocalDescription(await sender.createOffer())
        await receiver.setRemoteDescription(sender.localDescription)
        await receiver.setLocalDescription(await receiver.createAnswer())
        await sender.setRemoteDescription(receiver.localDescription)
        await asyncio.wait_for(drained.wait(), 12)
        assert sender.connectionState == receiver.connectionState == "connected"
        if n == 1:
            # Drop the receiving ICE transport while the sending clock is still running.
            transports = {rx.transport.transport for rx in receiver.getReceivers()}
            for ice in transports:
                await ice.stop()
            assert transports and all(ice.state == "closed" for ice in transports)
            await asyncio.sleep(.12)
            before = [t.i for t in tracks]
            seen = [len(video), len(sound)]
            await asyncio.sleep(.4)
            cut = dict(senderAttempts=[t.i-b for t, b in zip(tracks, before)],
                       newDecoded=[len(video)-seen[0], len(sound)-seen[1]])
            assert min(cut["senderAttempts"]) > 0 and cut["newDecoded"] == [0, 0]

    finally:
        await sender.close()
        await receiver.close()
        for reader in readers:
            reader.cancel()
        await asyncio.gather(*readers, return_exceptions=True)
    assert sender.connectionState == receiver.connectionState == "closed"
    for reader in readers:
        if not reader.cancelled():
            reader.result()
    frames = [video.count(i+1) for i in range(4)]
    samples = np.concatenate(sound)[::3]
    scores, blocks = zip(*(matching_blocks(samples, ref) for ref in voices))
    pre_action = int(np.abs(samples[:31200].astype(float)).max())  # 1.95 s, before the new action

    expected = {n} if bound else {c.content for c in queue if c}
    assert {i for i, count in enumerate(frames) if count} == expected, frames
    assert {i for i, value in enumerate(scores) if value > .6} == expected, scores
    assert pre_action <= 2 if bound or n == 0 else pre_action > 1000

    assert all(frames[i] >= 6 and blocks[i] >= 8 for i in expected)
    return fresh, dict(peer="ABB"[n], connection=n+1, decodedFrames=len(video),
                       decodedAudioBlocks=len(sound), framesByPhrase=frames,
                       peakBeforeAction=pre_action, phraseCorrelation=scores, raw20msMatches=blocks,
                       rejected={t.kind: dict(t.rejections) for t in tracks}, receiverIceStop=cut)


async def main():
    result = dict(aiortc=aiortc.__version__, av=av.__version__, labels=labels)
    for bound, name in [(False, "replay"), (True, "bound")]:
        result[name] = []
        previous = None
        for n in range(3):
            previous, row = await session(n, previous, bound)
            result[name].append(row)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    asyncio.run(main())
