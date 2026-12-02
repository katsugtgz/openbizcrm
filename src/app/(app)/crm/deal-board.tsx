"use client";

import React, { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { GripVertical } from "lucide-react";
import { toast } from "sonner";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import type { CrmDeal, CrmStage } from "@/lib/repos/crm-repo";
import { formatIDR, formatIDRTotal } from "@/lib/money";
import { Badge } from "@/components/ui/badge";
import { closeDealAction, moveDealAction } from "./actions";
import { stageJumpCoordinateGetter } from "./stage-jump";
import { cn } from "cn";

function normStageName(name: string): string {
  return name.trim().toLowerCase();
}

const OUTCOME_SURFACE: Record<string, string> = {
  won: "border-status-success-border bg-status-success-bg/55",
  lost: "border-status-error-border bg-status-error-bg/55",
  open: "border-border bg-card dark:bg-secondary/80",
};

const OPEN_STAGE_DOTS = [
  "bg-status-neutral-dot",
  "bg-status-info-dot",
  "bg-status-purple-dot",
  "bg-status-warning-dot",
  "bg-status-teal-dot",
] as const;

function stageDotColor(
  outcome: "won" | "lost" | "open",
  index: number,
): string {
  if (outcome === "won") return "bg-status-success-dot";
  if (outcome === "lost") return "bg-status-error-dot";
  return OPEN_STAGE_DOTS[index % OPEN_STAGE_DOTS.length];
}

interface BoardDeal extends CrmDeal {
  contactName?: string | null;
  companyName: string;
}

function DealCard({ deal }: { deal: BoardDeal }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: deal.id,
  });
  const surface = OUTCOME_SURFACE[deal.status] ?? OUTCOME_SURFACE.open;
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "group rounded-xl border p-2 shadow-elevation-low transition-all duration-150 hover:border-border-strong hover:shadow-elevation-med 2xl:p-3",
        surface,
        isDragging && "opacity-40",
      )}
    >
      <div className="flex items-start gap-0.5 2xl:gap-1">
        <button
          type="button"
          {...listeners}
          {...attributes}
          data-deal-grip={deal.id}
          aria-label={`Seret deal ${deal.title}`}
          aria-roledescription="Gagang seret kartu"
          className="-mt-0.5 -ml-1 inline-flex size-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing sm:-mt-0.5 sm:-ml-1.5 sm:size-6"
        >
          <GripVertical className="size-3.5" aria-hidden="true" />
        </button>
        <div className="min-w-0 flex-1">
          <Link
            href={`/crm/${deal.id}`}
            title={deal.title}
            className="line-clamp-2 min-w-0 rounded-xs text-[12.5px] leading-snug font-semibold text-foreground transition-colors hover:text-brand-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring 2xl:text-[13px]"
          >
            {deal.title}
          </Link>
          <p
            title={deal.companyName}
            className="mt-0.5 truncate text-[11px] text-muted-foreground 2xl:text-xs"
          >
            {deal.companyName}
          </p>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 border-t border-border/60 pt-2">
        <p className="font-heading text-xs font-semibold tabular-nums text-foreground 2xl:text-[13px]">
          {formatIDR(deal.value)}
        </p>
        {deal.status !== "open" && (
          <Badge
            variant={deal.status === "won" ? "success" : "destructive"}
            className="h-5 shrink-0 px-1.5 text-[11px]"
          >
            {deal.status === "won" ? "Menang" : "Kalah"}
          </Badge>
        )}
      </div>
    </div>
  );
}

function Column({
  stage,
  deals,
  index,
}: {
  stage: CrmStage;
  deals: BoardDeal[];
  index: number;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: stage.id });
  const normName = normStageName(stage.name);
  const outcome =
    normName === "close won"
      ? "won"
      : normName === "close lost"
        ? "lost"
        : "open";
  const stageTotal = deals.reduce((sum, d) => sum + d.value, 0);

  return (
    <div
      className="flex min-w-0 flex-col gap-2 rounded-2xl border border-border bg-muted/45 p-2 dark:bg-card/85 2xl:p-2.5"
      style={{ contentVisibility: "auto" }}
    >
      <div className="space-y-1.5 px-1 pt-0.5">
        <div className="flex min-h-[2.5em] items-start justify-between gap-1.5">
          <div className="flex min-w-0 items-start gap-1.5">
            <span
              aria-hidden="true"
              className={cn(
                "mt-1 size-2 shrink-0 rounded-full",
                stageDotColor(outcome, index),
              )}
            />
            <h3
              title={stage.name}
              className="line-clamp-2 min-h-[2.5em] font-heading text-[11px] leading-[1.25] font-semibold tracking-wide text-foreground uppercase"
            >
              {stage.name}
            </h3>
          </div>
          <Badge
            variant={
              deals.length === 0
                ? "neutral"
                : outcome === "won"
                  ? "success"
                  : outcome === "lost"
                    ? "destructive"
                    : "neutral"
            }
            className="h-5 shrink-0 px-2 tabular-nums"
          >
            {deals.length}
          </Badge>
        </div>
        <p className="text-xs font-medium tabular-nums text-muted-foreground">
          {deals.length > 0 ? formatIDRTotal(stageTotal) : "—"}
        </p>
      </div>

      <div
        ref={setNodeRef}
        className={cn(
          "flex min-h-[240px] flex-1 flex-col gap-2 rounded-xl p-1 transition-colors lg:min-h-[calc(100dvh-360px)]",
          isOver && "bg-brand-muted/50 ring-2 ring-brand/45",
        )}
      >
        {deals.map((deal) => (
          <DealCard key={deal.id} deal={deal} />
        ))}
        {deals.length === 0 && (
          <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-border/80 px-3 py-8 text-center text-xs text-muted-foreground">
            Belum ada deal
          </div>
        )}
      </div>
    </div>
  );
}

