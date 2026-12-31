import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { Db, DbStatement, DbValue } from './db.js';
import { SCHEMA_SQL } from './schema.js';

/** Adapter SQLite lokal (dev server & tes) dengan antarmuka yang sama seperti D1. */
export class NodeDb implements Db {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec(SCHEMA_SQL);
  }

  prepare(sql: string): DbStatement {
    const db = this.db;
    const wrap = (values: DbValue[]): DbStatement => ({
      bind: (...next: DbValue[]) => wrap(next),
      all: async <T>() => db.prepare(sql).all(...(values as SQLInputValue[])) as T[],
      first: async <T>() => (db.prepare(sql).get(...(values as SQLInputValue[])) as T | undefined) ?? null,
      run: async () => {
        const res = db.prepare(sql).run(...(values as SQLInputValue[]));
        return { changes: Number(res.changes), lastRowId: Number(res.lastInsertRowid) };
      },
    });
    return wrap([]);
  }

  close(): void {
    this.db.close();
  }
}
