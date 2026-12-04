"use client";

import React from "react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { MessageSquare, SendHorizontal } from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { VoicePlayer } from "@/components/chat/voice-player";
import { VoiceRecorder } from "@/components/chat/voice-recorder";
import {
  JitsiMeetingPanel,
  JitsiMeetingTrigger,
} from "@/components/chat/jitsi-meeting-panel";
import type { JitsiClientConfig } from "@/lib/chat/jitsi";
import { sendMessageAction } from "./actions";

export interface ChatMessageView {
  id: string;
  name: string;
  body: string;
  at: string;
  dateLabel?: string;
  timeLabel?: string;
  mine: boolean;
  /** Terisi bila pesan membawa voice note + R2 terkonfigurasi. */
  voiceUrl?: string;
  voiceDurationSec?: number;
}

/**
 * Ruang pesan satu percakapan dengan permukaan balon chat membulat ala AstryX.
 */
export function ChatRoom({
  conversationId,
  title,
  subtitle,
  jitsi,
  messages,
}: {
  conversationId: string;
  title?: string;
  subtitle?: string;
  jitsi?: JitsiClientConfig;
  messages: ChatMessageView[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [draft, setDraft] = React.useState("");
  const [meetingOpen, setMeetingOpen] = React.useState(false);
  const resolvedJitsi: JitsiClientConfig = jitsi ?? {
    configured: false,
    meetingUrl: null,
    roomName: "",
  };
  const listRef = React.useRef<HTMLUListElement>(null);
  const initializedConvRef = React.useRef<string | null>(null);
  const lastMsgIdRef = React.useRef<string | undefined>(undefined);
  // Apakah pembaca masih di dasar. Diukur saat pengguna menggulir, bukan di
  // layout effect: di sana pesan baru sudah masuk daftar, jadi jarak ke dasar
  // sama dengan tinggi pesan baru dan pesan yang tinggi tidak pernah diikuti.
  const stickToBottomRef = React.useRef(true);

  React.useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const last = messages[messages.length - 1];
    const isInitialForConv = initializedConvRef.current !== conversationId;
    const hasNewLastMsg = last?.id !== lastMsgIdRef.current;
    const nearBottom = stickToBottomRef.current;

    if (isInitialForConv || (hasNewLastMsg && (last?.mine || nearBottom))) {
      el.scrollTop = el.scrollHeight;
    }
    initializedConvRef.current = conversationId;
    lastMsgIdRef.current = last?.id;
  }, [conversationId, messages]);

  React.useEffect(() => {
    const el = listRef.current;
    // jsdom tidak punya ResizeObserver.
    if (!el || typeof ResizeObserver === "undefined") return;
    // Kotak daftar berubah ukuran tanpa event scroll (keyboard menutup,
    // jendela membesar): begitu isinya muat, pembaca berada di dasar. Tanpa
    // ini ukuran terakhir yang tersimpan bisa masih "jauh dari dasar" saat
    // pesan berikutnya membuat daftar meluber lagi.
    const observer = new ResizeObserver(() => {
      if (el.scrollHeight <= el.clientHeight) {
        stickToBottomRef.current = true;
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  React.useEffect(() => {
    const id = setInterval(() => {
      if (document.hidden) return;
      router.refresh();
    }, 5000);
    const onVisible = () => {
      if (!document.hidden) router.refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [router]);

  const draftKey = React.useRef<string>("");
  const draftText = React.useRef<string>("");
  const sendingRef = React.useRef(false);
  React.useEffect(() => {
    if (!draftKey.current) draftKey.current = newClientMsgId();
  }, []);

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // M19: In-flight guard prevents duplicate submissions while sending.
    if (sendingRef.current || pending) return;
    const body = draft;
    if (!body.trim()) return;
    const fd = new FormData();
    fd.set("conversationId", conversationId);
    fd.set("body", body);
    if (draftText.current !== "" && body !== draftText.current) {
      draftKey.current = newClientMsgId();
    }
    draftText.current = body;
    fd.set("clientMsgId", draftKey.current);
    sendingRef.current = true;
    startTransition(async () => {
      try {
        const result = await sendMessageAction(fd);
        if (!result.ok) {
          toast.error(result.error ?? "Gagal mengirim.");
          return;
        }
        // M19: Only clear draft if the user did not type new text while in-flight.
        setDraft((current) => (current === body ? "" : current));
        draftText.current = "";
        draftKey.current = newClientMsgId();
        router.refresh();
      } catch {
        toast.error("Gagal mengirim pesan. Periksa koneksi Anda.");
      } finally {
        sendingRef.current = false;
      }
    });
  }

  return (
    <div className="flex h-[calc(100dvh-24.5rem)] min-h-[290px] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-elevation-low md:h-[calc(100dvh-13.5rem)] md:min-h-[480px]">
      {(title || jitsi) && (
        <div className="flex items-center justify-between gap-2 border-b border-border bg-card px-4 py-2.5 sm:px-5 sm:py-3.5">
          <div className="min-w-0">
            {title && (
              <h2 className="truncate font-heading text-sm font-semibold text-foreground">
                {title}
              </h2>
            )}
            {subtitle && (
              <p className="text-xs text-muted-foreground">{subtitle}</p>
            )}
          </div>
          <JitsiMeetingTrigger
            open={meetingOpen}
            onToggle={() => setMeetingOpen((v) => !v)}
          />
        </div>
      )}

      <JitsiMeetingPanel
        jitsi={resolvedJitsi}
        open={meetingOpen}
        onClose={() => setMeetingOpen(false)}
      />

      <ul
        ref={listRef}
        aria-label="Pesan"
        onScroll={(e) => {
          const el = e.currentTarget;
          stickToBottomRef.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < 120;
        }}
        className="flex-1 space-y-3 overflow-y-auto scroll-pb-4 bg-muted/45 p-3.5 sm:space-y-3.5 sm:p-5 dark:bg-background/50"
      >
        {messages.length === 0 && (
          <li className="flex h-full flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
            <MessageSquare className="size-6 opacity-50" aria-hidden="true" />
            <span>Belum ada pesan. Mulai obrolan di bawah.</span>
          </li>
        )}
        {messages.map((m, idx) => {
          const prevDate = idx > 0 ? messages[idx - 1].dateLabel : undefined;
          const showDateDivider = m.dateLabel && m.dateLabel !== prevDate;
          const timeText = m.timeLabel ?? m.at;
          return (
            <React.Fragment key={m.id}>
              {showDateDivider && (
                <li className="flex justify-center py-1">
                  <span className="rounded-full border border-border bg-card px-3 py-0.5 text-[11px] font-medium text-muted-foreground shadow-2xs">
                    {m.dateLabel}
                  </span>
                </li>
              )}
              <li
                className={cn(
                  "flex flex-col gap-1",
                  m.mine ? "items-end" : "items-start",
                )}
              >
                <p className="px-1 text-[11px] text-muted-foreground tabular-nums">
                  {!m.mine && (
                    <>
                      <span className="font-medium text-foreground/85">
                        {m.name}
                      </span>{" "}
                      ·{" "}
                    </>
                  )}
                  <time title={m.at}>{timeText}</time>
                </p>
                {m.voiceUrl ? (
                  <VoicePlayer
                    src={m.voiceUrl}
                    durationSec={m.voiceDurationSec ?? 0}
                  />
                ) : (
                  <p
                    className={cn(
                      "max-w-[78%] whitespace-pre-wrap rounded-[20px] border px-4 py-2.5 text-left text-sm leading-relaxed shadow-2xs",
                      m.mine
                        ? "rounded-br-md border-chat-outgoing-border bg-chat-outgoing-bg text-chat-outgoing-fg"
                        : "rounded-bl-md border-border-strong/75 bg-card text-card-foreground dark:border-border-strong/75 dark:bg-secondary/90",
                    )}
                  >
                    {m.body}
                  </p>
                )}
              </li>
            </React.Fragment>
          );
        })}
      </ul>

      <form
        onSubmit={submit}
        className="flex items-center gap-2 border-t border-border bg-card p-2.5 sm:p-3"
      >
        <Input
          name="body"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          aria-label="Tulis pesan"
          placeholder="Tulis pesan…"
          autoComplete="off"
          required
          className="rounded-full px-4"
        />
        <VoiceRecorder
          conversationId={conversationId}
          onSent={() => router.refresh()}
        />
        <Button
          type="submit"
          disabled={pending || draft.trim().length === 0}
          className="rounded-full px-4"
        >
          <SendHorizontal className="size-4" aria-hidden="true" />
          <span>{pending ? "Mengirim…" : "Kirim"}</span>
        </Button>
      </form>
    </div>
  );
}

function newClientMsgId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  );
}
