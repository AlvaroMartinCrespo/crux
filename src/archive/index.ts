import { spawn } from "node:child_process";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rm,
  stat,
} from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { DownloadFile } from "../engines/types.js";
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
  /** Maximum declared expanded size; defaults to 20 GiB or 4x packed size. */
  maxBytes?: number;
}

/** Minimum expanded size accepted without an explicit limit. */
const DEFAULT_MAX_EXPANDED_BYTES = 20 * 1024 ** 3;
/** Absolute cap for the automatic expansion limit. */
const MAX_EXPANDED_BYTES = 256 * 1024 ** 3;

/** Multi-part archive numbering (RAR parts, .001 splits and old .r00/.z01 volumes). */
export interface MultipartInfo {
  /** Group key shared by all parts of the same archive. */
  key: string;
  /** Expected path of the primary archive member. */
  primary: string;
  /** True when the supplied path is the first/primary member. */
  isPrimary: boolean;
}

/** Identify a numbered part of a multi-part archive without touching the filesystem. */
export function multipartPartInfo(file: string): MultipartInfo | undefined {
  const dir = dirname(file);
  const name = basename(file);
  let match = /^(.*)\.part(\d+)\.(rar|exe|7z|zip)$/i.exec(name);
  if (match?.[1] && match[2] && match[3]) {
    const [, base, digits, extension] = match;
    return {
      key: join(dir, `${base}.${extension}`).toLowerCase(),
      primary: join(
        dir,
        `${base}.part${"1".padStart(digits.length, "0")}.${extension}`,
      ),
      isPrimary: Number(digits) === 1,
    };
  }
  match = /^(.*)\.(\d{3,})$/.exec(name);
  if (match?.[1] && match[2]) {
    const [, base, digits] = match;
    return {
      key: join(dir, base).toLowerCase(),
      primary: join(dir, `${base}.${"1".padStart(digits.length, "0")}`),
      isPrimary: Number(digits) === 1,
    };
  }
  match = /^(.*)\.r(\d{2})$/i.exec(name);
  if (match?.[1]) {
    const base = match[1];
    return {
      key: join(dir, `${base}.rar`).toLowerCase(),
      primary: join(dir, `${base}.rar`),
      isPrimary: false,
    };
  }
  match = /^(.*)\.z(\d{2})$/i.exec(name);
  if (match?.[1]) {
    const base = match[1];
    return {
      key: join(dir, `${base}.zip`).toLowerCase(),
      primary: join(dir, `${base}.zip`),
      isPrimary: false,
    };
  }
  return undefined;
}

/**
 * Pick one extraction root per archive group from completed files.
 * Secondary volumes are ignored so 7-Zip reads the whole multi-part set once.
 */
