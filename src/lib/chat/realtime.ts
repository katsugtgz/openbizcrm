/**
 * Realtime publisher untuk chat (Ably REST, one-shot per pesan).
 *
 * Kredensial tidak tersedia di lokal: ABLY_API_KEY kosong -> no-op dengan
 * console.warn sekali (pola fake-adapter auth). Chat tetap berfungsi penuh;
 * realtime hanya enhansa. Konfigurasi produksi: set ABLY_API_KEY.
 *
 * Scope channel per-percakapan (chat:conv:<id>), bukan per-org: publikasi
 * hanya terlihat subscriber yang diotorisasi Ably untuk channel percakapan
 * itu (membership di-enforce saat penerbitan token, bukan filter klien).
 */

export interface ChatRealtimeChannel {
  publish(name: string, data: unknown): Promise<unknown>;
}

export interface ChatRealtimeClient {
  channels: {
    get(name: string): ChatRealtimeChannel;
  };
}

export type RealtimeClientFactory = (
  apiKey: string,
) => Promise<ChatRealtimeClient>;

const defaultClientFactory: RealtimeClientFactory = async (apiKey) => {
  const Ably = (await import("ably")).default;
  return new Ably.Rest(apiKey);
};

let warned = false;
let cachedApiKey: string | undefined;

/**
 * Satu REST client per API key — cache PROMISE-nya (bukan hasil): dua publish
 * konkuren pertama berbagi satu init. Jika ABLY_API_KEY kosong atau berubah,
 * cache lama tidak bocor ke panggilan berikutnya.
 */
let clientPromise: Promise<ChatRealtimeClient> | undefined;
let clientFactory: RealtimeClientFactory = defaultClientFactory;

/** Batas tunggu satu publish Ably — outage tidak boleh menumpuk promise. */
export const PUBLISH_TIMEOUT_MS = 10_000;

/** Reset singleton & opsional pasang adapter/factory kustom (untuk pengujian). */
export function resetRealtimeClient(factory?: RealtimeClientFactory): void {
  clientPromise = undefined;
  cachedApiKey = undefined;
  warned = false;
  clientFactory = factory ?? defaultClientFactory;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`publish timeout setelah ${ms}ms`)),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface ChatRealtimeEvent {
  conversationId: string;
  orgId: string;
  messageId: string;
  userId: string;
  body: string;
  createdAt: string;
}

async function getClient(): Promise<ChatRealtimeClient | null> {
  const key = process.env.ABLY_API_KEY;
  if (!key) {
    if (!warned) {
      warned = true;
      console.warn(
        "[realtime] ABLY_API_KEY tidak diset — realtime chat dinonaktifkan (pesan tetap tersimpan).",
      );
    }
    return null;
  }
  if (!clientPromise || cachedApiKey !== key) {
    cachedApiKey = key;
    clientPromise = clientFactory(key).catch((e) => {
      clientPromise = undefined; // gagal init boleh dicoba lagi
      cachedApiKey = undefined;
      throw e;
    });
  }
  return clientPromise;
}

/** Publish pesan baru ke channel per-percakapan. Gagal publish tidak pernah gagalkan pesan. */
export async function publishChatMessage(
  event: ChatRealtimeEvent,
  timeoutMs = PUBLISH_TIMEOUT_MS,
): Promise<void> {
  try {
    const client = await getClient();
    if (!client) return;
    const channel = client.channels.get(`chat:conv:${event.conversationId}`);
    await withTimeout(channel.publish("message", event), timeoutMs);
  } catch (e) {
    console.warn("[realtime] publish gagal (pesan tetap tersimpan):", e);
  }
}
