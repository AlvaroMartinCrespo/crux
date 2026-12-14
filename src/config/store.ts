import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ZodError } from "zod";
import { createDefaultConfig } from "./defaults.js";
import { getConfigFilePath } from "./paths.js";
import { configSchema, type CruxConfig } from "./schema.js";

/**
 * Lectura y escritura del fichero de configuración del usuario (JSON).
 *
 * - Si el fichero no existe, se usa la configuración por defecto.
 * - Si existe pero está corrupto o tiene valores inválidos, se lanza un
 *   `ConfigError` con la ruta y el motivo; nunca se sobrescribe en silencio.
 * - La escritura es atómica (fichero temporal + rename) para no dejar un
 *   fichero a medias si el proceso se interrumpe.
 */

export class ConfigError extends Error {
  constructor(
    message: string,
    readonly filePath: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "ConfigError";
  }
}

function describeZodError(error: ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
}

/** Lee la configuración del usuario. Devuelve los valores por defecto si no hay fichero. */
export async function loadConfig(
  filePath: string = getConfigFilePath(),
): Promise<CruxConfig> {
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return createDefaultConfig();
    throw new ConfigError(
      `Cannot read configuration at ${filePath}`,
      filePath,
      {
        cause: error,
      },
    );
  }

  // Un fichero vacío o solo con espacios equivale a "sin configuración".
  if (text.trim() === "") return createDefaultConfig();

  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new ConfigError(
      `Configuration at ${filePath} is not valid JSON`,
      filePath,
      {
        cause: error,
      },
    );
  }

  const result = configSchema.safeParse(data);
  if (!result.success) {
    throw new ConfigError(
      `Invalid configuration at ${filePath}: ${describeZodError(result.error)}`,
      filePath,
      { cause: result.error },
    );
  }
  return result.data;
}

/**
 * Valida y guarda la configuración, creando la carpeta si hace falta.
 * Devuelve la configuración tal y como se ha guardado (validada y completa).
 */
export async function saveConfig(
  config: unknown,
  filePath: string = getConfigFilePath(),
): Promise<CruxConfig> {
  const parsed = configSchema.safeParse(config);
  if (!parsed.success) {
    throw new ConfigError(
      `Configuration was not saved: ${describeZodError(parsed.error)}`,
      filePath,
      { cause: parsed.error },
    );
  }

  const tmpPath = `${filePath}.${process.pid}.tmp`;
  try {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(
      tmpPath,
      `${JSON.stringify(parsed.data, null, 2)}\n`,
      "utf8",
    );
    await rename(tmpPath, filePath);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw new ConfigError(
      `Cannot save configuration at ${filePath}`,
      filePath,
      {
        cause: error,
      },
    );
  }
  return parsed.data;
}

/** Carga, aplica un cambio parcial y guarda. */
export async function updateConfig(
  patch: Partial<CruxConfig>,
  filePath: string = getConfigFilePath(),
): Promise<CruxConfig> {
  const current = await loadConfig(filePath);
  return saveConfig({ ...current, ...patch }, filePath);
}
