import { configSchema, type CruxConfig } from "./schema.js";

export { closeBehaviors, configSchema } from "./schema.js";
export type { CloseBehavior, CruxConfig } from "./schema.js";
export { createDefaultConfig } from "./defaults.js";

/**
 * Valida datos de origen desconocido (p. ej. el fichero del usuario) y los
 * completa con los valores por defecto. Lanza `ZodError` si algún valor es inválido.
 */
export function parseConfig(input: unknown): CruxConfig {
  return configSchema.parse(input);
}

export {
  defaultPathEnv,
  getConfigDir,
  getConfigFilePath,
  getDownloadsDir,
  parseXdgDownloadDir,
  resolveDownloadDir,
  resolveTorrentDir,
} from "./paths.js";
export type { PathEnv } from "./paths.js";
export { ConfigError, loadConfig, saveConfig, updateConfig } from "./store.js";
