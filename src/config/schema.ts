import { z } from "zod";

/**
 * Esquema de la configuración de usuario (SPEC §6.2).
 *
 * Todos los campos tienen valor por defecto, de modo que un fichero de
 * configuración parcial (o vacío) siempre produce una configuración completa.
 * Las claves desconocidas se descartan.
 *
 * Convenciones:
 *  - Velocidades en bytes por segundo; `0` significa "sin límite".
 *  - Rutas a `null` significan "usar el valor por defecto del sistema"
 *    (la carpeta Descargas se resuelve en la tarea 1.5, no aquí).
 */

/** Qué hacer con las descargas en curso al cerrar CRUX (SPEC §9). */
export const closeBehaviors = ["keepDownloading", "stopDownloads"] as const;

export const configSchema = z.object({
  /** Carpeta de destino predeterminada. `null` = carpeta Descargas del sistema. */
  downloadDir: z.string().min(1).nullable().default(null),
  /** Carpeta específica para torrents. `null` = la misma que `downloadDir`. */
  torrentDir: z.string().min(1).nullable().default(null),
  /** Máximo de descargas simultáneas. */
  maxConcurrentDownloads: z.number().int().min(1).max(20).default(3),
  /** Máximo de conexiones por descarga (aria2 admite hasta 16). */
  maxConnectionsPerDownload: z.number().int().min(1).max(16).default(8),
  /** Límite global de velocidad en bytes/s. `0` = sin límite. */
  globalSpeedLimit: z.number().int().min(0).default(0),
  /** Límite de velocidad por descarga en bytes/s. `0` = sin límite. */
  perDownloadSpeedLimit: z.number().int().min(0).default(0),
  /** Comportamiento al cerrar CRUX. */
  onClose: z.enum(closeBehaviors).default("keepDownloading"),
  /** Conservar el historial de descargas. */
  keepHistory: z.boolean().default(true),
  /** Descomprimir automáticamente los archivos al completar la descarga. */
  autoExtract: z.boolean().default(false),
  /** Notificar al completar una descarga. */
  notifications: z.boolean().default(true),
});

/** Configuración completa y validada. */
export type CruxConfig = z.infer<typeof configSchema>;

/** Qué hacer al cerrar CRUX. */
export type CloseBehavior = (typeof closeBehaviors)[number];
