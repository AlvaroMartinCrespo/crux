import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { CruxConfig } from "./schema.js";

/**
 * Rutas del sistema: carpeta de Descargas (SPEC §6.1) y ubicación del
 * fichero de configuración del usuario.
 *
 * Todas las funciones reciben el entorno (`PathEnv`) como parámetro opcional
 * para poder probarse en cualquier sistema operativo sin tocar el disco real.
 */

export interface PathEnv {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  homeDir: string;
  /** Lee un fichero de texto; devuelve `null` si no existe o no es legible. */
  readTextFile: (filePath: string) => string | null;
}

export function defaultPathEnv(): PathEnv {
  return {
    platform: process.platform,
    env: process.env,
    homeDir: homedir(),
    readTextFile: (filePath) => {
      try {
        return readFileSync(filePath, "utf8");
      } catch {
        return null;
      }
    },
  };
}

/** Módulo `path` adecuado al sistema operativo indicado. */
function pathFor(platform: NodeJS.Platform): path.PlatformPath {
  return platform === "win32" ? path.win32 : path.posix;
}

/** Devuelve el valor solo si es una ruta absoluta no vacía. */
function absoluteOrNull(p: PathEnv, value: string | undefined): string | null {
  if (!value) return null;
  return pathFor(p.platform).isAbsolute(value) ? value : null;
}

/**
 * Extrae `XDG_DOWNLOAD_DIR` del contenido de `user-dirs.dirs`.
 * Formato: `XDG_DOWNLOAD_DIR="$HOME/Descargas"`. Devuelve `null` si no está
 * definida, no es absoluta o apunta al propio HOME (XDG usa `$HOME` para
 * indicar "carpeta desactivada").
 */
export function parseXdgDownloadDir(
  content: string,
  homeDir: string,
): string | null {
  const match = /^\s*XDG_DOWNLOAD_DIR\s*=\s*"?([^"\n]*)"?\s*$/m.exec(content);
  const raw = match?.[1]?.trim();
  if (!raw) return null;

  const expanded = raw
    .replace(/^\$HOME(?=\/|$)/, homeDir)
    .replace(/^\$\{HOME\}(?=\/|$)/, homeDir);
  if (!path.posix.isAbsolute(expanded)) return null;

  const normalized = path.posix.normalize(expanded).replace(/\/+$/, "");
  if (
    normalized === "" ||
    normalized === path.posix.normalize(homeDir).replace(/\/+$/, "")
  ) {
    return null;
  }
  return normalized;
}

/**
 * Carpeta de Descargas del usuario según el sistema operativo.
 *
 *  - macOS: `~/Downloads`
 *  - Linux: `XDG_DOWNLOAD_DIR` de `user-dirs.dirs` (respeta idioma y
 *    personalización); si no existe, `~/Downloads`.
 *  - Windows: `%USERPROFILE%\Downloads`.
 *
 * No comprueba que la carpeta exista ni la crea.
 */
export function getDownloadsDir(p: PathEnv = defaultPathEnv()): string {
  const pf = pathFor(p.platform);

  if (p.platform === "linux") {
    const configHome =
      absoluteOrNull(p, p.env.XDG_CONFIG_HOME) ?? pf.join(p.homeDir, ".config");
    const content = p.readTextFile(pf.join(configHome, "user-dirs.dirs"));
    const xdg =
      content === null ? null : parseXdgDownloadDir(content, p.homeDir);
    if (xdg) return xdg;
  }

  if (p.platform === "win32") {
    const profile = absoluteOrNull(p, p.env.USERPROFILE) ?? p.homeDir;
    return pf.join(profile, "Downloads");
  }

  return pf.join(p.homeDir, "Downloads");
}

/**
 * Carpeta de destino efectiva: la configurada por el usuario o, si es `null`,
 * la carpeta de Descargas del sistema.
 */
export function resolveDownloadDir(
  config: Pick<CruxConfig, "downloadDir">,
  p: PathEnv = defaultPathEnv(),
): string {
  return config.downloadDir ?? getDownloadsDir(p);
}

/**
 * Carpeta efectiva para torrents: `torrentDir` si está definida; si no, la
 * misma que las descargas normales.
 */
export function resolveTorrentDir(
  config: Pick<CruxConfig, "downloadDir" | "torrentDir">,
  p: PathEnv = defaultPathEnv(),
): string {
  return config.torrentDir ?? resolveDownloadDir(config, p);
}

/**
 * Carpeta de configuración de CRUX.
 *
 *  - `CRUX_CONFIG_DIR` si está definida (absoluta).
 *  - Windows: `%APPDATA%\crux`.
 *  - macOS y Linux: `$XDG_CONFIG_HOME/crux` o `~/.config/crux`.
 */
export function getConfigDir(p: PathEnv = defaultPathEnv()): string {
  const pf = pathFor(p.platform);

  const override = absoluteOrNull(p, p.env.CRUX_CONFIG_DIR);
  if (override) return override;

  if (p.platform === "win32") {
    const appData =
      absoluteOrNull(p, p.env.APPDATA) ??
      pf.join(p.homeDir, "AppData", "Roaming");
    return pf.join(appData, "crux");
  }

  const configHome =
    absoluteOrNull(p, p.env.XDG_CONFIG_HOME) ?? pf.join(p.homeDir, ".config");
  return pf.join(configHome, "crux");
}

/** Ruta del fichero de configuración del usuario (`config.json`). */
export function getConfigFilePath(p: PathEnv = defaultPathEnv()): string {
  return pathFor(p.platform).join(getConfigDir(p), "config.json");
}
