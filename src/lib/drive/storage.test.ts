import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const aws = vi.hoisted(() => {
  const send = vi.fn();
  const s3ClientConfigs: Record<string, unknown>[] = [];
  const S3Client = vi.fn(function (
    this: unknown,
    config: Record<string, unknown>,
  ) {
    s3ClientConfigs.push(config);
    return { send, config };
  });
  const PutObjectCommand = vi.fn(function (
    this: unknown,
    input: Record<string, unknown>,
  ) {
    return { kind: "PutObjectCommand", input };
  });
  const GetObjectCommand = vi.fn(function (
    this: unknown,
    input: Record<string, unknown>,
  ) {
    return { kind: "GetObjectCommand", input };
  });
  const HeadObjectCommand = vi.fn(function (
    this: unknown,
    input: Record<string, unknown>,
  ) {
    return { kind: "HeadObjectCommand", input };
  });
  const DeleteObjectCommand = vi.fn(function (
    this: unknown,
    input: Record<string, unknown>,
  ) {
    return { kind: "DeleteObjectCommand", input };
  });
  const getSignedUrl = vi.fn(
    async (
      _client: unknown,
      command: { kind: string; input: Record<string, unknown> },
      opts: { expiresIn: number },
    ) =>
      `https://r2.signed.test/${command.input.Bucket}/${command.input.Key}?op=${command.kind}&exp=${opts.expiresIn}`,
  );
  return {
    send,
    s3ClientConfigs,
    S3Client,
    PutObjectCommand,
    GetObjectCommand,
    HeadObjectCommand,
    DeleteObjectCommand,
    getSignedUrl,
  };
});

vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: aws.S3Client,
  PutObjectCommand: aws.PutObjectCommand,
  GetObjectCommand: aws.GetObjectCommand,
  HeadObjectCommand: aws.HeadObjectCommand,
  DeleteObjectCommand: aws.DeleteObjectCommand,
}));

vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: aws.getSignedUrl,
}));

import {
  DriveConfigError,
  InMemoryObjectStore,
  R2ObjectStore,
  resetR2ClientCache,
} from "./storage";

const ENV_KEYS = [
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET",
  "S3_ENDPOINT",
] as const;

describe("InMemoryObjectStore", () => {
  it("issues deterministic presigned PUT and GET URLs", async () => {
    const store = new InMemoryObjectStore();
    const putA = await store.presignPut({
      key: "org-1/abc/laporan 2026.pdf",
      contentType: "application/pdf",
      contentLength: 4096,
      expiresInSeconds: 900,
    });
    const putB = await store.presignPut({
      key: "org-1/abc/laporan 2026.pdf",
      contentType: "application/pdf",
      contentLength: 4096,
      expiresInSeconds: 900,
    });
    expect(putA).toBe(putB);
    const putUrl = new URL(putA);
    expect(putUrl.pathname).toContain("org-1/abc/laporan%202026.pdf");
    expect(putUrl.searchParams.get("contentType")).toBe("application/pdf");
    expect(putUrl.searchParams.get("contentLength")).toBe("4096");
    expect(putUrl.searchParams.get("expires")).toBe("900");

    const getA = await store.presignGet({
      key: "org-1/abc/laporan 2026.pdf",
      responseContentType: "application/pdf",
      expiresInSeconds: 300,
    });
    const getB = await store.presignGet({
      key: "org-1/abc/laporan 2026.pdf",
      responseContentType: "application/pdf",
      expiresInSeconds: 300,
    });
    expect(getA).toBe(getB);
    const getUrl = new URL(getA);
    expect(getUrl.pathname).toContain("org-1/abc/laporan%202026.pdf");
    expect(getUrl.searchParams.get("responseContentType")).toBe(
      "application/pdf",
    );
    expect(getUrl.searchParams.get("expires")).toBe("300");
  });

  it("tracks objects via put, headObject, and deleteObject", async () => {
    const store = new InMemoryObjectStore();
    await expect(store.headObject("org-1/missing")).resolves.toBeNull();

    store.put("org-1/file.webm", 1234, "audio/webm");
    expect(store.has("org-1/file.webm")).toBe(true);
    await expect(store.headObject("org-1/file.webm")).resolves.toEqual({
      contentLength: 1234,
    });

    await store.deleteObject("org-1/file.webm");
    expect(store.has("org-1/file.webm")).toBe(false);
    await expect(store.headObject("org-1/file.webm")).resolves.toBeNull();
  });
});

