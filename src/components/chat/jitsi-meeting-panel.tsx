"use client";

import { ExternalLink, Video, VideoOff, X } from "lucide-react";
import type { JitsiClientConfig } from "@/lib/chat/jitsi";
import { Button } from "@/components/ui/button";

/**
 * Tombol pemicu Video Meeting di header ChatRoom.
 */
export function JitsiMeetingTrigger({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <Button
      type="button"
      variant={open ? "secondary" : "outline"}
      size="sm"
      onClick={onToggle}
      aria-expanded={open}
      className="shrink-0 gap-1.5 rounded-full"
    >
      <Video className="size-3.5" aria-hidden="true" />
      <span>Video Meeting</span>
    </Button>
  );
}

/**
 * Panel Video Meeting inline (Story 64).
 * Ketika `jitsi.configured === false`, hanya menampilkan panduan konfigurasi
 * dalam bahasa Indonesia tanpa memuat iframe, script, atau request jaringan apa pun.
 */
export function JitsiMeetingPanel({
  jitsi,
  open,
  onClose,
}: {
  jitsi: JitsiClientConfig;
  open: boolean;
  onClose: () => void;
}) {
  if (!open) return null;

  if (!jitsi.configured || !jitsi.meetingUrl) {
    return (
      <section
        aria-label="Status Video Meeting"
        className="flex items-start justify-between gap-3 border-b border-border bg-muted/60 px-4 py-3 text-sm sm:px-5"
      >
        <div className="flex items-start gap-2.5">
          <VideoOff
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <div className="space-y-0.5">
            <p className="font-medium text-foreground">
              Video meeting belum aktif
            </p>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Video meeting belum aktif: server Jitsi (JITSI_DOMAIN) belum
              dikonfigurasi. Obrolan teks dan voice note tetap berfungsi normal.
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onClose}
          aria-label="Tutup panel video meeting"
          className="size-7 shrink-0 rounded-full"
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      </section>
    );
  }

  return (
    <section
      aria-label="Ruang Video Meeting Jitsi"
      className="flex flex-col gap-2.5 border-b border-border bg-muted/40 p-3 sm:px-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">Jitsi Meet</span>
          <span className="rounded-md border border-border bg-background px-1.5 py-0.5 font-mono text-[11px]">
            {jitsi.roomName}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            asChild
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1 rounded-full px-2.5 text-xs"
          >
            <a
              href={jitsi.meetingUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              <ExternalLink className="size-3" aria-hidden="true" />
              <span>Buka di tab baru</span>
            </a>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            className="h-7 gap-1 rounded-full px-2.5 text-xs"
          >
            <X className="size-3" aria-hidden="true" />
            <span>Tutup</span>
          </Button>
        </div>
      </div>
      <iframe
        src={jitsi.meetingUrl}
        title="Video Meeting Jitsi"
        // react-doctor-disable-next-line react-doctor/iframe-missing-sandbox -- cross-origin JITSI_DOMAIN requires allow-scripts + allow-same-origin for WebRTC/XMPP; SOP isolates parent origin
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        allow="camera; microphone; fullscreen; display-capture; autoplay"
        className="h-64 w-full rounded-xl border border-border bg-background sm:h-72"
      />
    </section>
  );
}
