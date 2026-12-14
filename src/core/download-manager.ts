import type { DownloadEngine, DownloadState } from "../engines/types.js";
import type { DownloadRepository } from "../storage/repositories/downloads.js";
import { isDownloadable, parseLink } from "../utils/link-parser.js";
import { EventManager } from "./event-manager.js";

const UNFINISHED: DownloadState[] = ["active", "queued", "paused", "failed"];

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export class DownloadManager {
  readonly events = new EventManager();
  /** id del registro → id en el motor. */
  private readonly running = new Map<number, string>();

  constructor(
    private readonly engine: DownloadEngine,
    private readonly repo: DownloadRepository,
    private readonly keepHistory = true,
  ) {}

  /** Tarea 1.21: lo que dejó a medias un proceso que ya no existe queda en pausa. */
  restore(): void {
    for (const record of this.repo.list()) {
      if (record.pid === null || isAlive(record.pid)) continue;
      const interrupted = record.state === "active" || record.state === "queued";
      this.repo.update(record.id, { pid: null, ...(interrupted ? { state: "paused" } : {}) });
      if (interrupted) this.repo.log(record.id, "interrupted");
    }
  }

  /** Añade una descarga, o retoma la que ya existía con el mismo enlace y destino. */
  async add(target: string, dir: string): Promise<number> {
    const link = parseLink(target);
    if (!isDownloadable(link)) throw new Error(link.reason);

    const previous = this.repo
      .list()
      .find((r) => r.target === target && r.dir === dir && UNFINISHED.includes(r.state));
    if (previous && previous.pid !== null) {
      throw new Error("Esta descarga ya está en marcha en otro proceso de CRUX");
    }
    const { id } = previous ?? this.repo.create(target, dir);
    this.repo.update(id, { pid: process.pid, error: null });
    try {
      this.running.set(id, await this.engine.add(link, dir));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.repo.update(id, { error: message, pid: null });
      this.setState(id, "failed");
      throw error;
    }
    this.setState(id, "active");
    return id;
  }

  async pause(id: number): Promise<void> {
    await this.engine.pause(this.engineId(id));
    this.setState(id, "paused");
  }

  async resume(id: number): Promise<void> {
    await this.engine.resume(this.engineId(id));
    this.setState(id, "active");
  }

  async cancel(id: number): Promise<void> {
    await this.engine.remove(this.engineId(id));
    this.running.delete(id);
    this.repo.update(id, { pid: null });
    this.setState(id, "removed");
  }

  /** Consulta el motor, guarda el progreso y emite los eventos. */
  async poll(): Promise<void> {
    for (const [id, engineId] of this.running) {
      const status = await this.engine.status(engineId);
      if (status.nextId) {
        this.running.set(id, status.nextId);
        continue;
      }
      this.repo.update(id, {
        totalBytes: status.totalBytes,
        completedBytes: status.completedBytes,
        error: status.error ?? null,
      });
      this.events.emit("progress", this.repo.get(id)!, status);
      const finished = ["completed", "failed", "removed"].includes(status.state);
      if (finished) {
        this.running.delete(id);
        this.repo.update(id, { pid: null });
      }
      this.setState(id, status.state);
      if (status.state === "completed" && !this.keepHistory) this.repo.delete(id);
    }
  }

  /** Antes de salir: lo que seguía en marcha queda en pausa. */
  shutdown(): void {
    for (const id of this.running.keys()) {
      this.repo.update(id, { pid: null });
      this.setState(id, "paused");
    }
    this.running.clear();
  }

  private engineId(id: number): string {
    const engineId = this.running.get(id);
    if (!engineId) throw new Error(`La descarga ${id} no está en marcha`);
    return engineId;
  }

  private setState(id: number, state: DownloadState): void {
    const record = this.repo.get(id);
    if (!record || record.state === state) return;
    this.repo.update(id, { state });
    this.repo.log(id, state);
    this.events.emit("state", this.repo.get(id)!);
  }
}
