/**
 * Konfigurasi & builder URL Jitsi Meet untuk fitur Video Meeting di Obrolan
 * (Story 64). Murni tanpa I/O atau jaringan — bila JITSI_DOMAIN tidak disetel,
 * aplikasi tetap berjalan normal tanpa menerbitkan request keluar.
 */
import { createHmac } from "node:crypto";

export type JitsiConfig =
  { configured: false } | { configured: true; domain: string; baseUrl: string };

export type JitsiClientConfig =
  | { configured: false; meetingUrl: null; roomName: string }
  | { configured: true; meetingUrl: string; roomName: string };

const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function isValidJitsiHostname(hostname: string): boolean {
  if (!hostname || hostname.length > 253) return false;
  if (hostname.toLowerCase() === "localhost") return true;
  if (hostname.startsWith(".") || hostname.endsWith(".")) return false;
  const labels = hostname.split(".");
  if (labels.length < 2) return false;
  return labels.every((label) => HOST_LABEL_RE.test(label));
}

/**
 * Resolve konfigurasi Jitsi dari environment.
 * Tidak pernah melempar error: nilai kosong atau tidak valid => `{ configured: false }`.
 */
export function resolveJitsiConfig(
  env: Record<string, string | undefined> = process.env,
): JitsiConfig {
  // M18: Treat blank JITSI_DOMAIN="" as unset so NEXT_PUBLIC_JITSI_DOMAIN is not masked.
  const raw = (
    env.JITSI_DOMAIN?.trim() ||
    env.NEXT_PUBLIC_JITSI_DOMAIN?.trim() ||
    ""
  ).trim();
  if (!raw || /\s/.test(raw)) {
    return { configured: false };
  }

  // L7: Reject protocol-relative URLs (e.g. "//evil.com").
  if (raw.startsWith("//")) {
    return { configured: false };
  }

  // L7: Reject dangerous URI schemes (javascript:, data:, ftp:, etc.) while
  // still allowing bare `host:port` (e.g. `jitsi.local:8443` or `localhost:8443`).
  if (
    /^[a-z][a-z0-9+.-]*:/i.test(raw) &&
    !/^https?:\/\//i.test(raw) &&
    !/^[a-z0-9.-]+:\d+(?:\/|$)/i.test(raw)
  ) {
    return { configured: false };
  }

  const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { configured: false };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { configured: false };
  }
  if (parsed.username || parsed.password) {
    return { configured: false };
  }
  if (env.NODE_ENV === "production" && parsed.protocol !== "https:") {
    return { configured: false };
  }

  // L7: Strict DNS label validation rejects ".", "..", ".evil.com", "evil.".
  if (!isValidJitsiHostname(parsed.hostname)) {
    return { configured: false };
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  const baseUrl = `${parsed.protocol}//${parsed.host}${cleanPath === "/" ? "" : cleanPath}`;

  return {
    configured: true,
    domain: parsed.host,
    baseUrl,
  };
}

/**
 * Nama ruang rapat Jitsi berentropi tinggi (128-bit HMAC-SHA256) per
 * (orgId, conversationId, meetingToken) sehingga tidak bisa ditebak dari UUID
 * dan dapat dirotasi saat anggota di-offboard (M15).
 */
export function buildJitsiRoomName(
  orgId: string,
  conversationId: string,
  roomSecret?: string | null,
  env: Record<string, string | undefined> = process.env,
): string {
  const appSecret =
    env.JITSI_ROOM_SECRET?.trim() ||
    env.WORKOS_COOKIE_PASSWORD?.trim() ||
    "openbizcrm-jitsi-room-v1";
  const key = roomSecret ? `${appSecret}:${roomSecret}` : appSecret;
  const digest = createHmac("sha256", key)
    .update(`${orgId}:${conversationId}`)
    .digest("hex")
    .slice(0, 32);
  return `openbizcrm-${digest}`;
}

/**
 * Bangun URL ruang Jitsi lengkap, atau `null` bila Jitsi belum dikonfigurasi.
 */
export function buildJitsiMeetingUrl(
  config: JitsiConfig,
  orgId: string,
  conversationId: string,
  roomSecret?: string | null,
  env: Record<string, string | undefined> = process.env,
): string | null {
  if (!config.configured) return null;
  const room = buildJitsiRoomName(orgId, conversationId, roomSecret, env);
  return `${config.baseUrl}/${encodeURIComponent(room)}`;
}

/**
 * Konfigurasi serializable siap dikirim dari Server Component ke Client Component.
 */
export function resolveJitsiClientConfig(
  orgId: string,
  conversationId: string,
  env: Record<string, string | undefined> = process.env,
  roomSecret?: string | null,
): JitsiClientConfig {
  const config = resolveJitsiConfig(env);
  const roomName = buildJitsiRoomName(orgId, conversationId, roomSecret, env);
  if (!config.configured) {
    return { configured: false, meetingUrl: null, roomName };
  }
  return {
    configured: true,
    meetingUrl: `${config.baseUrl}/${encodeURIComponent(roomName)}`,
    roomName,
  };
}
