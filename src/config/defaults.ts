import { configSchema, type CruxConfig } from "./schema.js";

/**
 * Devuelve una configuración nueva con todos los valores por defecto.
 * Se genera a partir del esquema para que ambos no puedan desincronizarse.
 */
export function createDefaultConfig(): CruxConfig {
  return configSchema.parse({});
}
