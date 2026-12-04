import Link from "next/link";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { BriefcaseBusiness, UserCheck, Users } from "lucide-react";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { hasRole, requireOrgRole } from "@/lib/org-scope";
import { listDepartments } from "@/lib/repos/hrm-repo";
import { listBranches } from "@/lib/repos/branch-repo";
import {
  listCandidates,
  listJobPostings,
  type CandidateStage,
} from "@/lib/hrm/recruitment-service";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { StatCard } from "@/components/stat-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AddCandidateDialog,
  CandidatePipelineActions,
  CreateJobDialog,
  JobStatusToggleButton,
} from "./rekrutmen-client";

export const metadata = { title: "E-Rekrutmen" };
export const instant = false;

const STAGE_META: Record<
  CandidateStage,
  {
    label: string;
    variant:
      "neutral" | "info" | "warning" | "purple" | "success" | "destructive";
  }
> = {
  applied: { label: "Melamar", variant: "neutral" },
  screening: { label: "Screening", variant: "info" },
  interview: { label: "Wawancara", variant: "warning" },
  offer: { label: "Penawaran", variant: "purple" },
  hired: { label: "Diterima", variant: "success" },
  rejected: { label: "Ditolak", variant: "destructive" },
};

function formatWIB(date: Date): string {
  const shifted = new Date(date.getTime() + 7 * 60 * 60_000);
  return `${shifted.toISOString().replace("T", " ").slice(0, 16)} WIB`;
}

