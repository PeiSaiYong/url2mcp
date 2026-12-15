import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

type SqlValue = string | number | null | Uint8Array;

function normalizeParams(values: unknown[]): SqlValue[] {
  return values.map((v) => {
    if (v === undefined || v === null) return null;
    if (typeof v === "boolean") return v ? 1 : 0;
    if (typeof v === "string" || typeof v === "number") return v;
    if (v instanceof Uint8Array) return v;
    return String(v);
  });
}

export function createSqliteD1(): D1Database {
  const db = new DatabaseSync(":memory:");
  const migrationsDir = path.resolve(process.cwd(), "migrations");
  const migrationFiles = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of migrationFiles) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
    db.exec(sql);
  }

  const makeStmt = (query: string, bound: SqlValue[] = []) => {
    const stmtObj = {
      bind(...values: unknown[]) {
        return makeStmt(query, normalizeParams(values));
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const prepared = db.prepare(query);
        const row = prepared.get(...bound) as Record<string, unknown> | undefined;
        if (!row) return null;
        if (colName) return (row[colName] as T) ?? null;
        return row as T;
      },
      async all<T = Record<string, unknown>>() {
        const prepared = db.prepare(query);
        const results = prepared.all(...bound) as T[];
        return {
          success: true,
          results,
          meta: {
            duration: 1,
            size_after: 0,
            rows_read: results.length,
            rows_written: 0,
            last_row_id: 0,
            changed_db: false,
            changes: 0,
          },
        };
      },
      async run() {
        const prepared = db.prepare(query);
        const info = prepared.run(...bound);
        return {
          success: true,
          results: [],
          meta: {
            duration: 1,
            size_after: 0,
            rows_read: 0,
            rows_written: Number(info.changes ?? 0),
            last_row_id: Number(info.lastInsertRowid ?? 0),
            changed_db: Number(info.changes ?? 0) > 0,
            changes: Number(info.changes ?? 0),
          },
        };
      },
      async raw() {
        const prepared = db.prepare(query);
        const rows = prepared.all(...bound) as Record<string, unknown>[];
        return rows.map((r) => Object.values(r));
      },
    };
    return stmtObj;
  };

  return {
    prepare(query: string) {
      return makeStmt(query);
    },
    async batch(statements: Array<{ run: () => Promise<unknown> }>) {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of statements) {
          out.push(await s.run());
        }
        db.exec("COMMIT");
        return out;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    async exec(rawSql: string) {
      db.exec(rawSql);
      return { count: 1, duration: 1 };
    },
    async dump() {
      return new ArrayBuffer(0);
    },
  } as unknown as D1Database;
}
