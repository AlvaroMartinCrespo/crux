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
/** Short filter labels keep every filter visible on narrow terminals. */
const FILTER_SHORT: Record<(typeof FILTERS)[number], string> = {
  all: "ALL",
  active: "ACT",
  queued: "QUE",
  paused: "PAU",
  completed: "DONE",
  failed: "FAIL",
};
/** Terminal colors reinforce text and symbols; they never carry meaning alone. */
const COLORS: Record<string, string> = {
  active: "cyan",
  completed: "green",
  failed: "red",
  paused: "yellow",
  queued: "white",
  removed: "gray",
};
/** Distinct glyphs keep states recognizable without relying on color. */
const STATE_GLYPHS: Record<string, string> = {
  active: "●",
  completed: "✓",
  failed: "✕",
  paused: "◐",
  queued: "○",
  removed: "×",
};
const ACCENT = "cyan";
const MUTED = "gray";
const WARNING = "yellow";
const DANGER = "red";
const SUCCESS = "green";
const MAIN_HINTS_1 =
  "↑↓ Select  Tab/←→ Filter  Enter Details  Space Pause/Resume  A Actions  D Delete";
const MAIN_HINTS_2 =
  "N New  M Multi-part  S Settings  W Delete all  ? Help  Q Quit";

/** One labeled text input operation. */
interface Prompt {
  /** Accessible field label. */
  label: string;
  /** Current field value. */
  value: string;
  /** Validates and applies submitted text. */
  submit: (value: string) => Promise<void>;
}
/** One scrollable line of help, either a section heading or an explanation. */
type HelpEntry = { heading: string } | { text: string };
/** Structured keyboard reference; readable with or without color. */
const HELP_ENTRIES: HelpEntry[] = [
  { heading: "ADDING DOWNLOADS" },
  {
    text: "N  Add a link, MEGA share, host page, video, magnet or .torrent.",
  },
  {
    text: "Paste space-separated links to group them as one download.",
  },
  {
    text: "M  Add a multi-part download: enter part count, then each link.",
  },
  {
    text: "Space  Pause or resume the selected transfer, including failures.",
  },
  {
    text: "Hosts: Gofile, 1fichier, MediaFire, Pixeldrain, SourceForge, MEGA.",
  },
  { text: "Also Dropbox file shares and public MEGA folders." },
  { heading: "EXTRACTION" },
  {
    text: "Archives extract when complete; split parts wait for their volumes.",
  },
  {
    text: "Auto-extract is on by default; errors never fail the download.",
  },
  {
    text: "Progress bars show extraction; Actions can extract them again.",
  },
  {
    text: "A  Actions: details, folder, Extract, archives and more.",
  },
  { heading: "NAVIGATION & SAFETY" },
  {
    text: "Arrows  Scroll lists and menus. Escape always returns to downloads.",
  },
  {
    text: "W  Delete everything: stop download, remove file from folder and list.",
  },
  {
    text: "D  Delete menu: delete everything or remove from list only.",
  },
  {
    text: "S  Edit settings; restart the daemon for engine or queue changes.",
  },
  {
    text: "Q  Close panel. Downloads continue unless onClose is stopDownloads.",
  },
  { heading: "ACCESSIBILITY & AUTOMATION" },
  {
    text: "Status uses text and symbols, never color alone. Focus uses >.",
  },
  {
    text: "Screen readers: INK_SCREEN_READER=true, crux --plain or list --json.",
  },
  { text: "Run crux doctor to check aria2, yt-dlp, FFmpeg and 7-Zip." },
];
/** Contextual action displayed as a selectable menu row. */
interface Action {
  /** Visible action name. */
  label: string;
  /** Optional detailed prompt shown in the confirmation dialog. */
  confirmText?: string;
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

/** Stop active work before removing or deleting a download entry. */
async function stopForRemoval(record: DownloadRecord): Promise<void> {
  if (["active", "queued", "paused"].includes(record.state))
    await request("cancel", { id: record.id });
}

/** Stop the download, delete its tracked files and remove it from the list. */
async function deleteEverything(record: DownloadRecord): Promise<void> {
  if (record.files.length)
    await request("delete-files", { id: record.id, confirmed: true });
  else await stopForRemoval(record);
  await request("forget", { id: record.id, confirmed: true });
}

/** Stop the download and remove only its entry, keeping files in the folder. */
async function removeFromListOnly(record: DownloadRecord): Promise<void> {
  await stopForRemoval(record);
  await request("forget", { id: record.id, confirmed: true });
}

/** Confirmation-backed action used by both W and the D delete menu. */
function deleteEverythingAction(record: DownloadRecord): Action {
  return {
    label: "Delete everything (file and list)",
    confirmText: `Delete "${downloadName(record)}" from folder and list`,
    run: () => deleteEverything(record),
  };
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
  const countState = (name: (typeof FILTERS)[number]): number =>
    name === "all"
      ? records.length
      : records.filter((record) => record.state === name).length;
  const activeCount = countState("active");
  const queuedCount = countState("queued");
  const completedCount = countState("completed");
  const failedCount = countState("failed");
  const totalSpeed = records.reduce(
    (sum, record) => sum + record.bytesPerSecond,
    0,
  );
  const compact = size.width < 76;
  const showMetrics = size.width >= 94;
  const hideId = size.width < 52;
  const tinyHeader = size.width < 68;
  const showTagline = size.width >= 104;
  const headerTitle = size.width < 52 ? "◆ CRUX" : "◆ CRUX / DOWNLOADS";
  const showFullFilters = size.width >= 68;
  const airyFilters = size.width >= 54;
  const filterPadding = size.width < 42 ? 0 : 1;
  const mainHintsLine1 =
    size.width >= 96
      ? MAIN_HINTS_1
      : size.width >= 76
        ? "↑↓ Select  Tab Filter  Enter Details  Space Pause  A Actions  D Delete"
        : size.width >= 60
          ? "↑↓ Select  Tab Filter  Enter Details  A Actions  D Delete"
          : size.width >= 40
            ? "↑↓ Move  Enter Open  A Actions  D Delete"
            : "↑↓ Move  Enter  A Actions  D Delete";
  const mainHintsLine2 =
    size.width >= 74
      ? MAIN_HINTS_2
      : size.width >= 56
        ? "N New  M Multi  S Set  W Del  ? Help  Q Quit"
        : size.width >= 44
          ? "N New  M Multi  W Del  ? Help  Q Quit"
          : "N New  W Del  ? Help  Q Quit";
  const footerSegments = [
    {
      key: "active",
      color: COLORS.active,
      label: `${STATE_GLYPHS.active} ${activeCount} active`,
    },
    {
      key: "queued",
      color: COLORS.queued,
      label: `${STATE_GLYPHS.queued} ${queuedCount} queued`,
    },
    {
      key: "completed",
      color: SUCCESS,
      label: `${STATE_GLYPHS.completed} ${completedCount} completed`,
    },
    {
      key: "failed",
      color: DANGER,
      label: `${STATE_GLYPHS.failed} ${failedCount} failed`,
    },
  ].filter((segment) =>
    size.width >= 64
      ? true
      : size.width >= 56
        ? segment.key !== "completed"
        : segment.key === "active" || segment.key === "queued",
  );
  const innerWidth = Math.max(24, size.width - 4);
  const progressWidth = compact ? 14 : 22;
  const statusWidth = compact ? 16 : 18;
  const fixedColumns = compact
    ? 2 + (hideId ? 0 : 4) + progressWidth + statusWidth
    : showMetrics
      ? 2 + 4 + progressWidth + 12 + 7 + statusWidth
      : 2 + 4 + progressWidth + statusWidth;
  const nameWidth = Math.max(1, innerWidth - fixedColumns);
  const visibleRows = Math.max(1, size.height - 11);
  const menuRows = Math.max(1, size.height - 8 - (message ? 1 : 0));
  const offset = Math.max(0, selectedIndex - visibleRows + 1);
  const settingEntries = Object.entries(settings ?? {});
  const actionWindow = menuWindow(menuIndex, actions.length, menuRows);
  const settingRows = Math.max(1, size.height - 8 - (message ? 1 : 0));
  const settingWindow = menuWindow(
    menuIndex,
    settingEntries.length,
    settingRows,
  );
  const archiveRows = Math.max(1, size.height - 8 - (message ? 1 : 0));
  const archiveWindow = menuWindow(menuIndex, members.length, archiveRows);
  const helpRows = Math.max(1, size.height - 8 - (message ? 1 : 0));
  const helpWindow = menuWindow(menuIndex, HELP_ENTRIES.length, helpRows);
  const detailExtra =
    (currentExtraction ? 1 : 0) + (current?.error ? 1 : 0) + (message ? 1 : 0);
  const detailFileRows = Math.max(1, size.height - 13 - detailExtra);
  const detailWindow = menuWindow(
    menuIndex,
    current?.files.length ?? 0,
    detailFileRows,
  );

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
      {
        label: "View details",
        run: async () => {
          setMenuIndex(0);
          setView("details");
        },
      },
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
    if (view === "details" && current) {
      if (key.upArrow) setMenuIndex(Math.max(0, menuIndex - 1));
      if (key.downArrow)
        setMenuIndex(
          Math.min(Math.max(0, current.files.length - 1), menuIndex + 1),
        );
      return;
    }
    if (view === "help") {
      if (key.upArrow) setMenuIndex(Math.max(0, menuIndex - 1));
      if (key.downArrow)
        setMenuIndex(
          Math.min(Math.max(0, HELP_ENTRIES.length - 1), menuIndex + 1),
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
    if (key.return && current) {
      setMenuIndex(0);
      setView("details");
    }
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
    if (input.toLowerCase() === "w" && current)
      confirm(deleteEverythingAction(current));
    if (input.toLowerCase() === "d" && current) {
      setActions([
        deleteEverythingAction(current),
        {
          label: "Remove from list only (keep file)",
          confirmText: `Remove "${downloadName(current)}" from the list and keep its files`,
          run: () => removeFromListOnly(current),
        },
      ]);
      setMenuIndex(0);
      setView("delete");
    }
  });

  return (
    <Box flexDirection="column" width={size.width}>
      <Box
        borderStyle="round"
        borderColor={ACCENT}
        paddingX={1}
        justifyContent="space-between"
        aria-label={`CRUX downloads. ${activeCount} active, ${queuedCount} queued, ${completedCount} completed, ${failedCount} failed. Total speed ${bytes(totalSpeed)} per second.`}
      >
        <Text bold color={ACCENT}>
          {headerTitle}
        </Text>
        {showTagline && (
          <Text color={MUTED}>One terminal. Every transfer.</Text>
        )}
        <Text>
          <Text bold color={COLORS.active}>
            {`${STATE_GLYPHS.active} ${activeCount} active`}
          </Text>
          {!tinyHeader && (
            <>
              <Text color={MUTED}>{"  "}</Text>
              <Text bold color={COLORS.queued}>
                {`${STATE_GLYPHS.queued} ${queuedCount} queued`}
              </Text>
            </>
          )}
          <Text color={MUTED}>{"  "}</Text>
          <Text bold color={ACCENT}>
            {`${bytes(totalSpeed)}/s`}
          </Text>
        </Text>
      </Box>
      {view === "main" && (
        <>
          <Box paddingX={filterPadding} gap={1} aria-role="tablist">
            {FILTERS.map((name, index) => {
              const selectedFilter = index === filter;
              const label = showFullFilters
                ? name.toUpperCase()
                : FILTER_SHORT[name];
              const base = airyFilters
                ? ` ${label} ${countState(name)} `
                : `${label} ${countState(name)}`;
              return (
                <Box
                  key={name}
                  aria-role="tab"
                  aria-state={{ selected: selectedFilter }}
                  aria-label={`${name} filter, ${countState(name)} downloads${selectedFilter ? ", selected" : ""}`}
                >
                  <Text
                    bold={selectedFilter}
                    inverse={selectedFilter}
                    color={
                      selectedFilter ? undefined : (COLORS[name] ?? undefined)
                    }
                  >
                    {selectedFilter ? `▸${base}` : base}
                  </Text>
                </Box>
              );
            })}
          </Box>
          <Box
            flexDirection="column"
            borderStyle="round"
            borderColor={MUTED}
            paddingX={1}
            aria-role="list"
          >
            <Box aria-hidden>
              <Box width={2}>
                <Text color={MUTED}> </Text>
              </Box>
              {!hideId && (
                <Box width={4}>
                  <Text color={MUTED}> # </Text>
                </Box>
              )}
              <Box width={nameWidth} paddingRight={1}>
                <Text color={MUTED}>NAME</Text>
              </Box>
              <Box width={progressWidth}>
                <Text color={MUTED}>PROGRESS</Text>
              </Box>
              {showMetrics && (
                <>
                  <Box width={12}>
                    <Text color={MUTED}>SPEED</Text>
                  </Box>
                  <Box width={7}>
                    <Text color={MUTED}>ETA</Text>
                  </Box>
                </>
              )}
              <Box width={statusWidth}>
                <Text color={MUTED}>STATUS</Text>
              </Box>
            </Box>
            <Box flexDirection="column" minHeight={visibleRows}>
              {!filtered.length && (
                <Box
                  flexDirection="column"
                  minHeight={visibleRows}
                  justifyContent="center"
                  alignItems="center"
                  aria-label="No downloads in this view. Press N to add a link or M to start a multi-part download."
                >
                  <Text bold color={ACCENT}>
                    No downloads in this view.
                  </Text>
                  <Text color={MUTED}>
                    Press N to add a link or M to start a multi-part download.
                  </Text>
                </Box>
              )}
              {filtered
                .slice(offset, offset + visibleRows)
                .map((record, index) => {
                  const activeExtraction =
                    record.state === "removed"
                      ? undefined
                      : extractions.find((item) => item.id === record.id);
                  const extracting = activeExtraction?.state === "running";
                  const extractionFailed = activeExtraction?.state === "failed";
                  const extracted = activeExtraction?.state === "completed";
                  const shownPercent = extracting
                    ? activeExtraction.percent
                    : percent(record);
                  const rowColor = extracting
                    ? WARNING
                    : extractionFailed
                      ? DANGER
                      : extracted
                        ? SUCCESS
                        : COLORS[record.state];
                  const statusLabel = extracting
                    ? `EXTRACTING ${shownPercent}%`
                    : extractionFailed
                      ? "EXTRACT FAILED"
                      : extracted
                        ? "EXTRACTED"
                        : record.state.toUpperCase();
                  const statusGlyph = extracting
                    ? STATE_GLYPHS.paused
                    : extractionFailed
                      ? STATE_GLYPHS.failed
                      : extracted
                        ? STATE_GLYPHS.completed
                        : (STATE_GLYPHS[record.state] ?? "·");
                  const rowSelected = offset + index === selectedIndex;
                  const statusAria = extracting
                    ? `Extracting, ${shownPercent} percent complete`
                    : extractionFailed
                      ? `Extraction failed${activeExtraction?.error ? `: ${text(activeExtraction.error)}` : ""}`
                      : extracted
                        ? "Extracted"
                        : `Status ${record.state}`;
                  return (
                    <Box
                      key={record.id}
                      aria-role="listitem"
                      aria-label={`Download ${record.id}: ${downloadName(record)}. ${statusAria}. ${percent(record)} percent downloaded. Speed ${bytes(record.bytesPerSecond)} per second. ETA ${eta(record)}.`}
                    >
                      <Box width={2}>
                        <Text
                          color={rowSelected ? ACCENT : MUTED}
                          bold={rowSelected}
                        >
                          {rowSelected ? "> " : "  "}
                        </Text>
                      </Box>
                      {!hideId && (
                        <Box width={4}>
                          <Text color={MUTED} wrap="truncate-end">
                            {`#${record.id}`}
                          </Text>
                        </Box>
                      )}
                      <Box width={nameWidth} paddingRight={1}>
                        <Text
                          wrap="truncate-end"
                          bold={rowSelected}
                          color={rowSelected ? ACCENT : undefined}
                        >
                          {downloadName(record)}
                        </Text>
                      </Box>
                      <Box width={progressWidth}>
                        <Text color={rowColor} wrap="truncate-end">
                          {compact
                            ? `${progressBar(shownPercent, 6)} ${String(shownPercent).padStart(3)}%`
                            : `${progressBar(shownPercent, 14)} ${String(shownPercent).padStart(3)}%`}
                        </Text>
                      </Box>
                      {showMetrics && (
                        <>
                          <Box width={12}>
                            <Text
                              color={record.state === "active" ? ACCENT : MUTED}
                              wrap="truncate-end"
                            >
                              {bytes(record.bytesPerSecond)}/s
                            </Text>
                          </Box>
                          <Box width={7}>
                            <Text color={MUTED} wrap="truncate-end">
                              {eta(record)}
                            </Text>
                          </Box>
                        </>
                      )}
                      <Box width={statusWidth}>
                        <Text
                          color={rowColor}
                          bold={extracting || extractionFailed}
                          wrap="truncate-end"
                        >
                          {`${statusGlyph} ${statusLabel}`}
                        </Text>
                      </Box>
                    </Box>
                  );
                })}
            </Box>
          </Box>
          <Box
            borderTop
            borderBottom={false}
            borderLeft={false}
            borderRight={false}
            borderStyle="single"
            borderColor={MUTED}
            flexDirection="column"
            paddingX={1}
          >
            {message ? (
              size.width >= 64 ? (
                <Box justifyContent="space-between">
                  <Text color={WARNING} wrap="truncate-end">
                    {`! ${text(message)}`}
                  </Text>
                  <Text bold color={ACCENT}>
                    {busy ? "Working..." : `${records.length} total`}
                  </Text>
                </Box>
              ) : (
                <Text color={WARNING} wrap="truncate-end">
                  {`! ${text(message)}`}
                </Text>
              )
            ) : (
              <Box justifyContent="space-between">
                <Text wrap="truncate-end">
                  {footerSegments.map((segment, index) => (
                    <Text key={segment.key} bold color={segment.color}>
                      {index > 0 ? "  " : ""}
                      {segment.label}
                    </Text>
                  ))}
                </Text>
                <Text bold color={ACCENT}>
                  {busy ? "Working..." : `${bytes(totalSpeed)}/s`}
                </Text>
              </Box>
            )}
            <Text color={MUTED} wrap="truncate-end">
              {mainHintsLine1}
            </Text>
            <Text color={MUTED} wrap="truncate-end">
              {mainHintsLine2}
            </Text>
          </Box>
        </>
      )}
      {view === "details" && current && (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor={ACCENT}
          paddingX={1}
        >
          <Text bold color={ACCENT} wrap="truncate-end">
            {`#${current.id}  ${downloadName(current)}`}
          </Text>
          <Box
            aria-label={`Status ${current.state}, ${percent(current)} percent complete`}
          >
            <Text bold color={COLORS[current.state]}>
              {`${STATE_GLYPHS[current.state] ?? "·"} ${current.state.toUpperCase()}`}
            </Text>
            <Text>{"  "}</Text>
            <Text aria-hidden color={COLORS[current.state]}>
              {progressBar(percent(current))}
            </Text>
            <Text> </Text>
            <Text bold color={COLORS[current.state]}>
              {`${percent(current)}%`}
            </Text>
          </Box>
          {currentExtraction?.state === "running" && (
            <Box
              aria-label={`Extracting ${currentExtraction.percent} percent. ${text(currentExtraction.archive)}`}
            >
              <Text color={WARNING} wrap="truncate-end">
                {`◐ Extracting ${progressBar(currentExtraction.percent)} ${currentExtraction.percent}%  ${text(currentExtraction.archive)}`}
              </Text>
            </Box>
          )}
          {currentExtraction?.state === "completed" && (
            <Box aria-label={`Extracted ${currentExtraction.percent} percent`}>
              <Text color={SUCCESS}>
                {`✓ Extracted ${progressBar(currentExtraction.percent)} ${currentExtraction.percent}%`}
              </Text>
            </Box>
          )}
          {currentExtraction?.state === "failed" && (
            <Text color={DANGER} wrap="truncate-end">
              {`✕ Extraction failed: ${text(currentExtraction.error ?? "unknown error")}`}
            </Text>
          )}
          <Text wrap="truncate-end">
            <Text
              color={MUTED}
            >{`Size ${bytes(current.totalBytes)}  ·  Done ${bytes(current.completedBytes)}  ·  Speed ${bytes(current.bytesPerSecond)}/s  ·  ETA ${eta(current)}`}</Text>
          </Text>
          <Text wrap="truncate-end">
            <Text color={MUTED}>Folder </Text>
            {text(current.dir)}
          </Text>
          <Text wrap="truncate-end">
            <Text color={MUTED}>Source </Text>
            {text(current.target)}
          </Text>
          <Text wrap="truncate-end">
            <Text color={MUTED}>
              {`Peers   ${current.connections} connections  ·  ${current.seeders} seeders  ·  priority ${current.priority}`}
            </Text>
          </Text>
          {current.error && (
            <Text color={DANGER} wrap="truncate-end">
              {`Error  ${text(current.error)}`}
            </Text>
          )}
          <Text bold color={ACCENT}>
            {`Files (${current.files.length})`}
          </Text>
          {!current.files.length && (
            <Text color={MUTED}>No file details reported yet.</Text>
          )}
          {current.files
            .slice(detailWindow.start, detailWindow.end)
            .map((file) => (
              <Text
                key={file.index}
                wrap="truncate-end"
                color={file.selected ? undefined : MUTED}
              >
                {`${file.selected ? "[x]" : "[ ]"} ${file.index}.  (${bytes(file.completedBytes)} / ${bytes(file.totalBytes)})  ${text(file.path)}`}
              </Text>
            ))}
          {message && (
            <Text color={WARNING} wrap="truncate-end">
              {`! ${text(message)}`}
            </Text>
          )}
          <Text color={MUTED} wrap="truncate-end">
            {`${
              current.files.length > detailFileRows
                ? `Files ${detailWindow.start + 1}-${detailWindow.end} of ${current.files.length}  ·  `
                : ""
            }↑↓ Scroll files   Escape Back`}
          </Text>
        </Box>
      )}
      {(view === "actions" || view === "delete") && (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor={view === "delete" ? DANGER : ACCENT}
          paddingX={1}
        >
          <Text bold color={view === "delete" ? DANGER : ACCENT}>
            {view === "delete" ? "DELETE OPTIONS" : "DOWNLOAD ACTIONS"}
          </Text>
          {current && (
            <Text color={MUTED} wrap="truncate-end">
              {`#${current.id}  ${downloadName(current)}`}
            </Text>
          )}
          {message && (
            <Text color={WARNING} wrap="truncate-end">
              {`! ${text(message)}`}
            </Text>
          )}
          <Box flexDirection="column" minHeight={menuRows} aria-role="menu">
            {actions
              .slice(actionWindow.start, actionWindow.end)
              .map((action, offsetIndex) => {
                const index = actionWindow.start + offsetIndex;
                const selectedAction = index === menuIndex;
                return (
                  <Box
                    key={action.label}
                    aria-role="menuitem"
                    aria-state={{ selected: selectedAction }}
                    aria-label={action.label}
                  >
                    <Text
                      color={selectedAction ? ACCENT : MUTED}
                      bold={selectedAction}
                    >
                      {selectedAction ? "> " : "  "}
                    </Text>
                    <Text
                      bold={selectedAction}
                      color={selectedAction ? ACCENT : undefined}
                      wrap="truncate-end"
                    >
                      {action.label}
                    </Text>
                  </Box>
                );
              })}
          </Box>
          <Text color={MUTED} wrap="truncate-end">
            {`${
              actions.length > menuRows
                ? `${menuIndex + 1}/${actions.length}  ·  `
                : ""
            }Arrows Scroll or Select   Enter Choose   Escape Back`}
          </Text>
        </Box>
      )}
      {view === "input" && prompt && (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor={ACCENT}
          paddingX={1}
        >
          <Text bold color={ACCENT} wrap="wrap">
            {prompt.label}
          </Text>
          <Box
            borderStyle="single"
            borderColor={MUTED}
            paddingX={1}
            aria-role="textbox"
            aria-label={`${prompt.label}. ${prompt.value ? `Current value: ${prompt.value}` : "Empty"}`}
          >
            <Text wrap="truncate-start">{`> ${text(prompt.value)}_`}</Text>
          </Box>
          <Text color={MUTED}>Enter Save Escape Cancel</Text>
        </Box>
      )}
      {view === "archive" && (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor={ACCENT}
          paddingX={1}
        >
          <Text bold color={ACCENT}>
            ARCHIVE CONTENTS
          </Text>
          <Text color={MUTED} wrap="truncate-end">
            {`File: ${text(archiveFile)}`}
          </Text>
          {message && (
            <Text color={WARNING} wrap="truncate-end">
              {`! ${text(message)}`}
            </Text>
          )}
          <Box flexDirection="column" minHeight={archiveRows} aria-role="list">
            {members
              .slice(archiveWindow.start, archiveWindow.end)
              .map((member, offsetIndex) => {
                const index = archiveWindow.start + offsetIndex;
                const selectedMember = index === menuIndex;
                return (
                  <Box
                    key={member.path}
                    aria-role="listitem"
                    aria-label={`${selectedMember ? "Selected, " : ""}${index + 1}. ${member.directory ? "folder" : `${bytes(member.size)}`} ${text(member.path)}`}
                  >
                    <Text
                      bold={selectedMember}
                      color={selectedMember ? ACCENT : undefined}
                      wrap="truncate-end"
                    >
                      {`${selectedMember ? "> " : "  "}${index + 1}. ${member.directory ? "[dir]" : bytes(member.size)} ${text(member.path)}`}
                    </Text>
                  </Box>
                );
              })}
          </Box>
          <Text color={MUTED} wrap="truncate-end">
            {`${
              members.length > archiveRows
                ? `${menuIndex + 1}/${members.length}  ·  `
                : ""
            }Arrows Scroll   X Extract   Escape Back`}
          </Text>
        </Box>
      )}
      {view === "confirm" && (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor={WARNING}
          paddingX={1}
        >
          <Text bold color={WARNING}>
            CONFIRM ACTION
          </Text>
          <Text bold color={WARNING} wrap="wrap">
            {`${confirmation?.confirmText ?? confirmation?.label}?`}
          </Text>
          <Text color={MUTED} wrap="wrap">
            This operation can remove files or history. Review the option above
            before confirming.
          </Text>
          <Text>Y Confirm / N Cancel (default)</Text>
        </Box>
      )}
      {view === "settings" && (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor={ACCENT}
          paddingX={1}
        >
          <Text bold color={ACCENT}>
            SETTINGS
          </Text>
          <Box
            flexDirection="column"
            minHeight={settingRows}
            aria-role="listbox"
          >
            {settingEntries
              .slice(settingWindow.start, settingWindow.end)
              .map(([name, value], offsetIndex) => {
                const index = settingWindow.start + offsetIndex;
                const info = SETTING_INFO[name];
                const selectedSetting = index === menuIndex;
                const valueText =
                  value === null ? "system default" : String(value);
                return (
                  <Box
                    key={name}
                    aria-role="option"
                    aria-state={{ selected: selectedSetting }}
                    aria-label={`${info?.label ?? name}: ${valueText}`}
                  >
                    <Text
                      color={selectedSetting ? ACCENT : MUTED}
                      bold={selectedSetting}
                    >
                      {selectedSetting ? "> " : "  "}
                    </Text>
                    <Text
                      bold={selectedSetting}
                      color={selectedSetting ? ACCENT : undefined}
                      wrap="truncate-end"
                    >
                      {`${info?.label ?? name}: ${valueText}`}
                    </Text>
                  </Box>
                );
              })}
          </Box>
          {settingEntries[menuIndex] && (
            <Text color={MUTED} wrap="truncate-end">
              {SETTING_INFO[settingEntries[menuIndex][0]]?.hint ??
                `Setting key: ${settingEntries[menuIndex][0]}`}
            </Text>
          )}
          {message && (
            <Text color={WARNING} wrap="truncate-end">
              {`! ${text(message)}`}
            </Text>
          )}
          <Text color={MUTED} wrap="truncate-end">
            {`${
              settingEntries.length > settingRows
                ? `${menuIndex + 1}/${settingEntries.length}  ·  `
                : ""
            }Arrows Scroll or Select   Enter Edit   Escape Back`}
          </Text>
        </Box>
      )}
      {view === "help" && (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor={ACCENT}
          paddingX={1}
        >
          <Text bold color={ACCENT}>
            HELP
          </Text>
          <Text color={MUTED}>Keyboard reference and accessibility</Text>
          <Box flexDirection="column" minHeight={helpRows}>
            {HELP_ENTRIES.slice(helpWindow.start, helpWindow.end).map(
              (entry, index) =>
                "heading" in entry ? (
                  <Text key={`heading-${entry.heading}`} bold color={ACCENT}>
                    {entry.heading}
                  </Text>
                ) : (
                  <Text key={`line-${helpWindow.start + index}`} wrap="wrap">
                    {`  ${entry.text}`}
                  </Text>
                ),
            )}
          </Box>
          {message && (
            <Text color={WARNING} wrap="truncate-end">
              {`! ${text(message)}`}
            </Text>
          )}
          <Text color={MUTED} wrap="truncate-end">
            {`${
              HELP_ENTRIES.length > helpRows
                ? `${menuIndex + 1}/${HELP_ENTRIES.length}  ·  `
                : ""
            }Arrows Scroll   Escape Back`}
          </Text>
        </Box>
      )}
      {view !== "main" && busy && (
        <Text color={ACCENT} wrap="truncate-end">
          Working...
        </Text>
      )}
    </Box>
  );
}
