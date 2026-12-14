import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { link, mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { File } from "megajs";
import { assertSafeDestination } from "../../utils/files.js";
import type { DownloadableLink } from "../../utils/link-parser.js";
import type { DownloadEngine, DownloadStatus } from "../types.js";

/** A loaded public MEGA share and its transfer lifecycle. */
interface MegaJob {
  /** Public progress snapshot. */
  status: DownloadStatus;
  /** Share root. */
  root: File;
  /** Destination folder. */
  dir: string;
  /** Cancellation for the current transfer. */
  controller?: AbortController;
  /** Settles when all file streams close. */
  done?: Promise<void>;
  /** Files successfully decrypted, verified and installed in this process. */
  verified: Set<string>;
}

/** Reject unsafe or nonportable remote path components instead of rewriting them. */
export function safeMegaName(name: string | null): string {
  if (
    !name ||
    name === "." ||
    name === ".." ||
    /[/\\<>:"|?*]/.test(name) ||
    [...name].some(
      (character) =>
        character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) ||
    /[. ]$/.test(name) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
  ) {
    throw new Error("The MEGA share contains an unsafe filename.");
  }
  return name;
}

/** Public MEGA files and folders, decrypted and integrity-checked by megajs. */
export class MegaEngine implements DownloadEngine {
  /** Transfers owned by this adapter. */
  private readonly jobs = new Map<string, MegaJob>();

  /** Load share metadata and begin downloading files in the background. */
  async add(parsed: DownloadableLink, dir: string): Promise<string> {
    if (parsed.kind !== "mega")
      throw new Error("This adapter requires a public MEGA link.");
    if (parsed.url.startsWith("mega:"))
      throw new Error(
        "Use a public https://mega.nz/file/ or /folder/ link including its decryption key.",
      );
    const root = File.fromURL(parsed.url);
    await root.loadAttributes();
    const id = randomUUID();
    const job: MegaJob = {
      root,
      dir,
      verified: new Set(),
      status: {
        id,
        state: "active",
        totalBytes: 0,
        completedBytes: 0,
        bytesPerSecond: 0,
        files: [],
      },
    };
    const collect = (file: File, parent: string): void => {
      const path = join(parent, safeMegaName(file.name));
      if (file.directory)
        for (const child of file.children ?? []) collect(child, path);
      else {
        job.status.totalBytes += file.size ?? 0;
        job.status.files!.push({
          index: job.status.files!.length + 1,
          path,
          totalBytes: file.size ?? 0,
          completedBytes: 0,
          selected: true,
          owned: false,
        });
      }
    };
    collect(root, dir);
    const names = job.status.files!.map((file) => file.path.toLowerCase());
    if (new Set(names).size !== names.length)
      throw new Error("The MEGA share contains conflicting filenames.");
    this.jobs.set(id, job);
    this.start(job);
    return id;
  }

  /** Return transfer progress without exposing cryptographic keys. */
  async status(id: string): Promise<DownloadStatus> {
    return this.get(id).status;
  }

  /** Abort active streams and retain partial files. */
  async pause(id: string): Promise<void> {
    const job = this.get(id);
    job.status.state = "paused";
    job.controller?.abort();
    await job.done;
  }

  /** Restart unfinished files so the complete-file integrity check remains enabled. */
  async resume(id: string): Promise<void> {
    const job = this.get(id);
    job.status.state = "active";
    delete job.status.error;
    this.start(job);
  }

  /** Cancel a transfer, preserving files. */
  async remove(id: string): Promise<void> {
    await this.pause(id);
    this.get(id).status.state = "removed";
  }

  /** Close every outstanding stream. */
  async close(): Promise<void> {
    await Promise.all(
      [...this.jobs]
        .filter(([, job]) => job.status.state === "active")
        .map(([id]) => this.pause(id)),
    );
  }

  /** Locate a transfer. */
  private get(id: string): MegaJob {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Unknown MEGA download: ${id}`);
    return job;
  }

  /** Transfer files sequentially through private staging files, never overwriting destinations. */
  private start(job: MegaJob): void {
    const controller = new AbortController();
    job.controller = controller;
    job.done = (async () => {
      const files: File[] = [];
      const collect = (file: File): void => {
        if (file.directory)
          for (const child of file.children ?? []) collect(child);
        else files.push(file);
      };
      collect(job.root);
      for (const [index, file] of files.entries()) {
        const info = job.status.files![index];
        if (job.verified.has(info.path)) continue;
        controller.signal.throwIfAborted();
        await mkdir(job.dir, { recursive: true });
        await assertSafeDestination(job.dir, info.path);
        if (info.partialPath) {
          await assertSafeDestination(job.dir, info.partialPath);
          await rm(info.partialPath, { force: true });
          await rmdir(dirname(info.partialPath));
        }
        const temp = await mkdtemp(join(job.dir, ".crux-mega-"));
        const partial = join(temp, "download.part");
        info.partialPath = partial;
        const source = file.download({});
        info.completedBytes = 0;
        const start = Date.now();
        source.on("data", (chunk: Buffer) => {
          info.completedBytes += chunk.length;
          job.status.completedBytes = job.status.files!.reduce(
            (sum, entry) => sum + entry.completedBytes,
            0,
          );
          job.status.bytesPerSecond =
            info.completedBytes / Math.max(1, (Date.now() - start) / 1000);
        });
        await pipeline(source, createWriteStream(partial, { flags: "wx" }), {
          signal: controller.signal,
        });
        await assertSafeDestination(job.dir, info.path);
        await mkdir(dirname(info.path), { recursive: true });
        try {
          await link(partial, info.path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          if ((await checksum(partial)) !== (await checksum(info.path)))
            throw new Error(
              "A different file already exists at the MEGA destination. Choose another folder.",
              { cause: error },
            );
        }
        job.verified.add(info.path);
        info.owned = true;
        await rm(temp, { recursive: true, force: true });
        delete info.partialPath;
      }
      job.status.state = "completed";
    })()
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          job.status.state = "failed";
          job.status.error =
            error instanceof Error ? error.message : String(error);
        }
      })
      .finally(() => {
        job.status.bytesPerSecond = 0;
      });
  }
}

/** Hash an existing file without buffering it, for safe restart deduplication. */
async function checksum(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path))
    hash.update(chunk as Buffer);
  return hash.digest("hex");
}
