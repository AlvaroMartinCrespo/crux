import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { emitKeypressEvents, type Key } from "node:readline";
import { getConfigDir, loadConfig, resolveDownloadDir } from "../config/index.js";
import { DownloadManager } from "../core/download-manager.js";
import { startAria2 } from "../engines/aria2/index.js";
import { openDatabase } from "../storage/database.js";
import { DownloadRepository } from "../storage/repositories/downloads.js";
import { isDownloadable, parseLink } from "../utils/link-parser.js";

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Descarga en primer plano, con progreso, pausa y salida limpia. */
export async function download(target: string, output?: string): Promise<void> {
  const link = parseLink(target);
  if (!isDownloadable(link)) throw new Error(link.reason);

  const config = await loadConfig();
  const dir = resolve(output ?? (await resolveDownloadDir(config)));
  await mkdir(dir, { recursive: true });

  const db = openDatabase(join(getConfigDir(), "crux.db"));
  const engine = await startAria2(config.maxConnectionsPerDownload);
  const manager = new DownloadManager(engine, new DownloadRepository(db), config.keepHistory);
  let quit = false;
  let toggle = false;
  const onKey = (_: string, key: Key) => {
    if (key.name === "q" || (key.ctrl && key.name === "c")) quit = true;
    if (key.name === "space") toggle = true;
  };
  const onSignal = () => (quit = true);
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  if (process.stdin.isTTY) {
    emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.on("keypress", onKey);
    console.log("Espacio: pausar/reanudar · q: salir (el parcial se conserva)");
  }

  let state = "active";
  let failure: string | undefined;
  manager.events.on("progress", (_, s) => {
    state = s.state;
    failure = s.error;
    const percent = s.totalBytes ? Math.floor((s.completedBytes / s.totalBytes) * 100) : 0;
    process.stdout.write(
      `\r\x1b[K${s.state} ${percent}% · ${mb(s.completedBytes)} / ${mb(s.totalBytes)} · ${mb(s.bytesPerSecond)}/s`,
    );
  });

  try {
    manager.restore();
    const id = await manager.add(target, dir);
    while (!quit) {
      await manager.poll();
      if (state === "completed") {
        console.log(`\nGuardado en ${dir}`);
        return;
      }
      if (state === "failed") throw new Error(failure ?? "La descarga ha fallado");
      if (toggle) {
        toggle = false;
        if (state === "paused") {
          await manager.resume(id);
          state = "active";
        } else {
          await manager.pause(id);
          state = "paused";
        }
      }
      await new Promise((done) => setTimeout(done, 500));
    }
    console.log("\nDetenido. Repite el mismo comando para continuar.");
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    if (process.stdin.isTTY) {
      process.stdin.off("keypress", onKey);
      process.stdin.setRawMode(false);
      process.stdin.pause();
    }
    manager.shutdown();
    await engine.close();
    db.close();
  }
}
