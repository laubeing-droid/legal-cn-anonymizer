import { parentPort, workerData } from "node:worker_threads";
import { SignatureSession } from "../signature/detect.ts";

const port = parentPort!;
const session = await SignatureSession.create(workerData);
port.postMessage({ id: 0, origin: session.modelOrigin });
port.on("message", async ({ id, image }: { id: number; image?: Uint8Array }) => {
  try {
    if (!image) {
      await session.dispose();
      port.postMessage({ id });
      port.close();
      return;
    }
    port.postMessage({ id, result: await session.detect(image) });
  } catch {
    port.postMessage({ id, failed: true });
  }
});
