import Link from "next/link";
import { redirect } from "next/navigation";
import { MessageSquare, Users } from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { requireOrgRole } from "@/lib/org-scope";
import {
  listConversations,
  listMembers as listConvMembers,
  listMessages,
} from "@/lib/chat/service";
import { resolveJitsiClientConfig } from "@/lib/chat/jitsi";
import { listMembers } from "@/lib/repos/member-repo";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Card } from "@/components/ui/card";
import { ChatRoom } from "./chat-room";
import { NewChatDialogs } from "./new-chat-dialogs";
import { voiceAttachmentsForMessages } from "./voice";

export const metadata = { title: "Obrolan" };

const WIB_DATE_FMT = new Intl.DateTimeFormat("id-ID", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "Asia/Jakarta",
});

function formatWIB(date: Date): {
  full: string;
  dateLabel: string;
  timeLabel: string;
} {
  const shifted = new Date(date.getTime() + 7 * 60 * 60_000);
  const iso = shifted.toISOString();
  const timeLabel = iso.slice(11, 16);
  const dateLabel = WIB_DATE_FMT.format(date);
  return {
    full: `${iso.slice(0, 10)} ${timeLabel} WIB`,
    dateLabel,
    timeLabel,
  };
}

function directLabel(
  conversationId: string,
  othersByConv: Map<string, string[]>,
  nameById: Map<string, string>,
): string {
  for (const uid of othersByConv.get(conversationId) ?? []) {
    const name = nameById.get(uid);
    if (name) return name;
  }
  return "Percakapan langsung";
}

function initialsOf(name: string) {
  return (
    name
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() ?? "")
      .join("") || "C"
  );
}

export const instant = false;

export default async function ObrolanPage({
  searchParams,
}: {
  searchParams: Promise<{ c?: string }>;
}) {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  await requireOrgRole(ids.userId, ids.orgId, "member");
  const [{ c: requestedId }, conversations, members] = await Promise.all([
    searchParams,
    listConversations(ids.userId, ids.orgId),
    listMembers(ids.userId, ids.orgId),
  ]);
  const nameById = new Map(
    members.map((m) => [m.user.id, m.user.name ?? m.user.email]),
  );
  const directIds = new Set(
    conversations.filter((c) => c.kind === "direct").map((c) => c.id),
  );
  const othersByConv = new Map<string, string[]>();
  await Promise.all(
    [...directIds].map(async (convId) => {
      const ms = await listConvMembers(ids.userId, ids.orgId, convId);
      othersByConv.set(
        convId,
        ms.map((m) => m.userId).filter((u) => u !== ids.userId),
      );
    }),
  );
  const matched = requestedId
    ? conversations.find((c) => c.id === requestedId)
    : undefined;
  // M17: Pin the active conversation in `?c=` so 5s router.refresh() never
  // switches rooms and unmounts an active Jitsi call / draft / recording when
  // a newer conversation arrives at conversations[0].
  if (!matched && conversations.length > 0) {
    redirect(`/obrolan?c=${conversations[0].id}`);
  }
  const active = matched ?? null;
  const activeTitle = active
    ? active.kind === "group"
      ? (active.name ?? "Grup")
      : directLabel(active.id, othersByConv, nameById)
    : null;
  const activeSubtitle = active
    ? active.kind === "group"
      ? `${active.memberCount} anggota`
      : "Percakapan langsung"
    : undefined;

  const messages = active
    ? await listMessages(ids.userId, ids.orgId, active.id)
    : [];
  const voiceByMessage = active
    ? await voiceAttachmentsForMessages(
        ids.userId,
        ids.orgId,
        active.id,
        messages.map((m) => m.id),
      )
    : new Map<string, { url: string; durationSec: number }>();
  const jitsi = active
    ? resolveJitsiClientConfig(
        ids.orgId,
        active.id,
        process.env,
        active.meetingToken,
      )
    : undefined;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Ruang Kerja"
        title="Obrolan"
        description="Kolaborasi tim real-time melalui percakapan langsung, grup, dan voice note."
        actions={
          <NewChatDialogs
            meId={ids.userId}
            members={members
              .filter((m) => m.user.id !== ids.userId)
              .map((m) => ({
                id: m.user.id,
                label: m.user.name ?? m.user.email,
              }))}
          />
        }
      />

      <div className="grid gap-4 md:grid-cols-[280px_1fr] md:gap-5">
        <Card className="flex max-h-40 flex-col gap-0 overflow-hidden p-2 md:h-[calc(100dvh-13.5rem)] md:max-h-none md:min-h-[480px]">
          <p className="shrink-0 px-2.5 pt-1.5 pb-2 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
            Percakapan ({conversations.length})
          </p>
          <nav
            aria-label="Daftar percakapan"
            className="flex-1 space-y-1 overflow-y-auto"
          >
            {conversations.length === 0 && (
              <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                Belum ada percakapan.
              </p>
            )}
            {conversations.map((c) => {
              const label =
                c.kind === "group"
                  ? (c.name ?? "Grup")
                  : directLabel(c.id, othersByConv, nameById);
              const isSelected = active?.id === c.id;
              return (
                <Link
                  key={c.id}
                  href={`/obrolan?c=${c.id}`}
                  aria-current={isSelected ? "page" : undefined}
                  className={cn(
                    "flex items-center gap-3 rounded-xl px-2.5 py-2.5 text-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                    isSelected
                      ? "bg-accent font-medium text-accent-foreground shadow-2xs dark:bg-secondary dark:ring-1 dark:ring-border-strong/70"
                      : "text-foreground/90 hover:bg-accent/55",
                  )}
                >
                  <Avatar className="size-8 shrink-0 border border-border">
                    <AvatarFallback
                      className={cn(
                        "text-xs font-semibold",
                        c.kind === "group"
                          ? "bg-brand-muted text-brand-muted-foreground"
                          : "bg-muted text-foreground",
                      )}
                    >
                      {c.kind === "group" ? (
                        <Users className="size-3.5" aria-hidden="true" />
                      ) : (
                        initialsOf(label)
                      )}
                    </AvatarFallback>
                  </Avatar>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] font-medium">
                      {label}
                    </span>
                    <span className="block truncate text-[11px] text-muted-foreground">
                      {c.kind === "group"
                        ? `${c.memberCount} anggota`
                        : "Percakapan langsung"}
                    </span>
                  </span>
                </Link>
              );
            })}
          </nav>
        </Card>

        {active ? (
          <ChatRoom
            key={active.id}
            conversationId={active.id}
            title={activeTitle ?? "Obrolan"}
            subtitle={activeSubtitle}
            jitsi={jitsi}
            messages={messages.map((m) => {
              const ts = formatWIB(m.createdAt);
              return {
                id: m.id,
                name: nameById.get(m.userId) ?? "Anggota",
                body: m.body,
                at: ts.full,
                dateLabel: ts.dateLabel,
                timeLabel: ts.timeLabel,
                mine: m.userId === ids.userId,
                voiceUrl: voiceByMessage.get(m.id)?.url,
                voiceDurationSec: voiceByMessage.get(m.id)?.durationSec,
              };
            })}
          />
        ) : (
          <Card className="flex min-h-[440px] items-center justify-center p-6 md:h-[calc(100dvh-13.5rem)] md:min-h-[480px]">
            <EmptyState
              icon={MessageSquare}
              title="Belum ada percakapan dipilih"
              description="Pilih percakapan dari daftar atau buat obrolan baru untuk mulai berkomunikasi dengan tim."
            />
          </Card>
        )}
      </div>
    </div>
  );
}
