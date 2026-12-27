import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sevenZipExecutable } from "../src/archive/index.js";
import {
  daemonStatus,
  ensureDaemon,
  request,
  stopDaemon,
} from "../src/daemon/client.js";
import { socketPath } from "../src/daemon/protocol.js";
import { startServer } from "../src/daemon/server.js";
import type { DownloadEngine } from "../src/engines/types.js";
import type { ExtractionSnapshot } from "../src/interfaces.js";
import { openDatabase } from "../src/storage/database.js";
import { DownloadRepository } from "../src/storage/repositories/downloads.js";
import type { DownloadRecord } from "../src/storage/repositories/downloads.js";

const sevenzip = await sevenZipExecutable().catch(() => undefined);

/** Active fake engine isolates IPC tests from network and installed tools. */
const engine: DownloadEngine = {
  add: async () => "test",
  status: async (id) => ({
    id,
    state: "active",
    totalBytes: 10,
    completedBytes: 1,
    bytesPerSecond: 1,
  }),
  pause: async () => {},
  resume: async () => {},
  remove: async () => {},
  close: async () => {},
};
/** Temporary services and directories to close after every test. */
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const action of cleanup.reverse()) await action();
  cleanup.length = 0;
});

/** Start an isolated service in a private temporary directory. */
async function setup(suppliedEngine = engine) {
  const dir = await mkdtemp(join(tmpdir(), "crux-ipc-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const server = await startServer(dir, suppliedEngine);
  cleanup.push(server.close);
  return dir;
}

describe("daemon IPC", () => {
  it("never deletes an existing file rejected by the MEGA adapter", async () => {
    let dir = "";
    dir = await setup({
      ...engine,
      status: async (id) => ({
        id,
        state: "failed",
        totalBytes: 3,
        completedBytes: 3,
        bytesPerSecond: 0,
        error: "File exists",
        files: [
          {
            index: 1,
            path: join(dir, "existing.txt"),
            partialPath: join(dir, "transfer.part"),
            owned: false,
            totalBytes: 3,
            completedBytes: 3,
            selected: true,
          },
        ],
      }),
    });
    await writeFile(join(dir, "existing.txt"), "Keep my local file");
    await writeFile(join(dir, "transfer.part"), "new");
    const id = await request<number>(
      "add",
      { target: "https://mega.nz/file/example#key", output: dir },
      dir,
    );
    await expect
      .poll(
        async () => (await request<DownloadRecord[]>("list", {}, dir))[0].state,
        { timeout: 3000 },
      )
      .toBe("failed");
    await request("delete-files", { id, confirmed: true }, dir);
    expect(await readFile(join(dir, "existing.txt"), "utf8")).toBe(
      "Keep my local file",
    );
    await expect(readFile(join(dir, "transfer.part"))).rejects.toThrow();
  });

  it("starts one detached daemon for simultaneous clients and stops cleanly", async () => {
    const dir = await mkdtemp(join(tmpdir(), "crux-detached-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    cleanup.push(() => stopDaemon(dir));
    await Promise.all([ensureDaemon(dir), ensureDaemon(dir)]);
    const status = await daemonStatus(dir);
    expect(status?.pid).toBeGreaterThan(0);
    expect(status?.pid).not.toBe(process.pid);
    await stopDaemon(dir);
    expect(await daemonStatus(dir)).toBeNull();
  }, 20_000);

  it("uses a Windows named pipe and a short Unix socket", () => {
    expect(socketPath("/config", "win32")).toMatch(/^\\\\\.\\pipe\\crux-/);
    expect(socketPath("/config", "linux").length).toBeLessThan(104);
    expect(socketPath("/config")).not.toBe(socketPath("/other"));
  });

  it("adds, lists, pauses, resumes and safely removes history", async () => {
    const dir = await setup();
    const id = await request<number>(
      "add",
      { target: "https://example.com/a.zip", output: dir },
      dir,
    );
    expect((await request<DownloadRecord[]>("list", {}, dir))[0].id).toBe(id);
    await request("pause", { id }, dir);
    await request("resume", { id }, dir);
    await expect(request("forget", { id }, dir)).rejects.toThrow(
      "Confirmation",
    );
    await request("cancel", { id }, dir);
    await request("forget", { id, confirmed: true }, dir);
    expect(await request("list", {}, dir)).toEqual([]);
    expect((await daemonStatus(dir))?.pid).toBe(process.pid);
  });

  it("keeps a completed download completed when automatic extraction fails", async () => {
    const dir = await mkdtemp(join(tmpdir(), "crux-auto-extract-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const server = await startServer(dir, {
      ...engine,
      add: async () => "done",
      status: async (id) => ({
        id,
        state: "completed",
        totalBytes: 10,
        completedBytes: 10,
        bytesPerSecond: 0,
        files: [
          {
            index: 1,
            path: join(dir, "missing.zip"),
            totalBytes: 10,
            completedBytes: 10,
            selected: true,
          },
        ],
      }),
    });
    cleanup.push(server.close);
    await request("add", { target: "https://example.com/missing.zip", output: dir }, dir);
    await expect
      .poll(
        async () =>
          (await request<DownloadRecord[]>("list", {}, dir))[0]?.state,
        { timeout: 3000 },
      )
      .toBe("completed");
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect((await request<DownloadRecord[]>("list", {}, dir))[0]).toMatchObject({
      state: "completed",
      error: null,
    });
  });

  it("deletes downloaded files while keeping extracted folders", async () => {
    const dir = await mkdtemp(join(tmpdir(), "crux-delete-downloaded-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    await writeFile(
      join(dir, "config.json"),
      JSON.stringify({ autoExtract: false }),
    );
    const archive = join(dir, "game.part1.rar");
    await writeFile(archive, "downloaded archive");
    await mkdir(join(dir, "game.part1.rar.extracted"), { recursive: true });
    await writeFile(
      join(dir, "game.part1.rar.extracted", "game.iso"),
      "extracted iso",
    );
    const server = await startServer(dir, {
      ...engine,
      add: async () => "done",
      status: async (id) => ({
        id,
        state: "completed",
        totalBytes: 18,
        completedBytes: 18,
        bytesPerSecond: 0,
        files: [
          {
            index: 1,
            path: archive,
            totalBytes: 18,
            completedBytes: 18,
            selected: true,
          },
        ],
      }),
    });
    cleanup.push(server.close);
    const id = await request<number>(
      "add",
      { target: "https://example.com/game.part1.rar", output: dir },
      dir,
    );
    await expect
      .poll(
        async () =>
          (await request<DownloadRecord[]>("list", {}, dir))[0]?.state,
        { timeout: 3000 },
      )
      .toBe("completed");
    await request("delete-files", { id, confirmed: true }, dir);
    await expect(readFile(archive)).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      await readFile(
        join(dir, "game.part1.rar.extracted", "game.iso"),
        "utf8",
      ),
    ).toBe("extracted iso");
  });

  it("does not restart extraction after deleting downloaded files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "crux-delete-no-extract-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const archive = join(dir, "game.part1.rar");
    await writeFile(archive, "downloaded archive");
    const database = openDatabase(join(dir, "crux.db"));
    const repository = new DownloadRepository(database);
    const { id } = repository.create(
      "https://example.com/game.part1.rar",
      dir,
    );
    repository.update(id, {
      state: "completed",
      totalBytes: 18,
      completedBytes: 18,
      files: [
        {
          index: 1,
          path: archive,
          totalBytes: 18,
          completedBytes: 18,
          selected: true,
        },
      ],
    });
    repository.log(id, "completed");
    database.close();
    const server = await startServer(dir, engine);
    cleanup.push(server.close);
    await request("delete-files", { id, confirmed: true }, dir);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await request<ExtractionSnapshot[]>("extractions", {}, dir)).toEqual(
      [],
    );
    const check = openDatabase(join(dir, "crux.db"));
    const history = new DownloadRepository(check).history(id);
    check.close();
    expect(history.some((action) => action.startsWith("auto-extract-failed"))).toBe(
      false,
    );
  });

  it.skipIf(!sevenzip)(
    "extracts a completed archive on demand and reports progress",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "crux-manual-extract-"));
      cleanup.push(() => rm(dir, { recursive: true, force: true }));
      await writeFile(
        join(dir, "config.json"),
        JSON.stringify({ autoExtract: false }),
      );
      await writeFile(join(dir, "hello.txt"), "CRUX manual extraction");
      execFileSync(
        sevenzip!,
        ["a", "-tzip", join(dir, "pack.zip"), "hello.txt"],
        { cwd: dir, stdio: "ignore" },
      );
      const server = await startServer(dir, {
        ...engine,
        add: async () => "done",
        status: async (id) => ({
          id,
          state: "completed",
          totalBytes: 10,
          completedBytes: 10,
          bytesPerSecond: 0,
          files: [
            {
              index: 1,
              path: join(dir, "pack.zip"),
              totalBytes: 10,
              completedBytes: 10,
              selected: true,
            },
          ],
        }),
      });
      cleanup.push(server.close);
      const id = await request<number>(
        "add",
        { target: "https://example.com/pack.zip", output: dir },
        dir,
      );
      await expect
        .poll(
          async () =>
            (await request<DownloadRecord[]>("list", {}, dir))[0]?.state,
          { timeout: 3000 },
        )
        .toBe("completed");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await request<ExtractionSnapshot[]>("extractions", {}, dir)).toEqual(
        [],
      );
      await request("extract", { id }, dir);
      await expect
        .poll(
          async () =>
            (await request<ExtractionSnapshot[]>("extractions", {}, dir)).find(
              (item) => item.id === id,
            )?.state,
          { timeout: 5000 },
        )
        .toBe("completed");
      const snapshot = (
        await request<ExtractionSnapshot[]>("extractions", {}, dir)
      ).find((item) => item.id === id);
      expect(snapshot).toMatchObject({ state: "completed", percent: 100 });
      expect(
        await readFile(join(dir, "pack.zip.extracted", "hello.txt"), "utf8"),
      ).toBe("CRUX manual extraction");
    },
  );

  it("rejects a second daemon without removing the first one's lock", async () => {
    const dir = await setup();
    await expect(startServer(dir, engine)).rejects.toThrow("already running");
    expect(await daemonStatus(dir)).not.toBeNull();
  });

  it("rejects an incorrect local authentication token", async () => {
    const dir = await setup();
    const path = join(dir, "daemon.json");
    const original = await readFile(path, "utf8");
    await writeFile(path, JSON.stringify({ token: "wrong" }));
    await expect(request("list", {}, dir)).rejects.toThrow("authentication");
    await writeFile(path, original);
  });
});
