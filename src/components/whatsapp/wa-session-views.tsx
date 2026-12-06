"use client";

import Image from "next/image";
import {
  Loader2,
  Phone,
  PowerOff,
  QrCode,
  RefreshCw,
  Wifi,
  WifiOff,
} from "lucide-react";
import type { WaSessionApiPayload } from "@/app/api/whatsapp/session/route";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const WA_STATUS_META: Record<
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

export function WaSessionHeader({
  status,
  loading,
  busyAction,
  onRefresh,
  onRunAction,
}: {
  status: WaSessionApiPayload["status"];
  loading: boolean;
  busyAction: "request_qr" | "disconnect" | null;
  onRefresh: () => void;
  onRunAction: (action: "request_qr" | "disconnect") => void;
}) {
  const meta = WA_STATUS_META[status];
  return (
    <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-base">Sesi WhatsApp Organisasi</CardTitle>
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
          onClick={onRefresh}
          disabled={loading || busyAction !== null}
        >
          <RefreshCw
            className={`size-3.5 ${loading ? "animate-spin" : ""}`}
            aria-hidden="true"
          />
          <span>Muat Ulang Status</span>
        </Button>
        {status === "disconnected" ? (
          <Button
            type="button"
            size="sm"
            onClick={() => onRunAction("request_qr")}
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
            onClick={() => onRunAction("disconnect")}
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
  );
}

export function WaConnectionDetailsCard({
  status,
  phone,
  updatedAt,
}: {
  status: WaSessionApiPayload["status"];
  phone: string | null;
  updatedAt: string;
}) {
  const meta = WA_STATUS_META[status];
  return (
    <div className="space-y-2 rounded-xl border border-border bg-muted/35 p-3.5 text-sm">
      <p className="text-xs font-medium text-muted-foreground uppercase">
        Detail Koneksi
      </p>
      <div className="flex items-center gap-2 text-foreground">
        {status === "connected" ? (
          <Wifi className="size-4 text-status-success-fg" aria-hidden="true" />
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
            {phone ?? "Belum ada"}
          </strong>
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        Diperbarui:{" "}
        {new Date(updatedAt).toLocaleString("id-ID", {
          timeZone: "Asia/Jakarta",
        })}{" "}
        WIB
      </p>
    </div>
  );
}

function WaQrBoxBody({
  status,
  qrDataUri,
}: {
  status: WaSessionApiPayload["status"];
  qrDataUri: string | null;
}) {
  if (status === "qr" && qrDataUri) {
    return (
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
          Buka WhatsApp &gt; Perangkat Tertaut &gt; Tautkan Perangkat, lalu
          pindai kode QR di atas.
        </p>
      </div>
    );
  }
  if (status === "qr") {
    return (
      <div className="space-y-1.5 py-6 text-xs text-muted-foreground">
        <QrCode className="mx-auto size-8 opacity-50" aria-hidden="true" />
        <p className="font-medium text-foreground">
          Menunggu payload QR dari worker…
        </p>
        <p>
          Pastikan proses <code>bun run wa:worker</code> berjalan untuk
          organisasi ini. Halaman memuat ulang status otomatis tiap 5 detik.
        </p>
      </div>
    );
  }
  if (status === "connected") {
    return (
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
    );
  }
  if (status === "connecting") {
    return (
      <div className="space-y-1.5 py-6 text-xs text-muted-foreground">
        <Loader2 className="mx-auto size-7 animate-spin" aria-hidden="true" />
        <p className="font-medium text-foreground">
          Sedang menyambungkan sesi WhatsApp…
        </p>
      </div>
    );
  }
  return (
    <div className="space-y-1 py-6 text-xs text-muted-foreground">
      <QrCode className="mx-auto size-8 opacity-40" aria-hidden="true" />
      <p className="font-medium text-foreground">Sesi belum aktif</p>
      <p>
        Klik &ldquo;Mulai Pairing QR&rdquo; saat worker aktif untuk menautkan
        nomor WhatsApp organisasi.
      </p>
    </div>
  );
}

export function WaQrStatusBox({
  status,
  qrDataUri,
}: {
  status: WaSessionApiPayload["status"];
  qrDataUri: string | null;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-muted/20 p-4 text-center">
      <WaQrBoxBody status={status} qrDataUri={qrDataUri} />
    </div>
  );
}
