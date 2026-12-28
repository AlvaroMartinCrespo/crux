import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  chmod,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import notifier from "node-notifier";
import {
  detectArchive,
  extractArchive,
  readyArchives,
} from "../archive/index.js";
import {
  getConfigDir,
  loadConfig,
  resolveDownloadDir,
  resolveTorrentDir,
  saveConfig,
} from "../config/index.js";
import { DownloadManager } from "../core/download-manager.js";
import { createEngine } from "../engines/index.js";
import type { DownloadEngine } from "../engines/types.js";
import type { DownloadRecord, ExtractionSnapshot } from "../interfaces.js";
import { openDatabase } from "../storage/database.js";
import { DownloadRepository } from "../storage/repositories/downloads.js";
import { deleteTrackedFile } from "../utils/files.js";
import {
  isDownloadable,
  parseLink,
  usesAria2,
  usesTorrentDirectory,
} from "../utils/link-parser.js";
import { requestSchema, socketPath } from "./protocol.js";

/** Check ownership without mistaking permission errors for a dead process. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Claim a private lock directory, recovering abandoned locks after crashes. */
async function acquireLock(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const lock = join(dir, "daemon.lock");
  try {
    await mkdir(lock, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    let owner = 0;
    try {
      owner = Number(await readFile(join(lock, "pid"), "utf8"));
    } catch {
      /* A competing process may still be starting. */
    }
    if (
      (owner > 0 && alive(owner)) ||
      (!owner && Date.now() - (await stat(lock)).mtimeMs < 30_000)
    )
      throw new Error("The CRUX daemon is already running or starting.", {
        cause: error,
      });
    const stale = `${lock}.${randomUUID()}.stale`;
    await rename(lock, stale);
    await rm(stale, { recursive: true, force: true });
    await mkdir(lock, { mode: 0o700 });
  }
  await writeFile(join(lock, "pid"), String(process.pid), { mode: 0o600 });
}

/** Start the single authenticated download service; inject an engine for offline tests. */
export async function startServer(
  dir = getConfigDir(),
  suppliedEngine?: DownloadEngine,
) {
  await acquireLock(dir);
  const address = socketPath(dir);
  const token = randomBytes(32).toString("hex");
  const configPath = join(dir, "config.json");
  let database: ReturnType<typeof openDatabase> | undefined;
  let engine: DownloadEngine | undefined;
  try {
    let config = await loadConfig(configPath);
    database = openDatabase(join(dir, "crux.db"));
    engine = suppliedEngine ?? createEngine(config);
    const repository = new DownloadRepository(database);
    const manager = new DownloadManager(
      engine,
      repository,
      config.keepHistory,
      config.maxConcurrentDownloads,
    );
    manager.restore();
    type ExtractionTrigger = "auto" | "manual";
    interface ExtractionTask {
      key: string;
      root: string;
      output: string;
      percent: number;
      state: "running" | "completed" | "failed";
      error?: string;
    }
    interface ExtractionJob {
      id: number;
      tasks: Map<string, ExtractionTask>;
      finishedAt?: number;
    }
    const extractions = new Set<Promise<unknown>>();
    const extractionController = new AbortController();
    const attemptedExtractions = new Map<number, Set<string>>();
    const extractionJobs = new Map<number, ExtractionJob>();
    const FINISHED_EXTRACTION_TTL_MS = 8_000;
    const FAILED_EXTRACTION_TTL_MS = 60_000;
    /** Diagnostics must never change a download's state or throw into polling. */
    const logExtractionFailure = (
      id: number,
      error: unknown,
      trigger: ExtractionTrigger,
    ): void => {
      if (extractionController.signal.aborted) return;
      try {
        const record = repository.get(id);
        if (record && record.state !== "removed")
          repository.log(
            id,
            `${trigger === "auto" ? "auto-extract-failed" : "extract-failed"}: ${error instanceof Error ? error.message : String(error)}`,
          );
      } catch {
        /* The download itself is still complete even if logging fails. */
      }
    };
    /** Run one archive group while keeping its own and combined progress visible. */
    const startExtractionTask = (
      recordId: number,
      job: ExtractionJob,
      item: { key: string; root: string },
      trigger: ExtractionTrigger,
    ): void => {
      if (extractionController.signal.aborted) return;
      const task: ExtractionTask = {
        key: item.key,
        root: item.root,
        output: `${item.root}.extracted`,
        percent: 0,
        state: "running",
      };
      job.tasks.set(item.key, task);
      job.finishedAt = undefined;
      const operation = (async () => {
        try {
          if (!(await detectArchive(task.root))) {
            job.tasks.delete(task.key);
            return;
          }
          await extractArchive(task.root, task.output, {
            signal: extractionController.signal,
            onProgress: (value) => {
              if (value > task.percent) task.percent = Math.round(value);
            },
          });
          if (!extractionController.signal.aborted) {
            task.percent = 100;
            task.state = "completed";
          }
        } catch (error) {
          if (extractionController.signal.aborted) {
            job.tasks.delete(task.key);
            return;
          }
          task.state = "failed";
          task.error = error instanceof Error ? error.message : String(error);
          logExtractionFailure(recordId, error, trigger);
        }
      })()
        .catch(() => undefined)
        .finally(() => {
          extractions.delete(operation);
          if (!job.tasks.size || extractionJobs.get(recordId) !== job) return;
          if ([...job.tasks.values()].every((item) => item.state !== "running"))
            job.finishedAt ??= Date.now();
        });
      extractions.add(operation);
    };
    /** Start extraction for a record; failures never change its download state. */
    const startExtraction = (
      record: DownloadRecord,
      items: { key: string; root: string }[],
      trigger: ExtractionTrigger,
      replace = false,
    ): void => {
      if (!items.length || extractionController.signal.aborted) return;
      let job = replace ? undefined : extractionJobs.get(record.id);
      if (!job) {
        job = { id: record.id, tasks: new Map() };
        extractionJobs.set(record.id, job);
      }
      for (const item of items)
        startExtractionTask(record.id, job, item, trigger);
    };
    /** Snapshot active extraction percentages for terminal dashboards. */
    const listExtractions = (): ExtractionSnapshot[] => {
      const now = Date.now();
      const snapshots: ExtractionSnapshot[] = [];
      for (const [id, job] of extractionJobs) {
        const record = repository.get(id);
        if (!record || record.state === "removed") {
          extractionJobs.delete(id);
          continue;
        }
        const tasks = [...job.tasks.values()];
        if (!tasks.length) {
          extractionJobs.delete(id);
          continue;
        }
        const running = tasks.filter((task) => task.state === "running");
        const failed = tasks.find((task) => task.state === "failed");
        const state = running.length
          ? "running"
          : failed
            ? "failed"
            : "completed";
        if (state !== "running" && job.finishedAt) {
          const ttl =
            state === "failed"
              ? FAILED_EXTRACTION_TTL_MS
              : FINISHED_EXTRACTION_TTL_MS;
          if (now - job.finishedAt > ttl) {
            extractionJobs.delete(id);
            continue;
          }
        }
        const percent = Math.floor(
          tasks.reduce(
            (sum, task) =>
              sum + (task.state === "completed" ? 100 : task.percent),
            0,
          ) / tasks.length,
        );
        const current = running[0] ?? failed ?? tasks[tasks.length - 1];
        if (!current) continue;
        snapshots.push({
          id,
          state,
          percent,
          archive: current.root,
          output: current.output,
          ...(failed?.error ? { error: failed.error } : {}),
        });
      }
      return snapshots;
    };
    /**
     * Extract each completed archive as soon as its own parts are ready,
     * without waiting for unrelated files in the same download record.
     */
    const scheduleAutoExtraction = (record: DownloadRecord): void => {
      if (!config.autoExtract) return;
      if (record.state !== "active" && record.state !== "completed") return;
      try {
        let attempted = attemptedExtractions.get(record.id);
        if (!attempted) {
          attempted = new Set<string>();
          attemptedExtractions.set(record.id, attempted);
        }
        const ready = readyArchives(
          record.files,
          record.state === "completed",
          attempted,
        );
        for (const item of ready) attempted.add(item.key);
        startExtraction(record, ready, "auto");
      } catch (error) {
        logExtractionFailure(record.id, error, "auto");
      }
    };
    manager.events.on("progress", (record) => scheduleAutoExtraction(record));
    manager.events.on("state", (record) => {
      if (record.state === "removed") {
        extractionJobs.delete(record.id);
        attemptedExtractions.delete(record.id);
        return;
      }
      scheduleAutoExtraction(record);
      if (record.state !== "completed") return;
      if (config.notifications) {
        try {
          notifier.notify(
            {
              title: "CRUX",
              message: "Your download has completed.",
              timeout: 5,
            },
            () => undefined,
          );
        } catch {
          console.error(
            "Desktop notifications are unavailable in this session.",
          );
        }
      }
    });
    let stopped = false;
    let queue = Promise.resolve();
    /** Serialize mutations and polls so an engine cannot be resumed or started twice. */
    const serial = <T>(action: () => Promise<T>): Promise<T> => {
      const result = queue.then(action);
      queue = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    };
    /** Dispatch a validated request. */
    async function dispatch(input: unknown): Promise<unknown> {
      const request = requestSchema.parse(input);
      const provided = Buffer.from(request.token);
      const expected = Buffer.from(token);
      if (
        provided.length !== expected.length ||
        !timingSafeEqual(provided, expected)
      )
        throw new Error("Daemon authentication failed.");
      if (request.method === "status")
        return { pid: process.pid, downloads: manager.list().length };
      if (request.method === "list") return manager.list();
      if (request.method === "extractions") return listExtractions();
      return serial(async () => {
        if (stopped) throw new Error("The daemon is stopping.");
        const id = request.id;
        switch (request.method) {
          case "add": {
            if (!request.target) throw new Error("A download URL is required.");
            const link = parseLink(request.target);
            if (!isDownloadable(link)) throw new Error(link.reason);
            const output = resolve(
              request.output ??
                (usesTorrentDirectory(link)
                  ? resolveTorrentDir(config)
                  : resolveDownloadDir(config)),
            );
            await mkdir(output, { recursive: true });
            return manager.add(request.target, output);
          }
          case "settings":
            return loadConfig(configPath);
          case "save-settings": {
            if (!request.settings) throw new Error("Settings are required.");
            config = await saveConfig(
              { ...(await loadConfig(configPath)), ...request.settings },
              configPath,
            );
            return config;
          }
          case "stop":
            setImmediate(() => void close());
            return "Daemon stopped; partial files are retained.";
          default: {
            if (!id) throw new Error("A positive download ID is required.");
            if (request.method === "extract") {
              const record = manager.list().find((item) => item.id === id);
              if (!record) throw new Error("Download does not exist.");
              if (record.state !== "completed")
                throw new Error("Choose a completed download.");
              const existing = extractionJobs.get(id);
              if (
                existing &&
                [...existing.tasks.values()].some(
                  (task) => task.state === "running",
                )
              )
                throw new Error(
                  "Extraction is already running for this download.",
                );
              const ready = readyArchives(record.files, true, new Set());
              if (!ready.length)
                throw new Error(
                  "This download has no completed archive files.",
                );
              const archives = [];
              for (const item of ready) {
                try {
                  if (await detectArchive(item.root)) archives.push(item);
                } catch (error) {
                  throw new Error(
                    `Cannot open ${item.root}: ${error instanceof Error ? error.message : String(error)}`,
                    { cause: error },
                  );
                }
              }
              if (!archives.length)
                throw new Error(
                  "No supported archives were found in this download.",
                );
              let attempted = attemptedExtractions.get(id);
              if (!attempted) {
                attempted = new Set<string>();
                attemptedExtractions.set(id, attempted);
              }
              for (const item of archives) attempted.add(item.key);
              startExtraction(record, archives, "manual", true);
              return { extraction: "started", archives: archives.length };
            }
            if (request.method === "pause") return manager.pause(id);
            if (request.method === "resume") return manager.resume(id);
            if (request.method === "cancel") return manager.cancel(id);
            if (request.method === "forget") {
              if (!request.confirmed)
                throw new Error(
                  "Confirmation is required before deleting history.",
                );
              manager.forget(id);
              extractionJobs.delete(id);
              attemptedExtractions.delete(id);
              return;
            }
            if (request.method === "priority")
              return manager.prioritize(id, request.priority ?? 0);
            if (request.method === "configure")
              return manager.configure(id, {
                speedLimit: request.speedLimit,
                files: request.files,
              });
            if (request.method === "move") {
              if (!request.output)
                throw new Error("A destination folder is required.");
              return manager.move(id, resolve(request.output));
            }
            if (request.method === "delete-files") {
              if (!request.confirmed)
                throw new Error(
                  "Confirmation is required before deleting files.",
                );
              const record = manager.list().find((item) => item.id === id);
              if (!record) throw new Error("Download does not exist.");
              if (!record.files.length)
                throw new Error(
                  "This engine has not reported any file paths. No files were deleted.",
                );
              await manager.cancel(id);
              for (const file of record.files) {
                if (file.owned !== false)
                  await deleteTrackedFile(record.dir, file.path);
                const link = parseLink(record.target);
                if (isDownloadable(link) && usesAria2(link))
                  await deleteTrackedFile(record.dir, `${file.path}.aria2`);
                if (file.partialPath)
                  await deleteTrackedFile(record.dir, file.partialPath);
              }
            }
          }
        }
      });
    }
    const server = createServer((socket) => {
      socket.setTimeout(30_000, () => socket.destroy());
      let buffer = "";
      let handled = false;
      socket.on("error", () => undefined);
      socket.on("data", (data) => {
        if (handled) return;
        buffer += data.toString();
        if (Buffer.byteLength(buffer) > 65_536) {
          socket.destroy();
          return;
        }
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        handled = true;
        void Promise.resolve()
          .then(() => dispatch(JSON.parse(buffer.slice(0, newline))))
          .then(
            (result: unknown) =>
              socket.end(
                `${JSON.stringify({ ok: true, result: result ?? null })}\n`,
              ),
            (error: unknown) =>
              socket.end(
                `${JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })}\n`,
              ),
          );
      });
    });
    if (process.platform !== "win32") await rm(address, { force: true });
    await new Promise<void>((done, reject) => {
      server.once("error", reject);
      server.listen(address, () => {
        server.off("error", reject);
        done();
      });
    });
    if (process.platform !== "win32") await chmod(address, 0o600);
    const auth = await open(join(dir, "daemon.json"), "w", 0o600);
    try {
      await auth.writeFile(JSON.stringify({ token, pid: process.pid }));
    } finally {
      await auth.close();
    }
    let polling = false;
    const timer = setInterval(() => {
      if (polling || stopped) return;
      polling = true;
      void serial(() => manager.poll())
        .catch((error: unknown) => console.error(error))
        .finally(() => {
          polling = false;
        });
    }, 750);
    let closing: Promise<void> | undefined;
    /** Stop polling, close engines, persist state and remove only this daemon's lock. */
    function close(): Promise<void> {
      if (closing) return closing;
      stopped = true;
      clearInterval(timer);
      closing = (async () => {
        await queue;
        extractionController.abort();
        await Promise.allSettled(extractions);
        await engine!.close().finally(() => {
          manager.shutdown();
          database!.close();
        });
        await new Promise<void>((done) => server.close(() => done()));
        await rm(join(dir, "daemon.json"), { force: true });
        if (process.platform !== "win32") await rm(address, { force: true });
        await rm(join(dir, "daemon.lock"), { recursive: true, force: true });
      })();
      return closing;
    }
    return { close, address };
  } catch (error) {
    await engine?.close().catch(() => undefined);
    database?.close();
    await rm(join(dir, "daemon.lock"), { recursive: true, force: true });
    throw error;
  }
}
