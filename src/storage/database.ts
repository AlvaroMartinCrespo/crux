import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Cada entrada sube `user_version` en uno. No editar las ya publicadas. */
const MIGRATIONS = [
  `CREATE TABLE downloads (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     target TEXT NOT NULL,
     dir TEXT NOT NULL,
     state TEXT NOT NULL,
     total_bytes INTEGER NOT NULL DEFAULT 0,
     completed_bytes INTEGER NOT NULL DEFAULT 0,
     error TEXT,
     pid INTEGER,
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE TABLE history (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     download_id INTEGER NOT NULL REFERENCES downloads(id) ON DELETE CASCADE,
     action TEXT NOT NULL,
     at TEXT NOT NULL DEFAULT (datetime('now'))
   );`,
  `ALTER TABLE downloads ADD COLUMN bytes_per_second INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE downloads ADD COLUMN files TEXT NOT NULL DEFAULT '[]';
   ALTER TABLE downloads ADD COLUMN connections INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE downloads ADD COLUMN seeders INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE downloads ADD COLUMN priority INTEGER NOT NULL DEFAULT 0;`,
];

export function openDatabase(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;");
  const { user_version: version } = db.prepare("PRAGMA user_version").get() as {
    user_version: number;
  };
  for (let i = version; i < MIGRATIONS.length; i++) {
    db.exec(`BEGIN; ${MIGRATIONS[i]} PRAGMA user_version = ${i + 1}; COMMIT;`);
  }
  return db;
}
