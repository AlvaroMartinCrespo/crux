#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_URL =
  process.env.CRUX_REPO_URL ?? "https://github.com/AlvaroMartinCrespo/crux.git";
const ARCHIVE_URL =
  "https://codeload.github.com/AlvaroMartinCrespo/crux/tar.gz/refs/heads/main";
const SUPPORTED_NODE = "Node.js 22.22.2+, 24.15.0+ or 26+";
const isWindows = process.platform === "win32";

/** Print an informational installer line. */
function info(message) {
  console.log(`[crux] ${message}`);
}

/** Print a warning without failing the installation. */
function warn(message) {
  console.warn(`[crux] Warning: ${message}`);
}

/** Abort with a clear, user-actionable error. */
function fail(message) {
  console.error(`[crux] Error: ${message}`);
  process.exit(1);
}

/** Quote arguments safely when spawning through cmd.exe on Windows. */
function quoteWindows(value) {
  return /[\s"&|<>^]/.test(value) ? `"${value.replaceAll('"', '\\"')}"` : value;
}

/** Run an external command and inherit its output. */
function run(command, args, options = {}) {
  const {
    cwd,
    allowFail = false,
    stdio = "inherit",
    env = process.env,
  } = options;
  const result = isWindows
    ? spawnSync([command, ...args].map(quoteWindows).join(" "), {
        cwd,
        stdio,
        shell: true,
        env,
      })
    : spawnSync(command, args, { cwd, stdio, env });
  if (result.error) {
    if (allowFail) return result;
    fail(`Could not run ${command}: ${result.error.message}`);
  }
  if (result.status !== 0 && !allowFail)
    fail(`${command} exited with code ${result.status ?? "unknown"}.`);
  return result;
}

/** Check whether a command is available without printing anything. */
function hasCommand(command, args = ["--version"]) {
  return run(command, args, { allowFail: true, stdio: "ignore" }).status === 0;
}

/** Read a --flag=value or --flag value argument. */
function optionValue(args, name) {
  const prefix = `${name}=`;
  const inline = args.find((arg) => arg.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(`CRUX installer

Usage:
  install.sh [options]          macOS / Linux
  install.ps1 [options]         Windows PowerShell
  node scripts/install.mjs      Any platform with Node.js

Options:
  --source <folder>       Build from an existing CRUX checkout
  --install-dir <folder>  Source folder used by the remote installer
  --prefix <folder>       User-local npm prefix (no sudo/admin required)
  --no-path               Do not add the executable folder to PATH

Environment overrides:
  CRUX_SOURCE_DIR, CRUX_INSTALL_DIR, CRUX_PREFIX, CRUX_NO_PATH=1

The installer downloads CRUX if needed, installs dependencies, builds it and
places the "crux" command in a user-local folder. Optional download tools can
be checked afterwards with "crux doctor".`);
  process.exit(0);
}

const [nodeMajor, nodeMinor, nodePatch] = process.versions.node
  .split(".")
  .map(Number);
if (nodeMajor < 22)
  fail(
    `CRUX requires ${SUPPORTED_NODE}. Found Node.js ${process.versions.node}.`,
  );
const nodeIsSupported =
  (nodeMajor === 22 &&
    (nodeMinor > 22 || (nodeMinor === 22 && nodePatch >= 2))) ||
  (nodeMajor === 24 &&
    (nodeMinor > 15 || (nodeMinor === 15 && nodePatch >= 0))) ||
  nodeMajor >= 26;
if (!nodeIsSupported)
  warn(
    `Node.js ${process.versions.node} is outside the recommended range (${SUPPORTED_NODE}). Continuing anyway.`,
  );

if (!hasCommand("npm"))
  fail(
    "npm was not found. Install Node.js with npm and run this installer again.",
  );

const scriptDir = dirname(fileURLToPath(import.meta.url));
const localRoot = resolve(scriptDir, "..");
let detectedLocalSource;
try {
  const pkg = JSON.parse(readFileSync(join(localRoot, "package.json"), "utf8"));
  if (pkg.name === "crux" && existsSync(join(localRoot, "src")))
    detectedLocalSource = localRoot;
} catch {
  /* Running from a downloaded temporary copy. */
}

const home = homedir();
const localAppData = process.env.LOCALAPPDATA ?? join(home, "AppData", "Local");
const prefix = resolve(
  optionValue(args, "--prefix") ??
    process.env.CRUX_PREFIX ??
    (isWindows ? join(localAppData, "Crux") : join(home, ".local")),
);
const defaultInstallDir = isWindows
  ? join(prefix, "source")
  : join(prefix, "share", "crux");
const sourceOverride =
  optionValue(args, "--source") ?? process.env.CRUX_SOURCE_DIR;
const installDirOverride =
  optionValue(args, "--install-dir") ?? process.env.CRUX_INSTALL_DIR;
const noPath =
  args.includes("--no-path") ||
  process.env.CRUX_NO_PATH === "1" ||
  process.env.CRUX_NO_PATH === "true";

/** Clone or download CRUX into a persistent source folder. */
async function fetchSource(target) {
  mkdirSync(dirname(target), { recursive: true });
  if (existsSync(target)) {
    const pkgPath = join(target, "package.json");
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      if (pkg.name !== "crux")
        fail(
          `Install folder ${target} contains a different package. Choose another --install-dir.`,
        );
      if (existsSync(join(target, ".git")) && hasCommand("git")) {
        info("Updating CRUX source...");
        const update = run("git", ["-C", target, "pull", "--ff-only"], {
          allowFail: true,
        });
        if (update.status !== 0)
          warn(
            "Could not update the existing source; using the current checkout.",
          );
      } else {
        info(`Using existing CRUX source in ${target}.`);
      }
      return;
    }
    if (readdirSync(target).length > 0)
      fail(
        `Install folder ${target} is not empty and does not contain CRUX. Choose another --install-dir.`,
      );
  }

  if (hasCommand("git")) {
    if (!existsSync(join(target, ".git")))
      run("git", [
        "clone",
        "--depth",
        "1",
        "--branch",
        "main",
        REPO_URL,
        target,
      ]);
    else run("git", ["-C", target, "pull", "--ff-only"]);
    return;
  }

  info("git was not found; downloading the CRUX source archive...");
  const response = await fetch(ARCHIVE_URL, {
    headers: { "User-Agent": "crux-installer" },
  });
  if (!response.ok)
    fail(
      `Could not download CRUX source (HTTP ${response.status}). Install git and retry.`,
    );
  const archive = join(
    tmpdir(),
    `crux-source-${Date.now()}-${Math.random().toString(16).slice(2)}.tar.gz`,
  );
  mkdirSync(target, { recursive: true });
  try {
    writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
    run("tar", ["-xzf", archive, "-C", target, "--strip-components=1"]);
  } finally {
    rmSync(archive, { force: true });
  }
}

/** Add a folder to PATH for future terminals and the current process. */
function ensureOnPath(binDir) {
  const pathValue = process.env.PATH ?? "";
  const alreadyOnPath = pathValue
    .split(delimiter)
    .filter(Boolean)
    .some((entry) =>
      isWindows
        ? entry.toLowerCase() === binDir.toLowerCase()
        : resolve(entry) === binDir,
    );
  if (alreadyOnPath) {
    process.env.PATH = `${binDir}${delimiter}${pathValue}`;
    return false;
  }

  if (isWindows) {
    const script = [
      "$entry = $env:CRUX_PATH_ENTRY",
      "$current = [Environment]::GetEnvironmentVariable('Path', 'User')",
      "$parts = @()",
      "if ($current) { $parts = $current -split ';' }",
      "if ($parts -notcontains $entry) {",
      "  $next = if ([string]::IsNullOrWhiteSpace($current)) { $entry } else { $current.TrimEnd(';') + ';' + $entry }",
      "  [Environment]::SetEnvironmentVariable('Path', $next, 'User')",
      "}",
    ].join("; ");
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        script,
      ],
      {
        stdio: "ignore",
        env: { ...process.env, CRUX_PATH_ENTRY: binDir },
      },
    );
    process.env.PATH = `${binDir}${delimiter}${pathValue}`;
    if (result.status !== 0) {
      warn(
        `Could not update PATH automatically. Add this folder to PATH: ${binDir}`,
      );
      return false;
    }
    return true;
  }

  const shell = basename(process.env.SHELL ?? "");
  let rcFile = join(home, ".profile");
  if (shell === "zsh") rcFile = join(home, ".zshrc");
  else if (shell === "bash") rcFile = join(home, ".bashrc");
  else if (shell === "fish")
    rcFile = join(home, ".config", "fish", "config.fish");
  mkdirSync(dirname(rcFile), { recursive: true });
  const existing = existsSync(rcFile) ? readFileSync(rcFile, "utf8") : "";
  const quotedDir = binDir.replaceAll('"', '\\"');
  const line =
    shell === "fish"
      ? `fish_add_path "${quotedDir}"`
      : `export PATH="${quotedDir}:$PATH"`;
  if (!existing.includes(binDir))
    appendFileSync(rcFile, `\n# Added by CRUX installer\n${line}\n`);
  process.env.PATH = `${binDir}${delimiter}${pathValue}`;
  info(`Added ${binDir} to PATH in ${rcFile}.`);
  return true;
}

