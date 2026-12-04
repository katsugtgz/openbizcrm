import { AccountingError } from "./accounting/engine";
import { ApprovalError } from "./approval/engine";
import { MoneyError } from "./money";
import { NotFoundError, OrgScopeError } from "./org-scope";
import { PenaltyValidationError } from "./penalty/validate";
import { InvalidWhatsappTransitionError } from "./whatsapp/session-state";

/**
 * Typed user-facing validation error: static message, safe to reflect in
 * `?error=` redirect URLs. Throw this (not plain Error) for input problems
 * the user can act on.
 */
export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

/**
 * Re-throw Next.js App Router control-flow exceptions (`redirect`, `notFound`,
 * `forbidden`, `unauthorized`) so catch blocks using `safeRedirectError` or
 * `safeActionError` never swallow expired-session redirects (M5).
 */
export function rethrowIfNextNavigationError(error: unknown): void {
  if (typeof error === "object" && error !== null && "digest" in error) {
    const digest = (error as { digest?: unknown }).digest;
    if (
      typeof digest === "string" &&
      (digest.startsWith("NEXT_REDIRECT") ||
        digest.startsWith("NEXT_HTTP_ERROR_FALLBACK") ||
        digest.startsWith("NEXT_NOT_FOUND"))
    ) {
      throw error;
    }
  }
}

/**
 * Safe message for ?error= in redirect URLs: ONLY static ValidationError
 * text is reflected (a type whitelist, not a length cap). PG driver
 * errors (constraint detail + values), OrgScopeError, and all other
 * dynamic errors map to the generic fallback so they never land in
 * browser history, logs, or the Referer header.
 */
export function safeRedirectError(error: unknown, fallback: string): string {
  rethrowIfNextNavigationError(error);
  if (error instanceof OrgScopeError) return "Akses ditolak.";
  if (error instanceof ValidationError) return error.message;
  return fallback;
}

/**
 * Allowlisted domain error names (for DB/SDK-coupled modules imported at
 * actions/route boundaries without pulling @/db into light/client graphs).
 */
const SAFE_DOMAIN_ERROR_NAMES = new Set([
  "ValidationError",
  "InsufficientBalanceError",
  "NotFoundError",
  "AccountingError",
  "InvoiceError",
  "PosError",
  "PayrollError",
  "ChatError",
  "ConfigError",
  "DriveError",
  "PenaltyValidationError",
  "PenaltyError",
  "AssetError",
  "BudgetError",
  "AttendanceError",
  "ApprovalError",
  "ApprovalNotFoundError",
  "MoneyError",
  "LastOwnerError",
  "InvalidWhatsappTransitionError",
]);

function hasPgDriverMetadata(error: Error): boolean {
  if ("severity" in error || "routine" in error || "sqlState" in error) {
    return true;
  }
  if ("code" in error && typeof error.code === "string") {
    // PostgreSQL SQLSTATE codes are exactly 5 alphanumeric characters (e.g. 23505, 22P02).
    return /^[0-9A-Z]{5}$/.test(error.code);
  }
  return false;
}

/**
 * Safe user-facing message for Server Actions returning `{ ok: false, error }`:
 * reflects typed domain errors while logging & masking unexpected PG/SDK/runtime
 * errors with `fallback`.
 */
export function safeActionError(error: unknown, fallback: string): string {
  rethrowIfNextNavigationError(error);
  if (error instanceof OrgScopeError) return "Akses ditolak.";
  if (
    error instanceof ValidationError ||
    error instanceof NotFoundError ||
    error instanceof AccountingError ||
    error instanceof MoneyError ||
    error instanceof PenaltyValidationError ||
    error instanceof ApprovalError ||
    error instanceof InvalidWhatsappTransitionError
  ) {
    return error.message || fallback;
  }
  if (
    error instanceof Error &&
    SAFE_DOMAIN_ERROR_NAMES.has(error.name) &&
    !hasPgDriverMetadata(error)
  ) {
    return error.message || fallback;
  }
  console.error("[safeActionError]", error);
  return fallback;
}
