/**
 * AI provider: OpenAI-compatible endpoint via @ai-sdk/openai-compatible.
 * TANPA SDK resmi openai — hanya AI SDK. Konfigurasi env:
 * - AI_GATEWAY_URL: base URL endpoint OpenAI-compatible (wajib; https
 *   ditegakkan di production oleh resolveVerifiedAiConfig / AiCompleter).
 * - AI_GATEWAY_MODEL: id model, default "gpt-4o-mini".
 * - AI_GATEWAY_API_KEY: kunci API gateway (opsional, Bearer auth).
 * URL kosong / tidak valid / plaintext non-loopback di produksi => AiConfigError.
 */
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText } from "ai";

export type AiConfigErrorReason =
  | "unconfigured"
  | "invalid_url"
  | "insecure_url";

export class AiConfigError extends Error {
  readonly reason: AiConfigErrorReason;

  constructor(message: string, reason: AiConfigErrorReason = "unconfigured") {
    super(message);
    this.name = "AiConfigError";
    this.reason = reason;
  }
}

export { AiConfigError as ConfigError };

export const DEFAULT_AI_MODEL = "gpt-4o-mini";

export interface AiProviderConfig {
  baseURL: string;
  model: string;
  apiKey?: string;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** True when the gateway URL would ship org data over plaintext non-loopback. */
export function isInsecureGatewayUrl(baseURL: string): boolean {
  let url: URL;
  try {
    url = new URL(baseURL);
  } catch {
    return true;
  }
  if (url.protocol === "https:") return false;
  if (url.protocol !== "http:") return true;
  return !LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
}

/** Murni: ambil konfigurasi dari getter (testable tanpa process.env). */
export function resolveAiConfig(
  getUrl: (key: string) => string | undefined = (k) => process.env[k],
): AiProviderConfig {
  const baseURL = getUrl("AI_GATEWAY_URL")?.trim();
  if (!baseURL) {
    throw new AiConfigError(
      "AI belum dikonfigurasi: set AI_GATEWAY_URL (endpoint OpenAI-compatible) " +
        "dan AI_GATEWAY_MODEL (opsional, default gpt-4o-mini) di .env.",
      "unconfigured",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(baseURL);
  } catch {
    throw new AiConfigError(
      "AI_GATEWAY_URL tidak valid (bukan URL).",
      "invalid_url",
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AiConfigError(
      "AI_GATEWAY_URL harus berprotokol http/https.",
      "invalid_url",
    );
  }
  const apiKey = getUrl("AI_GATEWAY_API_KEY")?.trim() || undefined;
  return {
    baseURL,
    model: getUrl("AI_GATEWAY_MODEL")?.trim() || DEFAULT_AI_MODEL,
    ...(apiKey ? { apiKey } : {}),
  };
}

/** Resolve konfigurasi AI dan pastikan gateway tidak plaintext non-loopback di produksi. */
export function resolveVerifiedAiConfig(
  getEnv: (key: string) => string | undefined = (k) => process.env[k],
): AiProviderConfig {
  const config = resolveAiConfig(getEnv);
  if (
    getEnv("NODE_ENV") === "production" &&
    isInsecureGatewayUrl(config.baseURL)
  ) {
    throw new AiConfigError(
      "AI gateway tidak aman (non-https) di produksi.",
      "insecure_url",
    );
  }
  return config;
}

/** Model LanguageModel siap pakai untuk generateText. */
export function getAiModel(config: AiProviderConfig = resolveAiConfig()) {
  const provider = createOpenAICompatible({
    name: "ai-gateway",
    baseURL: config.baseURL,
    ...(config.apiKey ? { apiKey: config.apiKey } : {}),
  });
  return provider.chatModel(config.model);
}

export interface AiChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AiCompletionRequest {
  system: string;
  messages: AiChatMessage[];
  timeoutMs: number;
}

export interface AiCompletionResult {
  text: string;
}

/** Port completion LLM agar logika turn chat dapat diuji deterministik tanpa LLM sungguhan. */
export interface AiCompleter {
  assertConfigured?(): void;
  complete(request: AiCompletionRequest): Promise<AiCompletionResult>;
}

/** Adapter produksi untuk gateway OpenAI-compatible melalui AI SDK. */
export class OpenAiCompatibleCompleter implements AiCompleter {
  constructor(
    private readonly getEnv: (key: string) => string | undefined = (k) =>
      process.env[k],
  ) {}

  assertConfigured(): void {
    resolveVerifiedAiConfig(this.getEnv);
  }

  async complete(request: AiCompletionRequest): Promise<AiCompletionResult> {
    const config = resolveVerifiedAiConfig(this.getEnv);
    const { text } = await generateText({
      model: getAiModel(config),
      abortSignal: AbortSignal.timeout(request.timeoutMs),
      system: request.system,
      messages: request.messages,
    });
    return { text };
  }
}

export type FakeAiReplyHandler =
  | string
  | ((request: AiCompletionRequest) => string | Promise<string>);

export interface FakeAiCompleterOptions {
  reply?: FakeAiReplyHandler;
  baseURL?: string;
  getEnv?: (key: string) => string | undefined;
}

/** Adapter in-memory deterministik untuk unit & route test tanpa jaringan. */
export class FakeAiCompleter implements AiCompleter {
  readonly calls: AiCompletionRequest[] = [];
  private replyHandler: FakeAiReplyHandler;
  private readonly baseURL?: string;
  private readonly getEnv: (key: string) => string | undefined;

  constructor(options: FakeAiCompleterOptions = {}) {
    this.replyHandler = options.reply ?? "Balasan simulasi.";
    this.baseURL = options.baseURL;
    this.getEnv = options.getEnv ?? ((k) => process.env[k]);
  }

  setReply(reply: FakeAiReplyHandler): void {
    this.replyHandler = reply;
  }

  assertConfigured(): void {
    if (
      this.baseURL !== undefined &&
      this.getEnv("NODE_ENV") === "production" &&
      isInsecureGatewayUrl(this.baseURL)
    ) {
      throw new AiConfigError(
        "AI gateway tidak aman (non-https) di produksi.",
        "insecure_url",
      );
    }
  }

  async complete(request: AiCompletionRequest): Promise<AiCompletionResult> {
    this.assertConfigured();
    this.calls.push(request);
    const text =
      typeof this.replyHandler === "function"
        ? await this.replyHandler(request)
        : this.replyHandler;
    return { text };
  }
}

export const defaultAiCompleter: AiCompleter = new OpenAiCompatibleCompleter();
