import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import type { WhatsappOutboxRow, WhatsappSession } from "@/db/schema";
import { nextWhatsappStatus, type WhatsappStatus } from "./session-state";

/**
 * Uji live-socket WebSocket penuh: memakai WebSocketServer nyata (`ws`) di
 * `127.0.0.1:0` sebagai adapter transport untuk `createBaileysSession`,
 * `createBaileysSender`, dan `drainOutbox` (handshake QR -> connecting ->
 * connected, kirim pesan outbox lewat frame WS nyata, auto-reply pesan masuk,
 * reconnect backoff, dan berhenti pada 401 loggedOut).
 *
 * Uji smoke koneksi jaringan WhatsApp nyata tetap dipagar di `RUN_WA_LIVE_TEST=1`.
 */

const state = vi.hoisted(() => ({
  status: "disconnected" as WhatsappStatus,
  outbox: [] as WhatsappOutboxRow[],
  nextId: 1,
}));

vi.mock("./service", () => ({
  requireSession: vi.fn(
    async () => ({ status: state.status }) as WhatsappSession,
  ),
  transitionWhatsappSession: vi.fn(
    async (
      _u: string,
      orgId: string,
      to: WhatsappStatus,
      extra?: { qrCode?: string | null; phone?: string | null },
    ) => {
      state.status = nextWhatsappStatus(state.status, to);
      return {
        id: "sess-1",
        orgId,
        status: state.status,
        qrCode: extra?.qrCode ?? null,
        phone: extra?.phone ?? null,
        updatedAt: new Date(),
        createdAt: new Date(),
      } as WhatsappSession;
    },
  ),
  updateSessionQr: vi.fn(async () => true),
  enqueueWhatsappMessage: vi.fn(
    async (
      _u: string,
      orgId: string,
      input: { phone: string; message: string },
    ) => {
      const row: WhatsappOutboxRow = {
        id: `outbox-${state.nextId++}`,
        orgId,
        phone: input.phone,
        message: input.message,
        status: "queued",
        attempts: 0,
        lastError: null,
        sentAt: null,
        claimedAt: null,
        claimToken: null,
        dedupeKey: null,
        createdAt: new Date(),
      };
      state.outbox.push(row);
      return row;
    },
  ),
  listQueuedOutbox: vi.fn(async (orgId: string) =>
    state.outbox.filter((r) => r.orgId === orgId && r.status === "queued"),
  ),
  claimOutbox: vi.fn(async (orgId: string, rowId: string) => {
    const row = state.outbox.find((r) => r.orgId === orgId && r.id === rowId);
    if (!row || row.status !== "queued") return false;
    row.status = "sending";
    row.attempts += 1;
    row.claimedAt = new Date();
    return true;
  }),
  resolveOutbox: vi.fn(
    async (
      _u: string,
      orgId: string,
      result: { id: string; ok: boolean; error?: string },
    ) => {
      const row = state.outbox.find(
        (r) => r.orgId === orgId && r.id === result.id,
      );
      if (!row) return null;
      row.status = result.ok ? "sent" : "failed";
      row.lastError = result.ok ? null : (result.error ?? "error");
      row.sentAt = result.ok ? new Date() : null;
      return row;
    },
  ),
  reclaimStuckOutbox: vi.fn(async () => 0),
  releaseClaimedOutbox: vi.fn(async () => true),
}));

vi.mock("./auto-reply", () => ({
  findAutoReply: vi.fn(async (_orgId: string, text: string) =>
    text.toLowerCase().includes("harga")
      ? { ruleId: "rule-1", reply: "Daftar harga tersedia di portal kami." }
      : null,
  ),
}));

import {
  createBaileysSender,
  createBaileysSession,
  type BaileysSocketFactory,
  type BaileysSocketLike,
} from "./baileys";
import { enqueueWhatsappMessage } from "./service";
import { drainOutbox } from "./worker";

interface WsControlFrame {
  type: "connection.update" | "messages.upsert" | "ack";
  update?: Record<string, unknown>;
  userId?: string;
  arg?: unknown;
  id?: string;
}