export function DealBoard({
  stages,
  deals,
}: {
  stages: CrmStage[];
  deals: BoardDeal[];
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const coordinateGetter = useMemo(
    () => stageJumpCoordinateGetter(stages.map((s) => s.id)),
    [stages],
  );
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter }),
  );

  const byStage = useMemo(() => {
    const map = new Map<string, BoardDeal[]>();
    for (const s of stages) map.set(s.id, []);
    for (const d of deals) {
      if (!map.has(d.stageId)) map.set(d.stageId, []);
      map.get(d.stageId)!.push(d);
    }
    return map;
  }, [stages, deals]);

  const activeDeal = activeId ? deals.find((d) => d.id === activeId) : null;

  // Setelah pindah tahap, refresh server memasang kartu ulang di kolom baru
  // dan tombol gagang yang tadi fokus ikut lepas. Pegang deal yang baru
  // berhasil dipindah, lalu fokuskan gagangnya begitu muncul di tahap tujuan.
  const boardRef = React.useRef<HTMLDivElement>(null);
  const focusTarget = React.useRef<{
    dealId: string;
    stageId: string;
  } | null>(null);
  React.useEffect(() => {
    const target = focusTarget.current;
    if (!target) return;
    const moved = deals.find((d) => d.id === target.dealId);
    if (moved?.stageId !== target.stageId) return;
    focusTarget.current = null;
    // Tombol lama yang lepas membuat fokus jatuh ke body. Kalau pengguna
    // sudah memindahkan fokus ke tempat lain sebelum refresh tiba (misalnya
    // mengangkat kartu lain), jangan tarik fokusnya kembali.
    if (document.activeElement !== document.body) return;
    const grip = Array.from(
      boardRef.current?.querySelectorAll<HTMLElement>("[data-deal-grip]") ?? [],
    ).find((el) => el.dataset.dealGrip === target.dealId);
    grip?.focus();
  }, [deals]);

  // Pembaca layar mendengar judul deal dan nama tahap, bukan id internal.
  const dealTitle = (id: string | number) =>
    deals.find((d) => d.id === String(id))?.title ?? "";
  const stageName = (id: string | number) =>
    stages.find((s) => s.id === String(id))?.name ?? "";

  function onDragStart(e: DragStartEvent) {
    setActiveId(String(e.active.id));
  }

  function onDragEnd(e: DragEndEvent) {
    setActiveId(null);
    const dealId = String(e.active.id);
    const stageId = e.over ? String(e.over.id) : null;
    if (!stageId) return;
    const deal = deals.find((d) => d.id === dealId);
    if (!deal || deal.stageId === stageId) return;
    const target = stages.find((s) => s.id === stageId);
    const targetName = target ? normStageName(target.name) : "";
    const closeOutcome =
      targetName === "close won"
        ? ("won" as const)
        : targetName === "close lost"
          ? ("lost" as const)
          : null;
    startTransition(async () => {
      try {
        const result = closeOutcome
          ? await closeDealAction(dealId, closeOutcome)
          : await moveDealAction(dealId, stageId);
        if (result.ok) {
          focusTarget.current = { dealId, stageId };
          toast.success(
            closeOutcome
              ? closeOutcome === "won"
                ? "Deal dimenangkan!"
                : "Deal ditandai kalah."
              : "Deal dipindahkan.",
          );
        } else {
          toast.error(
            result.error ??
              (closeOutcome
                ? "Gagal menutup deal."
                : "Gagal memindahkan deal."),
          );
        }
      } catch {
        toast.error(
          closeOutcome ? "Gagal menutup deal." : "Gagal memindahkan deal.",
        );
      }
    });
  }

  return (
    <DndContext
      id="crm-deal-board"
      sensors={sensors}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={() => setActiveId(null)}
      accessibility={{
        screenReaderInstructions: {
          draggable:
            "Tekan spasi untuk mengangkat kartu deal, panah untuk pindah tahap, spasi lagi untuk meletakkan, Escape untuk membatalkan.",
        },
        announcements: {
          onDragStart: ({ active }) => `Deal ${dealTitle(active.id)} diangkat.`,
          onDragOver: ({ over }) =>
            over ? `Di atas tahap ${stageName(over.id)}.` : undefined,
          onDragEnd: ({ active, over }) =>
            over
              ? `Deal ${dealTitle(active.id)} diletakkan di tahap ${stageName(over.id)}.`
              : undefined,
          onDragCancel: ({ active }) =>
            `Pemindahan deal ${dealTitle(active.id)} dibatalkan.`,
        },
      }}
    >
      <div
        ref={boardRef}
        className="grid grid-flow-col auto-cols-[minmax(228px,1fr)] gap-2 overflow-x-auto pb-2 xl:grid-flow-row xl:grid-cols-6 xl:overflow-x-visible 2xl:gap-2.5"
        aria-busy={pending}
        aria-label="Papan deal CRM"
      >
        {stages.map((stage, index) => (
          <Column
            key={stage.id}
            stage={stage}
            deals={byStage.get(stage.id) ?? []}
            index={index}
          />
        ))}
      </div>
      <DragOverlay>
        {activeDeal ? (
          <div
            className={cn(
              "rounded-xl border p-3.5 shadow-elevation-high",
              OUTCOME_SURFACE[activeDeal.status] ?? OUTCOME_SURFACE.open,
            )}
          >
            <p className="text-[13px] font-semibold text-foreground">
              {activeDeal.title}
            </p>
            <p className="mt-1 font-heading text-[13px] font-semibold tabular-nums text-foreground">
              {formatIDR(activeDeal.value)}
            </p>
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
