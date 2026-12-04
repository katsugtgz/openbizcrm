import { sql, type SQLWrapper } from "drizzle-orm";
import { describe, it, expect, vi } from "vitest";
import { executeRows, shouldRequireSsl, type DbExecutor } from "./index";

describe("shouldRequireSsl (pure)", () => {
  it("loopback hosts stay plaintext", () => {
    expect(shouldRequireSsl("postgres://u:p@localhost:5432/db")).toBe(false);
    expect(shouldRequireSsl("postgres://u:p@127.0.0.1:5432/db")).toBe(false);
    expect(shouldRequireSsl("postgres://u:p@[::1]:5432/db")).toBe(false);
  });

  it("non-local hosts require ssl", () => {
    expect(shouldRequireSsl("postgres://u:p@db.internal:5432/db")).toBe(true);
    expect(
      shouldRequireSsl("postgres://u:p@ep-abc.us-east-2.aws.neon.tech/db"),
    ).toBe(true);
  });

  it("explicit sslmode in URL wins (no forced override)", () => {
    expect(
      shouldRequireSsl("postgres://u:p@db.internal/db?sslmode=disable"),
    ).toBe(false);
    expect(
      shouldRequireSsl("postgres://u:p@db.internal/db?sslmode=require"),
    ).toBe(false);
    expect(
      shouldRequireSsl("postgres://u:p@db.internal/db?sslmode=verify-full"),
    ).toBe(false);
  });

  it("unknown sslmode values fall back to the host default (cubic pr10)", () => {
    // postgres-js leaves SSL disabled for these: remote stays encrypted.
    expect(
      shouldRequireSsl("postgres://u:p@db.internal/db?sslmode=prefer"),
    ).toBe(true);
    expect(
      shouldRequireSsl("postgres://u:p@db.internal/db?sslmode=requier"),
    ).toBe(true);
    expect(
      shouldRequireSsl("postgres://u:p@localhost/db?sslmode=prefer"),
    ).toBe(false);
  });

  it("unix-socket ?host= entries stay plaintext (cubic pr10 r2)", () => {
    expect(
      shouldRequireSsl(
        "postgres://u:p@localhost:5432/db?host=/var/run/postgresql",
      ),
    ).toBe(false);
    expect(
      shouldRequireSsl(
        "postgres://u:p@localhost:5432/db?host=/var/run/postgresql,db.internal",
      ),
    ).toBe(true);
  });

  it("postgres-js ?host= override decides, not the authority (cubic pr10)", () => {
    expect(
      shouldRequireSsl("postgres://u:p@localhost:5432/db?host=db.internal"),
    ).toBe(true);
    expect(
      shouldRequireSsl("postgres://u:p@db.internal:5432/db?host=localhost"),
    ).toBe(false);
    // Multi-host: any non-loopback host requires TLS.
    expect(
      shouldRequireSsl(
        "postgres://u:p@localhost:5432/db?host=localhost,db.internal",
      ),
    ).toBe(true);
    expect(
      shouldRequireSsl(
        "postgres://u:p@localhost:5432/db?host=127.0.0.1,localhost",
      ),
    ).toBe(false);
  });

  it("unparseable URL fails closed to false (resolveDatabaseUrl throws later)", () => {
    expect(shouldRequireSsl("not-a-url")).toBe(false);
  });
});

describe("executeRows", () => {
  function fakeExec(result: unknown) {
    const execute = vi.fn(async (query: SQLWrapper) => {
      void query;
      return result;
    });
    return {
      exec: { execute } as unknown as DbExecutor,
      execute,
    };
  }

  it("returns rows directly when driver yields an array (postgres-js)", async () => {
    const { exec, execute } = fakeExec([{ n: 1 }, { n: 2 }]);
    const query = sql`SELECT 1`;
    await expect(executeRows<{ n: number }>(exec, query)).resolves.toEqual([
      { n: 1 },
      { n: 2 },
    ]);
    expect(execute).toHaveBeenCalledWith(query);

    const empty = fakeExec([]);
    await expect(executeRows(empty.exec, query)).resolves.toEqual([]);
  });

  it("extracts rows when driver yields { rows } (Neon)", async () => {
    const { exec } = fakeExec({ rows: [{ n: 1 }] });
    await expect(executeRows<{ n: number }>(exec, sql`SELECT 1`)).resolves.toEqual([
      { n: 1 },
    ]);

    const empty = fakeExec({ rows: [] });
    await expect(executeRows(empty.exec, sql`SELECT 1`)).resolves.toEqual([]);
  });

  it.each([null, {}, { rows: "bad" }])(
    "throws TypeError for unexpected driver result %j",
    async (badResult) => {
      const { exec } = fakeExec(badResult);
      await expect(executeRows(exec, sql`SELECT 1`)).rejects.toThrow(TypeError);
    },
  );
});
