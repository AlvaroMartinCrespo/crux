import { describe, expect, it } from "vitest";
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
    expect(repo.get(id)).toMatchObject({ state: "completed", completedBytes: 10, pid: null });
    expect(repo.history(id)).toEqual(["added", "active", "paused", "active", "completed"]);
  });

  it("recupera como pausada una descarga de un proceso muerto", () => {
    const { repo, manager } = setup();
    const { id } = repo.create("https://x.test/a.zip", "/tmp");
    repo.update(id, { state: "active", pid: 2 ** 22 + 1 });
    manager.restore();
    expect(repo.get(id)).toMatchObject({ state: "paused", pid: null });
  });
});
