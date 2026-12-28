import { setTimeout as delay } from "node:timers/promises";
import { createElement } from "react";
import { render } from "ink";
import { ensureDaemon, request, stopDaemon } from "../daemon/client.js";
import type { CruxConfig } from "../config/schema.js";
import type { DownloadRecord } from "../interfaces.js";
import { App } from "../tui/App.js";
import { percent, plainList } from "../tui/format.js";
import {
  isDownloadable,
  normalizeTargetInput,
  parseLink,
  splitTargetLines,
} from "../utils/link-parser.js";

/** Rendering and lifecycle flags shared by the root command. */
export interface DownloadOptions {
  /** Disable animation and raw keyboard input. */
  plain?: boolean;
  /** Emit one machine-readable snapshot. */
  json?: boolean;
  /** Add a download without waiting or opening the panel. */
  background?: boolean;
  /** Force yt-dlp for a site not recognized automatically. */
  video?: boolean;
}

/** Add a download to the shared daemon, then open the panel or follow plain progress. */
export async function download(
  target?: string,
  output?: string,
  options: DownloadOptions = {},
): Promise<void> {
  if (target) target = normalizeTargetInput(target);
  if (target && options.video)
    target = splitTargetLines(target)
      .map((line) => (line.startsWith("video:") ? line : `video:${line}`))
      .join("\n");
  if (target) {
    const link = parseLink(target);
    if (!isDownloadable(link)) throw new Error(link.reason);
  }
  await ensureDaemon();
  const id = target
    ? await request<number>("add", { target, ...(output ? { output } : {}) })
    : undefined;
  if (options.json) {
    console.log(JSON.stringify(await request("list"), null, 2));
    return;
  }
  if (options.background) {
    console.log(
      id
        ? `Download ${id} added. Open crux to view progress.`
        : "CRUX daemon is running.",
    );
    return;
  }
  if (
    !options.plain &&
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    process.env.TERM !== "dumb"
  ) {
    const app = render(createElement(App), {
      exitOnCtrlC: false,
      alternateScreen: process.env.INK_SCREEN_READER !== "true",
    });
    await app.waitUntilExit();
    return;
  }
  if (!id) {
    console.log(plainList(await request<DownloadRecord[]>("list")));
    return;
  }
  let quit = false;
  const onSignal = (): void => {
    quit = true;
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  let previous = "";
  try {
    while (!quit) {
      const record = (await request<DownloadRecord[]>("list")).find(
        (item) => item.id === id,
      );
      if (!record) return;
      const key = `${record.state}:${Math.floor(percent(record) / 5)}`;
      if (key !== previous) {
        console.log(plainList([record]));
        previous = key;
      }
      if (record.state === "failed")
        throw new Error(record.error ?? "The download failed.");
      if (record.state === "completed" || record.state === "removed") return;
      await delay(750);
    }
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    const config = await request<CruxConfig>("settings").catch(() => null);
    if (config?.onClose === "stopDownloads") await stopDaemon();
  }
}
