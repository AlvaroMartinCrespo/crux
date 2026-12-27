import { randomUUID } from "node:crypto";
import type { CruxConfig } from "../config/schema.js";
import type {
  BundleLink,
  DownloadableLink,
  EngineId,
} from "../utils/link-parser.js";
import { startAria2 } from "./aria2/index.js";
import { aggregateStatus } from "./aggregate.js";
import { HostEngine } from "./adapters/host.js";
import { MediaEngine } from "./adapters/media.js";
import { MegaEngine } from "./adapters/mega.js";
import type { DownloadEngine, DownloadStatus } from "./types.js";

interface LeafJob {
  kind: "leaf";
  engine: DownloadEngine;
  id: string;
  prefix: Exclude<EngineId, "multi">;
}

interface GroupJob {
  kind: "group";
  ids: string[];
}

type Job = LeafJob | GroupJob;

/** Lazily start only the engines needed by the user's links. */
export function createEngine(config: CruxConfig): DownloadEngine {
  const engines = new Map<EngineId, Promise<DownloadEngine>>();
  const jobs = new Map<string, Job>();

  function loadEngine(id: Exclude<EngineId, "multi">): Promise<DownloadEngine> {
    let loading = engines.get(id);
    if (!loading) {
      if (id === "aria2")
        loading = startAria2(config.maxConnectionsPerDownload, config);
      else if (id === "mega") loading = Promise.resolve(new MegaEngine());
      else if (id === "media") loading = Promise.resolve(new MediaEngine());
      else loading = Promise.resolve(new HostEngine(() => loadEngine("aria2")));
      engines.set(id, loading);
      loading.catch(() => engines.delete(id));
    }
    return loading;
  }

  async function addLeaf(
    link: Exclude<DownloadableLink, BundleLink>,
    dir: string,
  ): Promise<string> {
    const engine = await loadEngine(link.engine);
    const nativeId = await engine.add(link, dir);
    const id = `${link.engine}:${nativeId}`;
    jobs.set(id, {
      kind: "leaf",
      engine,
      id: nativeId,
      prefix: link.engine,
    });
    return id;
  }

  async function add(link: DownloadableLink, dir: string): Promise<string> {
    if (link.kind === "bundle") {
      const ids: string[] = [];
      try {
        for (const part of link.parts) {
          if (part.kind === "bundle")
            throw new Error("Nested multi-part downloads are not supported.");
          ids.push(await addLeaf(part, dir));
        }
      } catch (error) {
        await Promise.allSettled(ids.map((id) => removeId(id)));
        throw error;
      }
      const id = `multi:${randomUUID()}`;
      jobs.set(id, { kind: "group", ids });
      return id;
    }
    return addLeaf(link, dir);
  }

  function leafJob(id: string): LeafJob {
    const job = jobs.get(id);
    if (!job) throw new Error(`Unknown download engine ID: ${id}`);
    if (job.kind !== "leaf")
      throw new Error(`Download engine ID ${id} is a multi-part group.`);
    return job;
  }

  async function leafStatus(id: string): Promise<DownloadStatus> {
    const job = leafJob(id);
    const status = await job.engine.status(job.id);
    if (status.nextId) {
      const next = `${job.prefix}:${status.nextId}`;
      jobs.set(next, { ...job, id: status.nextId });
      jobs.delete(id);
      return { ...status, id, nextId: next };
    }
    return { ...status, id };
  }

  /** Keep one ID per sub-transfer, following aria2 metadata redirects internally. */
  async function groupStatus(
    id: string,
    group: GroupJob,
  ): Promise<DownloadStatus> {
    const statuses: DownloadStatus[] = [];
    for (let index = 0; index < group.ids.length; index++) {
      let current = group.ids[index]!;
      let status = await leafStatus(current);
      for (let guard = 0; status.nextId && guard < 10; guard++) {
        current = status.nextId;
        group.ids[index] = current;
        status = await leafStatus(current);
      }
      statuses.push(status);
    }
    return aggregateStatus(id, statuses);
  }

  async function eachSub(
    job: GroupJob,
    action: (id: string) => Promise<unknown>,
  ): Promise<void> {
    await Promise.allSettled(job.ids.map((item) => action(item)));
  }

  async function jobStatus(id: string): Promise<DownloadStatus> {
    const job = jobs.get(id);
    if (!job) throw new Error(`Unknown download engine ID: ${id}`);
    if (job.kind === "group") return groupStatus(id, job);
    return leafStatus(id);
  }

  async function pauseId(id: string): Promise<void> {
    const job = jobs.get(id);
    if (!job) throw new Error(`Unknown download engine ID: ${id}`);
    if (job.kind === "group") return eachSub(job, pauseId);
    const leaf = leafJob(id);
    await leaf.engine.pause(leaf.id);
  }

  async function resumeId(id: string): Promise<void> {
    const job = jobs.get(id);
    if (!job) throw new Error(`Unknown download engine ID: ${id}`);
    if (job.kind === "group") return eachSub(job, resumeId);
    const leaf = leafJob(id);
    await leaf.engine.resume(leaf.id);
  }

  async function removeId(id: string): Promise<void> {
    const job = jobs.get(id);
    if (!job) throw new Error(`Unknown download engine ID: ${id}`);
    if (job.kind === "group") return eachSub(job, removeId);
    const leaf = leafJob(id);
    await leaf.engine.remove(leaf.id);
  }

  async function configureId(
    id: string,
    options: { speedLimit?: number; files?: number[] },
  ): Promise<void> {
    const job = jobs.get(id);
    if (!job) throw new Error(`Unknown download engine ID: ${id}`);
    if (job.kind === "group")
      throw new Error(
        "Multi-part downloads cannot change live speed or file selection.",
      );
    if (!job.engine.configure)
      throw new Error(
        "This engine does not support live speed limits or file selection.",
      );
    await job.engine.configure(job.id, options);
  }

  async function close(): Promise<void> {
    const loaded = await Promise.allSettled(engines.values());
    await Promise.all(
      loaded
        .filter((entry) => entry.status === "fulfilled")
        .map((entry) => entry.value.close()),
    );
  }

  return {
    add,
    status: jobStatus,
    pause: pauseId,
    resume: resumeId,
    remove: removeId,
    configure: configureId,
    close,
  };
}
