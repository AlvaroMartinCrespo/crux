import type { DownloadableLink } from "../utils/link-parser.js";

export type DownloadState = "active" | "queued" | "paused" | "completed" | "failed" | "removed";

export interface DownloadStatus {
  id: string;
  state: DownloadState;
  totalBytes: number;
  completedBytes: number;
  bytesPerSecond: number;
  error?: string;
  /** Descarga que sustituye a esta (p. ej. tras obtener los metadatos de un magnet). */
  nextId?: string;
}

/** Interfaz común para los motores de descarga (tarea 1.14). */
export interface DownloadEngine {
  add(link: DownloadableLink, dir: string): Promise<string>;
  status(id: string): Promise<DownloadStatus>;
  pause(id: string): Promise<void>;
  resume(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  close(): Promise<void>;
}