async function RecruitmentSection({
  userId,
  orgId,
  isAdmin,
}: {
  userId: string;
  orgId: string;
  isAdmin: boolean;
}) {
  const [jobs, candidates, departments, branches] = await Promise.all([
    listJobPostings(orgId),
    // H16: Never fetch or display candidate PII (email, phone, HR notes) for plain members.
    isAdmin ? listCandidates(userId, orgId) : Promise.resolve([]),
    isAdmin ? listDepartments(orgId) : Promise.resolve([]),
    isAdmin ? listBranches(userId, orgId) : Promise.resolve([]),
  ]);

  const openJobs = jobs.filter((j) => j.status === "open");
  const hiredCount = candidates.filter((c) => c.stage === "hired").length;

  return (
    <div className="flex flex-col gap-6">
      <div
        className={
          isAdmin
            ? "grid grid-cols-1 gap-4 sm:grid-cols-3"
            : "grid grid-cols-1 gap-4 sm:grid-cols-1"
        }
      >
        <StatCard
          label="Lowongan Dibuka"
          value={openJobs.length}
          sublabel={`Dari ${jobs.length} total lowongan`}
          icon={BriefcaseBusiness}
          tone="brand"
        />
        {isAdmin && (
          <>
            <StatCard
              label="Total Kandidat"
              value={candidates.length}
              sublabel="Dalam seluruh tahap pipeline"
              icon={Users}
              tone="teal"
            />
            <StatCard
              label="Kandidat Diterima"
              value={hiredCount}
              sublabel="Siap atau sudah onboard ke karyawan"
              icon={UserCheck}
              tone="success"
            />
          </>
        )}
      </div>

      <Tabs defaultValue={isAdmin ? "pipeline" : "jobs"} className="gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList>
            {isAdmin && (
              <TabsTrigger value="pipeline">
                Pipeline Kandidat ({candidates.length})
              </TabsTrigger>
            )}
            <TabsTrigger value="jobs">
              Daftar Lowongan ({jobs.length})
            </TabsTrigger>
          </TabsList>
          {isAdmin && (
            <div className="flex flex-wrap items-center gap-2">
              <AddCandidateDialog
                openJobs={openJobs.map((j) => ({ id: j.id, label: j.title }))}
              />
              <CreateJobDialog
                departments={departments.map((d) => ({
                  id: d.id,
                  label: d.name,
                }))}
                branches={branches.map((b) => ({ id: b.id, label: b.name }))}
              />
            </div>
          )}
        </div>

        {isAdmin && (
          <TabsContent value="pipeline">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Pipeline Rekrutmen</CardTitle>
                <CardDescription>
                  Pantau progres kandidat dari tahap melamar hingga onboarding
                  menjadi karyawan.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {candidates.length === 0 ? (
                  <EmptyState
                    icon={Users}
                    title="Belum ada kandidat"
                    description="Tambahkan kandidat untuk lowongan yang sedang dibuka."
                  />
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Kandidat</TableHead>
                        <TableHead>Posisi</TableHead>
                        <TableHead>Tahap</TableHead>
                        <TableHead className="hidden md:table-cell">
                          Jadwal / Profil
                        </TableHead>
                        <TableHead className="text-right">Aksi</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {candidates.map((c) => {
                        const meta = STAGE_META[c.stage];
                        return (
                          <TableRow key={c.id}>
                            <TableCell>
                              <span className="font-medium text-foreground">
                                {c.name}
                              </span>
                              <span className="block text-xs text-muted-foreground">
                                {c.email}
                                {c.phone ? ` · ${c.phone}` : ""}
                              </span>
                            </TableCell>
                            <TableCell>{c.jobTitle}</TableCell>
                            <TableCell>
                              <Badge variant={meta.variant} dot>
                                {meta.label}
                              </Badge>
                            </TableCell>
                            <TableCell className="hidden text-xs text-muted-foreground md:table-cell">
                              {c.employeeId ? (
                                <Button
                                  asChild
                                  variant="link"
                                  size="sm"
                                  className="h-auto p-0 text-xs"
                                >
                                  <Link href={`/karyawan/${c.employeeId}`}>
                                    Lihat Profil Karyawan
                                  </Link>
                                </Button>
                              ) : c.interviewAt ? (
                                `Wawancara: ${formatWIB(c.interviewAt)}`
                              ) : (
                                (c.notes ?? "—")
                              )}
                            </TableCell>
                            <TableCell className="text-right">
                              <CandidatePipelineActions
                                candidateId={c.id}
                                candidateName={c.name}
                                stage={c.stage}
                              />
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        )}

        <TabsContent value="jobs">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Lowongan Pekerjaan</CardTitle>
              <CardDescription>
                Buka atau tutup lowongan posisi di organisasi.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {jobs.length === 0 ? (
                <EmptyState
                  icon={BriefcaseBusiness}
                  title="Belum ada lowongan pekerjaan"
                  description={
                    isAdmin
                      ? "Buat lowongan baru melalui tombol Buat Lowongan di atas."
                      : "Belum ada lowongan yang dipublikasikan."
                  }
                />
              ) : (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {jobs.map((j) => (
                    <div
                      key={j.id}
                      className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-4 shadow-2xs"
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="font-medium text-foreground">
                            {j.title}
                          </h3>
                          <Badge
                            variant={
                              j.status === "open" ? "success" : "neutral"
                            }
                            dot
                          >
                            {j.status === "open" ? "Dibuka" : "Ditutup"}
                          </Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {[j.departmentName, j.branchName]
                            .filter(Boolean)
                            .join(" · ") || "Umum / Semua Cabang"}
                        </p>
                        {j.description && (
                          <p className="line-clamp-2 text-xs text-muted-foreground">
                            {j.description}
                          </p>
                        )}
                      </div>
                      {isAdmin && (
                        <div className="pt-1">
                          <JobStatusToggleButton
                            jobId={j.id}
                            status={j.status}
                          />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function RecruitmentSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-28 w-full rounded-2xl" />
        ))}
      </div>
      <Skeleton className="h-80 w-full rounded-2xl" />
    </div>
  );
}

export default async function RekrutmenPage() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  const { role } = await requireOrgRole(ids.userId, ids.orgId, "member");
  const isAdmin = hasRole(role, "admin");

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="SDM & Tim"
        title="E-Rekrutmen"
        description="Kelola lowongan kerja, tahapan seleksi kandidat, dan onboarding langsung ke data karyawan."
      />
      <Suspense fallback={<RecruitmentSkeleton />}>
        <RecruitmentSection
          userId={ids.userId}
          orgId={ids.orgId}
          isAdmin={isAdmin}
        />
      </Suspense>
    </div>
  );
}
