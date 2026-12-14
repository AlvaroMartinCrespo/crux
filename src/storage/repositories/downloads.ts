import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { DownloadState } from "../../engines/types.js";

export interface DownloadRecord {
  id: number;
  target: string;
  dir: string;
  state: DownloadState;
  totalBytes: number;
  completedBytes: number;
  error: string | null;
  /** Proceso que la está gestionando, si hay alguno. */
  pid: number | null;
}

type Changes = Partial<
  Pick<DownloadRecord, "state" | "totalBytes" | "completedBytes" | "error" | "pid">
>;

const COLUMNS = {
  state: "state",
  totalBytes: "total_bytes",
  completedBytes: "completed_bytes",
  error: "error",
  pid: "pid",
} as const;

const SELECT = `SELECT id, target, dir, state, total_bytes AS totalBytes,
  completed_bytes AS completedBytes, error, pid FROM downloads`;

export class DownloadRepository {
  constructor(private readonly db: DatabaseSync) {}

  create(target: string, dir: string): DownloadRecord {
    const result = this.db
      .prepare("INSERT INTO downloads (target, dir, state) VALUES (?, ?, 'queued')")
      .run(target, dir);
    const id = Number(result.lastInsertRowid);
    this.log(id, "added");
    return this.get(id)!;
  }

  get(id: number): DownloadRecord | undefined {
    return this.db.prepare(`${SELECT} WHERE id = ?`).get(id) as DownloadRecord | undefined;
  }

  list(): DownloadRecord[] {
    return this.db.prepare(`${SELECT} ORDER BY id`).all() as unknown as DownloadRecord[];
  }

  update(id: number, changes: Changes): void {
    const keys = Object.keys(changes) as (keyof Changes)[];
    if (keys.length === 0) return;
    const set = keys.map((key) => `${COLUMNS[key]} = ?`).join(", ");
    const values = keys.map((key) => changes[key] as SQLInputValue);
    this.db.prepare(`UPDATE downloads SET ${set} WHERE id = ?`).run(...values, id);
  }

  delete(id: number): void {
    this.db.prepare("DELETE FROM downloads WHERE id = ?").run(id);
  }

  log(id: number, action: string): void {
    this.db.prepare("INSERT INTO history (download_id, action) VALUES (?, ?)").run(id, action);
  }

  history(id: number): string[] {
    const rows = this.db
      .prepare("SELECT action FROM history WHERE download_id = ? ORDER BY id")
      .all(id) as { action: string }[];
    return rows.map((row) => row.action);
  }
}
