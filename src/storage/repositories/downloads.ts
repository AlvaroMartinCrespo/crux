import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type {
  DownloadFile,
  DownloadRecord,
  DownloadState,
} from "../../interfaces.js";

export type { DownloadRecord } from "../../interfaces.js";

type Changes = Partial<Omit<DownloadRecord, "id" | "target" | "project">>;

const COLUMNS = {
  state: "state",
  totalBytes: "total_bytes",
  completedBytes: "completed_bytes",
  error: "error",
  pid: "pid",
  dir: "dir",
  bytesPerSecond: "bytes_per_second",
  files: "files",
  connections: "connections",
  seeders: "seeders",
  priority: "priority",
} as const;

const SELECT = `SELECT id, target, dir, state, total_bytes AS totalBytes,
  completed_bytes AS completedBytes, error, pid, bytes_per_second AS bytesPerSecond,
  files, connections, seeders, priority FROM downloads`;

/** Decode the JSON file list stored by SQLite. */
function decode(
  row: Record<string, unknown> | undefined,
): DownloadRecord | undefined {
  return row
    ? ({
        ...row,
        files: JSON.parse(row.files as string) as DownloadFile[],
      } as unknown as DownloadRecord)
    : undefined;
}

export class DownloadRepository {
  constructor(private readonly db: DatabaseSync) {}

  create(target: string, dir: string): DownloadRecord {
    const result = this.db
      .prepare(
        "INSERT INTO downloads (target, dir, state) VALUES (?, ?, 'queued')",
      )
      .run(target, dir);
    const id = Number(result.lastInsertRowid);
    this.log(id, "added");
    return this.get(id)!;
  }

  get(id: number): DownloadRecord | undefined {
    return decode(this.db.prepare(`${SELECT} WHERE id = ?`).get(id));
  }

  list(): DownloadRecord[] {
    return this.db
      .prepare(`${SELECT} ORDER BY priority DESC, id`)
      .all()
      .map((row) => decode(row)!);
  }

  update(id: number, changes: Changes): void {
    const keys = (Object.keys(changes) as (keyof Changes)[]).filter(
      (key) => key in COLUMNS,
    );
    if (keys.length === 0) return;
    const set = keys.map((key) => `${COLUMNS[key]} = ?`).join(", ");
    const values = keys.map((key) =>
      key === "files"
        ? JSON.stringify(changes.files)
        : (changes[key] as SQLInputValue),
    );
    this.db
      .prepare(`UPDATE downloads SET ${set} WHERE id = ?`)
      .run(...values, id);
  }

  delete(id: number): void {
    this.db.prepare("DELETE FROM downloads WHERE id = ?").run(id);
  }

  log(id: number, action: string): void {
    this.db
      .prepare("INSERT INTO history (download_id, action) VALUES (?, ?)")
      .run(id, action);
  }

  history(id: number): string[] {
    const rows = this.db
      .prepare("SELECT action FROM history WHERE download_id = ? ORDER BY id")
      .all(id) as { action: string }[];
    return rows.map((row) => row.action);
  }
}

export type { DownloadState };
