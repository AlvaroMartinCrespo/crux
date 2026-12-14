import { describe, expect, it } from "vitest";
import { createDefaultConfig, parseConfig } from "../src/config/index.js";

describe("config: valores por defecto", () => {
  it("genera una configuración completa a partir de un objeto vacío", () => {
    expect(createDefaultConfig()).toEqual({
      downloadDir: null,
      torrentDir: null,
      maxConcurrentDownloads: 3,
      maxConnectionsPerDownload: 8,
      globalSpeedLimit: 0,
      perDownloadSpeedLimit: 0,
      onClose: "keepDownloading",
      keepHistory: true,
      autoExtract: false,
      notifications: true,
    });
  });

  it("devuelve objetos independientes en cada llamada", () => {
    const a = createDefaultConfig();
    const b = createDefaultConfig();
    a.maxConcurrentDownloads = 10;
    expect(b.maxConcurrentDownloads).toBe(3);
  });
});

describe("config: parseConfig", () => {
  it("completa con valores por defecto una configuración parcial", () => {
    const config = parseConfig({ downloadDir: "/tmp/dl", autoExtract: true });
    expect(config.downloadDir).toBe("/tmp/dl");
    expect(config.autoExtract).toBe(true);
    expect(config.maxConcurrentDownloads).toBe(3);
  });

  it("descarta claves desconocidas", () => {
    const config = parseConfig({ notifications: false, claveFutura: 1 });
    expect(config.notifications).toBe(false);
    expect(config).not.toHaveProperty("claveFutura");
  });

  it("acepta los valores límite válidos", () => {
    expect(() =>
      parseConfig({
        maxConcurrentDownloads: 1,
        maxConnectionsPerDownload: 16,
        globalSpeedLimit: 0,
        onClose: "stopDownloads",
      }),
    ).not.toThrow();
  });

  it.each([
    ["descargas simultáneas a 0", { maxConcurrentDownloads: 0 }],
    ["descargas simultáneas decimales", { maxConcurrentDownloads: 2.5 }],
    ["más de 16 conexiones por descarga", { maxConnectionsPerDownload: 17 }],
    ["límite de velocidad negativo", { globalSpeedLimit: -1 }],
    ["límite por descarga como texto", { perDownloadSpeedLimit: "10MB" }],
    ["comportamiento al cerrar desconocido", { onClose: "explode" }],
    ["carpeta de descargas vacía", { downloadDir: "" }],
    ["booleano como texto", { keepHistory: "yes" }],
  ])("rechaza %s", (_nombre, input) => {
    expect(() => parseConfig(input)).toThrow();
  });

  it("rechaza entradas que no son un objeto", () => {
    expect(() => parseConfig(null)).toThrow();
    expect(() => parseConfig("config")).toThrow();
  });
});
