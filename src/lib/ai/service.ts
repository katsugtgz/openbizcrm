/**
 * AI chat turn orchestration service.
 *
 * Menyatukan aturan bisnis satu giliran chat AI:
 * - Guard org/role (`requireOrgRole(userId, orgId, "member")`)
 * - Validasi pesan & UUID conversation
 * - Fail-fast validasi konfigurasi & TLS gateway sebelum menyentuh DB
 * - Ownership conversation dalam satu SELECT (tanpa query redundan per langkah)
 * - Per-conversation in-memory turn lock (single-instance)
 * - Resubmit dedupe untuk retry pesan identik dalam jendela singkat
 * - Ringkasan bisnis bulan berjalan + pemanggilan `AiCompleter` port
 */
import { NotFoundError, requireOrgRole } from "@/lib/org-scope";
import {
  AI_HISTORY_DEFAULT_LIMIT,
  createConversation,
  findOwnedConversation,
  insertVerifiedMessage,
  listVerifiedConversationMessages,
} from "./conversation";
import {
  AiConfigError,
  defaultAiCompleter,
  type AiCompleter,
} from "./provider";
import {
  computeThisMonthSummary,
  currentMonthStart,
  formatMonthSummary,
  type MonthSummary,
} from "./tools";

export {
  AiConfigError,
  ConfigError,
  FakeAiCompleter,
  OpenAiCompatibleCompleter,
  defaultAiCompleter,
  isInsecureGatewayUrl,
  type AiChatMessage,
  type AiCompleter,
  type AiCompletionRequest,
  type AiCompletionResult,
} from "./provider";

/** Batas panjang pesan user (menjaga DB & biaya provider). */
export const AI_MAX_MESSAGE_LENGTH = 4000;

/** Batas tunggu satu panggilan completion — gateway macet tidak boleh menggantung worker. */
export const AI_GENERATION_TIMEOUT_MS = 60_000;

/** Jendela dedupe double-submit: retry pesan identik dalam jendela ini tidak menduplikasi baris user. */
export const AI_RESUBMIT_DEDUPE_WINDOW_MS = 10_000;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AiValidationErrorCode =
  | "EMPTY_MESSAGE"
  | "MESSAGE_TOO_LONG"
  | "INVALID_CONVERSATION_ID";

export class AiValidationError extends Error {
  constructor(
    readonly code: AiValidationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AiValidationError";
  }
}

export class AiTurnConflictError extends Error {
  constructor(
    readonly conversationId: string,
    message = "Percakapan sedang diproses. Coba lagi.",
  ) {
    super(message);
    this.name = "AiTurnConflictError";
  }
}

export class AiGatewayError extends Error {
  constructor(
    readonly conversationId: string,
    message = "Gagal memanggil AI. Coba lagi.",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "AiGatewayError";
  }
}

// ---- per-conversation AI turn lock (scoped inside AI service) ----

const inFlightTurns = new Set<string>();

/**
 * Reserve a turn for `conversationId`; false means another turn is in flight.
 * Single-instance in-memory guard: horizontal scaling needs a shared lock.
 */
export function tryBeginTurn(conversationId: string): boolean {
  if (inFlightTurns.has(conversationId)) return false;
  inFlightTurns.add(conversationId);
  return true;
}

export function endTurn(conversationId: string): void {
  inFlightTurns.delete(conversationId);
}

/** Test-only: reset turn lock state. */
export function __resetInFlightTurns(): void {
  inFlightTurns.clear();
}

export function buildAiSystemPrompt(summary: string): string {
  return (
    "Kamu asisten bisnis OpenBizCRM. Jawab ringkas dalam bahasa Indonesia. " +
    "Gunakan data ringkasan bulan berjalan berikut bila relevan:\n" +
    summary
  );
}

export interface RunChatTurnInput {
  userId: string;
  orgId: string;
  message: string;
  conversationId?: string | null;
}

export interface RunChatTurnDeps {
  completer?: AiCompleter;
  now?: () => number;
  timeoutMs?: number;
  dedupeWindowMs?: number;
  loadMonthSummary?: (
    orgId: string,
    periodStart: string,
  ) => Promise<MonthSummary>;
}

