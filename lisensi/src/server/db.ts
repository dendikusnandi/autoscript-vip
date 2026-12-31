export type DbValue = string | number | null;

export interface DbRunResult {
  changes: number;
  lastRowId: number;
}

export interface DbStatement {
  bind(...values: DbValue[]): DbStatement;
  all<T>(): Promise<T[]>;
  first<T>(): Promise<T | null>;
  run(): Promise<DbRunResult>;
}

/** Antarmuka minimal yang sama untuk Cloudflare D1 dan adapter Node (dev/tes). */
export interface Db {
  prepare(sql: string): DbStatement;
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  all<T>(): Promise<{ results?: T[] }>;
  first<T>(): Promise<T | null>;
  run(): Promise<{ meta?: { changes?: number; last_row_id?: number } }>;
}

export interface D1DatabaseLike {
  prepare(sql: string): D1PreparedStatementLike;
}

export function fromD1(d1: D1DatabaseLike): Db {
  const wrap = (bound: D1PreparedStatementLike): DbStatement => ({
    bind: (...values: DbValue[]) => wrap(bound.bind(...values)),
    all: async <T>() => {
      const res = await bound.all<T>();
      return res.results ?? [];
    },
    first: async <T>() => (await bound.first<T>()) ?? null,
    run: async () => {
      const res = await bound.run();
      return {
        changes: Number(res.meta?.changes ?? 0),
        lastRowId: Number(res.meta?.last_row_id ?? 0),
      };
    },
  });
  return { prepare: (sql: string) => wrap(d1.prepare(sql)) };
}
