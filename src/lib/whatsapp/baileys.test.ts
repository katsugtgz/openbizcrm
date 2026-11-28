import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { WASocket } from "baileys";
import type { WhatsappSession } from "@/db/schema";
import { nextWhatsappStatus, type WhatsappStatus } from "./session-state";
import {
  enqueueWhatsappMessage,
  requireSession,
  transitionWhatsappSession,
  updateSessionQr,
} from "./service";
import { findAutoReply } from "./auto-reply";
import makeWASocket, {
  DisconnectReason,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
} from "baileys";
import {
  SOCKET_DISCONNECTED_ERROR,
  createBaileysSender,
  createBaileysSession,
  createRealBaileysSocket,
  jidToPhone,
  phoneToJid,
  transitionPath,
  type BaileysSocketLike,
} from "./baileys";

// Unit test tanpa jaringan dan tanpa DB: socket disuntik lewat pabrik palsu,
// modul service (DB) dan auto-reply di-mock di batas sistem. Modul `baileys`
// asli tidak pernah dimuat (di sini juga di-mock, hanya untuk pabrik asli).

/** Status sesi di "DB" dan jejak transisi yang diminta worker. */
let status: WhatsappStatus;
const transitions: Array<{ to: WhatsappStatus; extra?: unknown }> = [];

vi.mock("./service", () => ({
  requireSession: vi.fn(),
  transitionWhatsappSession: vi.fn(),
  updateSessionQr: vi.fn(),
  enqueueWhatsappMessage: vi.fn(),
}));

vi.mock("./auto-reply", () => ({
  findAutoReply: vi.fn(),
}));

vi.mock("baileys", () => ({
  default: vi.fn(),
  useMultiFileAuthState: vi.fn(),
  makeCacheableSignalKeyStore: vi.fn(),
  DisconnectReason: { loggedOut: 401, connectionReplaced: 440 },
}));

/** Socket palsu: listener disimpan per event, tes memicu lewat `emit`. */
class FakeSocket implements BaileysSocketLike {
  user: { id?: string } | null | undefined;
  sendMessage = vi.fn(async () => ({}));
  end = vi.fn(async () => {
    this.emit("connection.update", {
      connection: "close",
      lastDisconnect: { error: undefined, date: new Date() },
    });
  });
  private handlers = new Map<string, (arg: unknown) => void>();
  ev = {
    on: ((event: string, handler: (arg: unknown) => void) => {
      this.handlers.set(event, handler);
    }) as unknown as BaileysSocketLike["ev"]["on"],
  };
  emit(event: string, arg: unknown) {
    this.handlers.get(event)?.(arg);
  }
}

const ME = "6281234567890:12@s.whatsapp.net";
const PN = "6281234567890@s.whatsapp.net";
const STATUSES = ["disconnected", "qr", "connecting", "connected"] as const;

function fakeSocket(id?: string): FakeSocket {
  const sock = new FakeSocket();
  sock.user = id ? { id } : undefined;
  return sock;
}

/** Pabrik palsu yang terhitung; tiap keberhasilan menghasilkan socket baru. */
function socketFactory() {
  const sockets: FakeSocket[] = [];
  const createSocket = vi.fn(async (): Promise<BaileysSocketLike> => {
    const sock = fakeSocket(ME);
    sockets.push(sock);
    return sock;
  });
  return { createSocket, sockets };
}

const BACKOFF = { reconnectBaseMs: 100, reconnectMaxMs: 150 };

function sessionOpts(
  createSocket: (authDir: string, orgId: string) => Promise<BaileysSocketLike>,
  extra: { reconnectBaseMs?: number; reconnectMaxMs?: number } = {},
) {
  return {
    orgId: "org-1",
    userId: "worker-user",
    authDir: ".wa-auth",
    createSocket,
    ...extra,
  };
}

