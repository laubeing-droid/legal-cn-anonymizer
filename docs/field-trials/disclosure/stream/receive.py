"""Synthetic capture only. Run from an LCA checkout after installing engine dependencies."""
import base64
import hashlib
import io
import json
import os
import resource
import subprocess
import threading
import time
from pathlib import Path

import numpy as np
import psutil
from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import sync_playwright
from scipy.signal import correlate

here = Path(__file__).resolve().parent
repo = here.parents[3]
font = ImageFont.truetype(repo / "models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf", 18)
width, height, interval = 480, 270, 125


def command(args, data=None):
    return subprocess.run(args, cwd=repo / "packages/engine", input=data, check=True,
                          capture_output=True).stdout


def node(js, data=None):
    return command(["node", "--input-type=module", "-e", js], data)


def decode(data, *args):
    return command(["ffmpeg", "-v", "error", "-threads", "1", "-i", "pipe:0",
                    *args, "pipe:1"], data)


def png(im):
    f = io.BytesIO()
    im.save(f, format="PNG")
    return base64.b64encode(f.getvalue()).decode("ascii")


def voice(text):
    args = [os.getenv("ESPEAK_BIN", "espeak-ng")]
    if os.getenv("ESPEAK_ROOT"):
        args.append("--path=" + os.environ["ESPEAK_ROOT"])
    wav = command(args + ["-v", "cmn", "-s", "230", "--stdout", text])
    return decode(wav, "-ar", "16000", "-ac", "1", "-f", "s16le")


def audio_match(data, reference):
    """Match each reference against each received channel, even if they were swapped."""
    pcm = decode(data, "-vn", "-ac", "2", "-ar", "16000", "-f", "s16le")
    samples = np.frombuffer(pcm, dtype="<i2").reshape(-1, 2).astype(float)
    out = []
    for clip in reference:
        ref = np.frombuffer(clip, dtype="<i2").astype(float)
        # Opus may end before the synthesized trailing silence. Search all
        # non-negative offsets, counting missing tail samples as zeros.
        assert len(samples) > 0
        matches = []
        for channel in samples.T:
            peaks = correlate(channel, ref, mode="full", method="fft")[len(ref)-1:]
            pos = int(peaks.argmax())
            denom = np.linalg.norm(ref) * np.linalg.norm(channel[pos:pos + len(ref)])
            aligned = np.zeros_like(ref)
            n = min(len(channel) - pos, len(ref))
            aligned[:n] = channel[pos:pos+n]
            # Examine nonoverlapping 20 ms snippets at this same offset.
            matched = 0
            for a in range(0, len(ref) - 319, 320):
                x, y = ref[a:a+320], aligned[a:a+320]
                if np.linalg.norm(x) > 100 * np.sqrt(320):
                    matched += int(x @ y > 0.6 * np.linalg.norm(x) * np.linalg.norm(y))
            matches.append((round(float(peaks[pos] / max(denom, 1)), 3), round(pos / 16), matched))
        score, offset, matched = max(matches)
        out.append(dict(peak=score, offsetMs=offset if score > 0.6 else None, matchedBlocks20ms=matched))
    return out


qr = Image.open(io.BytesIO(node("""
import {writeBarcode} from './tools/local-barcode-writer.ts';
const qr = await writeBarcode("AV-ONLY", {format:"QRCode",scale:3});
process.stdout.write(Buffer.from(await qr.image.arrayBuffer()));
"""))).convert("L")
assert qr.width <= 106


def scene(index, second):
    # Only static control states and a timing marker may enter the clean source.
    approved = Image.new("L", (width, height), 255)
    d = ImageDraw.Draw(approved)
    for j in range(7):
        if (index + 1) & (1 << j):
            d.rectangle((16*j, 0, 16*j + 15, 15), fill=0)
    d.rectangle((206, 180, 462, 246), outline=45, width=3)
    status = ("已取消" if second else "已接收一份") if index >= 18 else "拖到这里"
    d.text((260, 198), status, font=font, fill=0)
    desktop = approved.copy()
    d = ImageDraw.Draw(desktop)
    d.text((12, 40), "甲案 / 材料.pdf", font=font, fill=0)
    d.text((12, 120), "乙案 / 材料.pdf", font=font, fill=0)
    if 1 <= index <= 12:
        d.text((30 + 24 * index, 65 + index * 5), ("乙案" if second else "甲案") + " / 材料.pdf",
               font=font, fill=60)
    if index == 10:
        d.text((222, 23), "另案来电 · 证人", font=font, fill=0)
    if 13 <= index <= 16:
        desktop.paste(qr, (332, 42))
    return desktop, approved


def count_qr(received):
    images = [png(Image.fromarray(im)) for im in received]
    return int(node("""
import {readFileSync} from 'node:fs';
import {detectBarcodes} from './src/barcode/detect.ts';
let n = 0;
for (const im of JSON.parse(readFileSync(0, 'utf8'))) {
  const result = await detectBarcodes(Buffer.from(im, 'base64'), {formats: ['QRCode']});
  n += Number(result.symbols.some(s => s.text === 'AV-ONLY'));
}
console.log(n);
""", json.dumps(images).encode()))


