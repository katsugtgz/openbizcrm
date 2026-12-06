"use client";

import { AlertTriangle, Bot, Sparkles } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AiBusinessChat } from "./ai-business-chat";
import { AiMeetingRecap } from "./ai-meeting-recap";
import type { SerializedMeetingRecap } from "./ai-recap-history";

export type { SerializedMeetingRecap };

export function AiAssistantPanel({
  aiConfigured,
  monthSummary,
  initialRecaps,
}: {
  aiConfigured: boolean;
  monthSummary: string;
  initialRecaps: SerializedMeetingRecap[];
}) {
  return (
    <div className="space-y-4">
      {!aiConfigured && (
        <div className="flex items-start gap-2.5 rounded-xl border border-status-warning-border/75 bg-status-warning-bg px-4 py-3 text-sm text-status-warning-fg">
          <AlertTriangle
            className="mt-0.5 size-4 shrink-0"
            aria-hidden="true"
          />
          <div className="space-y-0.5">
            <p className="font-medium">
              Gateway AI (AI_GATEWAY_URL) belum dikonfigurasi
            </p>
            <p className="text-xs leading-relaxed opacity-90">
              Set <code>AI_GATEWAY_URL</code> (endpoint OpenAI-compatible HTTPS)
              dan opsional <code>AI_GATEWAY_API_KEY</code> untuk mengaktifkan
              Asisten Bisnis dan Rekap Rapat AI otomatis. Dikte browser serta
              impor berkas <code>.txt</code>/<code>.vtt</code> tetap tersedia.
            </p>
          </div>
        </div>
      )}

      <Tabs defaultValue="chat" className="space-y-4">
        <TabsList>
          <TabsTrigger value="chat" className="gap-1.5">
            <Bot className="size-3.5" aria-hidden="true" />
            <span>Asisten Bisnis</span>
          </TabsTrigger>
          <TabsTrigger value="recap" className="gap-1.5">
            <Sparkles className="size-3.5" aria-hidden="true" />
            <span>Rekap Rapat AI</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="chat" className="space-y-4">
          <AiBusinessChat
            aiConfigured={aiConfigured}
            monthSummary={monthSummary}
          />
        </TabsContent>

        <TabsContent value="recap" className="space-y-5">
          <AiMeetingRecap initialRecaps={initialRecaps} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