/** Satu tick: seluruh rantai handler selesai (semua mock resolve instan). */
const settle = () => new Promise<void>((r) => setTimeout(r, 0));

/** Error gaya Boom: kode ada di `output.statusCode`. */
const disconnectError = (statusCode: number) => ({ output: { statusCode } });

const closeEvent = (statusCode?: number) => ({
  connection: "close",
  ...(statusCode === undefined
    ? {}
    : { lastDisconnect: { error: disconnectError(statusCode) } }),
});

const openEvent = { connection: "open" };

const incoming = (
  key: Record<string, unknown>,
  message?: Record<string, unknown>,
  type = "notify",
) => ({ type, messages: [{ key, message }] });

/** Sesi terbuka dengan timer asli. */
async function openSession() {
  const { createSocket, sockets } = socketFactory();
  const session = await createBaileysSession(sessionOpts(createSocket));
  sockets[0]!.emit("connection.update", openEvent);
  await settle();
  expect(session.isConnected()).toBe(true);
  return { session, sockets, createSocket };
}

/** Sesi terbuka dengan timer palsu (tes sambung ulang). */
async function openFakeTimersSession() {
  const { createSocket, sockets } = socketFactory();
  const session = await createBaileysSession(
    sessionOpts(createSocket, BACKOFF),
  );
  sockets[0]!.emit("connection.update", openEvent);
  await vi.advanceTimersByTimeAsync(0);
  expect(session.isConnected()).toBe(true);
  return { session, sockets, createSocket };
}

