/**
 * Modul rekap rapat AI (Story 69): validasi input, parsing keluaran LLM,
 * pemanggilan gateway OpenAI-compatible, dan persistensi org-scoped.
 */
import { generateText } from "ai";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { aiMeetingRecaps, type AiMeetingRecap } from "@/db/schema";
import { NotFoundError, requireOrgRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import { ValidationError } from "@/lib/safe-redirect-error";
import { isInsecureGatewayUrl } from "@/app/api/_lib/guards";
import {
  ConfigError,
  getAiModel,
  resolveAiConfig,
  type AiProviderConfig,
} from "./provider";

export const MAX_RECAP_TITLE_LENGTH = 200;
export const MAX_RECAP_TRANSCRIPT_LENGTH = 50_000;
/** L12: 24-hour upper bound (well inside PG int4) prevents wasting LLM calls on 22003 overflow. */
export const MAX_AUDIO_DURATION_SEC = 86_400;
export const AI_RECAP_TIMEOUT_MS = 60_000;

export interface RecapInput {
  title: string;
  transcript: string;
  audioDurationSec?: number;
}

export interface ValidatedRecapInput {
  title: string;
  transcript: string;
  audioDurationSec: number | null;
}

/** Validasi input rekap rapat — murni. */
export function validateRecapInput(input: RecapInput): ValidatedRecapInput {
  const title = input.title.trim();
  const transcript = input.transcript.trim();
  if (!title) {
    throw new ValidationError("Judul rapat wajib diisi.");
  }
  if (title.length > MAX_RECAP_TITLE_LENGTH) {
    throw new ValidationError("Judul rapat maksimal 200 karakter.");
  }
  if (!transcript) {
    throw new ValidationError("Transkrip rapat wajib diisi.");
  }
  if (transcript.length > MAX_RECAP_TRANSCRIPT_LENGTH) {
    throw new ValidationError("Transkrip rapat maksimal 50000 karakter.");
  }
  let audioDurationSec: number | null = null;
  if (input.audioDurationSec !== undefined) {
    if (
      !Number.isFinite(input.audioDurationSec) ||
      input.audioDurationSec < 0 ||
      input.audioDurationSec > MAX_AUDIO_DURATION_SEC ||
      !Number.isInteger(input.audioDurationSec)
    ) {
      throw new ValidationError("Durasi audio tidak valid.");
    }
    audioDurationSec = input.audioDurationSec;
  }
  return { title, transcript, audioDurationSec };
}

/**
 * Parse output model AI (JSON `{ ringkasan, poinPenting, tindakLanjut }` atau
 * fallback teks terstruktur) menjadi ringkasan dan daftar tindak lanjut.
 */
export function parseRecapModelOutput(raw: string): {
  summary: string;
  actionItems: string[];
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { summary: "Ringkasan rapat tidak tersedia.", actionItems: [] };
  }

  const jsonCandidate = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();

  try {
    const parsed = JSON.parse(jsonCandidate) as {
      ringkasan?: unknown;
      poinPenting?: unknown;
      tindakLanjut?: unknown;
    };
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const ringkasan =
        typeof parsed.ringkasan === "string" ? parsed.ringkasan.trim() : "";
      const poinPenting = Array.isArray(parsed.poinPenting)
        ? parsed.poinPenting
            .filter(
              (x): x is string => typeof x === "string" && x.trim().length > 0,
            )
            .map((x) => `- ${x.trim()}`)
        : [];
      const actionItems = Array.isArray(parsed.tindakLanjut)
        ? parsed.tindakLanjut
            .filter(
              (x): x is string => typeof x === "string" && x.trim().length > 0,
            )
            .map((x) => x.trim())
        : [];
      const parts = [
        ringkasan,
        poinPenting.length > 0
          ? `Poin Penting:\n${poinPenting.join("\n")}`
          : "",
      ].filter(Boolean);
      if (parts.length > 0) {
        return { summary: parts.join("\n\n"), actionItems };
      }
    }
  } catch {
    // Fallback ke parsing teks biasa.
  }

  const actionItems: string[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const match = /^\s*(?:[-*]|\d+[.)])\s+(.+)$/.exec(line);
    if (match?.[1]) actionItems.push(match[1].trim());
  }
  return { summary: trimmed, actionItems };
}

