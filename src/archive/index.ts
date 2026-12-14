import { spawn } from "node:child_process";
import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rm,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { assertSafeDestination, containedPath } from "../utils/files.js";

/** Supported formats recognized by signature or a conventional extension. */
export type ArchiveFormat =
  "zip" | "rar" | "7z" | "tar" | "gzip" | "bzip2" | "xz" | "iso";

/** One archive member, validated before the extraction process starts. */
export interface ArchiveEntry {
  /** Portable relative member path. */
  path: string;
  /** Declared uncompressed size in bytes. */
  size: number;
  /** Whether the member represents a directory. */
  directory: boolean;
}

/** Controls for an extraction operation. */
export interface ExtractOptions {
  /** Optional exact archive member names; wildcards are not interpreted. */
  files?: string[];
  /** Cancel the external process and remove its private staging directory. */
  signal?: AbortSignal;
  /** Receive extraction percentages from 7-Zip. */
  onProgress?: (percent: number) => void;
  /** Maximum declared expanded size; defaults to 20 GiB. */
  maxBytes?: number;
}

/** Identify common formats without reading the whole archive into memory. */
export async function detectArchive(
  file: string,
): Promise<ArchiveFormat | undefined> {
  const handle = await open(file, "r");
  const buffer = Buffer.alloc(32774);
  let length: number;
  try {
    length = (await handle.read(buffer, 0, buffer.length, 0)).bytesRead;
  } finally {
    await handle.close();
  }
  const hex = buffer.subarray(0, Math.min(8, length)).toString("hex");
  if (/^504b(0304|0506|0708)/.test(hex)) return "zip";
  if (hex.startsWith("526172211a07")) return "rar";
  if (hex.startsWith("377abcaf271c")) return "7z";
  if (hex.startsWith("1f8b")) return "gzip";
  if (hex.startsWith("425a68")) return "bzip2";
  if (hex.startsWith("fd377a585a00")) return "xz";
  if (length > 262 && buffer.toString("ascii", 257, 262) === "ustar")
    return "tar";
  if (length >= 32774 && buffer.toString("ascii", 32769, 32774) === "CD001")
    return "iso";
  const extension = /\.(zip|rar|7z|tar|gz|bz2|xz|iso)$/i
    .exec(file)?.[1]
    ?.toLowerCase();
  return (
    {
      gz: "gzip",
      bz2: "bzip2",
      zip: "zip",
      rar: "rar",
      "7z": "7z",
      tar: "tar",
      xz: "xz",
      iso: "iso",
    } as Record<string, ArchiveFormat>
  )[extension ?? ""];
}

/** Reject absolute paths, traversal, NTFS streams and filenames unsafe on any target OS. */
export function safeArchivePath(value: string): string {
  const path = value.replace(/\\/g, "/").replace(/\/$/, "");
  if (
    !path ||
    path.startsWith("/") ||
    path
      .split("/")
      .some(
        (part) =>
          !part ||
          part === "." ||
          part === ".." ||
          /[<>:"|?*]/.test(part) ||
          [...part].some(
            (character) =>
              character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
          ) ||
          /[. ]$/.test(part) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
      )
  )
    throw new Error(`Unsafe archive member: ${JSON.stringify(value)}`);
  return path;
}

/** Parse 7-Zip's technical listing, rejecting links and conflicting portable paths. */
export function parseArchiveListing(
  output: string,
  maxBytes = 20 * 1024 ** 3,
): ArchiveEntry[] {
  const entries: ArchiveEntry[] = [];
  const paths = new Set<string>();
  let total = 0;
  for (const block of output.split(/\r?\n\s*\r?\n/)) {
    const fields = new Map<string, string>();
    for (const line of block.split(/\r?\n/)) {
      const separator = line.indexOf(" = ");
      if (separator < 0) {
        if (line.trim())
          throw new Error("Unrecognized archive listing; extraction refused.");
        continue;
      }
      const key = line.slice(0, separator);
      if (fields.has(key))
        throw new Error("Ambiguous archive metadata; extraction refused.");
      fields.set(key, line.slice(separator + 3));
    }
    const path = fields.get("Path");
    if (!path) continue;
    if (
      [...fields.keys()].some((key) => /link|reparse/i.test(key)) ||
      /\b[lbcps][rwxstST-]{9}\b/.test(
        `${fields.get("Attributes") ?? ""} ${fields.get("Mode") ?? ""}`,
      )
    )
      throw new Error("Archive links and special files are not allowed.");
    if (fields.get("Encrypted") === "+")
      throw new Error(
        "Encrypted archives are not supported by unattended extraction. Decrypt the archive with 7-Zip first.",
      );
    const member = safeArchivePath(path);
    const normalized = member.normalize("NFC").toLowerCase();
    if (paths.has(normalized))
      throw new Error("The archive contains conflicting filenames.");
    paths.add(normalized);
    const size = Number(fields.get("Size") || "0");
    if (!Number.isSafeInteger(size) || size < 0)
      throw new Error("Invalid archive member size.");
    total += size;
    if (total > maxBytes || entries.length >= 100_000)
      throw new Error("Archive exceeds the safe extraction limit.");
    entries.push({
      path: member,
      size,
      directory:
        fields.get("Folder") === "+" ||
        /^D/.test(fields.get("Attributes") ?? ""),
    });
  }
  return entries;
}

/** Run one tool without a shell, stdin prompts or unbounded diagnostic buffers. */
function run(
  executable: string,
  args: string[],
  options: ExtractOptions = {},
): Promise<string> {
  return new Promise((done, reject) => {
    const child = spawn(executable, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      signal: options.signal,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), 30 * 60_000);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      if (Buffer.byteLength(stdout) > 32 * 1024 * 1024) child.kill();
      const percentage = /(\d+)%/g;
      for (const match of chunk.toString().matchAll(percentage))
        options.onProgress?.(Math.min(100, Number(match[1])));
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-8192);
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) done(stdout);
      else
        reject(
          new Error(
            stderr.trim() ||
              `7-Zip failed (exit ${code}). The archive may be corrupt or encrypted.`,
          ),
        );
    });
  });
}

