#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { Command } from "commander";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { basename, dirname, join } from "node:path";
import {
  extractArchive,
  listArchive,
  mountIso,
  primaryArchive,
} from "../archive/index.js";
import { loadConfig, updateConfig } from "../config/index.js";
import {
  daemonStatus,
  ensureDaemon,
  request,
  stopDaemon,
} from "../daemon/client.js";
import type { DaemonMethod, DaemonParams } from "../daemon/protocol.js";
import type { DownloadRecord } from "../interfaces.js";
import { plainList, text } from "../tui/format.js";
import { normalizeTargetInput } from "../utils/link-parser.js";
import { doctor } from "./doctor.js";
import { download } from "./download.js";

/** Run a command with consistent diagnostics and a failing exit code. */
function safe<Args extends unknown[]>(
  action: (...args: Args) => Promise<void>,
) {
  return async (...args: Args): Promise<void> => {
    try {
      await action(...args);
    } catch (error) {
      console.error(
        `CRUX: ${text(error instanceof Error ? error.message : String(error))}`,
      );
      process.exitCode = 1;
    }
  };
}

/** Strictly parse download IDs and numeric command options. */
function integer(value: string): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new Error("Expected a nonnegative integer.");
  return Number(value);
}

/** Require explicit confirmation for file and history removal, including in scripts. */
async function confirmed(yes: boolean, label: string): Promise<boolean> {
  if (yes) return true;
  if (!process.stdin.isTTY)
    throw new Error(
      "Destructive commands require --yes in non-interactive mode.",
    );
  const input = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    return (
      (await input.question(`${label}? [y/N] `)).trim().toLowerCase() === "y"
    );
  } finally {
    input.close();
  }
}

/** Send a mutation after ensuring the daemon is running. */
async function mutate(
  method: DaemonMethod,
  params: DaemonParams,
): Promise<void> {
  await ensureDaemon();
  await request(method, params);
  console.log("Done.");
}

const program = new Command();
program
  .name("crux")
  .description(
    "One terminal for files, torrents, public file hosts, MEGA and video downloads.",
  )
  .version("0.0.1", "-v, --version")
  .argument(
    "[targets...]",
    "one or more URLs, video pages, public MEGA shares, magnets or .torrent files; multiple targets become one multi-part download",
  )
  .option("-o, --output <dir>", "destination folder")
  .option(
    "--plain",
    "readable text output without animation or raw keyboard input",
  )
  .option("--json", "print one JSON snapshot, without opening the dashboard")
  .option("-b, --background", "add the download and return immediately")
  .option("--video", "use yt-dlp for any supported video or cloud site")
  .addHelpText(
    "after",
    [
      "",
      "Examples:",
      '  crux "https://example.com/file.zip"',
      '  crux "https://host/a.part1.rar" "https://host/a.part2.rar" "https://host/a.part3.rar"',
      '  crux "magnet:?xt=urn:btih:..." -o ./downloads --plain',
      '  crux "https://gofile.io/d/CONTENT_ID"',
      '  crux "https://1fichier.com/?FILE_ID"',
      '  crux "https://www.mediafire.com/file/.../file.zip/file"',
      '  crux "https://pixeldrain.com/u/FILE_ID"',
      "  crux doctor",
      "",
      "Multiple links are saved as one download entry and auto-extracted together when possible.",
      "Use --plain or --json for screen readers and scripts.",
    ].join("\n"),
  )
  .action(
    safe(
      async (
        targetArgs: string[] | undefined,
        options: {
          output?: string;
          plain?: boolean;
          json?: boolean;
          background?: boolean;
          video?: boolean;
        },
      ) => {
        const targets = (targetArgs ?? []).filter((item) => item.trim() !== "");
        const target = !targets.length
          ? undefined
          : targets.length === 1
            ? normalizeTargetInput(targets[0]!)
            : targets.map((item) => item.trim()).join("\n");
        await download(
          target,
          options.output ? resolve(options.output) : undefined,
          options,
        );
      },
    ),
  );

program
  .command("doctor")
  .description("check download tools and show installation instructions")
  .option("--json", "machine-readable report")
  .action(
    safe(async (options: { json?: boolean }) => {
      await doctor(Boolean(options.json || program.opts().json));
    }),
  );

program
  .command("list")
  .description("show downloads without opening the dashboard")
  .option("--json", "machine-readable output")
  .action(
    safe(async (options: { json?: boolean }) => {
      await ensureDaemon();
      const records = await request<DownloadRecord[]>("list");
      console.log(
        options.json || program.opts().json
          ? JSON.stringify(records, null, 2)
          : plainList(records),
      );
    }),
  );

program
  .command("details <id>")
  .description("show download details and torrent file indices")
  .option("--json", "machine-readable output")
  .action(
    safe(async (id: string, _options: { json?: boolean }) => {
      await ensureDaemon();
      const record = (await request<DownloadRecord[]>("list")).find(
        (item) => item.id === integer(id),
      );
      if (!record) throw new Error("Download does not exist.");
      console.log(JSON.stringify(record, null, 2));
    }),
  );

