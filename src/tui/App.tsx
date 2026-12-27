import { useEffect, useRef, useState } from "react";
import { dirname } from "node:path";
import { Box, Text, useApp, useInput } from "ink";
import open from "open";
import clipboard from "clipboardy";
import {
  archiveRoots,
  extractArchive,
  listArchive,
  mountIso,
  type ArchiveEntry,
} from "../archive/index.js";
import type { CruxConfig } from "../config/schema.js";
import { request, stopDaemon } from "../daemon/client.js";
import type { DownloadRecord, ExtractionSnapshot } from "../interfaces.js";
import {
  isDownloadable,
  normalizeTargetInput,
  parseLink,
} from "../utils/link-parser.js";
import {
  bytes,
  downloadName,
  eta,
  percent,
  progressBar,
  text,
} from "./format.js";

/** State filters in keyboard navigation order. */
const FILTERS = [
  "all",
  "active",
  "queued",
  "paused",
  "completed",
  "failed",
] as const;
/** Terminal colors reinforce text states but never replace them. */
const COLORS: Record<string, string> = {
  active: "cyan",
  completed: "green",
  failed: "red",
  paused: "yellow",
  queued: "white",
  removed: "gray",
};

/** One labeled text input operation. */
interface Prompt {
  /** Accessible field label. */
  label: string;
  /** Current field value. */
  value: string;
  /** Validates and applies submitted text. */
  submit: (value: string) => Promise<void>;
}
/** Scrollable help text; every row remains readable without color or icons. */
const HELP_LINES = [
  "N adds a direct link, MEGA share, public host page, video URL, magnet or torrent.",
  "You can paste several links separated by spaces to group them as one download.",
  "M adds a multi-part download: enter how many parts, then each part link.",
  "Each completed archive is extracted immediately; split archives wait only for their own parts.",
  "Automatic extraction is on by default and an extraction error never fails the download.",
  "Completed archives show an extraction progress bar; Actions can extract them again manually.",
  "Torrents and magnets use public trackers, DHT and a stall timeout for stuck peers.",
  "Space pauses or resumes the selected download, including failed transfers.",
  "A opens actions: details, folder, Extract / descomprimir, archive inspection and more.",
  "D offers history, cancellation and deletion of downloaded files while keeping extracted folders.",
  "S edits settings with friendly descriptions; restart the daemon after engine changes.",
  "Arrows scroll lists and detail menus; Escape always returns to the list.",
  "Q closes this panel. Downloads continue unless onClose is stopDownloads.",
  "Supported public hosts include Gofile, 1fichier, MediaFire, Pixeldrain, SourceForge, Dropbox and MEGA.",
  "For screen readers and scripts, use crux --plain, crux list --json or crux <link> --background.",
  "Run crux doctor to check aria2, yt-dlp, FFmpeg and 7-Zip.",
];
/** Contextual action displayed as a selectable menu row. */
interface Action {
  /** Visible action name. */
  label: string;
  /** Operation to run when selected. */
  run: () => Promise<unknown>;
}

/** Friendly labels and guidance for raw setting keys. */
const SETTING_INFO: Record<string, { label: string; hint: string }> = {
  downloadDir: {
    label: "Download folder",
    hint: "Folder path, or empty for the system Downloads folder",
  },
  torrentDir: {
    label: "Torrent folder",
    hint: "Folder path, or empty to use the download folder",
  },
  maxConcurrentDownloads: {
    label: "Simultaneous downloads",
    hint: "Whole number from 1 to 20 (restart daemon)",
  },
  maxConnectionsPerDownload: {
    label: "Connections per download",
    hint: "Whole number from 1 to 16 for aria2 (restart daemon)",
  },
  globalSpeedLimit: {
    label: "Global speed limit",
    hint: "Bytes per second; 0 means unlimited (restart daemon)",
  },
  perDownloadSpeedLimit: {
    label: "Per-download speed limit",
    hint: "Bytes per second; 0 means unlimited (restart daemon)",
  },
  onClose: {
    label: "Action when closing CRUX",
    hint: "keepDownloading or stopDownloads",
  },
  keepHistory: {
    label: "Keep completed history",
    hint: "true or false",
  },
  autoExtract: {
    label: "Auto-extract archives",
    hint: "true or false; extracts to .extracted folders without overwriting",
  },
  notifications: {
    label: "Desktop notifications",
    hint: "true or false; depends on the desktop session",
  },
};