describe("R2ObjectStore", () => {
  const prevEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      prevEnv[key] = process.env[key];
    }
    process.env.R2_ACCOUNT_ID = "acc-123";
    process.env.R2_ACCESS_KEY_ID = "key-123";
    process.env.R2_SECRET_ACCESS_KEY = "secret-123";
    process.env.R2_BUCKET = "openbiz-bucket";
    delete process.env.S3_ENDPOINT;

    resetR2ClientCache();
    vi.clearAllMocks();
    aws.s3ClientConfigs.length = 0;
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (prevEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prevEnv[key];
      }
    }
  });

  it.each([
    "R2_ACCOUNT_ID",
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
    "R2_BUCKET",
  ] as const)("throws DriveConfigError when %s is missing", (missingKey) => {
    delete process.env[missingKey];
    const store = new R2ObjectStore();
    expect(() => store.assertConfigured()).toThrow(DriveConfigError);
    expect(() => store.assertConfigured()).toThrow(
      /Konfigurasi drive \(R2\) belum lengkap/,
    );
  });

  it("caches S3Client singleton per (endpoint, accessKeyId, secretAccessKey)", async () => {
    const storeA = new R2ObjectStore();
    const storeB = new R2ObjectStore();

    await storeA.presignPut({
      key: "k1",
      contentType: "text/plain",
      contentLength: 10,
      expiresInSeconds: 900,
    });
    await storeB.presignGet({
      key: "k1",
      responseContentType: "text/plain",
      expiresInSeconds: 900,
    });
    expect(aws.S3Client).toHaveBeenCalledTimes(1);

    process.env.S3_ENDPOINT = "http://127.0.0.1:9000";
    await storeA.deleteObject("k1");
    expect(aws.S3Client).toHaveBeenCalledTimes(2);
    expect(aws.s3ClientConfigs[1].endpoint).toBe("http://127.0.0.1:9000");

    process.env.R2_SECRET_ACCESS_KEY = "rotated-secret";
    await storeA.deleteObject("k2");
    expect(aws.S3Client).toHaveBeenCalledTimes(3);
  });

  it("falls back to default R2 endpoint when S3_ENDPOINT is empty string", async () => {
    process.env.S3_ENDPOINT = "";
    const store = new R2ObjectStore();
    store.assertConfigured();
    expect(aws.s3ClientConfigs[0]).toMatchObject({
      region: "auto",
      endpoint: "https://acc-123.r2.cloudflarestorage.com",
      credentials: {
        accessKeyId: "key-123",
        secretAccessKey: "secret-123",
      },
    });
  });

  it("headObject returns contentLength, maps 404/NotFound/NoSuchKey to null, and rethrows other errors", async () => {
    const store = new R2ObjectStore();
    aws.send.mockResolvedValueOnce({ ContentLength: 512 });
    await expect(store.headObject("org-1/a.pdf")).resolves.toEqual({
      contentLength: 512,
    });
    expect(aws.HeadObjectCommand).toHaveBeenCalledWith({
      Bucket: "openbiz-bucket",
      Key: "org-1/a.pdf",
    });

    aws.send.mockRejectedValueOnce(
      Object.assign(new Error("not found"), {
        name: "NotFound",
        $metadata: { httpStatusCode: 404 },
      }),
    );
    await expect(store.headObject("org-1/missing")).resolves.toBeNull();

    aws.send.mockRejectedValueOnce(
      Object.assign(new Error("no key"), { name: "NoSuchKey" }),
    );
    await expect(store.headObject("org-1/missing-2")).resolves.toBeNull();

    aws.send.mockRejectedValueOnce(
      Object.assign(new Error("status 404"), {
        $metadata: { httpStatusCode: 404 },
      }),
    );
    await expect(store.headObject("org-1/missing-3")).resolves.toBeNull();

    aws.send.mockRejectedValueOnce(
      Object.assign(new Error("internal error"), {
        name: "InternalError",
        $metadata: { httpStatusCode: 500 },
      }),
    );
    await expect(store.headObject("org-1/err")).rejects.toThrow(
      "internal error",
    );
  });

  it("delegates presignPut, presignGet, and deleteObject to AWS commands with bucket", async () => {
    const store = new R2ObjectStore();
    aws.send.mockResolvedValueOnce({});

    const putUrl = await store.presignPut({
      key: "org-1/put.txt",
      contentType: "text/plain",
      contentLength: 42,
      expiresInSeconds: 600,
    });
    expect(aws.PutObjectCommand).toHaveBeenCalledWith({
      Bucket: "openbiz-bucket",
      Key: "org-1/put.txt",
      ContentType: "text/plain",
      ContentLength: 42,
    });
    expect(putUrl).toContain("PutObjectCommand");

    const getUrl = await store.presignGet({
      key: "org-1/get.txt",
      responseContentType: "application/pdf",
      expiresInSeconds: 300,
    });
    expect(aws.GetObjectCommand).toHaveBeenCalledWith({
      Bucket: "openbiz-bucket",
      Key: "org-1/get.txt",
      ResponseContentType: "application/pdf",
    });
    expect(getUrl).toContain("GetObjectCommand");

    await store.deleteObject("org-1/del.txt");
    expect(aws.DeleteObjectCommand).toHaveBeenCalledWith({
      Bucket: "openbiz-bucket",
      Key: "org-1/del.txt",
    });
    expect(aws.send).toHaveBeenCalledTimes(1);
  });
});
