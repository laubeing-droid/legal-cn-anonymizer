// Gateway connector (ticket 22), connector side: the client an independent
// connector process uses to attach to the application gateway. It reads the
// adapter's discovery record from the vault, checks the gateway pid is
// alive, connects over the named pipe, and opens with the gateway_ping
// handshake (sessionSecret + adapter identity). Every failure mode answers
// a named code — stale pid, unreachable pipe, identity mismatch, wrong
// secret — never an empty success.

import { createConnection, type Socket } from "node:net";
import {
  GatewayError,
  assertDiscoveryAlive,
  readDiscovery,
  type GatewayAdapter,
  type GatewayDiscovery,
} from "./discovery.ts";
import { createLineSplitter, pipeAddress } from "./gateway.ts";

export interface GatewayHello {
  protocol: string;
  adapter: GatewayAdapter;
  gatewayPid: number;
  gatewayVersion?: string;
}

export interface GatewayConnection {
  /** The validated discovery record the connection was established on. */
  discovery: GatewayDiscovery;
  hello: GatewayHello;
  /** Post-handshake request/response (one line each way). */
  request(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  close(): void;
}

export interface ConnectGatewayOptions {
  vaultRoot: string;
  /** The adapter identity THIS process declares at the handshake. */
  adapter: GatewayAdapter;
  /** Override the discovery record to read. Pointing this at another
   *  adapter's record is the take-someone-else's-config case — the gateway
   *  rejects it with "connector_mismatch". */
  discoveryPath?: string;
  timeoutMs?: number;
}

interface GatewayReply {
  id?: unknown;
  ok?: unknown;
  result?: Record<string, unknown>;
  error?: { code?: unknown; message?: unknown };
}

/** One request/response exchange over an open socket, with a response
 *  deadline. Resolves the parsed reply (ok or error shape — the caller
 *  decides); rejects on transport failures. */
function exchange(socket: Socket, message: Record<string, unknown>, timeoutMs: number): Promise<GatewayReply> {
  return new Promise<GatewayReply>((resolve, reject) => {
    const split = createLineSplitter();
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new GatewayError("gateway_timeout", `no reply within ${timeoutMs}ms`));
    }, timeoutMs);
    const finish = (error: GatewayError | null, reply?: GatewayReply): void => {
      clearTimeout(timer);
      socket.removeListener("data", onData);
      socket.removeListener("close", onClose);
      socket.removeListener("error", onError);
      if (error) reject(error);
      else resolve(reply!);
    };
    function onData(chunk: string): void {
      for (const line of split(chunk)) {
        if (line.trim().length === 0) continue;
        let reply: GatewayReply;
        try {
          reply = JSON.parse(line) as GatewayReply;
        } catch {
          finish(new GatewayError("gateway_bad_reply", "reply line is not JSON"));
          return;
        }
        finish(null, reply);
        return;
      }
    }
    function onClose(): void {
      finish(new GatewayError("gateway_closed", "connection closed before a reply arrived"));
    }
    function onError(error: Error): void {
      finish(error instanceof GatewayError ? error : new GatewayError("gateway_closed", error.message));
    }
    socket.on("data", onData);
    socket.on("close", onClose);
    socket.on("error", onError);
    socket.write(`${JSON.stringify(message)}\n`, "utf8", () => {
      // Sent; the reply handlers above take it from here.
    });
  });
}

/** Low-level handshake against a pipe address with fully explicit
 *  credentials — the raw gate the tests (and misconfigured connectors) hit:
 *  the reply's error code is thrown as GatewayError, an ok reply resolves
 *  with the hello payload and the socket is left open. */
export async function handshakeOnPipe(
  pipeName: string,
  credentials: { sessionSecret: string; adapter: GatewayAdapter; pid?: number },
  timeoutMs = 5_000,
): Promise<{ socket: Socket; hello: GatewayHello }> {
  const socket = createConnection(pipeAddress(pipeName));
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new GatewayError("gateway_timeout", `pipe ${pipeName} did not accept within ${timeoutMs}ms`));
    }, timeoutMs);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      socket.destroy();
      reject(new GatewayError("gateway_unreachable", `pipe ${pipeName}: ${error.message}`));
    });
  });
  const reply = await exchange(
    socket,
    {
      id: 1,
      method: "gateway_ping",
      params: {
        sessionSecret: credentials.sessionSecret,
        adapter: credentials.adapter,
        pid: credentials.pid ?? process.pid,
      },
    },
    timeoutMs,
  ).catch((error: unknown) => {
    socket.destroy();
    throw error;
  });
  if (reply.ok !== true) {
    socket.destroy();
    throw new GatewayError(
      typeof reply.error?.code === "string" ? reply.error.code : "gateway_bad_reply",
      typeof reply.error?.message === "string" ? reply.error.message : "handshake rejected",
    );
  }
  return { socket, hello: reply.result as unknown as GatewayHello };
}

/** Attach to the application gateway: validate the discovery record (shape
 *  + pid liveness), connect the named pipe, run the gateway_ping handshake
 *  with this process's declared adapter identity. */
export async function connectGateway(options: ConnectGatewayOptions): Promise<GatewayConnection> {
  const discovery = readDiscovery(options.vaultRoot, options.adapter, options.discoveryPath);
  assertDiscoveryAlive(discovery);
  const timeoutMs = options.timeoutMs ?? 5_000;
  const { socket, hello } = await handshakeOnPipe(
    discovery.pipeName,
    { sessionSecret: discovery.sessionSecret, adapter: options.adapter },
    timeoutMs,
  );

  let nextId = 2;
  const pending = new Map<number, (reply: GatewayReply) => void>();
  const split = createLineSplitter();
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    for (const line of split(chunk)) {
      if (line.trim().length === 0) continue;
      let reply: GatewayReply;
      try {
        reply = JSON.parse(line) as GatewayReply;
      } catch {
        continue;
      }
      const id = typeof reply.id === "number" ? reply.id : null;
      const settle = id !== null ? pending.get(id) : undefined;
      if (id !== null && settle !== undefined) {
        pending.delete(id);
        settle(reply);
      }
    }
  });

  const connection: GatewayConnection = {
    discovery,
    hello,
    request(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
      const id = nextId++;
      return new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new GatewayError("gateway_timeout", `no reply to ${method} within ${timeoutMs}ms`));
        }, timeoutMs);
        pending.set(id, (reply) => {
          clearTimeout(timer);
          if (reply.ok === true) resolve(reply.result ?? {});
          else {
            reject(
              new GatewayError(
                typeof reply.error?.code === "string" ? reply.error.code : "gateway_bad_reply",
                typeof reply.error?.message === "string" ? reply.error.message : "request rejected",
              ),
            );
          }
        });
        socket.write(`${JSON.stringify({ id, method, params })}\n`, "utf8");
      });
    },
    close(): void {
      socket.destroy();
    },
  };
  return connection;
}