def summary(data, record, original, clips, times, stop):
    probe = json.loads(command(["ffprobe", "-v", "error", "-show_entries",
                                "stream=codec_name:packet=codec_type,pos,size,pts_time",
                                "-of", "json", "pipe:0"], data))
    codecs = sorted(item["codec_name"] for item in probe["streams"])
    packets = [p for p in probe["packets"] if p["codec_type"] == "video"]
    pixels = decode(data, "-an", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo")
    frames = np.frombuffer(pixels, dtype=np.uint8).reshape(-1, height, width)
    assert len(frames) == len(packets) > 1
    arrived = record["chunks"]
    ends = np.cumsum([size for _, size, _ in arrived])
    assert ends[-1] == len(data)
    pts = [float(p["pts_time"]) * 1000 for p in packets]
    leaked, after_stop, notice, ghost, nctrl = [], [], [], [], 0
    delays, ids = [], []
    for j, (im, packet) in enumerate(zip(frames, packets)):
        idx = sum((1 << k) for k in range(7)
                  if im[4:12, k*16+4:k*16+12].mean() < 128) - 1
        assert 0 <= idx < len(original)
        ids.append(idx)
        chunk = arrived[np.searchsorted(ends, int(packet["pos"]) + int(packet["size"]))]
        delays.append(chunk[0] - times[idx])
        desk, control = (np.asarray(x) for x in original[idx])
        assert chunk[0] >= times[idx]
        # Known private text and QR ink, away from the timecode and the action button.
        hit = (desk < 100) & (control == 255) & (im < 145)
        if hit.sum() >= 10:
            leaked.append(j)
            if chunk[2]:
                after_stop.append(j)
        if idx == 10 and hit[16:60, 201:].sum() >= 10:
            notice.append(j)
        if 1 <= idx <= 12 and hit[65:170, 201:].sum() >= 10:
            ghost.append(j)
        button = control[194:234, 218:436]
        actual = im[194:234, 218:436]
        nctrl += int((actual[button < 80] < 128).mean() >= 0.95
                     and (actual[button == 255] > 180).mean() >= 0.99)
    # No reliable final display duration is available for a live WebM stream.
    # Count only measurable spans up to the next frame.
    exposed = sum(pts[i+1] - pts[i] for i in leaked if i + 1 < len(pts))
    result = dict(mode=record["mode"], codecs=codecs, bytes=len(data),
                  source=len(original), received=len(frames), unique=len(set(ids)),
                  missing=sorted(set(range(len(original))) - set(ids)),
                  controlInkMatched=nctrl, finalActionSeen=any(i >= 18 for i in ids),
                  privateFrames=len(leaked), firstPrivatePtsMs=round(pts[leaked[0]]) if leaked else None,
                  privateSpanBeforeFinalFrameMs=round(exposed), noticeFrames=len(notice),
                  draggedNameFrames=len(ghost), readableQR=count_qr(frames),
                  stalePrivateFrames=len(after_stop), tailBytes=record["lateBytes"],
                  withheldBytes=record["lateBytes"] if record["mode"] == "controls" else 0,
                  lastCallbackAfterStopMs=record["lastCallbackMs"],
                  ackP50P95Ms=np.rint(np.percentile(delays, [50, 95])).astype(int).tolist(),
                  elapsedMs=round(stop - times[0]),
                  microphoneSystem=audio_match(data, clips) if "opus" in codecs else [],
                  sha256=hashlib.sha256(data).hexdigest())
    return result


def run(page, second, inbox):
    clips = [voice(x) for x in (["乙案证人", "零七一八三九五六"] if second else
                                ["甲案皇甫虚甲", "一三八一二三四五六七八"])]
    images = [scene(i, second) for i in range(28)]
    result = page.evaluate((here / "record.js").read_text(), {
        "frames": [[png(a), png(b)] for a, b in images],
        "speech": [base64.b64encode(clip).decode() for clip in clips],
        "start": int(second), "interval": interval,
    })
    return [summary(bytes(inbox.pop((s["mode"], int(second)))), s, images, clips,
                    result["drawTimes"], result["revoked"]) for s in result["streams"]]


def measure(quit_event, measurements):
    root = psutil.Process()
    while not quit_event.wait(0.25):
        total = 0
        for proc in [root, *root.children(recursive=True)]:
            try:
                total += proc.memory_full_info().pss
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                pass
        measurements.append(total)


if __name__ == "__main__":
    start = time.monotonic()
    done = threading.Event()
    pss = []
    threading.Thread(target=measure, args=(done, pss), daemon=True).start()
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.getenv("LCA_CHROMIUM", "/usr/bin/chromium"),
                                    args=["--autoplay-policy=no-user-gesture-required"])
        page = browser.new_page()
        page.context.set_offline(True)
        requests, inbox = [], {}

        def receive(mode, generation, payload):
            assert mode in {"desk", "crop", "controls"} and generation in {0, 1}
            inbox.setdefault((mode, generation), bytearray()).extend(base64.b64decode(payload, validate=True))

        page.expose_function("receive", receive)
        page.on("request", lambda req: requests.append(1))
        result = dict(chromium=browser.version, intervalMs=interval,
                      dropped=run(page, False, inbox), cancelled=run(page, True, inbox), requests=len(requests))
        browser.close()
    done.set()
    result["elapsedSeconds"] = round(time.monotonic() - start, 2)
    result["sampledPeakPssMiB"] = round(max(pss) / 1048576)
    result["userAndSystemCpuSeconds"] = round(sum(sum(resource.getrusage(who)[:2])
                                                for who in (resource.RUSAGE_SELF, resource.RUSAGE_CHILDREN)), 2)
    print(json.dumps(result, indent=2))
    assert not requests and not inbox
    for trial in (result["dropped"], result["cancelled"]):
        desk, crop, controls = trial
        assert desk["privateFrames"] and crop["privateFrames"] and desk["readableQR"]
        assert controls["codecs"] == ["vp8"] and not controls["privateFrames"]
        assert not controls["readableQR"] and controls["finalActionSeen"]
        assert controls["controlInkMatched"] == controls["received"]
        assert all(v["peak"] > 0.6 for v in desk["microphoneSystem"])
        assert crop["microphoneSystem"][1]["peak"] > 0.6
