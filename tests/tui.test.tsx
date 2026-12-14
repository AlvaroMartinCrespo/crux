import { createElement } from "react";
import { render } from "ink-testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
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
  it("provides deterministic plain output and strips terminal injection", () => {
    expect(bytes(1024)).toBe("1.0 KiB");
    expect(progressBar(50, 4)).toBe("[##--]");
    expect(text("file\x1b[2J\nname")).toBe("file name");
    expect(plainList([])).toContain("No downloads");
  });
});
