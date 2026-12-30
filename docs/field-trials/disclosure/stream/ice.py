"""Gather only local candidates, without opening devices or storing any address."""
import json
import os
import socket

from playwright.sync_api import sync_playwright

assert {name for _, name in socket.if_nameindex()} == {"lo"}
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.getenv("LCA_CHROMIUM", "/usr/bin/chromium"))
    page = browser.new_page()
    result = page.evaluate("""async () => {
      const pc = new RTCPeerConnection({iceServers: []});
      const count = {candidates: 0, errors: 0};
      pc.addTransceiver("video", {direction:"sendonly"});
      pc.onicecandidate = e => {if (e.candidate?.candidate) count.candidates++};
      pc.onicecandidateerror = () => count.errors++;
      await pc.setLocalDescription(await pc.createOffer());
      const samples = [];
      for (let n = 1; n <= 8; n++) {
        await new Promise(ok => setTimeout(ok, 1000));
        samples.push({second: n, state: pc.iceGatheringState, ...count});
        if (pc.iceGatheringState === "complete") break;
      }
      pc.close();
      return samples;
    }""")
    print(json.dumps(dict(chromium=browser.version, interfaces=["lo"], iceServers=[], samples=result), indent=2))
    browser.close()
