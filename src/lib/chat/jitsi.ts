/**
 * Konfigurasi & builder URL Jitsi Meet untuk fitur Video Meeting di Obrolan
 * (Story 64). Murni tanpa I/O atau jaringan — bila JITSI_DOMAIN tidak disetel,
 * aplikasi tetap berjalan normal tanpa menerbitkan request keluar.
 */

export type JitsiConfig =
  { configured: false } | { configured: true; domain: string; baseUrl: string };

export type JitsiClientConfig =
  | { configured: false; meetingUrl: null; roomName: string }
  | { configured: true; meetingUrl: string; roomName: string };

const SAFE_HOSTNAME_RE = /^[a-z0-9.-]+$/i;

/**
 * Resolve konfigurasi Jitsi dari environment.
 * Tidak pernah melempar error: nilai kosong atau tidak valid => `{ configured: false }`.
 */
export function resolveJitsiConfig(
  env: Record<string, string | undefined> = process.env,
): JitsiConfig {
  const raw = (env.JITSI_DOMAIN ?? env.NEXT_PUBLIC_JITSI_DOMAIN ?? "").trim();
  if (!raw || /\s/.test(raw)) {
    return { configured: false };
  }

  // Tolak skema berbahaya secara eksplisit sebelum menambahkan https://
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^https?:\/\//i.test(raw)) {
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

  const hostname = parsed.hostname;
  if (!hostname || !SAFE_HOSTNAME_RE.test(hostname)) {
    return { configured: false };
  }
  if (hostname.toLowerCase() !== "localhost" && !hostname.includes(".")) {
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

function slugFragment(value: string, fallback: string): string {
  const clean = value.toLowerCase().replace(/[^a-z0-9]/g, "");
  return (clean || fallback).slice(0, 8);
}

/**
 * Nama ruang rapat Jitsi yang deterministik & aman untuk URL per (orgId, conversationId).
 */
export function buildJitsiRoomName(
  orgId: string,
  conversationId: string,
): string {
  return `openbizcrm-${slugFragment(orgId, "org")}-${slugFragment(conversationId, "room")}`;
}

/**
 * Bangun URL ruang Jitsi lengkap, atau `null` bila Jitsi belum dikonfigurasi.
 */
export function buildJitsiMeetingUrl(
  config: JitsiConfig,
  orgId: string,
  conversationId: string,
): string | null {
  if (!config.configured) return null;
  const room = buildJitsiRoomName(orgId, conversationId);
  return `${config.baseUrl}/${encodeURIComponent(room)}`;
}

/**
 * Konfigurasi serializable siap dikirim dari Server Component ke Client Component.
 */
export function resolveJitsiClientConfig(
  orgId: string,
  conversationId: string,
  env: Record<string, string | undefined> = process.env,
): JitsiClientConfig {
  const config = resolveJitsiConfig(env);
  const roomName = buildJitsiRoomName(orgId, conversationId);
  if (!config.configured) {
    return { configured: false, meetingUrl: null, roomName };
  }
  return {
    configured: true,
    meetingUrl: `${config.baseUrl}/${encodeURIComponent(roomName)}`,
    roomName,
  };
}
