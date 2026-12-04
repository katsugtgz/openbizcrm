"use client";

import React from "react";
import Image from "next/image";
import {
  AlertTriangle,
  Loader2,
  Phone,
  PowerOff,
  QrCode,
  RefreshCw,
  Wifi,
  WifiOff,
} from "lucide-react";
import { toast } from "sonner";
import { renderQrSvg } from "@/lib/whatsapp/qr-svg";
import type { WaSessionApiPayload } from "@/app/api/whatsapp/session/route";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

const STATUS_META: Record<
  WaSessionApiPayload["status"],
  {
    label: string;
    variant: "neutral" | "warning" | "info" | "success";
  }
> = {
  disconnected: { label: "Terputus", variant: "neutral" },
  qr: { label: "Menunggu Scan QR", variant: "warning" },
  connecting: { label: "Menghubungkan", variant: "info" },
  connected: { label: "Terhubung", variant: "success" },
};

/**
 * Panel manajemen sesi WhatsApp org (Admin/Owner):
 * menampilkan status koneksi, status worker, QR code ISO/IEC 18004 scannable
 * (dibangun in-process lewat `qrcode`), serta tombol pairing & putuskan sesi.
 */
export function WaSessionPanel({
  initialSession,
}: {
  initialSession: WaSessionApiPayload;
}) {
  const [state, setState] = React.useState<WaSessionApiPayload>(initialSession);
  const [qrState, setQrState] = React.useState<{
    payload: string;
    uri: string;
  } | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [busyAction, setBusyAction] = React.useState<
    "request_qr" | "disconnect" | null
  >(null);
  // H7: Monotonic generation prevents an older in-flight GET poll from
  // overwriting newer POST state (e.g. disconnect -> stale GET returns qr).
  const reqSeqRef = React.useRef(0);
  const pollAbortRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => {
    return () => {
      reqSeqRef.current += 1;
      pollAbortRef.current?.abort();
    };
  }, []);

  const activeQrPayload =
    state.status === "qr" && state.qrCode ? state.qrCode : null;

  React.useEffect(() => {
    if (!activeQrPayload) return;
    let cancelled = false;
    renderQrSvg(activeQrPayload)
      .then((svg) => {
        if (!cancelled) {
          setQrState({
            payload: activeQrPayload,
            uri: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
          });
        }
      })
      .catch(() => {
        if (!cancelled) setQrState(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeQrPayload]);

  const qrDataUri =
    activeQrPayload && qrState?.payload === activeQrPayload
      ? qrState.uri
      : null;

  const refresh = React.useCallback(async (silent = false) => {
    const seq = ++reqSeqRef.current;
    pollAbortRef.current?.abort();
    const ac = new AbortController();
    pollAbortRef.current = ac;
    if (!silent) setLoading(true);
    try {
      const res = await fetch("/api/whatsapp/session", {
        method: "GET",
        cache: "no-store",
        signal: ac.signal,
      });
      const json = (await res.json()) as WaSessionApiPayload & {
        error?: string;
      };
      if (seq !== reqSeqRef.current) return;
      if (!res.ok) {
        if (!silent) toast.error(json.error ?? "Gagal memuat status sesi WA.");
        return;
      }
      setState(json);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (seq !== reqSeqRef.current) return;
      if (!silent) toast.error("Gagal menghubungi server.");
    } finally {
      if (!silent && seq === reqSeqRef.current) setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (state.status !== "qr" && state.status !== "connecting") return;
    const id = setInterval(() => {
      if (!document.hidden && busyAction === null) void refresh(true);
    }, 5000);
    return () => clearInterval(id);
  }, [state.status, busyAction, refresh]);

  async function runAction(action: "request_qr" | "disconnect") {
    const seq = ++reqSeqRef.current;
    pollAbortRef.current?.abort();
    setBusyAction(action);
    try {
      const res = await fetch("/api/whatsapp/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const json = (await res.json()) as WaSessionApiPayload & {
        error?: string;
      };
      if (seq !== reqSeqRef.current) return;
      if (!res.ok) {
        toast.error(json.error ?? "Aksi sesi WhatsApp gagal.");
        return;
      }
      setState(json);
      toast.success(
        action === "disconnect"
          ? "Sesi WhatsApp diputuskan."
          : "Permintaan pairing QR dikirim.",
      );
    } catch {
      if (seq === reqSeqRef.current) {
        toast.error("Gagal menghubungi server.");
      }
    } finally {
      if (seq === reqSeqRef.current) setBusyAction(null);
    }
  }

  const meta = STATUS_META[state.status];

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-base">
              Sesi WhatsApp Organisasi
            </CardTitle>
            <Badge variant={meta.variant} dot>
              {meta.label}
            </Badge>
          </div>
          <CardDescription>
            Kelola koneksi worker Baileys untuk notifikasi slip gaji, presensi,
            penalti, dan pengumuman tim.
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void refresh(false)}
            disabled={loading || busyAction !== null}
          >
            <RefreshCw
              className={`size-3.5 ${loading ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            <span>Muat Ulang Status</span>
          </Button>
          {state.status === "disconnected" ? (
            <Button
              type="button"
              size="sm"
              onClick={() => void runAction("request_qr")}
              disabled={busyAction !== null}
            >
              {busyAction === "request_qr" ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <QrCode className="size-3.5" aria-hidden="true" />
              )}
              <span>Mulai Pairing QR</span>
            </Button>
          ) : (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => void runAction("disconnect")}
              disabled={busyAction !== null}
            >
              {busyAction === "disconnect" ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <PowerOff className="size-3.5" aria-hidden="true" />
              )}
              <span>Putuskan Sesi</span>
            </Button>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {!state.workerConfigured && (
          <div className="flex items-start gap-2.5 rounded-xl border border-status-warning-border/75 bg-status-warning-bg px-3.5 py-2.5 text-xs text-status-warning-fg">
            <AlertTriangle
              className="mt-0.5 size-4 shrink-0"
              aria-hidden="true"
            />
            <div className="space-y-0.5">
              <p className="font-medium">
                Worker WhatsApp belum aktif di server ini
              </p>
              <p className="leading-relaxed opacity-90">{state.workerHint}</p>
            </div>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2 rounded-xl border border-border bg-muted/35 p-3.5 text-sm">
            <p className="text-xs font-medium text-muted-foreground uppercase">
              Detail Koneksi
            </p>
            <div className="flex items-center gap-2 text-foreground">
              {state.status === "connected" ? (
                <Wifi
                  className="size-4 text-status-success-fg"
                  aria-hidden="true"
                />
              ) : (
                <WifiOff
                  className="size-4 text-muted-foreground"
                  aria-hidden="true"
                />
              )}
              <span>Status: {meta.label}</span>
            </div>
            <div className="flex items-center gap-2 text-muted-foreground">
              <Phone className="size-4" aria-hidden="true" />
              <span>
                Nomor terhubung:{" "}
                <strong className="font-medium text-foreground">
                  {state.phone ?? "Belum ada"}
                </strong>
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              Diperbarui:{" "}
              {new Date(state.updatedAt).toLocaleString("id-ID", {
                timeZone: "Asia/Jakarta",
              })}{" "}
              WIB
            </p>
          </div>

          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-muted/20 p-4 text-center">
            {state.status === "qr" && qrDataUri ? (
              <div className="flex flex-col items-center gap-2">
                <Image
                  src={qrDataUri}
                  alt="Kode QR Pairing WhatsApp"
                  width={192}
                  height={192}
                  unoptimized
                  className="size-48 rounded-lg border border-border bg-white p-2"
                />
                <p className="text-xs text-muted-foreground">
                  Buka WhatsApp &gt; Perangkat Tertaut &gt; Tautkan Perangkat,
                  lalu pindai kode QR di atas.
                </p>
              </div>
            ) : state.status === "qr" ? (
              <div className="space-y-1.5 py-6 text-xs text-muted-foreground">
                <QrCode
                  className="mx-auto size-8 opacity-50"
                  aria-hidden="true"
                />
                <p className="font-medium text-foreground">
                  Menunggu payload QR dari worker…
                </p>
                <p>
                  Pastikan proses <code>bun run wa:worker</code> berjalan untuk
                  organisasi ini. Halaman memuat ulang status otomatis tiap 5
                  detik.
                </p>
              </div>
            ) : state.status === "connected" ? (
              <div className="space-y-1 py-6 text-xs text-muted-foreground">
                <Wifi
                  className="mx-auto size-8 text-status-success-fg"
                  aria-hidden="true"
                />
                <p className="font-medium text-foreground">
                  WhatsApp siap mengirim notifikasi
                </p>
                <p>
                  Notifikasi pengumuman dan HR akan masuk antrean outbox secara
                  otomatis.
                </p>
              </div>
            ) : state.status === "connecting" ? (
              <div className="space-y-1.5 py-6 text-xs text-muted-foreground">
                <Loader2
                  className="mx-auto size-7 animate-spin"
                  aria-hidden="true"
                />
                <p className="font-medium text-foreground">
                  Sedang menyambungkan sesi WhatsApp…
                </p>
              </div>
            ) : (
              <div className="space-y-1 py-6 text-xs text-muted-foreground">
                <QrCode
                  className="mx-auto size-8 opacity-40"
                  aria-hidden="true"
                />
                <p className="font-medium text-foreground">Sesi belum aktif</p>
                <p>
                  Klik &ldquo;Mulai Pairing QR&rdquo; saat worker aktif untuk
                  menautkan nomor WhatsApp organisasi.
                </p>
              </div>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
