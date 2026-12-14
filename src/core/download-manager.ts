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
    /** Maximum active transfers across all adapters. */
    private readonly concurrency = 3,
  ) {}

  /** Tarea 1.21: lo que dejó a medias un proceso que ya no existe queda en pausa. */
  restore(): void {
    for (const record of this.repo.list()) {
      if (record.pid === null || isAlive(record.pid)) continue;
      const interrupted =
        record.state === "active" || record.state === "queued";
      this.repo.update(record.id, {
        pid: null,
        bytesPerSecond: 0,
        ...(interrupted ? { state: "paused" } : {}),
      });
      if (interrupted) this.repo.log(record.id, "interrupted");
    }
  }

  /** Añade una descarga, o retoma la que ya existía con el mismo enlace y destino. */
  async add(target: string, dir: string): Promise<number> {
    const link = parseLink(target);
    if (!isDownloadable(link)) throw new Error(link.reason);

    const previous = this.repo
      .list()
      .find(
        (r) =>
          r.target === target && r.dir === dir && UNFINISHED.includes(r.state),
      );
    if (previous && previous.pid !== null) {
      if (previous.pid === process.pid) return previous.id;
      throw new Error(
        "This download is already running in another CRUX process.",
      );
    }
    const { id } = previous ?? this.repo.create(target, dir);
    this.repo.update(id, { error: null });
    this.setState(id, "queued");
    await this.pump();
    return id;
  }

  async pause(id: number): Promise<void> {
    this.record(id);
    if (this.running.has(id)) await this.engine.pause(this.engineId(id));
    this.repo.update(id, { bytesPerSecond: 0 });
    this.setState(id, "paused");
    await this.pump();
  }

  async resume(id: number): Promise<void> {
    const record = this.record(id);
    if (!["paused", "failed"].includes(record.state))
      throw new Error("Only paused or failed downloads can be resumed.");
    this.repo.update(id, { error: null });
    this.setState(id, "queued");
    await this.pump();
  }

  async cancel(id: number): Promise<void> {
    this.record(id);
    if (this.running.has(id)) await this.engine.remove(this.engineId(id));
    this.running.delete(id);
    this.repo.update(id, { pid: null, bytesPerSecond: 0 });
    this.setState(id, "removed");
    await this.pump();
  }

  /** Consulta el motor, guarda el progreso y emite los eventos. */
  async poll(): Promise<void> {
    for (const [id, engineId] of this.running) {
      if (this.repo.get(id)?.state !== "active") continue;
      let status;
      try {
        status = await this.engine.status(engineId);
      } catch (error) {
        this.repo.update(id, {
          error: error instanceof Error ? error.message : String(error),
          pid: null,
          bytesPerSecond: 0,
        });
        this.running.delete(id);
        this.setState(id, "failed");
        continue;
      }
      if (status.nextId) {
        this.running.set(id, status.nextId);
        continue;
      }
      this.repo.update(id, {
        totalBytes: status.totalBytes,
        completedBytes: status.completedBytes,
        error: status.error ?? null,
        bytesPerSecond: status.state === "active" ? status.bytesPerSecond : 0,
        ...(status.files ? { files: status.files } : {}),
        connections: status.connections ?? 0,
        seeders: status.seeders ?? 0,
      });
      this.events.emit("progress", this.repo.get(id)!, status);
      const finished = ["completed", "failed", "removed"].includes(
        status.state,
      );
      if (finished) {
        this.running.delete(id);
        this.repo.update(id, { pid: null });
      }
      this.setState(id, status.state);
      if (status.state === "completed" && !this.keepHistory)
        this.repo.delete(id);
    }
    await this.pump();
  }

  /** Antes de salir: lo que seguía en marcha queda en pausa. */
  shutdown(): void {
    for (const id of this.running.keys()) {
      this.repo.update(id, { pid: null, bytesPerSecond: 0 });
      this.setState(id, "paused");
    }
    this.running.clear();
  }

  /** Return durable snapshots for the CLI and all connected terminal dashboards. */
  list() {
    return this.repo.list();
  }

  /** Change queue priority without interrupting an active transfer. */
  prioritize(id: number, priority: number): void {
    this.record(id);
    if (!Number.isInteger(priority) || priority < 0 || priority > 100)
      throw new Error("Priority must be an integer from 0 to 100.");
    this.repo.update(id, { priority });
  }

  /** Change the destination only when no engine owns partial files. */
  move(id: number, dir: string): void {
    const record = this.record(id);
    if (this.running.has(id) || record.completedBytes > 0)
      throw new Error(
        "Destination can only change before downloading any bytes. Add a new download to use another folder.",
      );
    this.repo.update(id, { dir });
  }

  /** Apply per-download speed or torrent-file settings supported by the selected engine. */
  async configure(
    id: number,
    options: { speedLimit?: number; files?: number[] },
  ): Promise<void> {
    const record = this.record(id);
    if (!this.engine.configure)
      throw new Error("This engine cannot change live settings.");
    if (
      options.speedLimit !== undefined &&
      (!Number.isSafeInteger(options.speedLimit) || options.speedLimit < 0)
    )
      throw new Error(
        "Speed must be a nonnegative integer in bytes per second.",
      );
    if (
      options.files &&
      (!options.files.length ||
        options.files.some(
          (index) => !record.files.some((file) => file.index === index),
        ))
    )
      throw new Error("Choose valid file indices from the download details.");
    await this.engine.configure(this.engineId(id), options);
  }

  /** Forget inactive history without deleting any local files. */
  forget(id: number): void {
    const record = this.record(id);
    if (this.running.has(id) || record.state === "queued")
      throw new Error("Cancel the download before removing its history.");
    this.repo.delete(id);
  }

  /** Validate a public record ID. */
  private record(id: number) {
    const record = this.repo.get(id);
    if (!record) throw new Error(`Download ${id} does not exist.`);
    return record;
  }

  /** Fill available slots in priority order, isolating startup errors to their own record. */
  private async pump(): Promise<void> {
    let active = this.repo
      .list()
      .filter((record) => record.state === "active").length;
    for (const record of this.repo.list()) {
      if (active >= this.concurrency) break;
      if (record.state !== "queued") continue;
      try {
        const existing = this.running.get(record.id);
        if (existing) await this.engine.resume(existing);
        else {
          const link = parseLink(record.target);
          if (!isDownloadable(link)) throw new Error(link.reason);
          this.running.set(record.id, await this.engine.add(link, record.dir));
        }
        this.repo.update(record.id, { pid: process.pid, error: null });
        this.setState(record.id, "active");
        active++;
      } catch (error) {
        this.repo.update(record.id, {
          error: error instanceof Error ? error.message : String(error),
          pid: null,
        });
        this.setState(record.id, "failed");
      }
    }
  }

  private engineId(id: number): string {
    const engineId = this.running.get(id);
    if (!engineId) throw new Error(`Download ${id} is not running.`);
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
