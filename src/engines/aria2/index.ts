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
  errorCode?: string;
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

/** Additional public trackers used when magnets/torrents need peers. */
export const PUBLIC_TRACKERS = [
  "udp://tracker.opentrackr.org:1337/announce",
  "udp://open.stealth.si:80/announce",
  "udp://tracker.torrent.eu.org:451/announce",
  "udp://exodus.desync.com:6969/announce",
  "udp://tracker.openbittorrent.com:6969/announce",
  "udp://opentracker.io:6969/announce",
  "udp://tracker.moeking.me:6969/announce",
];

const RPC_TIMEOUT_MS = 15_000;

/** Ask aria2 for only the fields CRUX uses to avoid multi-megabyte bitfield payloads. */
const STATUS_KEYS = [
  "gid",
  "status",
  "totalLength",
  "completedLength",
  "downloadSpeed",
  "errorCode",
  "errorMessage",
  "followedBy",
  "files",
  "connections",
  "numSeeders",
];

/** Retry only transport/timeout failures; JSON-RPC errors are deterministic. */
function isTransientRpcError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" ||
      error.name === "AbortError" ||
      error.name === "TypeError")
  );
}

const ARIA2_ERROR_HINTS: Record<string, string> = {
  "2": "Timed out with no progress. For torrents, no peers were found; check the tracker link, firewall or DHT, then retry.",
  "3": "The server or file was not found (HTTP 404).",
  "4": "The download exceeded the maximum number of retries.",
  "5": "The download was too slow and was stopped.",
  "6": "A network problem interrupted the download.",
  "9": "Not enough disk space is available.",
  "12": "A file with the same name already exists.",
  "13": "A file conflict occurred at the destination.",
  "18": "The server does not support resumable ranges.",
  "19": "Checksum mismatch after downloading.",
  "22": "HTTP authentication failed.",
  "24": "The server returned an invalid HTTP response.",
  "27": "The server returned an HTTP error status.",
};

function statusError(raw: RawStatus): string | undefined {
  const message = raw.errorMessage?.trim();
  const hint = raw.errorCode ? ARIA2_ERROR_HINTS[raw.errorCode] : undefined;
  if (hint && message) return `${hint} (${message})`;
  return hint ?? message;
}

/** Add public trackers that are missing from a magnet URI. */
export function withPublicTrackers(uri: string): string {
  let result = uri;
  const lower = uri.toLowerCase();
  for (const tracker of PUBLIC_TRACKERS) {
    const encoded = encodeURIComponent(tracker).toLowerCase();
    if (lower.includes(encoded) || lower.includes(tracker.toLowerCase()))
      continue;
    result += `${result.includes("?") ? "&" : "?"}tr=${encodeURIComponent(tracker)}`;
  }
  return result;
}

export function toStatus(raw: RawStatus): DownloadStatus {
  const error = statusError(raw);
  return {
    id: raw.gid,
    state: STATES[raw.status] ?? "failed",
    totalBytes: Number(raw.totalLength),
    completedBytes: Number(raw.completedLength),
    bytesPerSecond: Number(raw.downloadSpeed),
    ...(error ? { error } : {}),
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

/** Fetch a remote .torrent payload and reject HTML error pages. */
export async function fetchTorrent(url: string): Promise<string> {
  const response = await fetch(url, {
    redirect: "follow",
    headers: { "User-Agent": "CRUX/0.0.1" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok)
    throw new Error(
      `Could not download the torrent file (HTTP ${response.status} ${response.statusText}).`.trim(),
    );
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > 20 * 1024 * 1024)
    throw new Error("The torrent file is larger than 20 MiB.");
  const data = Buffer.from(await response.arrayBuffer());
  if (!data.length) throw new Error("The torrent file is empty.");
  if (data.length > 20 * 1024 * 1024)
    throw new Error("The torrent file is larger than 20 MiB.");
  if (data[0] !== "d".charCodeAt(0))
    throw new Error(
      "The .torrent link returned an HTML page or invalid data instead of a torrent file.",
    );
  return data.toString("base64");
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
      "--enable-dht=true",
      "--enable-peer-exchange=true",
      "--bt-enable-lpd=true",
      `--bt-tracker=${PUBLIC_TRACKERS.join(",")}`,
      "--bt-stop-timeout=180",
      "--bt-tracker-connect-timeout=15",
      "--bt-tracker-timeout=15",
      "--bt-tracker-interval=60",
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

  async function rpc<T>(
    method: string,
    params: unknown[],
    timeoutMs = RPC_TIMEOUT_MS,
  ): Promise<T> {
    const response = await fetch(`http://127.0.0.1:${port}/jsonrpc`, {
      method: "POST",
      signal: AbortSignal.timeout(timeoutMs),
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

  async function call<T>(method: string, ...params: unknown[]): Promise<T> {
    return rpc<T>(method, params);
  }

  for (let attempt = 0; ; attempt++) {
    try {
      await rpc("getVersion", [], 5000);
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
      if (link.kind === "torrent" && link.source === "url") {
        const data = await fetchTorrent(link.location);
        return call<string>("addTorrent", data, [], { dir });
      }
      if (link.kind === "magnet")
        return call<string>("addUri", [withPublicTrackers(link.uri)], {
          dir,
        });
      if (
        link.kind === "http" ||
        link.kind === "https" ||
        link.kind === "ftp" ||
        link.kind === "sftp"
      ) {
        const options: Record<string, unknown> = { dir };
        if (link.kind !== "ftp" && link.kind !== "sftp") {
          if (link.headers?.length) options.header = link.headers;
          if (link.fileName) options.out = link.fileName;
        }
        return call<string>("addUri", [link.url], options);
      }
      throw new Error("This link cannot be downloaded by aria2.");
    },
    status: async (id) => {
      let lastError: unknown;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          return toStatus(
            await rpc<RawStatus>("tellStatus", [id, STATUS_KEYS]),
          );
        } catch (error) {
          lastError = error;
          if (!isTransientRpcError(error) || attempt === 1) throw error;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      throw lastError;
    },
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