for (const method of ["pause", "resume", "cancel"] as const) {
  program
    .command(`${method} <id>`)
    .description(`${method} a download (cancel keeps partial files)`)
    .action(safe(async (id: string) => mutate(method, { id: integer(id) })));
}
for (const method of ["forget", "delete-files"] as const) {
  program
    .command(`${method} <id>`)
    .description(
      method === "forget"
        ? "remove inactive history without deleting files"
        : "cancel and delete only tracked download files",
    )
    .option("-y, --yes", "confirm deletion explicitly")
    .action(
      safe(async (id: string, options: { yes?: boolean }) => {
        if (
          await confirmed(
            Boolean(options.yes),
            `${method} for download ${integer(id)}`,
          )
        )
          await mutate(method, { id: integer(id), confirmed: true });
      }),
    );
}
program
  .command("priority <id> <value>")
  .description("set queue priority from 0 to 100 (higher runs first)")
  .action(
    safe(async (id: string, value: string) =>
      mutate("priority", { id: integer(id), priority: integer(value) }),
    ),
  );
program
  .command("limit <id> <bytes>")
  .description("set aria2 download speed in bytes/s; 0 means unlimited")
  .action(
    safe(async (id: string, value: string) =>
      mutate("configure", { id: integer(id), speedLimit: integer(value) }),
    ),
  );
program
  .command("select <id> <indices>")
  .description("select aria2 torrent files by comma-separated indices")
  .action(
    safe(async (id: string, indices: string) =>
      mutate("configure", {
        id: integer(id),
        files: indices.split(",").map(integer),
      }),
    ),
  );
program
  .command("move <id> <dir>")
  .description("change the destination before any bytes have downloaded")
  .action(
    safe(async (id: string, dir: string) =>
      mutate("move", { id: integer(id), output: resolve(dir) }),
    ),
  );

const config = program
  .command("config")
  .description("view or update saved settings");
config.command("show").action(
  safe(async () => {
    console.log(JSON.stringify(await loadConfig(), null, 2));
  }),
);
config
  .command("set <key> <value>")
  .description(
    "save a JSON value, or a plain string; restart daemon for engine changes",
  )
  .action(
    safe(async (key: string, value: string) => {
      const current = await loadConfig();
      if (!(key in current)) throw new Error(`Unknown setting: ${key}`);
      let parsed: unknown = value;
      try {
        parsed = JSON.parse(value);
      } catch {
        /* Folder paths and enum values are plain strings. */
      }
      console.log(
        JSON.stringify(await updateConfig({ [key]: parsed }), null, 2),
      );
      console.log(
        "Saved. Run crux daemon restart to apply engine and queue changes.",
      );
    }),
  );

const daemon = program
  .command("daemon")
  .description("manage the shared background download service");
daemon.command("start").action(
  safe(async () => {
    await ensureDaemon();
    console.log("CRUX daemon is running.");
  }),
);
daemon.command("stop").action(
  safe(async () => {
    await stopDaemon();
    console.log("CRUX daemon stopped. Partial files are retained.");
  }),
);
daemon.command("restart").action(
  safe(async () => {
    await stopDaemon();
    await ensureDaemon();
    console.log(
      "CRUX daemon restarted. Resume paused downloads from the dashboard.",
    );
  }),
);
daemon.command("status").action(
  safe(async () => {
    const status = await daemonStatus();
    console.log(
      status
        ? `Running (PID ${status.pid}; ${status.downloads} downloads)`
        : "Not running",
    );
  }),
);

const archive = program
  .command("archive")
  .description("inspect or safely extract archives and ISO images using 7-Zip");
archive
  .command("list <file>")
  .option("--json", "machine-readable member list")
  .action(
    safe(async (file: string, options: { json?: boolean }) => {
      const entries = await listArchive(file);
      console.log(
        options.json || program.opts().json
          ? JSON.stringify(entries, null, 2)
          : entries
              .map(
                (entry, index) =>
                  `${index + 1}. ${entry.directory ? "[dir]" : `${entry.size} B`} ${text(entry.path)}`,
              )
              .join("\n"),
      );
    }),
  );
archive
  .command("extract <file>")
  .description(
    "extract without overwriting existing files (safe expanded limit; at least 20 GiB); accepts any part of a split archive",
  )
  .option(
    "-o, --output <dir>",
    "destination; defaults to a new <archive>.extracted folder",
  )
  .option("--here", "extract alongside the archive, without overwriting")
  .option("--file <member...>", "extract only these exact member paths")
  .action(
    safe(
      async (
        file: string,
        options: { output?: string; here?: boolean; file?: string[] },
      ) => {
        const primary = await primaryArchive(resolve(file));
        const output = resolve(
          options.output ??
            program.opts().output ??
            (options.here
              ? dirname(primary)
              : join(dirname(primary), `${basename(primary)}.extracted`)),
        );
        const controller = new AbortController();
        const cancel = (): void => controller.abort();
        process.once("SIGINT", cancel);
        process.once("SIGTERM", cancel);
        try {
          const files = await extractArchive(primary, output, {
            files: options.file,
            signal: controller.signal,
          });
          console.log(`Extracted ${files.length} files to ${text(output)}`);
        } finally {
          process.off("SIGINT", cancel);
          process.off("SIGTERM", cancel);
        }
      },
    ),
  );
archive
  .command("mount <file>")
  .description("mount an ISO read-only (macOS)")
  .action(
    safe(async (file: string) => {
      await mountIso(file);
      console.log("ISO mounted read-only.");
    }),
  );

await program.parseAsync();
