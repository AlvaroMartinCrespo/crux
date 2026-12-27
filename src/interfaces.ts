/**
 * Interfaces compartidas del proyecto CRUX.
 */
import type { DownloadFile, DownloadState } from "./engines/types.js";

export type { DownloadFile, DownloadState };

/** Proyecto de descarga. */
export interface DownloadProject {
  id: number | null;
  name: string | null;
  created_at: string;
}

/** Registro de una descarga. */
export interface DownloadRecord {
  /** Metadatos opcionales del proyecto al que pertenece la descarga. */
  project?: DownloadProject;
  id: number;
  target: string;
  dir: string;
  state: DownloadState;
  totalBytes: number;
  completedBytes: number;
  error: string | null;
  /** Proceso que la está gestionando, si hay alguno. */
  pid: number | null;
  /** Latest transfer speed; zero for inactive downloads. */
  bytesPerSecond: number;
  /** Files and per-file progress reported by the engine. */
  files: DownloadFile[];
  /** Connected peers or HTTP connections. */
  connections: number;
  /** Available torrent seeders. */
  seeders: number;
  /** Higher values run first within the queue. */
  priority: number;
}

/** Alias de compatibilidad para registros de archivos de descarga. */
export type DownloadFileRecord = DownloadRecord;
