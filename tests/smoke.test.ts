import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const cli = fileURLToPath(new URL("../src/cli/index.ts", import.meta.url));
const pkg = JSON.parse(readFileSync(`${root}package.json`, "utf8")) as {
  version: string;
};

/** Ejecuta el CLI real (sin compilar) y devuelve su salida estándar. */
function runCli(...args: string[]): string {
  return execFileSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

describe("CLI (smoke)", () => {
  it("muestra la versión definida en package.json", () => {
    expect(runCli("--version").trim()).toBe(pkg.version);
  });

  it("muestra la ayuda con el argumento y las opciones principales", () => {
    const help = runCli("--help");
    expect(help).toContain("crux");
    expect(help).toContain("[targets...]");
    expect(help).toContain("multi-part");
    expect(help).toContain("--output");
    expect(help).toContain("daemon");
  });

  it("rechaza una entrada que no es un enlace", () => {
    expect(() => runCli("hola", "-o", "/tmp")).toThrow(/Expected a URL/);
  });

  it("prints valid JSON diagnostics, including globally parsed flags", () => {
    const report = JSON.parse(runCli("doctor", "--json")) as {
      mega: string;
      tools: unknown[];
    };
    expect(report.mega).toContain("built-in");
    expect(report.tools).toHaveLength(4);
  });

  it("lists archive management and accessibility options", () => {
    const help = runCli("--help");
    expect(help).toContain("archive");
    expect(help).toContain("--plain");
    expect(help).toContain("--video");
  });
});
