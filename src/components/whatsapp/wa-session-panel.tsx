"use client";

import React from "react";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { renderQrSvg } from "@/lib/whatsapp/qr-svg";
import type { WaSessionApiPayload } from "@/app/api/whatsapp/session/route";
import { Card, CardContent } from "@/components/ui/card";
import {
  WaConnectionDetailsCard,
  WaQrStatusBox,
  WaSessionHeader,
} from "./wa-session-views";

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
  const busyActionRef = React.useRef<"request_qr" | "disconnect" | null>(null);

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

  const pullSession = React.useCallback(async (silent: boolean) => {
    const seq = ++reqSeqRef.current;
    pollAbortRef.current?.abort();
    const ac = new AbortController();
    pollAbortRef.current = ac;
    try {
      const res = await fetch("/api/whatsapp/session", {
        method: "GET",
        cache: "no-store",
        signal: ac.signal,
      });
      if (seq !== reqSeqRef.current) return;
      if (!res.ok) {
        const errJson = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        if (!silent) {
          toast.error(errJson.error ?? "Gagal memuat status sesi WA.");
        }
        return;
      }
      const json = (await res.json()) as WaSessionApiPayload;
      if (seq !== reqSeqRef.current) return;
      setState(json);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (seq !== reqSeqRef.current) return;
      if (!silent) toast.error("Gagal menghubungi server.");
    }
  }, []);

  const handleManualRefresh = React.useCallback(async () => {
    if (busyActionRef.current) return;
    setLoading(true);
    try {
      await pullSession(false);
    } finally {
      setLoading(false);
    }
  }, [pullSession]);

  React.useEffect(() => {
    if (state.status !== "qr" && state.status !== "connecting") return;
    const id = setInterval(() => {
      if (!document.hidden && busyAction === null) void pullSession(true);
    }, 5000);
    return () => clearInterval(id);
  }, [state.status, busyAction, pullSession]);

  async function runAction(action: "request_qr" | "disconnect") {
    if (busyActionRef.current) return;
    busyActionRef.current = action;
    const seq = ++reqSeqRef.current;
    pollAbortRef.current?.abort();
    setBusyAction(action);
    try {
      const res = await fetch("/api/whatsapp/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (seq !== reqSeqRef.current) return;
      if (!res.ok) {
        const errJson = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        toast.error(errJson.error ?? "Aksi sesi WhatsApp gagal.");
        return;
      }
      const json = (await res.json()) as WaSessionApiPayload;
      if (seq !== reqSeqRef.current) return;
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
      busyActionRef.current = null;
      setBusyAction(null);
    }
  }

  return (
    <Card>
      <WaSessionHeader
        status={state.status}
        loading={loading}
        busyAction={busyAction}
        onRefresh={() => void handleManualRefresh()}
        onRunAction={(action) => void runAction(action)}
      />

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
          <WaConnectionDetailsCard
            status={state.status}
            phone={state.phone}
            updatedAt={state.updatedAt}
          />
          <WaQrStatusBox status={state.status} qrDataUri={qrDataUri} />
        </div>
      </CardContent>
    </Card>
  );
}