export type AiRecapCompleter = (
  prompt: string,
  config: AiProviderConfig,
) => Promise<string>;

async function defaultCompleter(
  prompt: string,
  config: AiProviderConfig,
): Promise<string> {
  const { text } = await generateText({
    model: getAiModel(config),
    abortSignal: AbortSignal.timeout(AI_RECAP_TIMEOUT_MS),
    maxOutputTokens: 1500,
    system:
      "Kamu asisten sekretaris rapat OpenBizCRM. Jawab dalam bahasa Indonesia " +
      "berupa JSON valid dengan field: " +
      '{"ringkasan": string, "poinPenting": string[], "tindakLanjut": string[]}. ' +
      "Jangan tambahkan teks di luar JSON.",
    prompt,
  });
  return text;
}

/**
 * Buat ringkasan rapat AI lalu simpan ke `ai_meeting_recaps` + audit.
 * Memeriksa konfigurasi AI_GATEWAY_URL SEBELUM menulis DB agar tidak ada baris yatim.
 */
export async function generateMeetingRecap(
  userId: string,
  orgId: string,
  input: RecapInput,
  deps?: {
    complete?: AiRecapCompleter;
    getConfig?: () => AiProviderConfig;
  },
): Promise<AiMeetingRecap> {
  await requireOrgRole(userId, orgId, "member");
  const validated = validateRecapInput(input);

  const config = (deps?.getConfig ?? resolveAiConfig)();
  if (
    process.env.NODE_ENV === "production" &&
    isInsecureGatewayUrl(config.baseURL)
  ) {
    throw new ConfigError(
      "Layanan AI tidak tersedia (URL gateway tidak aman).",
    );
  }

  const prompt =
    `Judul rapat: ${validated.title}\n\n` +
    `Transkrip:\n${validated.transcript}`;
  const rawOutput = await (deps?.complete ?? defaultCompleter)(prompt, config);
  const { summary, actionItems } = parseRecapModelOutput(rawOutput);

  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(aiMeetingRecaps)
      .values({
        orgId,
        userId,
        title: validated.title,
        transcript: validated.transcript,
        summary,
        actionItems,
        audioDurationSec: validated.audioDurationSec,
      })
      .returning();
    await recordAudit(
      {
        orgId,
        userId,
        action: "ai.recap.create",
        entity: "ai_meeting_recap",
        entityId: row.id,
        metadata: { title: validated.title, actionItems: actionItems.length },
      },
      tx,
    );
    return row;
  });
}

export async function listMeetingRecaps(
  userId: string,
  orgId: string,
  limit = 50,
): Promise<AiMeetingRecap[]> {
  await requireOrgRole(userId, orgId, "member");
  const capped = Math.min(Math.max(limit, 1), 100);
  return db
    .select()
    .from(aiMeetingRecaps)
    .where(eq(aiMeetingRecaps.orgId, orgId))
    .orderBy(desc(aiMeetingRecaps.createdAt))
    .limit(capped);
}

export async function getMeetingRecap(
  userId: string,
  orgId: string,
  recapId: string,
): Promise<AiMeetingRecap> {
  await requireOrgRole(userId, orgId, "member");
  const [row] = await db
    .select()
    .from(aiMeetingRecaps)
    .where(
      and(eq(aiMeetingRecaps.id, recapId), eq(aiMeetingRecaps.orgId, orgId)),
    )
    .limit(1);
  if (!row) throw new NotFoundError("Rekap rapat tidak ditemukan.");
  return row;
}
