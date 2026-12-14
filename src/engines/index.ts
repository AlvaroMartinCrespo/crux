import type { CruxConfig } from "../config/schema.js";
import type { DownloadableLink, EngineId } from "../utils/link-parser.js";
import { startAria2 } from "./aria2/index.js";
import { MediaEngine } from "./adapters/media.js";
import { MegaEngine } from "./adapters/mega.js";
import type { DownloadEngine } from "./types.js";

/** Lazily start only the engines needed by the user's links. */
export function createEngine(config: CruxConfig): DownloadEngine {
  const engines = new Map<EngineId, Promise<DownloadEngine>>();
  const jobs = new Map<string, { engine: DownloadEngine; id: string }>();
  /** Locate the adapter and its native transfer ID. */
  function get(id: string) {
    const job = jobs.get(id);
    if (!job) throw new Error(`Unknown download engine ID: ${id}`);
    return job;
  }
  return {
    async add(link: DownloadableLink, dir: string) {
      let loading = engines.get(link.engine);
      if (!loading) {
        loading =
          link.engine === "aria2"
            ? startAria2(config.maxConnectionsPerDownload, config)
            : Promise.resolve(
                link.engine === "mega" ? new MegaEngine() : new MediaEngine(),
              );
        engines.set(link.engine, loading);
        loading.catch(() => engines.delete(link.engine));
      }
      const engine = await loading;
      const nativeId = await engine.add(link, dir);
      const id = `${link.engine}:${nativeId}`;
      jobs.set(id, { engine, id: nativeId });
      return id;
    },
    async status(id) {
      const job = get(id);
      const status = await job.engine.status(job.id);
      if (status.nextId) {
        const next = `${id.split(":")[0]}:${status.nextId}`;
        jobs.set(next, { engine: job.engine, id: status.nextId });
        return { ...status, id, nextId: next };
      }
      return { ...status, id };
    },
    async pause(id) {
      const job = get(id);
      await job.engine.pause(job.id);
    },
    async resume(id) {
      const job = get(id);
      await job.engine.resume(job.id);
    },
    async remove(id) {
      const job = get(id);
      await job.engine.remove(job.id);
    },
    async configure(id, options) {
      const job = get(id);
      if (!job.engine.configure)
        throw new Error(
          "This engine does not support live speed limits or file selection.",
        );
      await job.engine.configure(job.id, options);
    },
    async close() {
      const loaded = await Promise.allSettled(engines.values());
      await Promise.all(
        loaded
          .filter((entry) => entry.status === "fulfilled")
          .map((entry) => entry.value.close()),
      );
    },
  };
}
