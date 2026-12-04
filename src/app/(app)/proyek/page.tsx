import Link from "next/link";
import { Suspense } from "react";
import { Clock, FolderKanban } from "lucide-react";
import { hasRole } from "@/lib/org-scope";
import { requireWorkspaceSession } from "@/lib/workspace-session";
import { listProjects } from "@/lib/repos/project-repo";
import { listCompanies } from "@/lib/repos/crm-repo";
import { projectStatusMeta } from "@/lib/tasks/labels";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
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
import { NewProjectDialog, ProjectStatusSelect } from "./project-dialogs";

export const metadata = { title: "Proyek" };

async function ProjectTable({
  orgId,
  isAdmin,
}: {
  orgId: string;
  isAdmin: boolean;
}) {
  const [projects, companies] = await Promise.all([
    listProjects(orgId),
    listCompanies(orgId),
  ]);
  const companyName = new Map(companies.map((c) => [c.id, c.name]));

  return (
    <Card>
      <CardHeader>
        <CardTitle>Daftar Proyek</CardTitle>
        <CardDescription>
          {projects.length} proyek tercatat · klik nama proyek untuk membuka
          papan Kanban dan Gantt.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {projects.length === 0 ? (
          <EmptyState
            icon={FolderKanban}
            title="Belum ada proyek"
            // The create-project button is for admins/owners only: regular
            // members must not be led to create a project the server will
            // reject.
            description={
              isAdmin
                ? "Buat proyek baru untuk mulai mengatur tugas, jadwal, dan timesheet tim."
                : "Belum ada proyek di organisasi ini."
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Kode</TableHead>
                <TableHead>Nama Proyek</TableHead>
                <TableHead>Klien</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {projects.map((p) => {
                const meta = projectStatusMeta(p.status);
                return (
                  <TableRow key={p.id}>
                    <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                      {p.code}
                    </TableCell>
                    <TableCell className="font-medium">
                      <Link
                        className="text-foreground transition-colors hover:text-brand-text hover:underline"
                        href={`/proyek/${p.id}`}
                      >
                        {p.name}
                      </Link>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {p.clientCompanyId
                        ? (companyName.get(p.clientCompanyId) ?? "—")
                        : "—"}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2.5">
                        <Badge variant={meta.variant} dot>
                          {meta.label}
                        </Badge>
                        {isAdmin && (
                          <ProjectStatusSelect
                            projectId={p.id}
                            status={p.status}
                          />
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function TableSkeleton() {
  return (
    <Card>
      <CardHeader>
        <Skeleton className="h-5 w-40" />
      </CardHeader>
      <CardContent className="space-y-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-11 w-full" />
        ))}
      </CardContent>
    </Card>
  );
}

export const instant = false;

export default async function ProyekPage() {
  const { orgId, role } = await requireWorkspaceSession("member");
  const isAdmin = hasRole(role, "admin");

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Operasi & Penjualan"
        title="Proyek"
        description="Kelola proyek klien, kanban task, lini masa Gantt, dan timesheet tim."
        actions={
          <>
            <Button asChild variant="outline" size="sm">
              <Link href="/proyek/timesheet">
                <Clock className="size-3.5" aria-hidden="true" />
                Timesheet Saya
              </Link>
            </Button>
            {isAdmin && (
              <Suspense fallback={null}>
                <CompaniesGate orgId={orgId} />
              </Suspense>
            )}
          </>
        }
      />
      <Suspense fallback={<TableSkeleton />}>
        <ProjectTable orgId={orgId} isAdmin={isAdmin} />
      </Suspense>
    </div>
  );
}

async function CompaniesGate({ orgId }: { orgId: string }) {
  const companies = await listCompanies(orgId);
  return (
    <NewProjectDialog
      companies={companies.map((c) => ({ id: c.id, name: c.name }))}
    />
  );
}
