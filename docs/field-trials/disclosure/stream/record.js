// No display or device permissions. Only generated canvases and synthetic speech.
async ({ frames, speech, start, interval }) => {
  const image = async (base64) => {
    const im = new Image();
    im.src = "data:image/png;base64," + base64;
    await im.decode();
    return im;
  };
  const scenes = await Promise.all(frames.map(async ([desk, widgets]) => [
    await image(desk), await image(widgets),
  ]));
  const ac = new AudioContext({ sampleRate: 48000 });
  await ac.resume();
  const voices = speech.map((clip) => {
    const bytes = Uint8Array.from(atob(clip), x => x.charCodeAt(0));
    const data = new Int16Array(bytes.buffer);
    const samples = ac.createBuffer(1, data.length, 16000);
    samples.copyToChannel(Float32Array.from(data, x => x / 32768), 0);
    const voice = ac.createBufferSource();
    voice.buffer = samples;
    return voice;
  });
  const run = async (mode) => {
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = 270;
    const ctx = canvas.getContext("2d", {alpha: false});
    const output = canvas.captureStream(0);
    const [track] = output.getVideoTracks();
    const hasAudio = mode !== "controls";
    if (hasAudio) {
      const mix = ac.createChannelMerger(2);
      if (mode === "desk") voices[0].connect(mix, 0, 0);
      voices[1].connect(mix, 0, 1);
      const audio = ac.createMediaStreamDestination();
      mix.connect(audio);
      output.addTrack(audio.stream.getAudioTracks()[0]);
    }
    const rec = new MediaRecorder(output, {
      mimeType: "video/webm;codecs=vp8" + (hasAudio ? ",opus" : ""),
      videoBitsPerSecond: 550000, audioBitsPerSecond: 96000,
    });
    const generation = active;
    const chunks = [];
    let pending = Promise.resolve(), lateBytes = 0, lastCallback;
    const done = new Promise((ok, fail) => {
      rec.onstop = ok;
      rec.onerror = () => fail(new Error("recorder"));
    });
    rec.ondataavailable = ({data}) => {
      if (!data.size) return;
      lastCallback = performance.now();
      pending = pending.then(async () => {
        const bytes = new Uint8Array(await data.arrayBuffer());
        const base64 = btoa(Array.from(bytes, b => String.fromCharCode(b)).join(""));
        const stale = generation !== active;
        if (stale) lateBytes += data.size;
        if (stale && mode === "controls") return;
        // Only the unrestricted negative controls may forward a stale chunk.
        await window.receive(mode, generation, base64);
        chunks.push([performance.now(), data.size, stale]);
      });
    };
    rec.start(250);
    return {
      draw([local, widgets]) {
        // The only source for controls is an allowlisted view. No desktop pixels.
        ctx.drawImage(mode === "controls" ? widgets : local, 0, 0);
        if (mode === "crop") {
          ctx.fillStyle = "white";
          ctx.fillRect(0, 16, 200, 254);
        }
        track.requestFrame();
      },
      async finish() {
        rec.stop();
        await done;
        output.getTracks().forEach(t => t.stop());
        await pending;
        return { mode, chunks, lateBytes, lastCallbackMs: Math.round(lastCallback - revoked) };
      },
    };
  };
  let active = start;
  const encoders = await Promise.all(["desk", "crop", "controls"].map(run));
  const drawTimes = [];
  const first = ac.currentTime + 0.25;
  voices.forEach((v, i) => v.start(first + i * 0.14));
  for (const scene of scenes) {
    drawTimes.push(performance.now());
    for (const encoder of encoders) encoder.draw(scene);
    await new Promise(ok => setTimeout(ok, interval));
  }
  // Model Esc / revocation before stopping the old recorder. ondataavailable
  // may still fire after the new case was selected.
  const revoked = performance.now();
  active++;
  const streams = await Promise.all(encoders.map(encoder => encoder.finish()));
  await ac.close();
  return { streams, drawTimes, revoked };
}
