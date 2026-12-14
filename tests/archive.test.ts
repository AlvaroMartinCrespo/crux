import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  detectArchive,
  extractArchive,
  listArchive,
  parseArchiveListing,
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
