import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
  mkdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ConfigError,
  createDefaultConfig,
  loadConfig,
  saveConfig,
  updateConfig,
} from "../src/config/index.js";

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "crux-config-"));
  file = path.join(dir, "sub", "config.json");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("loadConfig", () => {
  it("devuelve los valores por defecto si el fichero no existe", async () => {
    expect(await loadConfig(file)).toEqual(createDefaultConfig());
  });

  it("devuelve los valores por defecto si el fichero está vacío", async () => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "  \n");
    expect(await loadConfig(file)).toEqual(createDefaultConfig());
  });

  it("completa un fichero parcial", async () => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ autoExtract: true }));
    const config = await loadConfig(file);
    expect(config.autoExtract).toBe(true);
    expect(config.maxConcurrentDownloads).toBe(3);
  });

  it("acepta un BOM al principio", async () => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '\uFEFF{"notifications": false}');
    expect((await loadConfig(file)).notifications).toBe(false);
  });

  it("lanza ConfigError con JSON corrupto", async () => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "{ no es json");
    await expect(loadConfig(file)).rejects.toThrow(ConfigError);
    await expect(loadConfig(file)).rejects.toThrow(/not valid JSON/);
  });

  it("lanza ConfigError indicando el campo inválido", async () => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ maxConnectionsPerDownload: 99 }));
    await expect(loadConfig(file)).rejects.toThrow(/maxConnectionsPerDownload/);
  });

  it("lanza ConfigError si la ruta es un directorio", async () => {
    await expect(loadConfig(dir)).rejects.toThrow(ConfigError);
  });
});

describe("saveConfig", () => {
  it("crea la carpeta y guarda un JSON legible", async () => {
    const saved = await saveConfig({ downloadDir: "/tmp/dl" }, file);
    expect(saved.downloadDir).toBe("/tmp/dl");
    const text = await readFile(file, "utf8");
    expect(text.endsWith("\n")).toBe(true);
    expect(JSON.parse(text)).toEqual(saved);
  });

  it("recupera lo guardado (ida y vuelta)", async () => {
    const config = {
      ...createDefaultConfig(),
      onClose: "stopDownloads" as const,
    };
    await saveConfig(config, file);
    expect(await loadConfig(file)).toEqual(config);
  });

  it("rechaza configuración inválida sin tocar el fichero", async () => {
    await saveConfig({ autoExtract: true }, file);
    await expect(
      saveConfig({ maxConcurrentDownloads: 0 }, file),
    ).rejects.toThrow(ConfigError);
    expect((await loadConfig(file)).autoExtract).toBe(true);
  });

  it("no deja ficheros temporales", async () => {
    await saveConfig({}, file);
    await saveConfig({ keepHistory: false }, file);
    expect(await readdir(path.dirname(file))).toEqual(["config.json"]);
  });
});

describe("updateConfig", () => {
  it("aplica un cambio parcial conservando el resto", async () => {
    await saveConfig({ autoExtract: true, maxConcurrentDownloads: 5 }, file);
    const updated = await updateConfig({ maxConcurrentDownloads: 7 }, file);
    expect(updated.maxConcurrentDownloads).toBe(7);
    expect(updated.autoExtract).toBe(true);
    expect(await loadConfig(file)).toEqual(updated);
  });

  it("funciona sin fichero previo", async () => {
    const updated = await updateConfig({ notifications: false }, file);
    expect(updated.notifications).toBe(false);
  });
});
