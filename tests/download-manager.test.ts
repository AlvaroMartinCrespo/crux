import { describe, expect, it, vi } from "vitest";
import { DownloadManager } from "../src/core/download-manager.js";
import type { DownloadEngine } from "../src/engines/types.js";
import { openDatabase } from "../src/storage/database.js";
import { DownloadRepository } from "../src/storage/repositories/downloads.js";

const engine: DownloadEngine = {
  add: async () => "g1",
  status: async (id) => ({
    id,
    state: "completed",
    totalBytes: 10,
    completedBytes: 10,
    bytesPerSecond: 0,
  }),
  pause: async () => {},
  resume: async () => {},
  remove: async () => {},
  close: async () => {},
};
const setup = () => {
  const repo = new DownloadRepository(openDatabase(":memory:"));
  return { repo, manager: new DownloadManager(engine, repo) };
};

describe("DownloadManager", () => {
  it("guarda estado e historial", async () => {
    const { repo, manager } = setup();
    const id = await manager.add("https://x.test/a.zip", "/tmp");
    await manager.pause(id);
    await manager.resume(id);
    await manager.poll();
    expect(repo.get(id)).toMatchObject({
      state: "completed",
      completedBytes: 10,
      pid: null,
    });
    expect(repo.history(id)).toEqual([
      "added",
      "active",
      "paused",
      "queued",
      "active",
      "completed",
    ]);
  });

  it("recupera como pausada una descarga de un proceso muerto", () => {
    const { repo, manager } = setup();
    const { id } = repo.create("https://x.test/a.zip", "/tmp");
    repo.update(id, { state: "active", pid: 2 ** 22 + 1 });
    manager.restore();
    expect(repo.get(id)).toMatchObject({ state: "paused", pid: null });
  });

  it("resumes paused history after restarting the manager", async () => {
    const { repo, manager } = setup();
    const { id } = repo.create("https://x.test/a.zip", "/tmp");
    repo.update(id, { state: "paused" });
    await manager.resume(id);
    expect(repo.get(id)?.state).toBe("active");
  });

  it("queues across adapters and fills a slot after cancelling", async () => {
    const repo = new DownloadRepository(openDatabase(":memory:"));
    const manager = new DownloadManager(engine, repo, true, 1);
    const first = await manager.add("https://x.test/1.zip", "/tmp");
    const second = await manager.add("https://x.test/2.zip", "/tmp");
    expect(repo.get(second)?.state).toBe("queued");
    await manager.cancel(first);
    expect(repo.get(second)?.state).toBe("active");
  });

  it("stores a multi-part target as one download and sends one bundle to the engine", async () => {
    const add = vi.fn(async (_link: unknown, _dir: string) => "g1");
    const repo = new DownloadRepository(openDatabase(":memory:"));
    const manager = new DownloadManager({ ...engine, add }, repo);
    const target = "https://x.test/a.part1.rar\nhttps://x.test/a.part2.rar";
    const id = await manager.add(target, "/tmp");
    expect(repo.get(id)?.target).toBe(target);
    expect(repo.list()).toHaveLength(1);
    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "bundle",
        engine: "multi",
        parts: [
          expect.objectContaining({
            kind: "https",
            url: "https://x.test/a.part1.rar",
          }),
          expect.objectContaining({
            kind: "https",
            url: "https://x.test/a.part2.rar",
          }),
        ],
      }),
      "/tmp",
    );
  });

  it("does not duplicate a live download", async () => {
    const { manager } = setup();
    const first = await manager.add("https://x.test/a.zip", "/tmp");
    expect(await manager.add("https://x.test/a.zip", "/tmp")).toBe(first);
  });

  it("isolates engine startup failures and permits a retry", async () => {
    const add = vi
      .fn()
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValue("g2");
    const repo = new DownloadRepository(openDatabase(":memory:"));
    const manager = new DownloadManager({ ...engine, add }, repo);
    const id = await manager.add("https://x.test/a.zip", "/tmp");
    expect(repo.get(id)).toMatchObject({ state: "failed", error: "Offline" });
    await manager.resume(id);
    expect(repo.get(id)?.state).toBe("active");
  });

  it("keeps running after a status failure and protects live history", async () => {
    const repo = new DownloadRepository(openDatabase(":memory:"));
    const manager = new DownloadManager(
      {
        ...engine,
        status: async () => {
          throw new Error("RPC lost");
        },
      },
      repo,
    );
    const id = await manager.add("https://x.test/a.zip", "/tmp");
    expect(() => manager.forget(id)).toThrow("Cancel");
    await manager.poll();
    expect(repo.get(id)).toMatchObject({ state: "failed", error: "RPC lost" });
    manager.forget(id);
    expect(repo.get(id)).toBeUndefined();
  });
});
