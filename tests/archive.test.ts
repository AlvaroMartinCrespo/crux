import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  archiveRoots,
  detectArchive,
  extractArchive,
  listArchive,
  multipartPartInfo,
  parseArchiveListing,
  primaryArchive,
  safeArchivePath,
} from "../src/archive/index.js";
import {
  assertSafeDestination,
  containedPath,
  deleteTrackedFile,
} from "../src/utils/files.js";

/** Temporary directories cleaned up after each security test. */
const dirs: string[] = [];
/** Use real extraction integration tests only when a system executable exists. */
const sevenzip = ["7zz", "7z", "7za"].find(
  (executable) => spawnSync(executable, ["i"], { timeout: 5000 }).status === 0,
);
afterEach(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  dirs.length = 0;
});

describe("multi-part archive helpers", () => {
  it("identifies RAR parts, numeric splits and old rar/zip volumes", () => {
    expect(multipartPartInfo(join("dl", "movie.part2.rar"))).toEqual({
      key: join("dl", "movie.rar").toLowerCase(),
      primary: join("dl", "movie.part1.rar"),
      isPrimary: false,
    });
    expect(multipartPartInfo(join("dl", "movie.part01.rar"))).toMatchObject({
      primary: join("dl", "movie.part01.rar"),
      isPrimary: true,
    });
    expect(multipartPartInfo(join("dl", "backup.7z.002"))).toEqual({
      key: join("dl", "backup.7z").toLowerCase(),
      primary: join("dl", "backup.7z.001"),
      isPrimary: false,
    });
    expect(multipartPartInfo(join("dl", "old.r00"))).toEqual({
      key: join("dl", "old.rar").toLowerCase(),
      primary: join("dl", "old.rar"),
      isPrimary: false,
    });
    expect(multipartPartInfo(join("dl", "old.z01"))).toEqual({
      key: join("dl", "old.zip").toLowerCase(),
      primary: join("dl", "old.zip"),
      isPrimary: false,
    });
    expect(multipartPartInfo(join("dl", "plain.zip"))).toBeUndefined();
  });

  it("picks one primary extraction root per archive group", () => {
    const files = [
      join("dl", "movie.part2.rar"),
      join("dl", "movie.part1.rar"),
      join("dl", "backup.7z.002"),
      join("dl", "backup.7z.001"),
      join("dl", "plain.zip"),
      join("dl", "old.r00"),
      join("dl", "old.rar"),
    ];
    expect(archiveRoots(files)).toEqual([
      join("dl", "movie.part1.rar"),
      join("dl", "backup.7z.001"),
      join("dl", "plain.zip"),
      join("dl", "old.rar"),
    ]);
  });

  it("follows a secondary part to the primary archive only when present", async () => {
    const dir = await mkdtemp(join(tmpdir(), "crux-multipart-"));
    dirs.push(dir);
    const first = join(dir, "movie.part1.rar");
    const second = join(dir, "movie.part2.rar");
    await writeFile(first, "part one");
    await writeFile(second, "part two");
    expect(await primaryArchive(first)).toBe(first);
    expect(await primaryArchive(second)).toBe(first);
    await rm(first);
    expect(await primaryArchive(second)).toBe(second);
  });
});

describe("archive and file safety", () => {
  it.skipIf(!sevenzip)(
    "extracts real ZIP data without overwriting existing files",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "crux-zip-"));
      dirs.push(dir);
      await writeFile(join(dir, "hello.txt"), "CRUX archive integration");
      const archive = join(dir, "test.zip");
      execFileSync(sevenzip!, ["a", "-tzip", archive, "hello.txt"], {
        cwd: dir,
        stdio: "ignore",
      });
      expect(await listArchive(archive)).toMatchObject([{ path: "hello.txt" }]);
      const output = join(dir, "output");
      await extractArchive(archive, output);
      expect(await readFile(join(output, "hello.txt"), "utf8")).toBe(
        "CRUX archive integration",
      );
      await expect(extractArchive(archive, output)).rejects.toThrow(
        "overwrite",
      );
      expect(await readFile(join(output, "hello.txt"), "utf8")).toBe(
        "CRUX archive integration",
      );
    },
  );

  it.each([
    "../escape",
    "/absolute",
    "C:\\escape",
    "a/../../escape",
    "\\\\server\\file",
    "a/CON.txt",
    "file:stream",
    "a\x00b",
    "a/../b",
    "file.",
  ])("rejects %j", (path) => {
    expect(() => safeArchivePath(path)).toThrow("Unsafe");
  });
  it("parses regular members and rejects links, conflicts, encryption and bombs", () => {
    expect(
      parseArchiveListing(
        "Path = folder/file.txt\nSize = 10\nAttributes = A\n",
      ),
    ).toEqual([{ path: "folder/file.txt", size: 10, directory: false }]);
    expect(() =>
      parseArchiveListing("Path = link\nSymbolic Link = ../../etc\n"),
    ).toThrow("links");
    expect(() => parseArchiveListing("Path = a\nSize = 20\n", 10)).toThrow(
      "limit",
    );
    expect(() => parseArchiveListing("Path = a\nEncrypted = +\n")).toThrow(
      "Encrypted",
    );
    expect(() => parseArchiveListing("Path = a\n\nPath = A\n")).toThrow(
      "conflicting",
    );
  });
  it("detects a ZIP from magic even with an unrelated extension", async () => {
    const dir = await mkdtemp(join(tmpdir(), "crux-archive-"));
    dirs.push(dir);
    const file = join(dir, "download.bin");
    await writeFile(file, Buffer.from("504b0304", "hex"));
    expect(await detectArchive(file)).toBe("zip");
  });
  it("prevents deleting a folder or escaping the configured download root", async () => {
    const dir = await mkdtemp(join(tmpdir(), "crux-files-"));
    dirs.push(dir);
    expect(() => containedPath(dir, join(dir, "..", "outside"))).toThrow(
      "inside",
    );
    await expect(deleteTrackedFile(dir, dir)).rejects.toThrow("inside");
    await expect(
      deleteTrackedFile(dir, join(dir, "missing")),
    ).resolves.toBeUndefined();
  });
  it.skipIf(process.platform === "win32")(
    "rejects symlink destinations",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "crux-links-"));
      dirs.push(dir);
      await symlink(tmpdir(), join(dir, "outside"));
      await expect(
        assertSafeDestination(dir, join(dir, "outside", "file")),
      ).rejects.toThrow("Symbolic links");
    },
  );
});
