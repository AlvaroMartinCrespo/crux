import type { DownloadableLink } from "../utils/link-parser.js";

export type DownloadState =
  "active" | "queued" | "paused" | "completed" | "failed" | "removed";

export interface DownloadStatus {
  id: string;
  state: DownloadState;
  totalBytes: number;
  completedBytes: number;
  bytesPerSecond: number;
  error?: string;
  /** Descarga que sustituye a esta (p. ej. tras obtener los metadatos de un magnet). */
  nextId?: string;
  /** Files reported by the engine, including torrent selection and progress. */
  files?: DownloadFile[];
  /** Connected peers or HTTP connections. */
  connections?: number;
  /** Available torrent seeders. */
  seeders?: number;
}

/** A file belonging to a download. */
export interface DownloadFile {
  /** Engine file index, starting at one. */
  index: number;
  /** Absolute path supplied by the engine. */
  path: string;
  /** File size in bytes. */
  totalBytes: number;
  /** Downloaded bytes. */
  completedBytes: number;
  /** Whether this file is selected. */
  selected: boolean;
  /** Private resumable staging file, when the adapter reports one. */
  partialPath?: string;
  /** False when the final path is metadata only and has not been installed by CRUX. */
  owned?: boolean;
}

/** Interfaz común para los motores de descarga (tarea 1.14). */
export interface DownloadEngine {
  add(link: DownloadableLink, dir: string): Promise<string>;
  status(id: string): Promise<DownloadStatus>;
  pause(id: string): Promise<void>;
  resume(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  close(): Promise<void>;
  /** Apply supported engine settings; unsupported settings must be rejected. */
  configure?(
    id: string,
    options: { speedLimit?: number; files?: number[] },
  ): Promise<void>;
}
