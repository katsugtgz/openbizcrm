/**
 * ObjectStore port + adapters (Cloudflare R2 & InMemoryObjectStore).
 *
 * Memisahkan kontrak penyimpanan objek (presign PUT/GET, HEAD, DELETE) dari
 * logika bisnis drive agar unit & integration test dapat berjalan deterministik
 * tanpa kredensial R2 sungguhan.
 */
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/** Setup error: konfigurasi R2 hilang — bukan bug runtime, pesan setup. */
export class DriveConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DriveConfigError";
  }
}

export interface PresignPutInput {
  key: string;
  contentType: string;
  contentLength: number;
  expiresInSeconds: number;
}

export interface PresignGetInput {
  key: string;
  responseContentType: string;
  expiresInSeconds: number;
}

export interface HeadObjectResult {
  contentLength: number | undefined;
}

export interface ObjectStore {
  presignPut(input: PresignPutInput): Promise<string>;
  presignGet(input: PresignGetInput): Promise<string>;
  headObject(key: string): Promise<HeadObjectResult | null>;
  deleteObject(key: string): Promise<void>;
  /** Optional fail-fast check before DB mutations (e.g. R2 env validation). */
  assertConfigured?(): void;
}

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  endpoint?: string;
}

const clientCache = new Map<string, S3Client>();

/** Bersihkan cache S3Client (dipakai di test saat env/konfigurasi berubah). */
export function resetR2ClientCache(): void {
  clientCache.clear();
}

function readEnvR2Config(): R2Config {
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const bucket = process.env.R2_BUCKET;
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
    throw new DriveConfigError(
      "Konfigurasi drive (R2) belum lengkap. Set R2_ACCOUNT_ID, " +
        "R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, dan R2_BUCKET di .env " +
        "(endpoint: https://<account>.r2.cloudflarestorage.com, atau " +
        "S3_ENDPOINT untuk backend S3 lain seperti MinIO).",
    );
  }
  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket,
    endpoint:
      process.env.S3_ENDPOINT ||
      `https://${accountId}.r2.cloudflarestorage.com`,
  };
}

function isObjectNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as {
    name?: string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    err.$metadata?.httpStatusCode === 404 ||
    err.name === "NotFound" ||
    err.name === "NoSuchKey" ||
    err.Code === "NoSuchKey"
  );
}

/** Adapter produksi untuk Cloudflare R2 / S3-compatible object storage. */
export class R2ObjectStore implements ObjectStore {
  constructor(private readonly configResolver: () => R2Config = readEnvR2Config) {}

  private resolveClient(): { bucket: string; client: S3Client } {
    const cfg = this.configResolver();
    const endpoint =
      cfg.endpoint || `https://${cfg.accountId}.r2.cloudflarestorage.com`;
    const cacheKey = `${endpoint}\0${cfg.accessKeyId}\0${cfg.secretAccessKey}`;
    let client = clientCache.get(cacheKey);
    if (!client) {
      client = new S3Client({
        region: "auto",
        endpoint,
        credentials: {
          accessKeyId: cfg.accessKeyId,
          secretAccessKey: cfg.secretAccessKey,
        },
      });
      clientCache.set(cacheKey, client);
    }
    return { bucket: cfg.bucket, client };
  }

  assertConfigured(): void {
    this.resolveClient();
  }

  async presignPut(input: PresignPutInput): Promise<string> {
    const { bucket, client } = this.resolveClient();
    const command = new PutObjectCommand({
      Bucket: bucket,
      Key: input.key,
      ContentType: input.contentType,
      ContentLength: input.contentLength,
    });
    return getSignedUrl(client, command, { expiresIn: input.expiresInSeconds });
  }

  async presignGet(input: PresignGetInput): Promise<string> {
    const { bucket, client } = this.resolveClient();
    const command = new GetObjectCommand({
      Bucket: bucket,
      Key: input.key,
      ResponseContentType: input.responseContentType,
    });
    return getSignedUrl(client, command, { expiresIn: input.expiresInSeconds });
  }

  async headObject(key: string): Promise<HeadObjectResult | null> {
    const { bucket, client } = this.resolveClient();
    try {
      const head = await client.send(
        new HeadObjectCommand({ Bucket: bucket, Key: key }),
      );
      return { contentLength: head.ContentLength };
    } catch (error) {
      if (isObjectNotFoundError(error)) return null;
      throw error;
    }
  }

  async deleteObject(key: string): Promise<void> {
    const { bucket, client } = this.resolveClient();
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  }
}

function encodeObjectKeyPath(key: string): string {
  return key.split("/").map(encodeURIComponent).join("/");
}

/** Adapter in-memory deterministik untuk pengujian tanpa kredensial R2. */
export class InMemoryObjectStore implements ObjectStore {
  readonly objects = new Map<
    string,
    { sizeBytes: number; contentType: string }
  >();

  constructor(private readonly baseUrl = "https://memory.r2.test") {}

  put(
    key: string,
    sizeBytes: number,
    contentType = "application/octet-stream",
  ): void {
    this.objects.set(key, { sizeBytes, contentType });
  }

  has(key: string): boolean {
    return this.objects.has(key);
  }

  clear(): void {
    this.objects.clear();
  }

  async presignPut(input: PresignPutInput): Promise<string> {
    const params = new URLSearchParams({
      op: "put",
      contentType: input.contentType,
      contentLength: String(input.contentLength),
      expires: String(input.expiresInSeconds),
    });
    return `${this.baseUrl}/${encodeObjectKeyPath(input.key)}?${params.toString()}`;
  }

  async presignGet(input: PresignGetInput): Promise<string> {
    const params = new URLSearchParams({
      op: "get",
      responseContentType: input.responseContentType,
      expires: String(input.expiresInSeconds),
    });
    return `${this.baseUrl}/${encodeObjectKeyPath(input.key)}?${params.toString()}`;
  }

  async headObject(key: string): Promise<HeadObjectResult | null> {
    const obj = this.objects.get(key);
    if (!obj) return null;
    return { contentLength: obj.sizeBytes };
  }

  async deleteObject(key: string): Promise<void> {
    this.objects.delete(key);
  }
}

export const defaultObjectStore: ObjectStore = new R2ObjectStore();
