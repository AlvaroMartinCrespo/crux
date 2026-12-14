import { afterEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { File } from "megajs";
import { startAria2 } from "../src/engines/aria2/index.js";
import {
  MediaEngine,
  parseMediaProgress,
} from "../src/engines/adapters/media.js";
import { MegaEngine, safeMegaName } from "../src/engines/adapters/mega.js";
import { parseLink, type DownloadableLink } from "../src/utils/link-parser.js";

/** Restore SDK mocks after each transfer test. */
afterEach(() => vi.restoreAllMocks());

describe("media adapter", () => {
  it("parses numeric progress and ignores malformed diagnostics", () => {
    expect(
      parseMediaProgress(
        'CRUX_PROGRESS:{"downloaded":12,"total":null,"estimate":20,"speed":3}',
      ),
    ).toEqual({ completedBytes: 12, totalBytes: 20, bytesPerSecond: 3 });
    expect(parseMediaProgress("CRUX_PROGRESS:invalid")).toBeUndefined();
    expect(parseMediaProgress("a normal diagnostic")).toBeUndefined();
  });

  it("reports missing tools without crashing the daemon", async () => {
    const engine = new MediaEngine(
      join(tmpdir(), "crux-nonexistent-executable"),
    );
    const id = await engine.add(
      parseLink("https://youtu.be/example") as DownloadableLink,
      ".",
    );
    await expect
      .poll(async () => (await engine.status(id)).state)
      .toBe("failed");
    expect((await engine.status(id)).error).toContain("yt-dlp was not found");
    await engine.close();
  });

  it("consumes actual child output and records successful completion", async () => {
    const script =
      'console.log(\'CRUX_PROGRESS:{"downloaded":20,"total":20,"speed":2}\');console.log(\'CRUX_FILE:"/downloads/video.mp4"\')';
    const engine = new MediaEngine(process.execPath, ["-e", script, "--"]);
    const id = await engine.add(
      parseLink("https://youtu.be/example") as DownloadableLink,
      ".",
    );
    await expect
      .poll(async () => (await engine.status(id)).state)
      .toBe("completed");
    expect(await engine.status(id)).toMatchObject({
      completedBytes: 20,
      files: [{ path: "/downloads/video.mp4" }],
    });
    await engine.close();
  });
});

describe("real HTTP engine", () => {
  it.skipIf(spawnSync("aria2c", ["--version"]).status !== 0)(
    "downloads bytes from a local HTTP server",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "crux-http-"));
      const content = Buffer.alloc(256 * 1024, 42);
      const server = createServer((_request, response) => {
        response.writeHead(200, {
          "Content-Length": content.length,
          "Content-Type": "application/octet-stream",
        });
        response.end(content);
      });
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      let engine: Awaited<ReturnType<typeof startAria2>> | undefined;
      try {
        engine = await startAria2(1);
        const address = server.address();
        if (!address || typeof address === "string")
          throw new Error("Expected a TCP server address.");
        const id = await engine.add(
          parseLink(
            `http://127.0.0.1:${address.port}/file.bin`,
          ) as DownloadableLink,
          dir,
        );
        await expect
          .poll(async () => (await engine!.status(id)).state, {
            timeout: 15_000,
          })
          .toBe("completed");
        expect(await readFile(join(dir, "file.bin"))).toEqual(content);
      } finally {
        await engine?.close();
        await new Promise<void>((done) => server.close(() => done()));
        await rm(dir, { recursive: true, force: true });
      }
    },
    20_000,
  );
});

describe("MEGA portable filenames", () => {
  it.each([
    "../secret",
    "a/b",
    "a\\b",
    "CON",
    "nul.txt",
    "foo.",
    "x\x1b[2J",
    "a:b",
    "..",
    "",
  ])("rejects %j", (name) => {
    expect(() => safeMegaName(name)).toThrow("unsafe filename");
  });
  it("preserves normal filenames", () => {
    expect(safeMegaName("My video.mp4")).toBe("My video.mp4");
  });
});

describe("MEGA transfer lifecycle", () => {
  it("retries a full-length integrity failure instead of treating it as completed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "crux-mega-test-"));
    const content = Buffer.from("Verified MEGA contents");
    const download = vi
      .fn()
      .mockImplementationOnce(() =>
        Readable.from(
          (async function* () {
            yield content;
            throw new Error("MAC verification failed");
          })(),
        ),
      )
      .mockImplementation(() => Readable.from([content]));
    vi.spyOn(File, "fromURL").mockReturnValue({
      name: "file.txt",
      directory: false,
      size: content.length,
      loadAttributes: async () => undefined,
      download,
    } as unknown as File);
    const engine = new MegaEngine();
    try {
      const id = await engine.add(
        parseLink("https://mega.nz/file/example#key") as DownloadableLink,
        dir,
      );
      await expect
        .poll(async () => (await engine.status(id)).state)
        .toBe("failed");
      expect((await engine.status(id)).error).toContain("MAC verification");
      await engine.resume(id);
      await expect
        .poll(async () => (await engine.status(id)).state)
        .toBe("completed");
      expect(await readFile(join(dir, "file.txt"))).toEqual(content);
      expect(download).toHaveBeenCalledTimes(2);
    } finally {
      await engine.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("does not overwrite a different existing file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "crux-mega-conflict-"));
    await writeFile(join(dir, "file.txt"), "Existing local file");
    vi.spyOn(File, "fromURL").mockReturnValue({
      name: "file.txt",
      directory: false,
      size: 3,
      loadAttributes: async () => undefined,
      download: () => Readable.from([Buffer.from("new")]),
    } as unknown as File);
    const engine = new MegaEngine();
    try {
      const id = await engine.add(
        parseLink("https://mega.nz/file/example#key") as DownloadableLink,
        dir,
      );
      await expect
        .poll(async () => (await engine.status(id)).state)
        .toBe("failed");
      expect((await engine.status(id)).error).toContain(
        "different file already exists",
      );
      expect(await readFile(join(dir, "file.txt"), "utf8")).toBe(
        "Existing local file",
      );
    } finally {
      await engine.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