export interface RunChatTurnResult {
  conversationId: string;
  reply: string;
  summary: string;
  deduped: boolean;
}

/**
 * Jalankan satu giliran percakapan AI org-scoped:
 * validasi & authz -> fail-fast config/TLS -> resolve/buat conversation ->
 * turn lock -> load riwayat sekali -> dedupe & simpan pesan user ->
 * ringkasan bulan -> completion -> simpan balasan assistant.
 */
export async function runChatTurn(
  input: RunChatTurnInput,
  deps: RunChatTurnDeps = {},
): Promise<RunChatTurnResult> {
  await requireOrgRole(input.userId, input.orgId, "member");

  const message = input.message.trim();
  if (!message) {
    throw new AiValidationError("EMPTY_MESSAGE", "Pesan wajib diisi.");
  }
  if (message.length > AI_MAX_MESSAGE_LENGTH) {
    throw new AiValidationError(
      "MESSAGE_TOO_LONG",
      `Pesan maksimal ${AI_MAX_MESSAGE_LENGTH} karakter.`,
    );
  }

  const requestedConversationId = input.conversationId || null;
  if (requestedConversationId && !UUID_RE.test(requestedConversationId)) {
    throw new AiValidationError(
      "INVALID_CONVERSATION_ID",
      "Percakapan tidak valid.",
    );
  }

  const completer = deps.completer ?? defaultAiCompleter;
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? AI_GENERATION_TIMEOUT_MS;
  const dedupeWindowMs = deps.dedupeWindowMs ?? AI_RESUBMIT_DEDUPE_WINDOW_MS;
  const loadMonthSummary = deps.loadMonthSummary ?? computeThisMonthSummary;

  // Config/TLS diperiksa SEBELUM menyentuh DB agar tidak ada conversation yatim.
  completer.assertConfigured?.();

  let conversationId: string;
  let isNewConversation = false;
  if (requestedConversationId) {
    const conv = await findOwnedConversation(
      input.orgId,
      input.userId,
      requestedConversationId,
    );
    if (!conv) {
      throw new NotFoundError("Percakapan tidak ditemukan.");
    }
    conversationId = conv.id;
  } else {
    conversationId = (await createConversation(input.userId, input.orgId)).id;
    isNewConversation = true;
  }

  if (!tryBeginTurn(conversationId)) {
    throw new AiTurnConflictError(conversationId);
  }

  try {
    const historyLimit = AI_HISTORY_DEFAULT_LIMIT;
    const history = isNewConversation
      ? []
      : await listVerifiedConversationMessages(
          input.orgId,
          conversationId,
          historyLimit,
        );

    const last = history[history.length - 1];
    const nowMs = now();
    const deduped =
      last?.role === "user" &&
      last.content === message &&
      nowMs - last.createdAt.getTime() < dedupeWindowMs;

    if (!deduped) {
      const userMsg = await insertVerifiedMessage(
        input.orgId,
        conversationId,
        "user",
        message,
      );
      history.push(userMsg);
      if (history.length > historyLimit) {
        history.shift();
      }
    }

    const summary = formatMonthSummary(
      await loadMonthSummary(input.orgId, currentMonthStart(new Date(nowMs))),
    );

    let reply: string;
    try {
      const completion = await completer.complete({
        system: buildAiSystemPrompt(summary),
        messages: history.map((m) => ({
          role: m.role,
          content: m.content,
        })),
        timeoutMs,
      });
      reply = completion.text;
    } catch (e) {
      if (e instanceof AiConfigError) throw e;
      throw new AiGatewayError(
        conversationId,
        "Gagal memanggil AI. Coba lagi.",
        { cause: e },
      );
    }

    const assistant = await insertVerifiedMessage(
      input.orgId,
      conversationId,
      "assistant",
      reply,
    );

    return {
      conversationId,
      reply: assistant.content,
      summary,
      deduped,
    };
  } finally {
    endTurn(conversationId);
  }
}
