import { revalidatePath } from "next/cache";
import { AccountingError } from "@/lib/accounting/engine";
import { ApprovalError, ApprovalNotFoundError } from "@/lib/approval";
import { InvalidDateError } from "@/lib/date";
import { DocNumberError } from "@/lib/doc-number";
import { MoneyError } from "@/lib/money";
import {
  hasRole,
  NotFoundError,
  OrgScopeError,
  type Role,
} from "@/lib/org-scope";
import { ValidationError } from "@/lib/safe-redirect-error";
import {
  requireWorkspaceSession,
  type WorkspaceSession,
} from "@/lib/workspace-session";

export interface ActionResult {
  ok: boolean;
  error?: string;
  message?: string;
  redirectTo?: string;
}

export type ActionSuccess<TData extends Record<string, unknown> | void = void> =
  TData extends Record<string, unknown> ? { ok: true } & TData : { ok: true };

export type ActionFailure<
  TErrorExtra extends Record<string, unknown> = Record<string, never>,
> = { ok: false; error: string } & TErrorExtra;

export type ActionOutcome<
  TData extends Record<string, unknown> | void = void,
  TErrorExtra extends Record<string, unknown> = Record<string, never>,
> = ActionSuccess<TData> | ActionFailure<TErrorExtra>;

const GENERIC_ACTION_ERROR = "Terjadi kesalahan. Coba lagi.";

const DOMAIN_ERROR_CLASSES = [
  ValidationError,
  NotFoundError,
  AccountingError,
  InvalidDateError,
  MoneyError,
  DocNumberError,
  ApprovalError,
  ApprovalNotFoundError,
] as const;

/**
 * Explicit allowlist of service-owned domain error names whose messages are
 * safe Indonesian strings. Keeping names here avoids importing heavy/DB
 * service modules (S3, Baileys, Drizzle) into every action boundary.
 */
const DOMAIN_ERROR_NAMES = new Set([
  "ValidationError",
  "InsufficientBalanceError",
  "PenaltyValidationError",
  "VoiceValidationError",
  "NotFoundError",
  "AccountingError",
  "InvalidDateError",
  "MoneyError",
  "TotalsError",
  "DocNumberError",
  "ApprovalError",
  "ApprovalNotFoundError",
  "InvoiceError",
  "PosError",
  "AssetError",
  "BudgetError",
  "PayrollError",
  "AttendanceError",
  "DriveError",
  "DriveConfigError",
  "ChatError",
  "VoiceReuploadError",
  "LastOwnerError",
  "InvalidWhatsappTransitionError",
  "ReviewError",
]);

function isSafeDomainError(error: unknown): error is Error {
  if (!(error instanceof Error)) return false;
  for (const Ctor of DOMAIN_ERROR_CLASSES) {
    if (typeof Ctor === "function" && error instanceof Ctor) return true;
  }
  return DOMAIN_ERROR_NAMES.has(error.name);
}

/**
 * Maps an error thrown inside a Server Action to a safe `ActionFailure`.
 * `OrgScopeError` maps to `"Akses ditolak."`, allowlisted domain errors reflect
 * their Indonesian message, and unexpected Postgres/Drizzle/runtime errors are
 * logged server-side and masked behind `"Terjadi kesalahan. Coba lagi."`.
 */
export function mapActionError<
  TErrorExtra extends Record<string, unknown> = Record<string, never>,
>(
  error: unknown,
  scope: string,
  opts?: {
    onError?: (error: unknown) => ActionFailure<TErrorExtra> | undefined;
    errorDefaults?: TErrorExtra;
  },
): ActionFailure<TErrorExtra> {
  const withDefaults = (
    base: { ok: false; error: string },
  ): ActionFailure<TErrorExtra> =>
    opts?.errorDefaults
      ? ({ ...opts.errorDefaults, ...base } as ActionFailure<TErrorExtra>)
      : (base as ActionFailure<TErrorExtra>);

  const custom = opts?.onError?.(error);
  if (custom) return custom;

  if (
    error instanceof OrgScopeError ||
    (error instanceof Error && error.name === "OrgScopeError")
  ) {
    return withDefaults({ ok: false, error: "Akses ditolak." });
  }
  if (isSafeDomainError(error)) {
    return withDefaults({ ok: false, error: error.message });
  }
  console.error(`[${scope}] action gagal:`, error);
  return withDefaults({ ok: false, error: GENERIC_ACTION_ERROR });
}

type RevalidateTarget = string | readonly string[];

export interface RunActionOptions<
  TData extends Record<string, unknown> | void = void,
  TErrorExtra extends Record<string, unknown> = Record<string, never>,
> {
  scope: string;
  minRole?: Role;
  revalidate?:
    | RevalidateTarget
    | ((result: TData) => RevalidateTarget | undefined);
  onError?: (error: unknown) => ActionFailure<TErrorExtra> | undefined;
  errorDefaults?: TErrorExtra;
}

function applyRevalidation(target: RevalidateTarget | undefined): void {
  if (!target) return;
  if (typeof target === "string") {
    revalidatePath(target);
    return;
  }
  for (const path of target) {
    revalidatePath(path);
  }
}

/**
 * Single authenticated Server Action gate: resolves workspace session BEFORE
 * the try/catch (so `/login` and `/dashboard` redirects propagate), optionally
 * enforces `minRole` in memory, runs `handler`, revalidates paths only on
 * success, and masks unexpected runtime/DB errors via `mapActionError`.
 */
export async function runAction<
  TData extends Record<string, unknown> | void = void,
  TErrorExtra extends Record<string, unknown> = Record<string, never>,
>(
  opts: RunActionOptions<TData, TErrorExtra>,
  handler: (ctx: WorkspaceSession) => Promise<TData>,
): Promise<ActionOutcome<TData, TErrorExtra>> {
  // Outside try/catch so Next.js redirect() for signed-out/no-org always propagates.
  const ctx = await requireWorkspaceSession();
  try {
    if (opts.minRole && !hasRole(ctx.role, opts.minRole)) {
      throw new OrgScopeError(
        "INSUFFICIENT_ROLE",
        `Peran ${opts.minRole} atau lebih tinggi dibutuhkan.`,
      );
    }
    const data = await handler(ctx);
    const target =
      typeof opts.revalidate === "function"
        ? opts.revalidate(data)
        : opts.revalidate;
    applyRevalidation(target);
    if (data === undefined) {
      return { ok: true } as ActionSuccess<TData>;
    }
    return { ok: true, ...data } as ActionSuccess<TData>;
  } catch (error) {
    return mapActionError(error, opts.scope, {
      onError: opts.onError,
      errorDefaults: opts.errorDefaults,
    });
  }
}
