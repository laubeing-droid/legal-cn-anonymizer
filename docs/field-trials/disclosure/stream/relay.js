// Synthetic local harness. Two negative controls and a guarded channel.
// Production callers must not expose the two raw control routes.
(() => {
  // The grant is local to a connection. Never accept a self-declared
  // session from the remote peer. The source is the local encoder identity.
  const modes = ["desk", "crop", "controls"];
  const url = path => "ws://" + location.host + path;
  const open = socket => new Promise((ok, fail) => {
    socket.onopen = ok;
    socket.onerror = () => fail(Error("socket"));
  });

  window.listen = async peer => {
    const inbox = new Map();
    const socket = new WebSocket(url("/receive/" + peer));
    socket.binaryType = "arraybuffer";
    socket.onmessage = e => {
      const data = new Uint8Array(e.data);
      const key = data.slice(0, 4).join("-");
      if (!inbox.has(key)) inbox.set(key, []);
      inbox.get(key).push(data.slice(4));
    };
    await open(socket);
    window.decode = () => Promise.all(Array.from(inbox.entries(), async ([key, parts]) => {
      const stream = new Blob(parts, {type:"video/webm"});
      const video = document.createElement("video");
      video.src = URL.createObjectURL(stream);
      video.muted = true;
      video.playbackRate = 1.5;
      video.playsInline = true;
      document.body.append(video);
      const finish = new Promise((ok, fail) => {
        const timer = setTimeout(() => fail(Error("playback timeout")), 20000);
        video.onended = () => { clearTimeout(timer); ok(); };
        video.onerror = () => { clearTimeout(timer); fail(Error("decode")); };
      });
      await video.play();
      await finish;
      const {totalVideoFrames, droppedVideoFrames} = video.getVideoPlaybackQuality();
      URL.revokeObjectURL(video.src);
      video.remove();
      const bytes = new Uint8Array(await stream.arrayBuffer());
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      let audioMs = 0;
      if (key.split("-")[2] !== "2") {
        const decoder = new OfflineAudioContext(2, 1, 16000);
        const decoded = await decoder.decodeAudioData(bytes.buffer);
        audioMs = Math.round(decoded.duration * 1000);
      }
      return { key, totalVideoFrames, droppedVideoFrames, audioMs,
        sha256: Array.from(digest, x => x.toString(16).padStart(2,"0")).join("") };
    }));
  };

  let active, delayed = [];
  window.startRoute = async ({peer, session, guarded}) => {
    const socket = new WebSocket(url("/send/" + peer));
    await open(socket);
    const closed = new Promise(ok => socket.onclose = e => {
      if (active === grant) active = undefined;
      ok(e.code);
    });
    const grant = Object.freeze({peer, session, socket});
    active = grant;
    const report = {blockedOld:0, blockedWrongSource:0, forwardedOld:0, queued:0};
    // Check the ORIGINAL grant after async work, immediately before writing.
    const sendControls = (origin, mode, bytes) => {
      if (!active || active !== origin || origin.socket.readyState !== WebSocket.OPEN) {
        report.blockedOld += bytes.byteLength;
        return;
      }
      if (mode !== "controls") {
        report.blockedWrongSource += bytes.byteLength;
        return;
      }
      origin.socket.send(bytes);
    };
    const queue = [];
    const send = (origin, mode, payload, retry) => {
      const packet = new Uint8Array(payload.length + 3);
      packet.set([origin.session, modes.indexOf(mode), Number(retry)]);
      packet.set(payload, 3);
      if (guarded) return sendControls(origin, mode, packet);
      if (mode === "controls") return;
      // These intentionally follow the latest socket to reproduce the bug.
      if (retry) report.forwardedOld += packet.byteLength;
      socket.send(packet);
    };
    const last = delayed;
    delayed = queue;
    window.receive = async (mode, epoch, base64) => {
      if (epoch !== session) throw Error("unexpected session");
      const payload = Uint8Array.from(atob(base64), x => x.charCodeAt(0));
      send(grant, mode, payload, false);
      queue.push({grant, mode, payload});
      report.queued++;
    };
    // Retry a complete, unacknowledged segment from the old socket. The
    // original grant must still apply even when the recipient did not change.
    for (const row of last) send(row.grant, row.mode, row.payload, true);
    window.endRoute = async () => {
      socket.send(session === 0 ? "break" : "finish");
      report.close = await closed;
      return report;
    };
  };
})();