/** Compute a scrollable window that keeps the selected row visible. */
function menuWindow(
  index: number,
  length: number,
  rows: number,
): { start: number; end: number } {
  const visible = Math.max(1, rows);
  const start = Math.max(
    0,
    Math.min(index - visible + 1, Math.max(0, length - visible)),
  );
  return { start, end: Math.min(length, start + visible) };
}

/** Choose the primary archive root for a completed record when possible. */
function archiveRootFor(record: DownloadRecord): string | undefined {
  const paths = record.files.map((file) => file.path);
  return archiveRoots(paths)[0] ?? paths[0];
}

/** Accessible keyboard-driven terminal dashboard shared by all download engines. */
export function App() {
  const { exit } = useApp();
  const [records, setRecords] = useState<DownloadRecord[]>([]);
  const [extractions, setExtractions] = useState<ExtractionSnapshot[]>([]);
  const [selected, setSelected] = useState(0);
  const [filter, setFilter] = useState(0);
  const [view, setView] = useState("main");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [size, setSize] = useState({
    width: process.stdout.columns || 80,
    height: process.stdout.rows || 24,
  });
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [actions, setActions] = useState<Action[]>([]);
  const [menuIndex, setMenuIndex] = useState(0);
  const [confirmation, setConfirmation] = useState<Action | null>(null);
  const [settings, setSettings] = useState<CruxConfig | null>(null);
  const [members, setMembers] = useState<ArchiveEntry[]>([]);
  const [archiveFile, setArchiveFile] = useState("");
  const extraction = useRef<AbortController | null>(null);
  const announcedExtractionFailures = useRef(new Set<string>());
  const filtered = records.filter(
    (record) => FILTERS[filter] === "all" || record.state === FILTERS[filter],
  );
  const selectedIndex = Math.min(selected, Math.max(0, filtered.length - 1));
  const current = filtered[selectedIndex];
  const currentExtraction =
    current && current.state !== "removed"
      ? extractions.find((item) => item.id === current.id)
      : undefined;
  const visibleRows = Math.max(1, size.height - 13);
  const menuRows = Math.max(1, size.height - 7);
  const offset = Math.max(0, selectedIndex - visibleRows + 1);
  const compact = size.width < 76;
  const settingEntries = Object.entries(settings ?? {});
  const actionWindow = menuWindow(menuIndex, actions.length, menuRows);
  const settingWindow = menuWindow(
    menuIndex,
    settingEntries.length,
    menuRows - 1,
  );
  const archiveRows = Math.max(1, size.height - 5);
  const archiveWindow = menuWindow(menuIndex, members.length, archiveRows);
  const helpRows = Math.max(1, size.height - 4);
  const helpWindow = menuWindow(menuIndex, HELP_LINES.length, helpRows);

  useEffect(() => {
    let active = true;
    let polling = false;
    const refresh = async (): Promise<void> => {
      if (polling) return;
      polling = true;
      try {
        const [result, activeExtractions] = await Promise.all([
          request<DownloadRecord[]>("list"),
          request<ExtractionSnapshot[]>("extractions").catch(
            () => [] as ExtractionSnapshot[],
          ),
        ]);
        if (active) {
          setRecords(result);
          setExtractions(activeExtractions);
          for (const item of activeExtractions) {
            if (item.state !== "failed" || !item.error) continue;
            const failureKey = `${item.id}:${item.error}`;
            if (announcedExtractionFailures.current.has(failureKey)) continue;
            announcedExtractionFailures.current.add(failureKey);
            setMessage(`Extraction failed: ${item.error}`);
          }
        }
      } catch (error) {
        if (active)
          setMessage(error instanceof Error ? error.message : String(error));
      } finally {
        polling = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 750);
    const resize = (): void =>
      setSize({
        width: process.stdout.columns || 80,
        height: process.stdout.rows || 24,
      });
    process.stdout.on("resize", resize);
    return () => {
      active = false;
      extraction.current?.abort();
      clearInterval(timer);
      process.stdout.off("resize", resize);
    };
  }, []);

  /** Run an operation once and surface errors without losing keyboard control. */
  function run(action: () => Promise<unknown>): void {
    if (busy) return;
    setBusy(true);
    setMessage("");
    void action()
      .catch((error: unknown) =>
        setMessage(error instanceof Error ? error.message : String(error)),
      )
      .finally(() => setBusy(false));
  }

  /** Open a labeled input field; Escape returns to the download list. */
  function ask(label: string, submit: Prompt["submit"], value = ""): void {
    setBusy(false);
    setPrompt({ label, submit, value });
    setView("input");
  }

  /** Ask before applying an operation that can discard data. */
  function confirm(action: Action): void {
    setConfirmation(action);
    setView("confirm");
  }

  /** Exit according to the saved close policy, leaving the terminal usable. */
  async function quit(): Promise<void> {
    const config = await request<CruxConfig>("settings").catch(() => null);
    if (config?.onClose === "stopDownloads") await stopDaemon();
    exit();
  }

  /** Extract with progress and an Escape cancellation path. */
  async function extract(
    file: string,
    output: string,
    files?: string[],
  ): Promise<void> {
    const controller = new AbortController();
    extraction.current = controller;
    try {
      const result = await extractArchive(file, output, {
        files,
        signal: controller.signal,
        onProgress: (value) =>
          setMessage(
            `Extracting ${progressBar(value, 12)} ${value}% / Escape Cancel`,
          ),
      });
      setMessage(`Extracted ${result.length} files to ${output}`);
    } finally {
      extraction.current = null;
    }
  }

  /** Ask for a destination and add one or several links as a single record. */
  function addTarget(target: string): void {
    ask("Destination folder (leave empty for default)", async (output) => {
      await request("add", { target, ...(output ? { output } : {}) });
    });
  }

  /** Add a direct, magnet, torrent, host or media link; space-separated links are grouped. */
  function startAdd(): void {
    ask(
      "Download URL, video page, magnet or .torrent path (separate several links with spaces)",
      async (value) => {
        if (!value) throw new Error("Enter a download link.");
        const target = normalizeTargetInput(value);
        const link = parseLink(target);
        if (!isDownloadable(link)) throw new Error(link.reason);
        addTarget(target);
      },
    );
  }

  /** Guided multi-part entry: ask the count, then each part, then one destination. */
  function startMultipartAdd(): void {
    ask("Number of parts (2-50)", async (value) => {
      const count = Number(value.trim());
      if (!Number.isInteger(count) || count < 2 || count > 50)
        throw new Error("Enter a whole number of parts from 2 to 50.");
      const parts: string[] = [];
      const askPart = (): void => {
        const label = `Part ${parts.length + 1} of ${count} URL, video page, magnet or .torrent path`;
        ask(label, async (part) => {
          if (!part) throw new Error("Enter a download link.");
          const normalized = part.trim();
          const link = parseLink(normalized);
          if (!isDownloadable(link))
            throw new Error(`Part ${parts.length + 1}: ${link.reason}`);
          const next = normalizeTargetInput(normalized);
          const multiple = parseLink(next);
          if (multiple.kind === "bundle" || !isDownloadable(multiple))
            throw new Error(
              `Part ${parts.length + 1}: enter exactly one link.`,
            );
          parts.push(next);
          if (parts.length < count) askPart();
          else addTarget(parts.join("\n"));
        });
      };
      askPart();
    });
  }

  /** Expose advanced settings without requiring command syntax. */
  function showActions(record: DownloadRecord): void {
    setActions([
      { label: "View details", run: async () => setView("details") },
      {
        label: "Open destination folder",
        run: async () => {
          await open(record.dir);
        },
      },
      {
        label: "Open completed file",
        run: async () => {
          if (record.state !== "completed" || !record.files[0])
            throw new Error(
              "Choose a completed download with a known file path.",
            );
          await open(record.files[0].path);
        },
      },
      {
        label: "Copy original link",
        run: async () => {
          await clipboard.write(record.target);
          setMessage("Link copied.");
        },
      },
      {
        label: "Change queue priority",
        run: async () =>
          ask(
            "Priority (0-100)",
            async (value) => {
              await request("priority", {
                id: record.id,
                priority: Number(value),
              });
            },
            String(record.priority),
          ),
      },
      {
        label: "Set download speed limit",
        run: async () =>
          ask(
            "Speed limit in bytes/s (0 = unlimited; aria2 only)",
            async (value) => {
              await request("configure", {
                id: record.id,
                speedLimit: Number(value),
              });
            },
          ),
      },
      {
        label: "Select torrent files",
        run: async () =>
          ask(
            "File indices, separated by commas (see details)",
            async (value) => {
              await request("configure", {
                id: record.id,
                files: value.split(",").map(Number),
              });
            },
          ),
      },
      {
        label: "Change destination before download starts",
        run: async () =>
          ask(
            "New destination folder",
            async (value) => {
              await request("move", { id: record.id, output: value });
            },
            record.dir,
          ),
      },
      {
        label: "Inspect archive / select files to extract",
        run: async () => {
          if (record.state !== "completed")
            throw new Error("Choose a completed archive.");
          const file = archiveRootFor(record);
          if (!file) throw new Error("Choose a completed archive.");
          setMembers(await listArchive(file));
          setArchiveFile(file);
          setMenuIndex(0);
          setView("archive");
        },
      },
      {
        label: "Extract / descomprimir archive(s)",
        run: async () => {
          if (record.state !== "completed")
            throw new Error("Choose a completed archive.");
          if (!record.files.length)
            throw new Error("Choose a completed archive.");
          await request("extract", { id: record.id });
          setMessage("Extraction started.");
        },
      },
      {
        label: "Mount completed ISO read-only (macOS)",
        run: async () => {
          if (record.state !== "completed" || !record.files[0])
            throw new Error("Choose a completed ISO.");
          await mountIso(record.files[0].path);
        },
      },
    ]);
    setMenuIndex(0);
    setView("actions");
  }

  useInput((input, key) => {
    if (key.escape && extraction.current) {
      extraction.current.abort();
      return;
    }
    if (key.ctrl && input === "c") {
      run(quit);
      return;
    }
    if (busy) return;
    if (view === "input" && prompt) {
      if (key.escape) {
        setView("main");
        return;
      }
      const newline = input.search(/[\r\n]/);
      if (key.return || newline >= 0) {
        const field = prompt;
        const typed = newline >= 0 ? input.slice(0, newline) : "";
        const value = `${field.value}${typed}`.trim();
        setView("main");
        run(() => field.submit(value));
        return;
      }
      if (key.backspace || key.delete)
        setPrompt({
          ...prompt,
          value: [...prompt.value].slice(0, -1).join(""),
        });
      else if (
        !key.ctrl &&
        !key.meta &&
        !key.upArrow &&
        !key.downArrow &&
        !key.leftArrow &&
        !key.rightArrow
      )
        setPrompt({ ...prompt, value: prompt.value + text(input) });
      return;
    }
    if (view === "confirm") {
      if (input.toLowerCase() === "y" && confirmation) {
        const action = confirmation;
        setView("main");
        run(action.run);
      } else if (input.toLowerCase() === "n" || key.escape || key.return)
        setView("main");
      return;
    }
    if (key.escape) {
      setView("main");
      return;
    }
    if (input.toLowerCase() === "q") {
      run(quit);
      return;
    }
    if (view === "help") {
      if (key.upArrow) setMenuIndex(Math.max(0, menuIndex - 1));
      if (key.downArrow)
        setMenuIndex(
          Math.min(Math.max(0, HELP_LINES.length - 1), menuIndex + 1),
        );
      return;
    }
    if (view === "archive") {
      if (key.upArrow) setMenuIndex(Math.max(0, menuIndex - 1));
      if (key.downArrow)
        setMenuIndex(Math.min(Math.max(0, members.length - 1), menuIndex + 1));
      if (input.toLowerCase() === "x" && members.length)
        ask(
          "Member numbers separated by commas (empty = all files)",
          async (value) => {
            const files = value
              ? value.split(",").map((index) => {
                  const member = members[Number(index) - 1];
                  if (!member || member.directory)
                    throw new Error("Choose valid regular file numbers.");
                  return member.path;
                })
              : undefined;
            ask(
              "Extraction folder",
              async (output) => extract(archiveFile, output, files),
              dirname(archiveFile),
            );
          },
        );
      return;
    }
    if (view === "actions" || view === "delete") {
      if (key.upArrow) setMenuIndex(Math.max(0, menuIndex - 1));
      if (key.downArrow)
        setMenuIndex(Math.min(Math.max(0, actions.length - 1), menuIndex + 1));
      if (key.return && actions[menuIndex]) {
        const action = actions[menuIndex];
        if (view === "delete") confirm(action);
        else {
          setView("main");
          run(action.run);
        }
      }
      return;
    }
    if (view === "settings") {
      if (key.upArrow) setMenuIndex(Math.max(0, menuIndex - 1));
      if (key.downArrow)
        setMenuIndex(
          Math.min(Math.max(0, settingEntries.length - 1), menuIndex + 1),
        );
      if (key.return && settingEntries[menuIndex]) {
        const [name, value] = settingEntries[menuIndex];
        const info = SETTING_INFO[name];
        ask(
          `${info?.label ?? name} (${name})${info ? ` - ${info.hint}` : ""}`,
          async (inputValue) => {
            const parsed =
              typeof value === "number"
                ? Number(inputValue)
                : typeof value === "boolean"
                  ? inputValue === "true"
                  : inputValue || null;
            if (
              typeof value === "boolean" &&
              !["true", "false"].includes(inputValue)
            )
              throw new Error("Enter true or false.");
            if (typeof value === "number" && !Number.isFinite(parsed))
              throw new Error("Enter a number.");
            setSettings(
              await request<CruxConfig>("save-settings", {
                settings: { [name]: parsed },
              }),
            );
            setMessage(
              "Settings saved. Restart the daemon to apply engine and queue changes.",
            );
            setView("settings");
          },
          value === null ? "" : String(value),
        );
      }
      return;
    }
    if (view !== "main") return;
    if (key.upArrow) setSelected(Math.max(0, selectedIndex - 1));
    if (key.downArrow)
      setSelected(Math.min(filtered.length - 1, selectedIndex + 1));
    if (key.tab || key.rightArrow) {
      setFilter((filter + 1) % FILTERS.length);
      setSelected(0);
    }
    if (key.leftArrow) {
      setFilter((filter + FILTERS.length - 1) % FILTERS.length);
      setSelected(0);
    }
    if (key.return && current) setView("details");
    if (input === " " && current)
      run(async () => {
        await request(
          current.state === "active" || current.state === "queued"
            ? "pause"
            : "resume",
          { id: current.id },
        );
      });
    if (input.toLowerCase() === "a" && current) showActions(current);
    if (input.toLowerCase() === "n") startAdd();
    if (input.toLowerCase() === "m") startMultipartAdd();
    if (input.toLowerCase() === "s")
      run(async () => {
        setSettings(await request<CruxConfig>("settings"));
        setMenuIndex(0);
        setView("settings");
      });
    if (input === "?") {
      setMenuIndex(0);
      setView("help");
    }
    if (input.toLowerCase() === "d" && current) {
      setActions([
        {
          label:
            "Remove history only (keeps files; cancel active downloads first)",
          run: () => request("forget", { id: current.id, confirmed: true }),
        },
        {
          label: "Cancel download and keep partial files",
          run: () => request("cancel", { id: current.id }),
        },
        {
          label: "Cancel and delete tracked partial files",
          run: () =>
            request("delete-files", { id: current.id, confirmed: true }),
        },
        {
          label: "Delete downloaded files only (keep extracted files)",
          run: async () => {
            if (current.state !== "completed")
              throw new Error("Choose a completed download.");
            await request("delete-files", { id: current.id, confirmed: true });
            await request("forget", { id: current.id, confirmed: true });
          },
        },
      ]);
      setMenuIndex(0);
      setView("delete");
    }
  });

  return (
    <Box flexDirection="column" width={size.width}>
      <Box
        justifyContent="space-between"
        borderStyle="single"
        borderColor="cyan"
        paddingX={1}
      >
        <Text bold color="cyan">
          CRUX / DOWNLOADS
        </Text>
        <Text dimColor>{compact ? "" : "One terminal. Every transfer."}</Text>
      </Box>
      {view === "main" && (
        <>
          <Box flexWrap="wrap" gap={1}>
            {FILTERS.map((name, index) => (
              <Text
                key={name}
                bold={index === filter}
                inverse={index === filter}
              >{` ${name.toUpperCase()} ${name === "all" ? records.length : records.filter((record) => record.state === name).length} `}</Text>
            ))}
          </Box>
          <Box marginTop={1}>
            <Text dimColor>
              {compact
                ? "  NAME / PROGRESS / STATUS"
                : "  NAME                           PROGRESS               SPEED         STATUS"}
            </Text>
          </Box>
          <Box flexDirection="column" minHeight={visibleRows}>
            {!filtered.length && (
              <Text dimColor>
                No downloads in this view. Press N to add a link or M for
                multi-part.
              </Text>
            )}
            {filtered
              .slice(offset, offset + visibleRows)
              .map((record, index) => {
                const activeExtraction =
                  record.state === "removed"
                    ? undefined
                    : extractions.find((item) => item.id === record.id);
                const extracting = activeExtraction?.state === "running";
                const extractionFailed =
                  activeExtraction?.state === "failed";
                const extracted = activeExtraction?.state === "completed";
                const shownPercent = extracting
                  ? activeExtraction.percent
                  : percent(record);
                const rowColor = extracting
                  ? "yellow"
                  : extractionFailed
                    ? "red"
                    : extracted
                      ? "green"
                      : COLORS[record.state];
                const statusLabel = extracting
                  ? `EXTRACTING ${shownPercent}%`
                  : extractionFailed
                    ? "EXTRACT FAILED"
                    : extracted
                      ? "EXTRACTED"
                      : record.state.toUpperCase();
                return (
                  <Box key={record.id}>
                    <Text color="cyan">
                      {offset + index === selectedIndex ? "> " : "  "}
                    </Text>
                    <Box width={compact ? Math.max(8, size.width - 25) : 31}>
                      <Text
                        wrap="truncate-end"
                        bold={offset + index === selectedIndex}
                      >
                        {downloadName(record)}
                      </Text>
                    </Box>
                    {!compact && (
                      <Box width={24}>
                        <Text color={rowColor}>
                          {progressBar(shownPercent, 14)}{" "}
                          {String(shownPercent).padStart(3)}%
                        </Text>
                      </Box>
                    )}
                    {!compact && (
                      <Box width={14}>
                        <Text>{bytes(record.bytesPerSecond)}/s</Text>
                      </Box>
                    )}
                    <Text color={rowColor}>
                      {compact && !extracting ? `${percent(record)}% ` : ""}
                      {statusLabel}
                    </Text>
                  </Box>
                );
              })}
          </Box>
          <Box
            borderTop
            borderStyle="single"
            borderColor="gray"
            justifyContent="space-between"
          >
            <Text>
              {records.filter((record) => record.state === "active").length}{" "}
              active /{" "}
              {records.filter((record) => record.state === "queued").length}{" "}
              queued
            </Text>
            <Text color="cyan">
              {bytes(
                records.reduce((sum, record) => sum + record.bytesPerSecond, 0),
              )}
              /s
            </Text>
          </Box>
          <Text dimColor>
            Arrows Select / Tab Filter / Space Pause or Resume / Enter Details
          </Text>
          <Text dimColor>
            N New / M Multi-part / A Actions / D Delete / S Settings / ? Help /
            Q Quit
          </Text>
        </>
      )}
      {view === "details" && current && (
        <Box flexDirection="column" paddingX={1}>
          <Text bold wrap="truncate-end">
            {downloadName(current)}
          </Text>
          <Text color={COLORS[current.state]}>
            {current.state.toUpperCase()} {progressBar(percent(current))}{" "}
            {percent(current)}%
          </Text>
          {currentExtraction?.state === "running" && (
            <Text color="yellow" wrap="truncate-end">
              Extracting {progressBar(currentExtraction.percent)}{" "}
              {currentExtraction.percent}% {text(currentExtraction.archive)}
            </Text>
          )}
          {currentExtraction?.state === "completed" && (
            <Text color="green">
              Extracted {progressBar(currentExtraction.percent)}{" "}
              {currentExtraction.percent}%
            </Text>
          )}
          {currentExtraction?.state === "failed" && (
            <Text color="red" wrap="truncate-end">
              Extraction failed:{" "}
              {text(currentExtraction.error ?? "unknown error")}
            </Text>
          )}
          <Text>
            {bytes(current.completedBytes)} / {bytes(current.totalBytes)} /{" "}
            {bytes(current.bytesPerSecond)}/s / ETA {eta(current)}
          </Text>
          <Text wrap="truncate-end">Folder: {text(current.dir)}</Text>
          <Text wrap="truncate-end">Link: {text(current.target)}</Text>
          <Text>
            Connections: {current.connections} / Seeders: {current.seeders} /
            Priority: {current.priority}
          </Text>
          {current.error && (
            <Text color="red">Error: {text(current.error)}</Text>
          )}
          {current.files.slice(0, Math.max(1, size.height - 13)).map((file) => (
            <Text key={file.index} wrap="truncate-end">
              {file.selected ? "[x]" : "[ ]"} {file.index}. {text(file.path)} (
              {bytes(file.completedBytes)} / {bytes(file.totalBytes)})
            </Text>
          ))}
          {current.files.length > Math.max(1, size.height - 13) && (
            <Text dimColor>More files: crux details {current.id} --json</Text>
          )}
          <Text dimColor>Escape Back</Text>
        </Box>
      )}
      {(view === "actions" || view === "delete") && (
        <Box flexDirection="column" paddingX={1}>
          <Text bold>
            {view === "delete" ? "DELETE OPTIONS" : "DOWNLOAD ACTIONS"}
          </Text>
          {actions
            .slice(actionWindow.start, actionWindow.end)
            .map((action, offsetIndex) => {
              const index = actionWindow.start + offsetIndex;
              return (
                <Text key={action.label} inverse={index === menuIndex}>
                  {index === menuIndex ? "> " : "  "}
                  {action.label}
                </Text>
              );
            })}
          <Text dimColor>
            {actions.length > menuRows
              ? `${menuIndex + 1}/${actions.length} / `
              : ""}
            Arrows Scroll or Select / Enter Choose / Escape Back
          </Text>
        </Box>
      )}
      {view === "input" && prompt && (
        <Box flexDirection="column" paddingX={1}>
          <Text bold>{prompt.label}</Text>
          <Text wrap="truncate-start">&gt; {text(prompt.value)}_</Text>
          <Text dimColor>Enter Save / Escape Cancel</Text>
        </Box>
      )}
      {view === "archive" && (
        <Box flexDirection="column" paddingX={1}>
          <Text bold>ARCHIVE CONTENTS</Text>
          <Text dimColor wrap="truncate-end">
            File: {text(archiveFile)}
          </Text>
          {members
            .slice(archiveWindow.start, archiveWindow.end)
            .map((member, offsetIndex) => {
              const index = archiveWindow.start + offsetIndex;
              return (
                <Text key={member.path} wrap="truncate-end">
                  {index + 1}. {member.directory ? "[dir]" : bytes(member.size)}{" "}
                  {text(member.path)}
                </Text>
              );
            })}
          <Text dimColor>
            {members.length > archiveRows
              ? `${menuIndex + 1}/${members.length} / `
              : ""}
            Arrows Scroll / X Extract / Escape Back
          </Text>
        </Box>
      )}
      {view === "confirm" && (
        <Box flexDirection="column" paddingX={1}>
          <Text bold color="yellow">
            {confirmation?.label}?
          </Text>
          <Text>Y Confirm / N Cancel (default)</Text>
        </Box>
      )}
      {view === "settings" && (
        <Box flexDirection="column" paddingX={1}>
          <Text bold>SETTINGS</Text>
          {settingEntries
            .slice(settingWindow.start, settingWindow.end)
            .map(([name, value], offsetIndex) => {
              const index = settingWindow.start + offsetIndex;
              const info = SETTING_INFO[name];
              return (
                <Text
                  key={name}
                  inverse={index === menuIndex}
                  wrap="truncate-end"
                >
                  {index === menuIndex ? "> " : "  "}
                  {info?.label ?? name}:{" "}
                  {value === null ? "system default" : String(value)}
                </Text>
              );
            })}
          {settingEntries[menuIndex] && (
            <Text dimColor wrap="truncate-end">
              {SETTING_INFO[settingEntries[menuIndex][0]]?.hint ??
                `Setting key: ${settingEntries[menuIndex][0]}`}
            </Text>
          )}
          <Text dimColor>
            {settingEntries.length > menuRows - 1
              ? `${menuIndex + 1}/${settingEntries.length} / `
              : ""}
            Arrows Scroll or Select / Enter Edit / Escape Back
          </Text>
        </Box>
      )}
      {view === "help" && (
        <Box flexDirection="column" paddingX={1}>
          <Text bold>HELP</Text>
          {HELP_LINES.slice(helpWindow.start, helpWindow.end).map(
            (line, index) => (
              <Text key={line} wrap="wrap">
                {helpWindow.start + index + 1}. {line}
              </Text>
            ),
          )}
          <Text dimColor>
            {HELP_LINES.length > helpRows
              ? `${menuIndex + 1}/${HELP_LINES.length} / `
              : ""}
            Arrows Scroll / Escape Back
          </Text>
        </Box>
      )}
      {(busy || message) && (
        <Text color={message ? "yellow" : "cyan"} wrap="truncate-end">
          {text(message || "Working...")}
        </Text>
      )}
    </Box>
  );
}
