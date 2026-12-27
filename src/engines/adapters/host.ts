import { randomUUID } from "node:crypto";
import type { DownloadableLink, HttpLink } from "../../utils/link-parser.js";
import { aggregateStatus } from "../aggregate.js";
import type { DownloadEngine, DownloadStatus } from "../types.js";
import { resolveHostUrl } from "./host-resolver.js";

export type HostResolver = (
  url: string,
) => Promise<Array<{ url: string; fileName?: string; headers?: string[] }>>;

interface HostJob {
  /** Direct aria2 native transfer IDs covering all resolved files. */
  ids: string[];
}

/** Resolve popular file-host pages and delegate the direct transfers to aria2. */
export class HostEngine implements DownloadEngine {
  private readonly jobs = new Map<string, HostJob>();
  private aria?: Promise<DownloadEngine>;

  constructor(
    private readonly getAria2: () => Promise<DownloadEngine>,
    private readonly resolver: HostResolver = resolveHostUrl,
  ) {}

  /** Resolve the host page now so missing/private links fail with a clear error. */
  async add(link: DownloadableLink, dir: string): Promise<string> {
    if (link.kind !== "host")
      throw new Error("This adapter requires a supported file-host page URL.");
    const resolved = await this.resolver(link.url);
    if (!resolved.length)
      throw new Error("The host page did not contain any downloadable files.");
    this.aria ??= this.getAria2();
    const aria = await this.aria;
    const ids: string[] = [];
    try {
      for (const file of resolved) {
        const scheme = file.url.startsWith("https:")
          ? "https"
          : file.url.startsWith("http:")
            ? "http"
            : undefined;
        if (!scheme)
          throw new Error("A host resolver returned a non-HTTP link.");
        const direct: HttpLink = {
          kind: scheme,
          engine: "aria2",
          raw: link.raw,
          url: file.url,
          ...(file.fileName ? { fileName: file.fileName } : {}),
          ...(file.headers?.length ? { headers: file.headers } : {}),
        };
        ids.push(await aria.add(direct, dir));
      }
    } catch (error) {
      for (const id of ids) await aria.remove(id).catch(() => undefined);
      throw error;
    }
    const id = randomUUID();
    this.jobs.set(id, { ids });
    return id;
  }

  async status(id: string): Promise<DownloadStatus> {
    const job = this.get(id);
    const aria = await this.aria!;
    const statuses: DownloadStatus[] = [];
    for (let index = 0; index < job.ids.length; index++) {
      let current = job.ids[index]!;
      let status = await aria.status(current);
      for (let guard = 0; status.nextId && guard < 10; guard++) {
        current = status.nextId;
        job.ids[index] = current;
        status = await aria.status(current);
      }
      statuses.push(status);
    }
    return aggregateStatus(id, statuses);
  }

  async pause(id: string): Promise<void> {
    const job = this.get(id);
    const aria = await this.aria!;
    await Promise.allSettled(job.ids.map((item) => aria.pause(item)));
  }

  async resume(id: string): Promise<void> {
    const job = this.get(id);
    const aria = await this.aria!;
    await Promise.allSettled(job.ids.map((item) => aria.resume(item)));
  }

  async remove(id: string): Promise<void> {
    const job = this.get(id);
    const aria = await this.aria!;
    await Promise.allSettled(job.ids.map((item) => aria.remove(item)));
  }

  /** The shared aria2 engine owns and closes the underlying transfers. */
  async close(): Promise<void> {
    // No child processes are started by this adapter itself.
  }

  private get(id: string): HostJob {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Unknown host download: ${id}`);
    return job;
  }
}
