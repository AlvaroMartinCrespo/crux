import { spawn } from "node:child_process";
import { mkdir, open, readFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";
import { resolve } from "node:path";
import { homedir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { getConfigDir } from "../config/index.js";
import { parseLink } from "../utils/link-parser.js";
import {
  socketPath,
  type DaemonMethod,
  type DaemonParams,
} from "./protocol.js";

/** Send one authenticated newline-delimited request to the local download service. */
export async function request<T = unknown>(
  method: DaemonMethod,
  params: DaemonParams = {},
  dir = getConfigDir(),
): Promise<T> {
  if (params.output)
    params = {
      ...params,
      output: resolve(params.output.replace(/^~(?=[/\\]|$)/, homedir())),
    };
  if (method === "add" && params.target) {
    const normalize = (line: string): string => {
      const link = parseLink(line);
      if (link.kind === "torrent" && link.source === "file")
        return resolve(link.location.replace(/^~(?=[/\\]|$)/, homedir()));
      return line;
    };
    const lines = params.target.split(/\r?\n/);
    params = {
      ...params,
      target:
        lines.length === 1
          ? normalize(params.target)
          : lines
              .map((line) => line.trim())
              .filter(Boolean)
              .map(normalize)
              .join("\n"),
    };
  }
  const { token } = JSON.parse(
    await readFile(join(dir, "daemon.json"), "utf8"),
  ) as { token: string };
  return new Promise<T>((resolve, reject) => {
    const socket = createConnection(socketPath(dir));
    let text = "";
    let settled = false;
    socket.setTimeout(30_000, () =>
      socket.destroy(
        new Error("The CRUX daemon did not respond within 30 seconds."),
      ),
    );
    socket.on("error", reject);
    socket.once("connect", () =>
      socket.write(`${JSON.stringify({ ...params, method, token })}\n`),
    );
    socket.on("data", (data) => {
      text += data.toString();
      if (Buffer.byteLength(text) > 16 * 1024 * 1024) {
        socket.destroy(new Error("Daemon response is too large."));
        return;
      }
      if (!text.includes("\n")) return;
      settled = true;
      socket.end();
      try {
        const response = JSON.parse(text.slice(0, text.indexOf("\n"))) as {
          ok: boolean;
          result: T;
          error?: string;
        };
        if (!response.ok)
          reject(new Error(response.error ?? "Daemon request failed."));
        else resolve(response.result);
      } catch (error) {
        reject(error);
      }
    });
    socket.once("close", () => {
      if (!settled)
        reject(new Error("The daemon disconnected before replying."));
    });
  });
}

/** Probe without starting a service or changing user files. */
export async function daemonStatus(
  dir = getConfigDir(),
): Promise<{ pid: number; downloads: number } | null> {
  try {
    return await request("status", {}, dir);
  } catch {
    return null;
  }
}

/** Start a detached Node process, allowing concurrent clients to share its lock. */
export async function ensureDaemon(dir = getConfigDir()): Promise<void> {
  if (await daemonStatus(dir)) return;
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const source = import.meta.url.endsWith(".ts");
  const entry = fileURLToPath(
    new URL(source ? "./entry.ts" : "./entry.js", import.meta.url),
  );
  const log = await open(join(dir, "daemon.log"), "a", 0o600);
  let failure: Error | undefined;
  try {
    const child = spawn(
      process.execPath,
      [
        ...(source ? ["--import", "tsx"] : []),
        "--disable-warning=ExperimentalWarning",
        entry,
      ],
      {
        detached: true,
        windowsHide: true,
        stdio: ["ignore", log.fd, log.fd],
        env: { ...process.env, CRUX_CONFIG_DIR: dir },
      },
    );
    child.on("error", (error) => {
      failure = error;
    });
    child.unref();
  } finally {
    await log.close();
  }
  for (let attempt = 0; attempt < 100; attempt++) {
    if (failure) throw failure;
    if (await daemonStatus(dir)) return;
    await delay(100);
  }
  throw new Error(`Could not start CRUX. Check ${join(dir, "daemon.log")}.`);
}

/** Stop the daemon and wait until it releases its lock and listening socket. */
export async function stopDaemon(dir = getConfigDir()): Promise<void> {
  if (!(await daemonStatus(dir))) return;
  await request("stop", {}, dir);
  for (let attempt = 0; attempt < 150; attempt++) {
    if (!(await daemonStatus(dir))) return;
    await delay(100);
  }
  throw new Error(
    "The daemon is still shutting down. Partial files have not been deleted.",
  );
}
