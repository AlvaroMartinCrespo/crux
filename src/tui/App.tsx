import { useEffect, useRef, useState } from "react";
import { dirname } from "node:path";
import { Box, Text, useApp, useInput } from "ink";
import open from "open";
import clipboard from "clipboardy";
import {
  extractArchive,
  listArchive,
  mountIso,
  type ArchiveEntry,
} from "../archive/index.js";
import type { CruxConfig } from "../config/schema.js";
import { request, stopDaemon } from "../daemon/client.js";
import type { DownloadRecord } from "../storage/repositories/downloads.js";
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
/** Contextual action displayed as a selectable menu row. */
interface Action {
  /** Visible action name. */
  label: string;
  /** Operation to run when selected. */
  run: () => Promise<unknown>;
}

/** Accessible keyboard-driven terminal dashboard shared by all download engines. */
export function App() {
  const { exit } = useApp();
  const [records, setRecords] = useState<DownloadRecord[]>([]);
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
  const filtered = records.filter(
    (record) => FILTERS[filter] === "all" || record.state === FILTERS[filter],
  );
  const selectedIndex = Math.min(selected, Math.max(0, filtered.length - 1));
  const current = filtered[selectedIndex];
  const visibleRows = Math.max(1, size.height - 13);
  const offset = Math.max(0, selectedIndex - visibleRows + 1);
  const compact = size.width < 76;
  const settingEntries = Object.entries(settings ?? {});

  useEffect(() => {
    let active = true;
    let polling = false;
    const refresh = async (): Promise<void> => {
      if (polling) return;
      polling = true;
      try {
        const result = await request<DownloadRecord[]>("list");
        if (active) setRecords(result);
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
          setMessage(`Extracting ${value}% / Escape Cancel`),
      });
      setMessage(`Extracted ${result.length} files to ${output}`);
    } finally {
      extraction.current = null;
    }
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
          if (record.state !== "completed" || !record.files[0])
            throw new Error("Choose a completed archive.");
          const file = record.files[0].path;
          setMembers(await listArchive(file));
          setArchiveFile(file);
          setMenuIndex(0);
          setView("archive");
        },
      },
      {
        label: "Extract archive to a new folder",
        run: async () => {
          if (record.state !== "completed" || !record.files[0])
            throw new Error("Choose a completed archive.");
          await extract(
            record.files[0].path,
            `${record.files[0].path}.extracted`,
          );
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
      if (key.return) {
        const field = prompt;
        setView("main");
        run(() => field.submit(field.value.trim()));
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
    if (view === "archive") {
      if (key.upArrow) setMenuIndex(Math.max(0, menuIndex - 1));
      if (key.downArrow)
        setMenuIndex(Math.min(members.length - 1, menuIndex + 1));
      if (input.toLowerCase() === "x")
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
        setMenuIndex(Math.min(actions.length - 1, menuIndex + 1));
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
        setMenuIndex(Math.min(settingEntries.length - 1, menuIndex + 1));
      if (key.return && settingEntries[menuIndex]) {
        const [name, value] = settingEntries[menuIndex];
        ask(
          name,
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
    if (input.toLowerCase() === "n")
      ask(
        "Download URL, video page, magnet or .torrent path",
        async (target) => {
          ask(
            "Destination folder (leave empty for default)",
            async (output) => {
              await request("add", { target, ...(output ? { output } : {}) });
            },
          );
        },
      );
    if (input.toLowerCase() === "s")
      run(async () => {
        setSettings(await request<CruxConfig>("settings"));
        setMenuIndex(0);
        setView("settings");
      });
    if (input === "?") setView("help");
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
          label: "Delete completed files",
          run: async () => {
            if (current.state !== "completed")
              throw new Error("Choose a completed download.");
            await request("delete-files", { id: current.id, confirmed: true });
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
                No downloads in this view. Press N to add a link.
              </Text>
            )}
            {filtered
              .slice(offset, offset + visibleRows)
              .map((record, index) => (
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
                      <Text color={COLORS[record.state]}>
                        {progressBar(percent(record), 14)}{" "}
                        {String(percent(record)).padStart(3)}%
                      </Text>
                    </Box>
                  )}
                  {!compact && (
                    <Box width={14}>
                      <Text>{bytes(record.bytesPerSecond)}/s</Text>
                    </Box>
                  )}
                  <Text color={COLORS[record.state]}>
                    {compact ? `${percent(record)}% ` : ""}
                    {record.state.toUpperCase()}
                  </Text>
                </Box>
              ))}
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
            N New / A Actions / D Delete / S Settings / ? Help / Q Quit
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
          {actions.map((action, index) => (
            <Text key={action.label} inverse={index === menuIndex}>
              {index === menuIndex ? "> " : "  "}
              {action.label}
            </Text>
          ))}
          <Text dimColor>Arrows Select / Enter Choose / Escape Back</Text>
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
          {members
            .slice(
              Math.max(0, menuIndex - visibleRows + 1),
              Math.max(0, menuIndex - visibleRows + 1) + visibleRows,
            )
            .map((member, index) => (
              <Text key={member.path} wrap="truncate-end">
                {Math.max(0, menuIndex - visibleRows + 1) + index + 1}.{" "}
                {member.directory ? "[dir]" : bytes(member.size)}{" "}
                {text(member.path)}
              </Text>
            ))}
          <Text dimColor>Arrows Scroll / X Extract / Escape Back</Text>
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
          {settingEntries.map(([name, value], index) => (
            <Text key={name} inverse={index === menuIndex} wrap="truncate-end">
              {index === menuIndex ? "> " : "  "}
              {name}: {value === null ? "system default" : String(value)}
            </Text>
          ))}
          <Text dimColor>Enter Edit / Escape Back</Text>
        </Box>
      )}
      {view === "help" && (
        <Box flexDirection="column" paddingX={1}>
          <Text bold>HELP</Text>
          <Text>
            N adds a direct link, MEGA share, video URL, magnet or torrent.
          </Text>
          <Text>
            Space pauses or resumes the selected download, including failed
            transfers.
          </Text>
          <Text>
            Q closes this panel. Downloads continue unless onClose is
            stopDownloads.
          </Text>
          <Text>
            D offers separate history, cancellation and file deletion actions.
          </Text>
          <Text>For screen readers, use crux --plain or crux list --json.</Text>
          <Text>Missing download tools? Run crux doctor.</Text>
          <Text dimColor>Escape Back</Text>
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