function createLiveWsSocketFactory(url: string): BaileysSocketFactory {
  return async () => {
    const ws = new WebSocket(url);
    const handlers = new Map<string, (arg: unknown) => void>();
    const pendingAcks = new Map<string, () => void>();
    let seq = 0;

    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", (err) => reject(err));
    });

    const sock: BaileysSocketLike & { user: { id?: string } | null } = {
      user: null,
      ev: {
        on: ((event: string, handler: (arg: unknown) => void) => {
          handlers.set(event, handler);
        }) as unknown as BaileysSocketLike["ev"]["on"],
      },
      async sendMessage(jid: string, content: { text: string }) {
        if (ws.readyState !== WebSocket.OPEN) {
          throw new Error("Socket tertutup");
        }
        const id = `msg-${++seq}`;
        await new Promise<void>((resolve, reject) => {
          pendingAcks.set(id, resolve);
          ws.send(JSON.stringify({ type: "send", id, jid, content }), (err) => {
            if (err) {
              pendingAcks.delete(id);
              reject(err);
            }
          });
        });
      },
      end() {
        ws.close();
      },
    };

    ws.on("message", (raw) => {
      const frame = JSON.parse(raw.toString()) as WsControlFrame;
      if (frame.type === "ack" && frame.id) {
        pendingAcks.get(frame.id)?.();
        pendingAcks.delete(frame.id);
        return;
      }
      if (frame.type === "connection.update" && frame.update) {
        if (frame.userId) sock.user = { id: frame.userId };
        handlers.get("connection.update")?.(frame.update);
        return;
      }
      if (frame.type === "messages.upsert" && frame.arg) {
        handlers.get("messages.upsert")?.(frame.arg);
      }
    });

    ws.on("close", (code) => {
      if (code === 4001) {
        handlers.get("connection.update")?.({
          connection: "close",
          lastDisconnect: { error: { output: { statusCode: 401 } } },
        });
      } else if (code !== 1000 && code !== 1005) {
        handlers.get("connection.update")?.({
          connection: "close",
          lastDisconnect: { error: { output: { statusCode: 503 } } },
        });
      }
    });

    return sock;
  };
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 3000,
): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timeout menunggu kondisi live-socket.");
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe("baileys live WebSocketServer integration", () => {
  let wss: WebSocketServer | null = null;
  let serverPort = 0;
  let serverClients: WebSocket[] = [];
  let sentFrames: Array<{ jid: string; text: string }> = [];

  beforeEach(async () => {
    state.status = "disconnected";
    state.outbox = [];
    state.nextId = 1;
    serverClients = [];
    sentFrames = [];
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});

    wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => {
      wss!.once("listening", () => {
        const addr = wss!.address();
        serverPort = typeof addr === "object" && addr ? addr.port : 0;
        resolve();
      });
    });

    wss.on("connection", (client) => {
      serverClients.push(client);
      client.on("message", (raw) => {
        const payload = JSON.parse(raw.toString()) as {
          type: string;
          id: string;
          jid: string;
          content: { text: string };
        };
        if (payload.type === "send") {
          sentFrames.push({ jid: payload.jid, text: payload.content.text });
          client.send(JSON.stringify({ type: "ack", id: payload.id }));
        }
      });
    });
  });

  const activeSessions: Array<{ stop: () => Promise<void> }> = [];

  afterEach(async () => {
    // L9: Always stop any created Baileys sessions even if a test fails mid-way,
    // preventing leaked WebSocket reconnect loops.
    while (activeSessions.length > 0) {
      const s = activeSessions.pop()!;
      await s.stop().catch(() => {});
    }
    vi.restoreAllMocks();
    for (const c of serverClients) {
      c.terminate();
    }
    if (wss) {
      await new Promise<void>((resolve) => wss!.close(() => resolve()));
      wss = null;
    }
  });

  it("menjalankan siklus QR -> connecting -> connected -> drainOutbox -> auto-reply lewat frame WS nyata", async () => {
    const session = await createBaileysSession({
      orgId: "org-live-1",
      userId: "worker-u1",
      authDir: ".wa-auth-test",
      createSocket: createLiveWsSocketFactory(`ws://127.0.0.1:${serverPort}`),
      reconnectBaseMs: 50,
      reconnectMaxMs: 100,
    });
    activeSessions.push(session);

    await waitFor(() => serverClients.length === 1);
    const peer = serverClients[0]!;

    peer.send(
      JSON.stringify({
        type: "connection.update",
        update: { qr: "live-qr-payload-1" },
      }),
    );
    await waitFor(() => state.status === "qr");

    peer.send(
      JSON.stringify({
        type: "connection.update",
        update: { connection: "connecting" },
      }),
    );
    await waitFor(() => state.status === "connecting");

    peer.send(
      JSON.stringify({
        type: "connection.update",
        userId: "6281234567890:1@s.whatsapp.net",
        update: { connection: "open" },
      }),
    );
    await waitFor(() => state.status === "connected" && session.isConnected());

    // Antrekan pesan keluar dan kuras via drainOutbox + createBaileysSender.
    await enqueueWhatsappMessage("worker-u1", "org-live-1", {
      phone: "081987654321",
      message: "Halo dari outbox live!",
    });
    const sender = createBaileysSender(session);
    const processed = await drainOutbox("worker-u1", "org-live-1", sender);
    expect(processed).toBe(1);
    expect(sentFrames).toEqual([
      { jid: "6281987654321@s.whatsapp.net", text: "Halo dari outbox live!" },
    ]);
    expect(state.outbox[0]!.status).toBe("sent");

    // Pesan masuk dari peer WS -> findAutoReply -> outbox -> drainOutbox.
    peer.send(
      JSON.stringify({
        type: "messages.upsert",
        arg: {
          type: "notify",
          messages: [
            {
              key: {
                fromMe: false,
                remoteJid: "628555666777@s.whatsapp.net",
              },
              message: { conversation: "Info harga dong" },
            },
          ],
        },
      }),
    );
    await waitFor(() => state.outbox.length === 2);
    await drainOutbox("worker-u1", "org-live-1", sender);
    expect(sentFrames[1]).toEqual({
      jid: "628555666777@s.whatsapp.net",
      text: "Daftar harga tersedia di portal kami.",
    });

    await session.stop();
  });

  it("menyambung ulang saat close transien dan berhenti total saat loggedOut (401)", async () => {
    const session = await createBaileysSession({
      orgId: "org-live-2",
      userId: "worker-u1",
      authDir: ".wa-auth-test",
      createSocket: createLiveWsSocketFactory(`ws://127.0.0.1:${serverPort}`),
      reconnectBaseMs: 30,
      reconnectMaxMs: 60,
    });
    activeSessions.push(session);

    await waitFor(() => serverClients.length === 1);
    serverClients[0]!.send(
      JSON.stringify({
        type: "connection.update",
        userId: "6281234567890:1@s.whatsapp.net",
        update: { connection: "open" },
      }),
    );
    await waitFor(() => session.isConnected());

    // Close transien (503) memicu reconnect ke server WS yang sama.
    serverClients[0]!.close(4503, "transient");
    await waitFor(() => serverClients.length === 2);

    serverClients[1]!.send(
      JSON.stringify({
        type: "connection.update",
        userId: "6281234567890:1@s.whatsapp.net",
        update: { connection: "open" },
      }),
    );
    await waitFor(() => session.isConnected());

    // Close 401 (loggedOut) memutus sesi tanpa menyambung ulang lagi.
    serverClients[1]!.close(4001, "loggedOut");
    await waitFor(
      () => state.status === "disconnected" && !session.isConnected(),
    );
    await new Promise((r) => setTimeout(r, 120));
    expect(serverClients.length).toBe(2);

    await session.stop();
  });

  it("H12: startPaused menahan pembuatan socket saat restart sampai resume() dipanggil", async () => {
    const session = await createBaileysSession({
      orgId: "org-live-paused",
      userId: "worker-u1",
      authDir: ".wa-auth-test",
      createSocket: createLiveWsSocketFactory(`ws://127.0.0.1:${serverPort}`),
      reconnectBaseMs: 30,
      reconnectMaxMs: 60,
      startPaused: true,
    });
    activeSessions.push(session);

    await new Promise((r) => setTimeout(r, 80));
    expect(serverClients.length).toBe(0);
    expect(session.isConnected()).toBe(false);

    await session.resume();
    await waitFor(() => serverClients.length === 1);
    serverClients[0]!.send(
      JSON.stringify({
        type: "connection.update",
        userId: "6281234567890:1@s.whatsapp.net",
        update: { connection: "open" },
      }),
    );
    await waitFor(() => session.isConnected());

    await session.pause();
    expect(session.isConnected()).toBe(false);
  });

  const itRealWa = process.env.RUN_WA_LIVE_TEST === "1" ? it : it.skip;
  itRealWa(
    "smoke test socket Baileys nyata (opt-in RUN_WA_LIVE_TEST=1)",
    async () => {
      const authDir = process.env.WA_AUTH_DIR;
      const orgId = process.env.WORKER_ORG_ID;
      const userId = process.env.WORKER_USER_ID;
      if (!authDir || !orgId || !userId) {
        throw new Error("Set WA_AUTH_DIR, WORKER_ORG_ID, dan WORKER_USER_ID.");
      }
      const session = await createBaileysSession({ authDir, orgId, userId });
      activeSessions.push(session);
      // L9: Assert the live Baileys socket actually reaches QR or connected state.
      await waitFor(
        () =>
          session.isConnected() ||
          state.status === "qr" ||
          state.status === "connecting" ||
          state.status === "connected",
        15_000,
      );
      expect(["qr", "connecting", "connected"]).toContain(state.status);
      await session.stop();
      expect(session.isConnected()).toBe(false);
    },
  );
});