const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(() => {
  status = "disconnected";
  transitions.length = 0;
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.mocked(requireSession).mockImplementation(
    async () => ({ status }) as WhatsappSession,
  );
  vi.mocked(transitionWhatsappSession).mockImplementation(
    async (_u: string, _o: string, to: WhatsappStatus, extra?: unknown) => {
      // Sama seperti service asli: lompatan yang tak sah melempar.
      status = nextWhatsappStatus(status, to);
      transitions.push({ to, extra });
      return { status } as WhatsappSession;
    },
  );
  vi.mocked(updateSessionQr).mockResolvedValue(true);
  vi.mocked(findAutoReply).mockResolvedValue(null);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("phoneToJid / jidToPhone (pure)", () => {
  it("menormalkan 08 / +628 / 628 ke JID pengguna", () => {
    expect(phoneToJid("081234567890")).toBe(PN);
    expect(phoneToJid("+6281234567890")).toBe(PN);
    expect(phoneToJid("6281234567890")).toBe(PN);
    expect(phoneToJid("+62 812-3456-7890")).toBe(PN);
  });

  it("menolak input yang bukan nomor sah", () => {
    expect(phoneToJid("")).toBeNull();
    expect(phoneToJid("   ")).toBeNull();
    expect(phoneToJid("123")).toBeNull();
    expect(phoneToJid("bukan-nomor")).toBeNull();
  });

  it("mengambil nomor dari JID pengguna (dengan/tanpa device id)", () => {
    expect(jidToPhone(ME)).toBe("6281234567890");
    expect(jidToPhone(PN)).toBe("6281234567890");
  });

  it("JID bukan pengguna bukan nomor telepon (grup/LID/newsletter/broadcast)", () => {
    expect(jidToPhone("12036301234567890@g.us")).toBeNull();
    expect(jidToPhone("123456789012345@lid")).toBeNull();
    expect(jidToPhone("123456789@newsletter")).toBeNull();
    expect(jidToPhone("status@broadcast")).toBeNull();
    expect(jidToPhone(undefined)).toBeNull();
  });
});

describe("transitionPath (pure)", () => {
  it("transisi langsung sesuai graf mesin status", () => {
    expect(transitionPath("disconnected", "qr")).toEqual(["qr"]);
    expect(transitionPath("qr", "connecting")).toEqual(["connecting"]);
    expect(transitionPath("connecting", "connected")).toEqual(["connected"]);
    expect(transitionPath("connected", "disconnected")).toEqual([
      "disconnected",
    ]);
  });

  it("lompatan maju/silang dipecah menjadi langkah yang sah", () => {
    expect(transitionPath("disconnected", "connected")).toEqual([
      "qr",
      "connecting",
      "connected",
    ]);
    expect(transitionPath("disconnected", "connecting")).toEqual([
      "qr",
      "connecting",
    ]);
    expect(transitionPath("qr", "connected")).toEqual([
      "connecting",
      "connected",
    ]);
    expect(transitionPath("connecting", "qr")).toEqual(["disconnected", "qr"]);
    expect(transitionPath("connected", "qr")).toEqual(["disconnected", "qr"]);
  });

  it("status sama: tanpa langkah", () => {
    expect(transitionPath("connected", "connected")).toEqual([]);
  });

  it("setiap pasangan status berakhir di tujuan lewat langkah yang sah", () => {
    let cursor = "disconnected" as WhatsappStatus;
    for (const from of STATUSES) {
      for (const to of STATUSES) {
        cursor = from;
        for (const step of transitionPath(from, to)) {
          cursor = nextWhatsappStatus(cursor, step); // melempar bila langkah tak sah
        }
        expect(cursor).toBe(to);
      }
    }
  });
});

describe("createBaileysSession: QR", () => {
  it("QR pertama: disconnected ke qr, payload QR disimpan", async () => {
    const sock = fakeSocket();
    await createBaileysSession(sessionOpts(async () => sock));
    sock.emit("connection.update", { connection: "connecting", qr: undefined });
    sock.emit("connection.update", { qr: "qr-1" });
    await settle();
    expect(transitions).toEqual([{ to: "qr", extra: { qrCode: "qr-1" } }]);
    expect(console.error).not.toHaveBeenCalled();
  });

  it("QR refresh saat status qr: hanya QR yang diperbarui, tanpa transisi ulang", async () => {
    const sock = fakeSocket();
    await createBaileysSession(sessionOpts(async () => sock));
    sock.emit("connection.update", { qr: "qr-1" });
    sock.emit("connection.update", { qr: "qr-2" });
    sock.emit("connection.update", { qr: "qr-3" });
    await settle();
    expect(transitions).toEqual([{ to: "qr", extra: { qrCode: "qr-1" } }]);
    expect(updateSessionQr).toHaveBeenCalledTimes(2);
    expect(updateSessionQr).toHaveBeenLastCalledWith("org-1", "qr-3");
    expect(console.error).not.toHaveBeenCalled();
  });

  it("QR yang datang setelah sesi maju: kembali ke qr lewat jalur sah", async () => {
    const sock = fakeSocket();
    await createBaileysSession(sessionOpts(async () => sock));
    sock.emit("connection.update", { qr: "qr-1" });
    sock.emit("connection.update", { connection: "connecting" });
    sock.emit("connection.update", { qr: "qr-2" });
    await settle();
    expect(transitions.map((t) => t.to)).toEqual([
      "qr",
      "connecting",
      "disconnected",
      "qr",
    ]);
    expect(transitions.at(-1)?.extra).toEqual({ qrCode: "qr-2" });
    expect(updateSessionQr).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });
});

describe("createBaileysSession: tersambung", () => {
  it("login pertama: qr, connecting, connected; nomor dari sock.user", async () => {
    const sock = fakeSocket(ME);
    const session = await createBaileysSession(sessionOpts(async () => sock));
    sock.emit("connection.update", { connection: "connecting", qr: undefined });
    expect(session.isConnected()).toBe(false);
    sock.emit("connection.update", { qr: "qr-1" });
    sock.emit("connection.update", { connection: "connecting" });
    sock.emit("connection.update", openEvent);
    await settle();
    expect(transitions).toEqual([
      { to: "qr", extra: { qrCode: "qr-1" } },
      { to: "connecting", extra: undefined },
      { to: "connected", extra: { phone: "6281234567890" } },
    ]);
    expect(session.isConnected()).toBe(true);
    expect(session.socket).toBe(sock);
    expect(console.error).not.toHaveBeenCalled();
  });

  it("reconnect dari disconnected lewat creds tersimpan: open melalui qr + connecting", async () => {
    const sock = fakeSocket(ME);
    const session = await createBaileysSession(sessionOpts(async () => sock));
    sock.emit("connection.update", { connection: "connecting", qr: undefined });
    sock.emit("connection.update", openEvent);
    await settle();
    expect(transitions.map((t) => t.to)).toEqual([
      "qr",
      "connecting",
      "connected",
    ]);
    expect(transitions.at(-1)?.extra).toEqual({ phone: "6281234567890" });
    expect(session.isConnected()).toBe(true);
    expect(console.error).not.toHaveBeenCalled();
  });

  it("status tertinggal connected (worker crash): open tanpa transisi", async () => {
    status = "connected";
    const { session } = await openSession();
    expect(transitions).toEqual([]);
    expect(session.isConnected()).toBe(true);
    expect(console.error).not.toHaveBeenCalled();
  });
});

describe("createBaileysSession: putus dan sambung ulang", () => {
  it("close: socket langsung tidak tersedia, status disconnected, sambung ulang setelah backoff", async () => {
    vi.useFakeTimers();
    const { session, sockets, createSocket } = await openFakeTimersSession();

    sockets[0]!.emit("connection.update", closeEvent(428));
    expect(session.isConnected()).toBe(false);
    await vi.advanceTimersByTimeAsync(99);
    expect(status).toBe("disconnected");
    expect(createSocket).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(createSocket).toHaveBeenCalledTimes(2);
    sockets[1]!.emit("connection.update", openEvent);
    await vi.advanceTimersByTimeAsync(0);
    expect(status).toBe("connected");
    expect(session.socket).toBe(sockets[1]);
    await session.stop();
  });

  it("backoff tumbuh per percobaan dan berhenti di maxMs", async () => {
    vi.useFakeTimers();
    const { session, sockets, createSocket } = await openFakeTimersSession();
    const close = (sock: FakeSocket) =>
      sock.emit("connection.update", closeEvent(503));

    close(sockets[0]!);
    await vi.advanceTimersByTimeAsync(99);
    expect(createSocket).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(createSocket).toHaveBeenCalledTimes(2); // 100ms

    close(sockets[1]!);
    await vi.advanceTimersByTimeAsync(149);
    expect(createSocket).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(createSocket).toHaveBeenCalledTimes(3); // 200ms, dibatasi 150ms

    close(sockets[2]!);
    await vi.advanceTimersByTimeAsync(149);
    expect(createSocket).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(createSocket).toHaveBeenCalledTimes(4); // 400ms, dibatasi 150ms
    await session.stop();
  });

  it("percobaan direset setelah tersambung: putus lagi mulai dari base", async () => {
    vi.useFakeTimers();
    const { session, sockets, createSocket } = await openFakeTimersSession();
    sockets[0]!.emit("connection.update", closeEvent());
    await vi.advanceTimersByTimeAsync(150);
    sockets[1]!.emit("connection.update", openEvent);
    sockets[1]!.emit("connection.update", closeEvent());
    await vi.advanceTimersByTimeAsync(99);
    expect(createSocket).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(createSocket).toHaveBeenCalledTimes(3);
    await session.stop();
  });

  it("loggedOut (401): tidak menyambung ulang", async () => {
    vi.useFakeTimers();
    const { session, sockets, createSocket } = await openFakeTimersSession();
    sockets[0]!.emit("connection.update", closeEvent(401));
    await vi.advanceTimersByTimeAsync(DAY_MS);
    expect(createSocket).toHaveBeenCalledTimes(1);
    expect(status).toBe("disconnected");
    expect(console.error).toHaveBeenCalled(); // jejak untuk operator
    await session.stop();
  });

  it("connectionReplaced (440): tidak menyambung ulang (creds dipakai proses lain)", async () => {
    vi.useFakeTimers();
    const { session, sockets, createSocket } = await openFakeTimersSession();
    sockets[0]!.emit(
      "connection.update",
      closeEvent(DisconnectReason.connectionReplaced),
    );
    await vi.advanceTimersByTimeAsync(DAY_MS);
    expect(createSocket).toHaveBeenCalledTimes(1);
    expect(status).toBe("disconnected");
    await session.stop();
  });

  it("stop(): socket ditutup tanpa logout, status disconnected, tanpa sambung ulang", async () => {
    vi.useFakeTimers();
    const { session, sockets, createSocket } = await openFakeTimersSession();
    await session.stop();
    expect(sockets[0]!.end).toHaveBeenCalledTimes(1);
    expect(status).toBe("disconnected");
    expect(session.isConnected()).toBe(false);
    await vi.advanceTimersByTimeAsync(DAY_MS);
    expect(createSocket).toHaveBeenCalledTimes(1);
    expect(console.error).not.toHaveBeenCalled();
  });

  it("event dari socket lama diabaikan setelah socket diganti", async () => {
    vi.useFakeTimers();
    const { session, sockets } = await openFakeTimersSession();
    const old = sockets[0]!;
    old.emit("connection.update", closeEvent());
    await vi.advanceTimersByTimeAsync(150);
    const current = sockets[1]!;
    current.emit("connection.update", openEvent);
    await vi.advanceTimersByTimeAsync(0);
    expect(session.isConnected()).toBe(true);

    old.emit("connection.update", { qr: "qr-usang" });
    old.emit("connection.update", closeEvent());
    await vi.advanceTimersByTimeAsync(0);
    expect(session.isConnected()).toBe(true);
    expect(session.socket).toBe(current);
    expect(status).toBe("connected");
    expect(updateSessionQr).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
    await session.stop();
  });

  it("socket gagal dibuat: dicoba lagi dengan backoff, bukan mati", async () => {
    vi.useFakeTimers();
    const { createSocket, sockets } = socketFactory();
    createSocket.mockRejectedValueOnce(new Error("EACCES"));
    const session = await createBaileysSession(
      sessionOpts(createSocket, BACKOFF),
    );
    expect(session.isConnected()).toBe(false);
    await vi.advanceTimersByTimeAsync(99);
    expect(createSocket).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(createSocket).toHaveBeenCalledTimes(2);
    sockets[0]!.emit("connection.update", openEvent);
    await vi.advanceTimersByTimeAsync(0);
    expect(session.isConnected()).toBe(true);
    await session.stop();
  });
});

describe("createBaileysSender", () => {
  it("mengirim ke JID hasil normalisasi nomor saat sesi tersambung", async () => {
    const { session, sockets } = await openSession();
    const send = createBaileysSender(session);
    expect(await send("081234567890", "Halo, slip gaji siap.")).toEqual({
      ok: true,
    });
    expect(sockets[0]!.sendMessage).toHaveBeenCalledExactlyOnceWith(PN, {
      text: "Halo, slip gaji siap.",
    });
  });

  it("sesi belum tersambung: gagal cepat, socket tidak disentuh (aman untuk retry)", async () => {
    const sock = fakeSocket(ME);
    const session = await createBaileysSession(sessionOpts(async () => sock));
    const result = await createBaileysSender(session)("081234567890", "x");
    expect(result).toEqual({ ok: false, error: "Socket WhatsApp terputus." });
    expect(SOCKET_DISCONNECTED_ERROR).toBe("Socket WhatsApp terputus.");
    expect(sock.sendMessage).not.toHaveBeenCalled();
  });

  it("sesi terputus setelah close: gagal cepat dengan pesan yang sama", async () => {
    const { session, sockets } = await openSession();
    sockets[0]!.emit("connection.update", closeEvent());
    const result = await createBaileysSender(session)("+6281234567890", "x");
    expect(result).toEqual({ ok: false, error: "Socket WhatsApp terputus." });
    expect(sockets[0]!.sendMessage).not.toHaveBeenCalled();
  });

  it("signal sudah dibatalkan: tidak mengirim", async () => {
    const { session, sockets } = await openSession();
    const abort = new AbortController();
    abort.abort();
    const result = await createBaileysSender(session)(
      "081234567890",
      "x",
      abort.signal,
    );
    expect(result.ok).toBe(false);
    expect(sockets[0]!.sendMessage).not.toHaveBeenCalled();
  });

  it("nomor tidak sah: tidak mengirim", async () => {
    const { session, sockets } = await openSession();
    const result = await createBaileysSender(session)("bukan-nomor", "x");
    expect(result.ok).toBe(false);
    expect(sockets[0]!.sendMessage).not.toHaveBeenCalled();
  });

  it("kegagalan socket dikembalikan sebagai error, bukan dilempar", async () => {
    const { session, sockets } = await openSession();
    sockets[0]!.sendMessage.mockRejectedValueOnce(
      new Error("Connection Closed"),
    );
    const result = await createBaileysSender(session)("081234567890", "x");
    expect(result).toEqual({ ok: false, error: "Connection Closed" });
  });
});

describe("auto-reply pesan masuk (messages.upsert)", () => {
  const reply = {
    ruleId: "rule-1",
    reply: "Silakan cek daftar harga di situs kami.",
  };
  const enqueued = [
    "worker-user",
    "org-1",
    { phone: "6281234567890", message: reply.reply },
  ];

  it("pesan yang cocok aturan: balasan masuk outbox, socket tidak menembak langsung", async () => {
    const { session, sockets } = await openSession();
    vi.mocked(findAutoReply).mockResolvedValue(reply);
    sockets[0]!.emit(
      "messages.upsert",
      incoming(
        { fromMe: false, remoteJid: "6281234567890:5@s.whatsapp.net" },
        { conversation: "harga?" },
      ),
    );
    await settle();
    expect(findAutoReply).toHaveBeenCalledExactlyOnceWith("org-1", "harga?");
    expect(enqueueWhatsappMessage).toHaveBeenCalledExactlyOnceWith(...enqueued);
    expect(sockets[0]!.sendMessage).not.toHaveBeenCalled();
    expect(session.isConnected()).toBe(true);
    expect(console.error).not.toHaveBeenCalled();
  });

  it("teks kutipan (extendedTextMessage) ikut dievaluasi", async () => {
    const { sockets } = await openSession();
    sockets[0]!.emit(
      "messages.upsert",
      incoming(
        { fromMe: false, remoteJid: PN },
        { extendedTextMessage: { text: "HARGA" } },
      ),
    );
    await settle();
    expect(findAutoReply).toHaveBeenCalledExactlyOnceWith("org-1", "HARGA");
  });

  it("chat beralamat LID: nomor diambil dari remoteJidAlt", async () => {
    const { sockets } = await openSession();
    vi.mocked(findAutoReply).mockResolvedValue(reply);
    sockets[0]!.emit(
      "messages.upsert",
      incoming(
        { fromMe: false, remoteJid: "123456789012345@lid", remoteJidAlt: PN },
        { conversation: "harga" },
      ),
    );
    await settle();
    expect(enqueueWhatsappMessage).toHaveBeenCalledExactlyOnceWith(...enqueued);
  });

  it("dilewati tanpa mengevaluasi aturan: fromMe, grup, newsletter, broadcast, LID tanpa nomor, tanpa teks, type bukan notify", async () => {
    const { sockets } = await openSession();
    const price = { conversation: "harga" };
    const skipped = [
      incoming({ fromMe: true, remoteJid: PN }, price),
      incoming(
        { fromMe: false, remoteJid: "12036301234567890@g.us", participant: PN },
        price,
      ),
      incoming({ fromMe: false, remoteJid: "123456789@newsletter" }, price),
      incoming(
        { fromMe: false, remoteJid: "status@broadcast", participant: PN },
        price,
      ),
      incoming({ fromMe: false, remoteJid: "123456789012345@lid" }, price),
      incoming({ fromMe: false, remoteJid: PN }),
      incoming({ fromMe: false, remoteJid: PN }, price, "append"),
    ];
    for (const payload of skipped) sockets[0]!.emit("messages.upsert", payload);
    await settle();
    expect(findAutoReply).not.toHaveBeenCalled();
    expect(enqueueWhatsappMessage).not.toHaveBeenCalled();
  });

  it("tidak ada aturan yang cocok: tidak mengantre", async () => {
    const { sockets } = await openSession();
    sockets[0]!.emit(
      "messages.upsert",
      incoming({ fromMe: false, remoteJid: PN }, { conversation: "halo" }),
    );
    await settle();
    expect(findAutoReply).toHaveBeenCalledTimes(1);
    expect(enqueueWhatsappMessage).not.toHaveBeenCalled();
  });

  it("antrean gagal (mis. sesi belum connected): dicatat, worker tetap hidup", async () => {
    const { sockets } = await openSession();
    vi.mocked(findAutoReply).mockResolvedValue(reply);
    vi.mocked(enqueueWhatsappMessage).mockRejectedValue(
      new Error("Sesi WhatsApp belum tersambung"),
    );
    sockets[0]!.emit(
      "messages.upsert",
      incoming({ fromMe: false, remoteJid: PN }, { conversation: "harga" }),
    );
    await settle();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("org-1"),
      expect.any(Error),
    );
  });
});

describe("createRealBaileysSocket (modul baileys di-mock)", () => {
  const saveCreds = vi.fn(async () => {});

  beforeEach(() => {
    saveCreds.mockClear();
    vi.mocked(makeCacheableSignalKeyStore).mockImplementation((keys) => keys);
  });

  it("auth per org di bawah authDir; creds.update disimpan lewat saveCreds; logger senyap", async () => {
    const state = { creds: { registered: true }, keys: { preKeys: {} } };
    vi.mocked(useMultiFileAuthState).mockResolvedValue({
      state,
      saveCreds,
    } as never);
    const sock = fakeSocket();
    vi.mocked(makeWASocket).mockReturnValue(sock as unknown as WASocket);

    const made = await createRealBaileysSocket("auth-root", "org-1");

    expect(made).toBe(sock);
    expect(useMultiFileAuthState).toHaveBeenCalledExactlyOnceWith(
      path.join("auth-root", "org-1"),
    );
    expect(makeCacheableSignalKeyStore).toHaveBeenCalledWith(
      state.keys,
      expect.objectContaining({ level: "warn" }),
    );
    const [config] = vi.mocked(makeWASocket).mock.calls[0]!;
    expect(config?.auth).toEqual({ creds: state.creds, keys: state.keys });
    expect(config?.logger?.level).toBe("warn");

    sock.emit("creds.update", { me: { id: ME } });
    expect(saveCreds).toHaveBeenCalledExactlyOnceWith({ me: { id: ME } });
  });

  it("DisconnectReason baileys berubah: menolak, kode usang tidak dipercaya", async () => {
    vi.mocked(useMultiFileAuthState).mockResolvedValue({
      state: {},
      saveCreds,
    } as never);
    const codes = DisconnectReason as unknown as { loggedOut: number };
    const original = codes.loggedOut;
    codes.loggedOut = 999;
    try {
      await expect(
        createRealBaileysSocket("auth-root", "org-1"),
      ).rejects.toThrow(/DisconnectReason/);
    } finally {
      codes.loggedOut = original;
    }
  });
});
