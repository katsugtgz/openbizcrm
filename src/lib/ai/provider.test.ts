import { describe, it, expect } from "vitest";
import {
  AiConfigError,
  ConfigError,
  DEFAULT_AI_MODEL,
  FakeAiCompleter,
  OpenAiCompatibleCompleter,
  getAiModel,
  isInsecureGatewayUrl,
  resolveAiConfig,
  resolveVerifiedAiConfig,
} from "./provider";

describe("ai provider config (pure)", () => {
  it("URL kosong => ConfigError", () => {
    expect(() => resolveAiConfig(() => undefined)).toThrow(ConfigError);
    expect(() => resolveAiConfig(() => "")).toThrow(ConfigError);
    expect(() => resolveAiConfig(() => "  ")).toThrow(ConfigError);
  });

  it("AiConfigError dan alias ConfigError konsisten dengan reason", () => {
    expect(ConfigError).toBe(AiConfigError);

    try {
      resolveAiConfig(() => undefined);
      expect.unreachable("should throw");
    } catch (err) {
      expect(err).toBeInstanceOf(AiConfigError);
      expect((err as AiConfigError).reason).toBe("unconfigured");
    }

    try {
      resolveAiConfig(() => "bukan-url");
      expect.unreachable("should throw");
    } catch (err) {
      expect(err).toBeInstanceOf(AiConfigError);
      expect((err as AiConfigError).reason).toBe("invalid_url");
    }

    try {
      resolveAiConfig(() => "ftp://gw.local/v1");
      expect.unreachable("should throw");
    } catch (err) {
      expect(err).toBeInstanceOf(AiConfigError);
      expect((err as AiConfigError).reason).toBe("invalid_url");
    }
  });

  it("URL terisi => model default gpt-4o-mini", () => {
    const c = resolveAiConfig((k) =>
      k === "AI_GATEWAY_URL" ? "http://gw.local/v1" : undefined,
    );
    expect(c).toEqual({
      baseURL: "http://gw.local/v1",
      model: DEFAULT_AI_MODEL,
    });
    expect(DEFAULT_AI_MODEL).toBe("gpt-4o-mini");
  });

  it("model override dihormati", () => {
    const c = resolveAiConfig((k) =>
      k === "AI_GATEWAY_URL"
        ? "http://gw.local/v1"
        : k === "AI_GATEWAY_MODEL"
          ? "llama-3"
          : undefined,
    );
    expect(c.model).toBe("llama-3");
  });

  it("getAiModel tanpa konfigurasi melempar ConfigError", () => {
    const prev = process.env.AI_GATEWAY_URL;
    delete process.env.AI_GATEWAY_URL;
    try {
      expect(() => getAiModel()).toThrow(ConfigError);
    } finally {
      if (prev !== undefined) process.env.AI_GATEWAY_URL = prev;
    }
  });
});

describe("isInsecureGatewayUrl", () => {
  it("https aman", () => {
    expect(isInsecureGatewayUrl("https://gw.example/v1")).toBe(false);
  });

  it("http loopback diizinkan", () => {
    expect(isInsecureGatewayUrl("http://localhost:11434/v1")).toBe(false);
    expect(isInsecureGatewayUrl("http://127.0.0.1:11434/v1")).toBe(false);
    expect(isInsecureGatewayUrl("http://[::1]:11434/v1")).toBe(false);
  });

  it("http non-loopback, protokol non-http(s), dan URL cacat tidak aman", () => {
    expect(isInsecureGatewayUrl("http://gw.example/v1")).toBe(true);
    expect(isInsecureGatewayUrl("ftp://gw.example/v1")).toBe(true);
    expect(isInsecureGatewayUrl("bukan-url")).toBe(true);
  });
});

describe("resolveVerifiedAiConfig", () => {
  it("mengizinkan http non-loopback di luar produksi", () => {
    const c = resolveVerifiedAiConfig((k) =>
      k === "AI_GATEWAY_URL"
        ? "http://gw.local/v1"
        : k === "NODE_ENV"
          ? "development"
          : undefined,
    );
    expect(c.baseURL).toBe("http://gw.local/v1");
  });

  it("mengizinkan https dan http loopback di produksi", () => {
    expect(
      resolveVerifiedAiConfig((k) =>
        k === "AI_GATEWAY_URL"
          ? "https://gw.example/v1"
          : k === "NODE_ENV"
            ? "production"
            : undefined,
      ).baseURL,
    ).toBe("https://gw.example/v1");

    expect(
      resolveVerifiedAiConfig((k) =>
        k === "AI_GATEWAY_URL"
          ? "http://localhost:11434/v1"
          : k === "NODE_ENV"
            ? "production"
            : undefined,
      ).baseURL,
    ).toBe("http://localhost:11434/v1");
  });

  it("menolak http non-loopback di produksi dengan reason insecure_url", () => {
    try {
      resolveVerifiedAiConfig((k) =>
        k === "AI_GATEWAY_URL"
          ? "http://gw.example/v1"
          : k === "NODE_ENV"
            ? "production"
            : undefined,
      );
      expect.unreachable("should throw");
    } catch (err) {
      expect(err).toBeInstanceOf(AiConfigError);
      expect((err as AiConfigError).reason).toBe("insecure_url");
    }
  });
});

describe("AiCompleter adapters", () => {
  it("OpenAiCompatibleCompleter.assertConfigured memvalidasi konfigurasi & TLS produksi", () => {
    const unconfigured = new OpenAiCompatibleCompleter(() => undefined);
    expect(() => unconfigured.assertConfigured()).toThrow(AiConfigError);

    const insecureProd = new OpenAiCompatibleCompleter((k) =>
      k === "AI_GATEWAY_URL"
        ? "http://gw.example/v1"
        : k === "NODE_ENV"
          ? "production"
          : undefined,
    );
    try {
      insecureProd.assertConfigured();
      expect.unreachable("should throw");
    } catch (err) {
      expect(err).toBeInstanceOf(AiConfigError);
      expect((err as AiConfigError).reason).toBe("insecure_url");
    }

    const valid = new OpenAiCompatibleCompleter((k) =>
      k === "AI_GATEWAY_URL"
        ? "https://gw.example/v1"
        : k === "NODE_ENV"
          ? "production"
          : undefined,
    );
    expect(() => valid.assertConfigured()).not.toThrow();
  });

  it("FakeAiCompleter merekam panggilan, mendukung reply statis/dinamis, dan cek TLS produksi", async () => {
    const fake = new FakeAiCompleter({ reply: "Halo" });
    const res1 = await fake.complete({
      system: "sys",
      messages: [{ role: "user", content: "hi" }],
      timeoutMs: 5000,
    });
    expect(res1).toEqual({ text: "Halo" });

    fake.setReply((req) => `Echo: ${req.messages.at(-1)?.content}`);
    const res2 = await fake.complete({
      system: "sys2",
      messages: [{ role: "user", content: "apa kabar" }],
      timeoutMs: 1000,
    });
    expect(res2).toEqual({ text: "Echo: apa kabar" });
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[0]).toEqual({
      system: "sys",
      messages: [{ role: "user", content: "hi" }],
      timeoutMs: 5000,
    });

    const insecureFake = new FakeAiCompleter({
      baseURL: "http://gw.example/v1",
      getEnv: (k) => (k === "NODE_ENV" ? "production" : undefined),
    });
    expect(() => insecureFake.assertConfigured()).toThrow(AiConfigError);
    await expect(
      insecureFake.complete({
        system: "sys",
        messages: [],
        timeoutMs: 1000,
      }),
    ).rejects.toThrow(AiConfigError);
  });
});