/** Locate a current system 7-Zip executable on macOS, Linux or Windows. */
async function sevenZip(): Promise<string> {
  for (const executable of ["7zz", "7z", "7za"]) {
    try {
      await run(executable, ["i"]);
      return executable;
    } catch {
      /* Continue to the platform's next executable name. */
    }
  }
  throw new Error(
    "7-Zip was not found. Run crux doctor for installation instructions and add 7zz or 7z to PATH.",
  );
}

/** Inspect members before extracting, with deterministic UTF-8 output. */
export async function listArchive(
  file: string,
  options: ExtractOptions = {},
): Promise<ArchiveEntry[]> {
  const executable = await sevenZip();
  return parseArchiveListing(
    await run(
      executable,
      ["l", "-slt", "-ba", "-sccUTF-8", "-p-", "--", resolve(file)],
      options,
    ),
    options.maxBytes,
  );
}

/** Extract to private staging, verify actual files, then copy exclusively into the destination. */
export async function extractArchive(
  file: string,
  destination: string,
  options: ExtractOptions = {},
): Promise<string[]> {
  const archive = resolve(file);
  const output = resolve(destination);
  await mkdir(output, { recursive: true });
  const stage = await mkdtemp(join(dirname(output), ".crux-extract-"));
  const copied: string[] = [];
  try {
    const executable = await sevenZip();
    const entries = await listArchive(archive, options);
    const selected = options.files?.map(safeArchivePath);
    if (
      selected?.some(
        (path) =>
          !entries.some((entry) => entry.path === path && !entry.directory),
      )
    )
      throw new Error(
        "Selected files must exactly match regular archive members.",
      );
    await run(
      executable,
      [
        "x",
        "-y",
        "-p-",
        "-aos",
        "-spd",
        "-bsp1",
        `-o${stage}`,
        "--",
        archive,
        ...(selected ?? []),
      ],
      options,
    );
    let expanded = 0;
    const extracted: string[] = [];
    /** Inspect actual output to catch links or special files not disclosed by archive metadata. */
    async function inspect(dir: string): Promise<void> {
      for (const name of await readdir(dir)) {
        const path = join(dir, name);
        containedPath(stage, path);
        const info = await lstat(path);
        if (
          info.isSymbolicLink() ||
          (!info.isDirectory() && !info.isFile()) ||
          info.nlink > 1
        )
          throw new Error(
            "Archive produced a link or special file; no files were installed.",
          );
        if (info.isDirectory()) await inspect(path);
        else {
          expanded += info.size;
          if (expanded > (options.maxBytes ?? 20 * 1024 ** 3))
            throw new Error(
              "Expanded archive exceeds the safe extraction limit.",
            );
          extracted.push(path);
        }
      }
    }
    await inspect(stage);
    const { relative } = await import("node:path");
    for (const path of extracted) {
      options.signal?.throwIfAborted();
      const target = join(output, safeArchivePath(relative(stage, path)));
      await assertSafeDestination(output, target);
      try {
        await lstat(target);
        throw new Error(`Refusing to overwrite ${basename(target)}.`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    for (const path of extracted) {
      options.signal?.throwIfAborted();
      const target = join(output, safeArchivePath(relative(stage, path)));
      await assertSafeDestination(output, target);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(path, target, constants.COPYFILE_EXCL);
      copied.push(target);
    }
    options.onProgress?.(100);
    return copied;
  } catch (error) {
    await Promise.all(copied.map((path) => rm(path, { force: true })));
    throw error;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

/** Mount an ISO read-only using macOS native tooling; other platforms can extract it. */
export async function mountIso(file: string): Promise<void> {
  if (process.platform !== "darwin")
    throw new Error(
      "ISO mounting is currently available on macOS. Use archive extract on this platform.",
    );
  if ((await detectArchive(file)) !== "iso")
    throw new Error("Choose an ISO image.");
  await run("hdiutil", ["attach", "-readonly", "-nobrowse", resolve(file)]);
}
