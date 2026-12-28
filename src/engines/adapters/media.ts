import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { DownloadableLink } from "../../utils/link-parser.js";
import type { DownloadEngine, DownloadStatus } from "../types.js";

/** Installation guidance for the optional video engine. */
export const MEDIA_INSTALL_HINT =
  "yt-dlp was not found. macOS: brew install yt-dlp ffmpeg; Linux: pipx install yt-dlp (install ffmpeg with your package manager); Windows: winget install yt-dlp.yt-dlp and winget install Gyan.FFmpeg. Restart your terminal afterwards.";

/** One managed yt-dlp process. */
interface MediaJob {
  /** Public progress snapshot. */
  status: DownloadStatus;
  /** Original page URL. */
  url: string;
  /** Destination folder. */
  dir: string;
  /** Current process, absent while paused. */
  child?: ChildProcess;
  /** Completion of the current process. */
  exited?: Promise<void>;
}

/** Convert yt-dlp's JSON progress into a stable, numeric snapshot. */
export function parseMediaProgress(
  line: string,
): Partial<DownloadStatus> | undefined {
  if (!line.startsWith("CRUX_PROGRESS:")) return undefined;
  try {
    const data = JSON.parse(line.slice("CRUX_PROGRESS:".length)) as Record<
      string,
      unknown
    >;
    const number = (value: unknown): number => {
      const parsed =
        typeof value === "number"
          ? value
          : typeof value === "string" && value.trim() !== ""
            ? Number(value)
            : Number.NaN;
      return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
    };
    return {
      completedBytes: number(data.downloaded),
      totalBytes: number(data.total) || number(data.estimate),
      bytesPerSecond: number(data.speed),
      ...(typeof data.filename === "string"
        ? {
            files: [
              {
                index: 1,
                path: data.filename,
                partialPath: `${data.filename}.part`,
                totalBytes: number(data.total) || number(data.estimate),
                completedBytes: number(data.downloaded),
                selected: true,
              },
            ],
          }
        : {}),
    };
  } catch {
    return undefined;
  }
}

/** Video downloads delegated to yt-dlp, with resumable .part files. */
export class MediaEngine implements DownloadEngine {
  /** Jobs owned by this adapter. */
  private readonly jobs = new Map<string, MediaJob>();

  /** Accept an executable and prefix arguments for platform-independent integration tests. */
  constructor(
    private readonly executable = "yt-dlp",
    private readonly prefix: string[] = [],
  ) {}

  /** Start a single video, never a playlist, without invoking a shell. */
  async add(link: DownloadableLink, dir: string): Promise<string> {
    if (link.kind !== "media")
      throw new Error("This adapter requires a video page URL.");
    const id = randomUUID();
    const job: MediaJob = {
      url: link.url,
      dir,
      status: {
        id,
        state: "active",
        totalBytes: 0,
        completedBytes: 0,
        bytesPerSecond: 0,
      },
    };
    this.jobs.set(id, job);
    this.start(job);
    return id;
  }

  /** Read the latest progress. */
  async status(id: string): Promise<DownloadStatus> {
    return { ...this.get(id).status };
  }

  /** Stop the child cleanly, retaining resumable partial files. */
  async pause(id: string): Promise<void> {
    const job = this.get(id);
    job.status.state = "paused";
    job.status.bytesPerSecond = 0;
    job.child?.kill("SIGTERM");
    await job.exited;
  }

  /** Restart yt-dlp, which resumes its own partial files. */
  async resume(id: string): Promise<void> {
    const job = this.get(id);
    if (job.child) throw new Error("The video is already running.");
    job.status.state = "active";
    delete job.status.error;
    this.start(job);
  }

  /** Cancel without deleting any files. */
  async remove(id: string): Promise<void> {
    await this.pause(id);
    this.get(id).status.state = "removed";
  }

  /** Shut down all child processes before returning. */
  async close(): Promise<void> {
    await Promise.all(
      [...this.jobs]
        .filter(([, job]) => job.child)
        .map(([id]) => this.pause(id)),
    );
  }

  /** Resolve a job or fail with a useful message. */
  private get(id: string): MediaJob {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Unknown video download: ${id}`);
    return job;
  }

  /** Spawn yt-dlp and consume bounded, newline-delimited progress output. */
  private start(job: MediaJob): void {
    const child = spawn(
      this.executable,
      [
        ...this.prefix,
        "--ignore-config",
        "--no-playlist",
        "--no-simulate",
        "--newline",
        "--progress",
        "--no-overwrites",
        "--windows-filenames",
        "--continue",
        "--no-color",
        "--progress-template",
        'download:CRUX_PROGRESS:{"downloaded":"%(progress.downloaded_bytes)s","total":"%(progress.total_bytes)s","estimate":"%(progress.total_bytes_estimate)s","speed":"%(progress.speed)s","filename":%(progress.filename)j}',
        "--print",
        "after_move:CRUX_FILE:%(filepath)j",
        "-P",
        job.dir,
        "-o",
        "%(title).150B [%(id)s].%(ext)s",
        "--",
        job.url,
      ],
      { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    job.child = child;
    const pending = { stdout: "", stderr: "" };
    let diagnostic = "";
    const consume = (source: "stdout" | "stderr", chunk: Buffer): void => {
      pending[source] += chunk.toString();
      const lines = pending[source].split(/\r?\n/);
      pending[source] = (lines.pop() ?? "").slice(-16_384);
      for (const line of lines) {
        const progress = parseMediaProgress(line);
        if (progress) Object.assign(job.status, progress);
        else if (line.startsWith("CRUX_FILE:")) {
          try {
            const path: unknown = JSON.parse(line.slice("CRUX_FILE:".length));
            if (typeof path === "string")
              job.status.files = [
                {
                  index: 1,
                  path,
                  totalBytes: job.status.totalBytes,
                  completedBytes: job.status.completedBytes,
                  selected: true,
                },
              ];
          } catch {
            /* Ignore unrelated diagnostic output. */
          }
        } else diagnostic = `${diagnostic}\n${line}`.slice(-4096);
      }
    };
    child.stdout.on("data", (chunk: Buffer) => consume("stdout", chunk));
    child.stderr.on("data", (chunk: Buffer) => consume("stderr", chunk));
    child.on("error", (error: NodeJS.ErrnoException) => {
      job.status.error =
        error.code === "ENOENT" ? MEDIA_INSTALL_HINT : error.message;
      job.status.state = "failed";
    });
    job.exited = new Promise((resolve) =>
      child.once("close", (code) => {
        job.child = undefined;
        job.status.bytesPerSecond = 0;
        if (job.status.state === "active") {
          job.status.state = code === 0 ? "completed" : "failed";
          if (code !== 0)
            job.status.error =
              diagnostic.trim() || `yt-dlp exited with code ${code}.`;
        }
        resolve();
      }),
    );
  }
}