let sourceDir;
if (sourceOverride) {
  sourceDir = resolve(sourceOverride);
  const pkgPath = join(sourceDir, "package.json");
  if (!existsSync(pkgPath))
    fail(`No package.json found in --source folder: ${sourceDir}`);
  if (JSON.parse(readFileSync(pkgPath, "utf8")).name !== "crux")
    fail(`The --source folder is not CRUX: ${sourceDir}`);
  info(`Using CRUX source from ${sourceDir}.`);
} else if (detectedLocalSource) {
  sourceDir = detectedLocalSource;
  info(`Installing from the local CRUX checkout: ${sourceDir}`);
} else {
  sourceDir = resolve(installDirOverride ?? defaultInstallDir);
  info(`Install folder: ${sourceDir}`);
  await fetchSource(sourceDir);
}

info("Installing dependencies...");
run("npm", ["ci", "--no-audit", "--no-fund"], { cwd: sourceDir });

info("Building CRUX...");
run("npm", ["run", "build"], { cwd: sourceDir });

info(`Installing the crux command into ${prefix}...`);
mkdirSync(prefix, { recursive: true });
run(
  "npm",
  [
    "install",
    "--global",
    "--prefix",
    prefix,
    "--no-audit",
    "--no-fund",
    sourceDir,
  ],
  { cwd: sourceDir },
);

const binDir = isWindows ? prefix : join(prefix, "bin");
const launcher = isWindows ? join(binDir, "crux.cmd") : join(binDir, "crux");
if (!existsSync(launcher))
  fail(`npm finished but the crux launcher was not created at ${launcher}.`);

let pathChanged = false;
if (!noPath) pathChanged = ensureOnPath(binDir);
else process.env.PATH = `${binDir}${delimiter}${process.env.PATH ?? ""}`;

const version = run("crux", ["--version"], {
  allowFail: true,
  stdio: "pipe",
});
if (version.status !== 0 || !String(version.stdout ?? "").trim()) {
  warn(
    `The launcher exists at ${launcher}, but it did not respond to --version.`,
  );
} else {
  info(`CRUX ${String(version.stdout).trim()} installed successfully.`);
}
info(`Executable: ${launcher}`);
info("Check optional download tools with: crux doctor");
if (pathChanged)
  info(
    "Close and reopen your terminal (or reload your shell profile), then run: crux",
  );
else info("Run: crux");
