"use client";

import { CheckCircle2, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { formatDuration } from "./use-meeting-audio-recorder";

export interface SerializedMeetingRecap {
  id: string;
  title: string;
  summary: string;
  actionItems: string[];
  audioDurationSec: number | null;
  createdAt: string;
}

export function RecapHistoryList({
  recaps,
}: {
  recaps: SerializedMeetingRecap[];
}) {
  return (
    <div className="space-y-3">
      <h2 className="font-heading text-sm font-semibold text-foreground">
        Riwayat Rekap Rapat ({recaps.length})
      </h2>
      {recaps.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            Belum ada rekap rapat yang disimpan.
          </CardContent>
        </Card>
      ) : (
        recaps.map((recap) => (
          <Card key={recap.id}>
            <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div className="space-y-1">
                <CardTitle className="text-base">{recap.title}</CardTitle>
                <CardDescription>
                  {new Date(recap.createdAt).toLocaleString("id-ID", {
                    timeZone: "Asia/Jakarta",
                  })}{" "}
                  WIB
                  {recap.audioDurationSec !== null
                    ? ` · Durasi ${formatDuration(recap.audioDurationSec)}`
                    : ""}
                </CardDescription>
              </div>
              <Button asChild variant="outline" size="sm">
                <a href={`/api/ai/recap/${recap.id}/pdf`} download>
                  <Download className="size-3.5" aria-hidden="true" />
                  <span>Unduh PDF</span>
                </a>
              </Button>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <div className="whitespace-pre-wrap leading-relaxed text-foreground">
                {recap.summary}
              </div>
              {recap.actionItems.length > 0 && (
                <div className="rounded-xl border border-border bg-muted/30 p-3">
                  <p className="mb-1.5 text-xs font-semibold text-muted-foreground uppercase">
                    Tindak Lanjut
                  </p>
                  <ul className="space-y-1">
                    {recap.actionItems.map((item, idx) => (
                      <li
                        key={`${recap.id}-ai-${idx}`}
                        className="flex items-start gap-2 text-xs text-foreground"
                      >
                        <CheckCircle2
                          className="mt-0.5 size-3.5 shrink-0 text-status-success-fg"
                          aria-hidden="true"
                        />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </CardContent>
          </Card>
        ))
      )}
    </div>
  );
}
