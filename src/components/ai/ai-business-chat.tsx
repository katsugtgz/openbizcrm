"use client";

import React from "react";
import { Bot, Loader2, SendHorizontal } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";

interface ChatEntry {
  id: string;
  role: "user" | "assistant";
  content: string;
}

function ChatMessageList({ chatMessages }: { chatMessages: ChatEntry[] }) {
  if (chatMessages.length === 0) {
    return (
      <div className="flex h-48 flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
        <Bot className="size-7 opacity-40" aria-hidden="true" />
        <p>Mulai percakapan dengan menulis pertanyaan bisnis Anda di bawah.</p>
      </div>
    );
  }

  return (
    <>
      {chatMessages.map((m) => (
        <div
          key={m.id}
          className={`flex ${
            m.role === "user" ? "justify-end" : "justify-start"
          }`}
        >
          <div
            className={`max-w-[82%] whitespace-pre-wrap rounded-2xl border px-4 py-2.5 text-sm leading-relaxed ${
              m.role === "user"
                ? "border-chat-outgoing-border bg-chat-outgoing-bg text-chat-outgoing-fg"
                : "border-border bg-muted/40 text-foreground"
            }`}
          >
            {m.content}
          </div>
        </div>
      ))}
    </>
  );
}

export function AiBusinessChat({
  aiConfigured,
  monthSummary,
}: {
  aiConfigured: boolean;
  monthSummary: string;
}) {
  // Conversation ID is never rendered; keep it in a ref to avoid extra rerenders.
  const conversationIdRef = React.useRef<string | null>(null);
  const sendingRef = React.useRef(false);
  const [chatMessages, setChatMessages] = React.useState<ChatEntry[]>([]);
  const [chatInput, setChatInput] = React.useState("");
  const [chatSending, setChatSending] = React.useState(false);

  async function sendChat(rawMessage: string) {
    const message = rawMessage.trim();
    if (!message || sendingRef.current || chatSending) return;
    sendingRef.current = true;
    setChatSending(true);
    const localId = `u-${Date.now()}`;
    setChatMessages((prev) => [
      ...prev,
      { id: localId, role: "user", content: message },
    ]);
    setChatInput("");
    try {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message,
          ...(conversationIdRef.current
            ? { conversationId: conversationIdRef.current }
            : {}),
        }),
      });
      if (!res.ok) {
        const errJson = (await res.json().catch(() => ({}))) as {
          conversationId?: string;
          error?: string;
        };
        // M23: Persist server-returned conversationId BEFORE error exit so
        // 409/502 retries reuse the same conversation instead of orphaning it.
        if (errJson.conversationId) {
          conversationIdRef.current = errJson.conversationId;
        }
        setChatMessages((prev) => prev.filter((m) => m.id !== localId));
        setChatInput((cur) => (cur ? cur : message));
        toast.error(errJson.error ?? "Gagal memanggil Asisten AI.");
        return;
      }
      const json = (await res.json()) as {
        conversationId?: string;
        reply?: string;
      };
      if (json.conversationId) {
        conversationIdRef.current = json.conversationId;
      }
      if (json.reply) {
        setChatMessages((prev) => [
          ...prev,
          { id: `a-${Date.now()}`, role: "assistant", content: json.reply! },
        ]);
      }
    } catch {
      setChatMessages((prev) => prev.filter((m) => m.id !== localId));
      setChatInput((cur) => (cur ? cur : message));
      toast.error("Gagal menghubungi server AI.");
    } finally {
      sendingRef.current = false;
      setChatSending(false);
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
      <Card className="flex min-h-[420px] flex-col">
        <CardHeader className="border-b border-border pb-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">
                Asisten Bisnis OpenBizCRM
              </CardTitle>
              <CardDescription>
                Tanyakan performa penjualan, faktur, atau ringkasan operasional
                bulan ini.
              </CardDescription>
            </div>
            <Badge variant={aiConfigured ? "success" : "warning"} dot>
              {aiConfigured ? "Gateway Siap" : "Belum Dikonfigurasi"}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="flex flex-1 flex-col justify-between gap-4 pt-4">
          <div className="flex-1 space-y-3 overflow-y-auto pr-1">
            <ChatMessageList chatMessages={chatMessages} />
          </div>

          <form
            action={() => void sendChat(chatInput)}
            className="flex items-center gap-2"
          >
            <Input
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="Contoh: Bagaimana ringkasan penjualan POS & faktur bulan ini?"
              aria-label="Pertanyaan untuk Asisten AI"
              disabled={chatSending}
            />
            <Button type="submit" disabled={chatSending || !chatInput.trim()}>
              {chatSending ? (
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <SendHorizontal className="size-4" aria-hidden="true" />
              )}
              <span>Kirim</span>
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card className="h-fit">
        <CardHeader>
          <CardTitle className="text-sm">Konteks Bulan Ini</CardTitle>
          <CardDescription>
            Ringkasan data org yang disertakan pada prompt Asisten AI.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <pre className="whitespace-pre-wrap rounded-xl border border-border bg-muted/35 p-3 font-sans text-xs leading-relaxed text-muted-foreground">
            {monthSummary}
          </pre>
        </CardContent>
      </Card>
    </div>
  );
}
