// MCP-over-pipe wire (ticket F17, 连接器常驻+MCP走管道): the whole pii_*
// tool face rides the ticket-22 gateway named pipe. After the gateway_ping
// handshake (sessionSecret + adapter identity — the session/key gate is the
// ticket-22 one, unchanged), an accepted connection carries the official
// @modelcontextprotocol/sdk JSON-RPC wire: a pipe request becomes a local
// MCP tool call and the result travels back over the same pipe. Two small
// Transport implementations over a net.Socket:
//   - server side: the gateway forwards every non-gateway line of a
//     handshaken connection into the transport (one SDK Server per
//     connection, all sharing the caller's McpCore);
//   - client side: connectMcpOverPipe dials, handshakes, and hands the
//     caller a client Transport for the official SDK Client.
// Gateway-protocol replies ({id, ok, ...} lines, no "jsonrpc" field) are
// never handed to the SDK — the two protocols share the pipe but not the
// message space.

import type { Socket } from "node:net";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import type { McpCore } from "../mcp/tools.ts";
import { createProtocolServer } from "../mcp/protocol.ts";
import { createLineSplitter } from "./gateway.ts";
import {
  assertDiscoveryAlive,
  readDiscovery,
  type GatewayAdapter,
  type GatewayDiscovery,
} from "./discovery.ts";
import { handshakeOnPipe, type GatewayHello } from "./connector.ts";

/** A JSON-RPC 2.0 message (the MCP wire shape) — the discriminator that
 *  keeps gateway-protocol lines out of the MCP stream. */
export function isJsonRpcMessage(value: unknown): value is JSONRPCMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { jsonrpc?: unknown }).jsonrpc === "2.0"
  );
}

function serializeMessage(message: JSONRPCMessage): string {
  return `${JSON.stringify(message)}\n`;
}

/** Shared socket plumbing: newline framing in, JSON-RPC filtering, and a
 *  line writer out. The socket is owned by the gateway connection (server)
 *  or the dial (client); closing the transport destroys the socket. */
abstract class SocketTransport implements Transport {
  onclose?: (() => void) | undefined;
  onerror?: ((error: Error) => void) | undefined;
  onmessage?: (<T extends JSONRPCMessage>(message: T) => void) | undefined;
  sessionId?: string | undefined;

  protected closed = false;
  protected readonly socket: Socket;
  private readonly split = createLineSplitter();

  /** True once the pipe side is gone (close() or socket close observed). */
  get isClosed(): boolean {
    return this.closed;
  }

  constructor(socket: Socket) {
    this.socket = socket;
  }

  async start(): Promise<void> {
    // Connection setup already happened at accept/dial time (the gateway
    // handshake fronted this transport); nothing left to negotiate here.
  }

  async send(message: JSONRPCMessage): Promise<void> {
    if (this.closed) throw new Error("transport_closed: pipe transport is closed");
    await new Promise<void>((resolve, reject) => {
      this.socket.write(serializeMessage(message), "utf8", (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.socket.destroy();
    this.onclose?.();
  }

  /** One raw line from the pipe: gateway-protocol lines are dropped (they
   *  belong to the ticket-22 surface), JSON-RPC lines go to the SDK. */
  feedLine(line: string): void {
    if (this.closed) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      this.onerror?.(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    if (!isJsonRpcMessage(parsed)) return; // handshake/keepalive reply — not MCP
    this.onmessage?.(parsed);
  }

  protected observeSocket(readMessages = true): void {
    this.socket.setEncoding("utf8");
    if (readMessages) this.socket.on("data", (chunk: string) => {
      for (const line of this.split(chunk)) {
        if (line.trim().length === 0) continue;
        this.feedLine(line);
      }
    });
    this.socket.on("error", (error: Error) => {
      if (!this.closed) this.onerror?.(error);
    });
    this.socket.on("close", () => {
      if (!this.closed) {
        this.closed = true;
        this.onclose?.();
      }
    });
  }
}

/** Server side: the gateway hands every post-handshake, non-gateway line of
 *  one connection to this transport; the SDK Server (created per connection
 *  so initialize stays per-session) answers over the same pipe. */
export class GatewayPipeServerTransport extends SocketTransport {
  constructor(socket: Socket) {
    super(socket);
    // The gateway owns framing and calls feedLine; only observe lifecycle here.
    this.observeSocket(false);
  }
}

/** Attach the MCP face to one accepted, already-handshaken gateway
 *  connection: a per-connection SDK Server over the pipe transport, sharing
 *  the caller's McpCore (the core stays owned by the caller — the gateway
 *  never closes it). Returns the transport (the gateway forwards lines via
 *  feedLine and may close it to tear the MCP session down). */
export function attachMcpFace(core: McpCore, socket: Socket): GatewayPipeServerTransport {
  const transport = new GatewayPipeServerTransport(socket);
  const server: Server = createProtocolServer(core);
  void server
    .connect(transport)
    .then(() => {
      // Protocol.connect chains prior handlers; add the per-session teardown
      // on top: socket gone → the connection's SDK Server closes too.
      const priorOnClose = transport.onclose;
      transport.onclose = () => {
        priorOnClose?.();
        void server.close().catch(() => {});
      };
      // The socket may have died while connect() was in flight — the closed
      // flag short-circuits onclose, so tear the session down here.
      if (transport.isClosed) {
        void server.close().catch(() => {});
      }
    })
    .catch(() => {
      socket.destroy();
    });
  return transport;
}

export interface McpPipeClient {
  discovery: GatewayDiscovery;
  hello: GatewayHello;
  /** Official-SDK client transport over the handshaken pipe. */
  transport: Transport;
  close(): void;
}

/** Client side: read the adapter's discovery record, verify the gateway pid,
 *  dial the pipe, run the gateway_ping handshake (session/key gate, ticket
 *  22), and expose the open socket as an SDK client Transport. The same
 *  credentials/identity rules as connectGateway — only the wire continues
 *  into MCP instead of stopping at the gateway surface. */
export async function connectMcpOverPipe(options: {
  vaultRoot: string;
  adapter: GatewayAdapter;
  discoveryPath?: string;
  timeoutMs?: number;
}): Promise<McpPipeClient> {
  const discovery = readDiscovery(options.vaultRoot, options.adapter, options.discoveryPath);
  assertDiscoveryAlive(discovery);
  const { socket, hello } = await handshakeOnPipe(
    discovery.pipeName,
    { sessionSecret: discovery.sessionSecret, adapter: options.adapter },
    options.timeoutMs ?? 5_000,
  );

  class PipeClientTransport extends SocketTransport {
    constructor() {
      super(socket);
      this.observeSocket();
    }
  }
  const transport = new PipeClientTransport();
  return {
    discovery,
    hello,
    transport,
    close(): void {
      void transport.close();
    },
  };
}
