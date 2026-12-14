import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CruxConfig } from "../../config/schema.js";
import type { DownloadableLink } from "../../utils/link-parser.js";
import type {
  DownloadEngine,
  DownloadState,
  DownloadStatus,
} from "../types.js";

export const INSTALL_HINT =
  "aria2c was not found. Install it with: brew install aria2 (macOS), " +
  "apt install aria2 (Linux) or winget install aria2.aria2 (Windows). Restart your terminal afterwards.";

const STATES: Record<string, DownloadState> = {
  active: "active",
  waiting: "queued",
  paused: "paused",
  complete: "completed",
  error: "failed",
  removed: "removed",
};

export interface RawStatus {
  gid: string;
  status: string;
  totalLength: string;
  completedLength: string;
  downloadSpeed: string;
  errorMessage?: string;
  followedBy?: string[];
  files?: {
    index: string;
    path: string;
    length: string;
    completedLength: string;
    selected: string;
  }[];
  connections?: string;
  numSeeders?: string;
}

export function toStatus(raw: RawStatus): DownloadStatus {
  return {
    id: raw.gid,
    state: STATES[raw.status] ?? "failed",
    totalBytes: Number(raw.totalLength),
    completedBytes: Number(raw.completedLength),
    bytesPerSecond: Number(raw.downloadSpeed),
    ...(raw.errorMessage ? { error: raw.errorMessage } : {}),
    ...(raw.followedBy?.[0] ? { nextId: raw.followedBy[0] } : {}),
    files: raw.files?.map((file) => ({
      index: Number(file.index),
      path: file.path,
      totalBytes: Number(file.length),
      completedBytes: Number(file.completedLength),
      selected: file.selected === "true",
    })),
    connections: Number(raw.connections ?? 0),
    seeders: Number(raw.numSeeders ?? 0),
  };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        resolve(typeof address === "object" && address ? address.port : 6800),
      );
    });
  });
}

/** Arranca un `aria2c` propio y habla con él por JSON-RPC (tareas 1.10–1.13). */
export async function startAria2(
  connections: number,
  config?: CruxConfig,
): Promise<DownloadEngine> {
  const secret = randomBytes(16).toString("hex");
  const port = await freePort();
  const tmp = await mkdtemp(join(tmpdir(), "crux-"));
  const conf = join(tmp, "aria2.conf");
  // El secreto va en un fichero privado para que no aparezca en `ps`.
  await writeFile(conf, `rpc-secret=${secret}\n`, { mode: 0o600 });

  const child = spawn(
    "aria2c",
    [
      `--conf-path=${conf}`,
      "--enable-rpc",
      `--rpc-listen-port=${port}`,
      `--stop-with-process=${process.pid}`,
      "--continue=true",
      "--seed-time=0",
      "--rpc-listen-all=false",
      "--auto-file-renaming=true",
      "--allow-overwrite=false",
      "--max-tries=5",
      "--retry-wait=3",
      `--max-concurrent-downloads=${config?.maxConcurrentDownloads ?? 3}`,
      `--max-overall-download-limit=${config?.globalSpeedLimit ?? 0}`,
      `--max-download-limit=${config?.perDownloadSpeedLimit ?? 0}`,
      `--max-connection-per-server=${connections}`,
      `--split=${connections}`,
      "--quiet=true",
    ],
    // Grupo propio: Ctrl+C no mata a aria2 antes de que guarde el progreso.
    { stdio: "ignore", detached: true },
  );
  let failure: Error | undefined;
  child.on("error", (error: NodeJS.ErrnoException) => {
    failure = error.code === "ENOENT" ? new Error(INSTALL_HINT) : error;
  });
  const exited = new Promise<void>((resolve) =>
    child.on("close", () => resolve()),
  );

  async function call<T>(method: string, ...params: unknown[]): Promise<T> {
    const response = await fetch(`http://127.0.0.1:${port}/jsonrpc`, {
      method: "POST",
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: `aria2.${method}`,
        params: [`token:${secret}`, ...params],
      }),
    });
    const body = (await response.json()) as {
      result?: T;
      error?: { message: string };
    };
    if (body.error) throw new Error(body.error.message);
    return body.result as T;
  }

  for (let attempt = 0; ; attempt++) {
    try {
      await call("getVersion");
      break;
    } catch (error) {
      if (failure || attempt >= 50) {
        child.kill();
        await rm(tmp, { recursive: true, force: true });
        throw failure ?? error;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  return {
    async add(link: DownloadableLink, dir: string) {
      if (link.engine !== "aria2")
        throw new Error("This link requires a different download engine.");
      if (link.kind === "torrent" && link.source === "file") {
        const data = (await readFile(link.location)).toString("base64");
        return call<string>("addTorrent", data, [], { dir });
      }
      const uri =
        link.kind === "magnet"
          ? link.uri
          : link.kind === "torrent"
            ? link.location
            : link.url;
      return call<string>("addUri", [uri], { dir });
    },
    status: async (id) => toStatus(await call<RawStatus>("tellStatus", id)),
    pause: async (id) => void (await call("pause", id)),
    resume: async (id) => void (await call("unpause", id)),
    remove: async (id) => void (await call("forceRemove", id)),
    async configure(id, options) {
      await call("changeOption", id, {
        ...(options.speedLimit !== undefined
          ? { "max-download-limit": String(options.speedLimit) }
          : {}),
        ...(options.files ? { "select-file": options.files.join(",") } : {}),
      });
    },
    async close() {
      await call("shutdown").catch(() => child.kill());
      await exited;
      await rm(tmp, { recursive: true, force: true });
    },
  };
}
