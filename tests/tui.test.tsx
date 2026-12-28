import { stripVTControlCharacters } from "node:util";
import { createElement } from "react";
import { render } from "ink-testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { request } from "../src/daemon/client.js";
import { App } from "../src/tui/App.js";
import { bytes, plainList, progressBar, text } from "../src/tui/format.js";

vi.mock("../src/daemon/client.js", () => ({
  request: vi.fn(async () => []),
  stopDaemon: vi.fn(),
}));

/** Mounted terminal applications closed after each assertion. */
const apps: ReturnType<typeof render>[] = [];
afterEach(() => {
  for (const app of apps) app.unmount();
  apps.length = 0;
  vi.mocked(request).mockReset();
  vi.mocked(request).mockImplementation((async () => []) as typeof request);
});

describe("terminal dashboard", () => {
  it("shows clear empty states, filters and available actions", async () => {
    const app = render(createElement(App));
    apps.push(app);
    await expect.poll(() => app.lastFrame()).toContain("CRUX / DOWNLOADS");
    expect(app.lastFrame()).toContain("No downloads in this view");
    expect(app.lastFrame()).toContain("N New");
  });
  it("opens a labeled new-download field and allows cancellation", async () => {
    const app = render(createElement(App));
    apps.push(app);
    await expect.poll(() => app.lastFrame()).toContain("N New");
    app.stdin.write("n");
    await expect.poll(() => app.lastFrame()).toContain("Download URL");
    app.stdin.write("\u001b");
    await expect.poll(() => app.lastFrame()).toContain("N New");
  });
  it("guides a multi-part add and sends all parts as one target", async () => {
    const app = render(createElement(App));
    apps.push(app);
    await expect.poll(() => app.lastFrame()).toContain("N New");
    app.stdin.write("m");
    await expect
      .poll(() => app.lastFrame())
      .toContain("Number of parts (2-50)");
    app.stdin.write("2\r");
    await expect.poll(() => app.lastFrame()).toContain("Part 1 of 2");
    app.stdin.write("https://host.test/a.part1.rar\r");
    await expect.poll(() => app.lastFrame()).toContain("Part 2 of 2");
    app.stdin.write("https://host.test/a.part2.rar\r");
    await expect.poll(() => app.lastFrame()).toContain("Destination folder");
    app.stdin.write("\r");
    await expect
      .poll(() =>
        vi
          .mocked(request)
          .mock.calls.some(
            ([method, params]) =>
              method === "add" &&
              params?.target ===
                "https://host.test/a.part1.rar\nhttps://host.test/a.part2.rar",
          ),
      )
      .toBe(true);
  });
  it("shows extraction progress and offers an extract action", async () => {
    const record = {
      id: 1,
      target: "https://example.com/game.part1.rar",
      dir: "/downloads",
      state: "completed",
      totalBytes: 100,
      completedBytes: 100,
      error: null,
      pid: null,
      bytesPerSecond: 0,
      files: [
        {
          index: 1,
          path: "/downloads/game.part1.rar",
          totalBytes: 100,
          completedBytes: 100,
          selected: true,
        },
      ],
      connections: 0,
      seeders: 0,
      priority: 0,
    };
    vi.mocked(request).mockImplementation((async (method: string) => {
      if (method === "list") return [record];
      if (method === "extractions")
        return [
          {
            id: 1,
            state: "running",
            percent: 42,
            archive: "/downloads/game.part1.rar",
            output: "/downloads/game.part1.rar.extracted",
          },
        ];
      return [];
    }) as typeof request);
    const app = render(createElement(App));
    apps.push(app);
    await expect.poll(() => app.lastFrame()).toContain("EXTRACTING 42%");
    expect(app.lastFrame()).toContain("[######--------]");
    app.stdin.write("a");
    await expect
      .poll(() => app.lastFrame())
      .toContain("Extract / descomprimir archive(s)");
  });
  it("exposes semantic row labels for screen readers", async () => {
    const record = {
      id: 1,
      target: "https://example.com/game.part1.rar",
      dir: "/downloads",
      state: "completed",
      totalBytes: 100,
      completedBytes: 100,
      error: null,
      pid: null,
      bytesPerSecond: 0,
      files: [
        {
          index: 1,
          path: "/downloads/game.part1.rar",
          totalBytes: 100,
          completedBytes: 100,
          selected: true,
        },
      ],
      connections: 0,
      seeders: 0,
      priority: 0,
    };
    vi.mocked(request).mockImplementation((async (method: string) => {
      if (method === "list") return [record];
      if (method === "extractions")
        return [
          {
            id: 1,
            state: "running",
            percent: 42,
            archive: "/downloads/game.part1.rar",
            output: "/downloads/game.part1.rar.extracted",
          },
        ];
      return [];
    }) as typeof request);
    const previous = process.env.INK_SCREEN_READER;
    process.env.INK_SCREEN_READER = "true";
    let app: ReturnType<typeof render>;
    try {
      app = render(createElement(App));
    } finally {
      if (previous === undefined) delete process.env.INK_SCREEN_READER;
      else process.env.INK_SCREEN_READER = previous;
    }
    apps.push(app);
    await expect
      .poll(() => app.lastFrame())
      .toContain("Download 1: game.part1.rar");
    const frame = app.lastFrame();
    expect(frame).toContain("Extracting, 42 percent complete");
    expect(frame).toContain("listitem:");
    expect(frame).toContain("tablist:");
    expect(frame).toContain("selected) all filter, 1 downloads, selected");
    expect(frame).not.toContain("╭");
  });
  it("keeps narrow terminals readable without wrapping", async () => {
    const record = {
      id: 1,
      target: "https://example.com/game.part1.rar",
      dir: "/downloads",
      state: "completed",
      totalBytes: 100,
      completedBytes: 100,
      error: null,
      pid: null,
      bytesPerSecond: 0,
      files: [
        {
          index: 1,
          path: "/downloads/game.part1.rar",
          totalBytes: 100,
          completedBytes: 100,
          selected: true,
        },
      ],
      connections: 0,
      seeders: 0,
      priority: 0,
    };
    vi.mocked(request).mockImplementation((async (method: string) => {
      if (method === "list") return [record];
      if (method === "extractions") return [];
      return [];
    }) as typeof request);
    const columns = Object.getOwnPropertyDescriptor(process.stdout, "columns");
    const rows = Object.getOwnPropertyDescriptor(process.stdout, "rows");
    Object.defineProperty(process.stdout, "columns", {
      value: 44,
      configurable: true,
    });
    Object.defineProperty(process.stdout, "rows", {
      value: 16,
      configurable: true,
    });
    let app: ReturnType<typeof render>;
    try {
      app = render(createElement(App));
    } finally {
      if (columns) Object.defineProperty(process.stdout, "columns", columns);
      else Reflect.deleteProperty(process.stdout, "columns");
      if (rows) Object.defineProperty(process.stdout, "rows", rows);
      else Reflect.deleteProperty(process.stdout, "rows");
    }
    apps.push(app);
    await expect.poll(() => app.lastFrame()).toContain("DONE 1");
    const frame = stripVTControlCharacters(app.lastFrame() ?? "");
    expect(frame).toContain("game.");
    expect(frame).toContain("◆ CRUX");
    expect(frame).not.toContain("CRUX / DOWNLOADS");
    expect(frame).toContain("DONE 1");
    expect(frame).not.toContain("ACTIVE 0");
    expect(frame).not.toContain("QUEUED 0");
    for (const line of frame.split("\n")) {
      expect([...line].length).toBeLessThanOrEqual(44);
    }
  });
  it("offers two delete options: everything or list only", async () => {
    const record = {
      id: 1,
      target: "https://example.com/game.part1.rar",
      dir: "/downloads",
      state: "completed",
      totalBytes: 100,
      completedBytes: 100,
      error: null,
      pid: null,
      bytesPerSecond: 0,
      files: [
        {
          index: 1,
          path: "/downloads/game.part1.rar",
          totalBytes: 100,
          completedBytes: 100,
          selected: true,
        },
      ],
      connections: 0,
      seeders: 0,
      priority: 0,
    };
    vi.mocked(request).mockImplementation((async (method: string) => {
      if (method === "list") return [record];
      if (method === "extractions") return [];
      return [];
    }) as typeof request);
    const app = render(createElement(App));
    apps.push(app);
    await expect.poll(() => app.lastFrame()).toContain("game.part1.rar");
    app.stdin.write("d");
    await expect
      .poll(() => app.lastFrame())
      .toContain("Delete everything (file and list)");
    const frame = app.lastFrame() ?? "";
    expect(frame).toContain("Remove from list only (keep file)");
    expect(frame).not.toContain("Cancel download and keep partial files");
    app.stdin.write("\r");
    await expect.poll(() => app.lastFrame()).toContain("Y Confirm");
    app.stdin.write("y");
    await expect
      .poll(() =>
        vi
          .mocked(request)
          .mock.calls.some(
            ([method, params]) =>
              method === "forget" &&
              params?.id === 1 &&
              params?.confirmed === true,
          ),
      )
      .toBe(true);
    expect(
      vi
        .mocked(request)
        .mock.calls.some(
          ([method, params]) =>
            method === "delete-files" &&
            params?.id === 1 &&
            params?.confirmed === true,
        ),
    ).toBe(true);
  });
  it("deletes an active download and its file directly with W after confirmation", async () => {
    const record = {
      id: 1,
      target: "https://example.com/game.part1.rar",
      dir: "/downloads",
      state: "active",
      totalBytes: 100,
      completedBytes: 50,
      error: null,
      pid: 123,
      bytesPerSecond: 10,
      files: [
        {
          index: 1,
          path: "/downloads/game.part1.rar",
          partialPath: "/downloads/game.part1.rar.part",
          totalBytes: 100,
          completedBytes: 50,
          selected: true,
        },
      ],
      connections: 1,
      seeders: 0,
      priority: 0,
    };
    vi.mocked(request).mockImplementation((async (method: string) => {
      if (method === "list") return [record];
      if (method === "extractions") return [];
      return [];
    }) as typeof request);
    const app = render(createElement(App));
    apps.push(app);
    await expect.poll(() => app.lastFrame()).toContain("game.part1.rar");
    app.stdin.write("w");
    await expect
      .poll(() => app.lastFrame())
      .toContain('Delete "game.part1.rar" from folder and list?');
    expect(
      vi
        .mocked(request)
        .mock.calls.some(([method]) => method === "delete-files"),
    ).toBe(false);
    app.stdin.write("y");
    await expect
      .poll(() =>
        vi
          .mocked(request)
          .mock.calls.some(
            ([method, params]) =>
              method === "forget" &&
              params?.id === 1 &&
              params?.confirmed === true,
          ),
      )
      .toBe(true);
    const methods = vi
      .mocked(request)
      .mock.calls.map(([method]) => method)
      .filter((method) => method === "delete-files" || method === "forget");
    expect(methods).toEqual(["delete-files", "forget"]);
  });
  it("removes an active download from the list only without deleting files", async () => {
    const record = {
      id: 1,
      target: "https://example.com/game.part1.rar",
      dir: "/downloads",
      state: "active",
      totalBytes: 100,
      completedBytes: 50,
      error: null,
      pid: 123,
      bytesPerSecond: 10,
      files: [
        {
          index: 1,
          path: "/downloads/game.part1.rar",
          totalBytes: 100,
          completedBytes: 50,
          selected: true,
        },
      ],
      connections: 1,
      seeders: 0,
      priority: 0,
    };
    vi.mocked(request).mockImplementation((async (method: string) => {
      if (method === "list") return [record];
      if (method === "extractions") return [];
      return [];
    }) as typeof request);
    const app = render(createElement(App));
    apps.push(app);
    await expect.poll(() => app.lastFrame()).toContain("game.part1.rar");
    app.stdin.write("d");
    await expect
      .poll(() => app.lastFrame())
      .toContain("Remove from list only (keep file)");
    app.stdin.write("\u001b[B");
    await new Promise((resolve) => setTimeout(resolve, 30));
    app.stdin.write("\r");
    await expect
      .poll(() => app.lastFrame())
      .toContain('Remove "game.part1.rar" from the list and keep its files?');
    app.stdin.write("y");
    await expect
      .poll(() =>
        vi
          .mocked(request)
          .mock.calls.some(
            ([method, params]) =>
              method === "forget" &&
              params?.id === 1 &&
              params?.confirmed === true,
          ),
      )
      .toBe(true);
    const methods = vi
      .mocked(request)
      .mock.calls.map(([method]) => method)
      .filter(
        (method) =>
          method === "cancel" ||
          method === "forget" ||
          method === "delete-files",
      );
    expect(methods).toEqual(["cancel", "forget"]);
  });
  it("provides scrollable help describing multi-part downloads and hosts", async () => {
    const app = render(createElement(App));
    apps.push(app);
    await expect.poll(() => app.lastFrame()).toContain("N New");
    app.stdin.write("?");
    await expect.poll(() => app.lastFrame()).toContain("HELP");
    expect(app.lastFrame()).toContain("multi-part");
    app.stdin.write("\u001b");
    await expect.poll(() => app.lastFrame()).toContain("N New");
  });
  it("provides deterministic plain output and strips terminal injection", () => {
    expect(bytes(1024)).toBe("1.0 KiB");
    expect(progressBar(50, 4)).toBe("[##--]");
    expect(text("file\x1b[2J\nname")).toBe("file name");
    expect(plainList([])).toContain("No downloads");
  });
});