export function archiveRoots(files: string[]): string[] {
  const groups = new Map<string, { root?: string; fallback: string }>();
  for (const file of files) {
    const info = multipartPartInfo(file);
    const key = info?.key ?? file.toLowerCase();
    const group = groups.get(key) ?? { fallback: file };
    if (info?.isPrimary || !info) group.root = file;
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((group) => group.root)
    .filter((root): root is string => Boolean(root));
}

/** One archive group whose selected files are complete and can be extracted now. */
export interface ReadyArchive {
  /** Group key shared by all volumes of the archive. */
  key: string;
  /** Primary archive path passed to 7-Zip. */
  root: string;
}

/**
 * Pick completed archive groups without waiting for unrelated files in the
 * same download record. Multi-volume archives wait for all their parts.
 */
export function readyArchives(
  files: DownloadFile[],
  finished: boolean,
  attempted: ReadonlySet<string>,
): ReadyArchive[] {
  const groups = new Map<string, DownloadFile[]>();
  for (const file of files) {
    if (file.selected === false || !file.path) continue;
    const key = multipartPartInfo(file.path)?.key ?? file.path.toLowerCase();
    const group = groups.get(key);
    if (group) group.push(file);
    else groups.set(key, [file]);
  }
  const ready: ReadyArchive[] = [];
  for (const [key, group] of groups) {
    if (attempted.has(key)) continue;
    const complete = group.every((file) =>
      file.totalBytes > 0 ? file.completedBytes >= file.totalBytes : finished,
    );
    if (!complete) continue;
    const root = archiveRoots(group.map((file) => file.path))[0];
    if (root) ready.push({ key, root });
  }
  return ready;
}

/** Follow a secondary volume name to its primary archive when that file exists. */
export async function primaryArchive(file: string): Promise<string> {
  const info = multipartPartInfo(file);
  if (!info || info.isPrimary) return file;
  try {
    await access(info.primary);
    return info.primary;
  } catch {
    return file;
  }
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
  maxBytes = DEFAULT_MAX_EXPANDED_BYTES,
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
      [...fields.entries()].some(
        ([key, value]) =>
          /link|reparse/i.test(key) &&
          value.trim() !== "" &&
          value.trim() !== "-",
      ) ||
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

/** Candidate executables including standard install folders outside PATH. */
function sevenZipCandidates(): string[] {
  const candidates = ["7zz", "7z", "7za"];
  if (process.platform === "win32") {
    const roots = [
      process.env.ProgramFiles,
      process.env["ProgramFiles(x86)"],
      process.env.LOCALAPPDATA
        ? join(process.env.LOCALAPPDATA, "Programs")
        : undefined,
      "C:\\Program Files",
      "C:\\Program Files (x86)",
    ];
    for (const root of roots)
      if (root) candidates.push(join(root, "7-Zip", "7z.exe"));
  } else {
    candidates.push(
      "/opt/homebrew/bin/7zz",
      "/usr/local/bin/7zz",
      "/usr/bin/7zz",
      "/opt/homebrew/bin/7z",
      "/usr/local/bin/7z",
      "/usr/bin/7z",
      "/usr/local/bin/7za",
      "/usr/bin/7za",
      "/snap/bin/7z",
    );
  }
  return [...new Set(candidates)];
}

let sevenZipPromise: Promise<string> | undefined;

/** Locate a current system 7-Zip executable on macOS, Linux or Windows. */
export function sevenZipExecutable(): Promise<string> {
  sevenZipPromise ??= (async () => {
    for (const executable of sevenZipCandidates()) {
      try {
        await run(executable, ["i"]);
        return executable;
      } catch {
        /* Continue to the platform's next executable name or install path. */
      }
    }
    throw new Error(
      "7-Zip was not found. Run crux doctor for installation instructions and install 7-Zip in its standard folder or add 7zz/7z to PATH.",
    );
  })().catch((error: unknown) => {
    sevenZipPromise = undefined;
    throw error;
  });
  return sevenZipPromise;
}

/** Sum packed bytes for the archive or all volumes of a split archive. */
async function packedArchiveBytes(primary: string): Promise<number> {
  const dir = dirname(primary);
  const key =
    multipartPartInfo(primary)?.key ?? resolve(primary).toLowerCase();
  let total = 0;
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    const candidate = join(dir, name);
    const candidateKey =
      multipartPartInfo(candidate)?.key ?? resolve(candidate).toLowerCase();
    if (candidateKey !== key) continue;
    try {
      const info = await stat(candidate);
      if (info.isFile()) total += info.size;
    } catch {
      /* Ignore entries that disappear while scanning the folder. */
    }
  }
  return total;
}

/**
 * Allow at least 20 GiB of expanded data and up to four times the packed size
 * for large games or disk images, capped to keep hostile archives bounded.
 */
async function defaultMaxBytes(primary: string): Promise<number> {
  const packed = await packedArchiveBytes(primary);
  return Math.min(
    MAX_EXPANDED_BYTES,
    Math.max(DEFAULT_MAX_EXPANDED_BYTES, packed * 4),
  );
}

/** Inspect members before extracting, with deterministic UTF-8 output. */
export async function listArchive(
  file: string,
  options: ExtractOptions = {},
): Promise<ArchiveEntry[]> {
  const executable = await sevenZipExecutable();
  const archive = await primaryArchive(resolve(file));
  const maxBytes = options.maxBytes ?? (await defaultMaxBytes(archive));
  return parseArchiveListing(
    await run(
      executable,
      ["l", "-slt", "-ba", "-sccUTF-8", "-p-", "--", archive],
      { signal: options.signal },
    ),
    maxBytes,
  );
}

/** Copy one file in chunks so large archives report progress while installing. */
async function copyFileExclusive(
  source: string,
  target: string,
  signal: AbortSignal | undefined,
  onBytes: (bytes: number) => void,
): Promise<void> {
  const input = await open(source, "r");
  let output;
  try {
    output = await open(target, "wx");
    const buffer = Buffer.allocUnsafe(4 * 1024 * 1024);
    let readPosition = 0;
    let writePosition = 0;
    for (;;) {
      signal?.throwIfAborted();
      const { bytesRead } = await input.read(
        buffer,
        0,
        buffer.length,
        readPosition,
      );
      if (!bytesRead) break;
      readPosition += bytesRead;
      let written = 0;
      while (written < bytesRead) {
        const result = await output.write(
          buffer,
          written,
          bytesRead - written,
          writePosition,
        );
        written += result.bytesWritten;
        writePosition += result.bytesWritten;
      }
      onBytes(bytesRead);
    }
  } catch (error) {
    await output?.close().catch(() => undefined);
    output = undefined;
    await rm(target, { force: true });
    throw error;
  } finally {
    await input.close();
    await output?.close().catch(() => undefined);
  }
}

/** Extract to private staging, verify actual files, then copy exclusively into the destination. */
export async function extractArchive(
  file: string,
  destination: string,
  options: ExtractOptions = {},
): Promise<string[]> {
  const archive = await primaryArchive(resolve(file));
  const output = resolve(destination);
  const expandedLimit = options.maxBytes ?? (await defaultMaxBytes(archive));
  const stage = await mkdtemp(join(dirname(output), ".crux-extract-"));
  const copied: string[] = [];
  let outputCreated = false;
  try {
    const executable = await sevenZipExecutable();
    const entries = await listArchive(archive, {
      signal: options.signal,
      maxBytes: expandedLimit,
    });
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
      {
        signal: options.signal,
        onProgress: (value) =>
          options.onProgress?.(Math.min(90, Math.floor(value * 0.9))),
      },
    );
    let expanded = 0;
    const extracted: { path: string; size: number }[] = [];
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
          if (expanded > expandedLimit)
            throw new Error(
              "Expanded archive exceeds the safe extraction limit.",
            );
          extracted.push({ path, size: info.size });
        }
      }
    }
    await inspect(stage);
    const targets: { source: string; target: string }[] = [];
    for (const item of extracted) {
      options.signal?.throwIfAborted();
      const target = join(
        output,
        safeArchivePath(relative(stage, item.path)),
      );
      targets.push({ source: item.path, target });
    }
    // Create the destination only after decompression succeeds so failures leave no empty folder.
    try {
      await lstat(output);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      outputCreated = true;
    }
    await mkdir(output, { recursive: true });
    for (const { target } of targets) {
      options.signal?.throwIfAborted();
      await assertSafeDestination(output, target);
      try {
        await lstat(target);
        throw new Error(`Refusing to overwrite ${basename(target)}.`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    const totalBytes = extracted.reduce((sum, item) => sum + item.size, 0);
    let copiedBytes = 0;
    let lastReported = -1;
    const reportCopyProgress = (): void => {
      const percent =
        totalBytes > 0
          ? 90 + Math.floor((copiedBytes / totalBytes) * 10)
          : 100;
      if (percent === lastReported) return;
      lastReported = percent;
      options.onProgress?.(percent);
    };
    for (const { source, target } of targets) {
      options.signal?.throwIfAborted();
      await assertSafeDestination(output, target);
      await mkdir(dirname(target), { recursive: true });
      await copyFileExclusive(
        source,
        target,
        options.signal,
        (bytes) => {
          copiedBytes += bytes;
          reportCopyProgress();
        },
      );
      copied.push(target);
    }
    options.onProgress?.(100);
    return copied;
  } catch (error) {
    await Promise.all(copied.map((path) => rm(path, { force: true })));
    if (outputCreated)
      await rm(output, { recursive: true, force: true }).catch(() => undefined);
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
