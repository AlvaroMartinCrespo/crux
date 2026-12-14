import { stripVTControlCharacters } from "node:util";
import type { DownloadRecord } from "../storage/repositories/downloads.js";
import { fileNameFrom } from "../utils/filename.js";
import { parseLink } from "../utils/link-parser.js";

/** Remove terminal escape sequences and control characters from untrusted labels. */
export function text(value: string): string {
  return [...stripVTControlCharacters(value)]
    .map((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || (code >= 127 && code <= 159) ? " " : character;
    })
    .join("");
}

/** Format a byte count with consistent binary units. */
export function bytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  const unit = Math.min(
    Math.floor(Math.log(value) / Math.log(1024)),
    units.length - 1,
  );
  return `${(value / 1024 ** unit).toFixed(unit ? 1 : 0)} ${units[unit]}`;
}

/** Clamp progress for servers that revise content length while downloading. */
export function percent(
  record: Pick<DownloadRecord, "state" | "completedBytes" | "totalBytes">,
): number {
  return record.state === "completed"
    ? 100
    : record.totalBytes > 0
      ? Math.min(
          100,
          Math.max(
            0,
            Math.floor((record.completedBytes / record.totalBytes) * 100),
          ),
        )
      : 0;
}

/** Fixed-width ASCII bar, readable with or without color and Unicode support. */
export function progressBar(value: number, width = 16): string {
  const filled = Math.round((Math.max(0, Math.min(100, value)) / 100) * width);
  return `[${"#".repeat(filled)}${"-".repeat(width - filled)}]`;
}

/** Prefer engine filenames, then the magnet title or URL filename. */
export function downloadName(record: DownloadRecord): string {
  const path = record.files[0]?.path;
  if (path) return text(path.split(/[/\\]/).pop() || path);
  const link = parseLink(record.target);
  if (link.kind === "magnet")
    return text(link.displayName ?? `Magnet ${link.infoHash.slice(0, 12)}`);
  return text(fileNameFrom(record.target) ?? record.target);
}

/** Human-readable time remaining; unknown sizes and stopped transfers have no ETA. */
export function eta(record: DownloadRecord): string {
  if (record.bytesPerSecond <= 0 || !record.totalBytes) return "--";
  const seconds = Math.max(
    0,
    Math.ceil(
      (record.totalBytes - record.completedBytes) / record.bytesPerSecond,
    ),
  );
  return seconds >= 3600
    ? `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`
    : seconds >= 60
      ? `${Math.floor(seconds / 60)}m ${seconds % 60}s`
      : `${seconds}s`;
}

/** Stable plain-text snapshot with no ANSI control sequences. */
export function plainList(records: DownloadRecord[]): string {
  if (!records.length) return "No downloads. Add one with: crux <URL>";
  return records
    .map(
      (record) =>
        `${record.id}  ${record.state.toUpperCase().padEnd(9)} ${String(percent(record)).padStart(3)}%  ${downloadName(record)}\n   ${bytes(record.completedBytes)} / ${record.totalBytes ? bytes(record.totalBytes) : "unknown"}  ${bytes(record.bytesPerSecond)}/s  ETA ${eta(record)}\n   ${text(record.dir)}${record.error ? `\n   Error: ${text(record.error)}` : ""}`,
    )
    .join("\n");
}
