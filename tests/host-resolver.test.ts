import { describe, expect, it, vi } from "vitest";
import { HostEngine } from "../src/engines/adapters/host.js";
import {
  decodeHtmlEntities,
  gofileWebsiteToken,
  HOST_USER_AGENT,
  parse1fichierAdz,
  parse1fichierDirect,
  parseMediafireHtml,
  resolveHostUrl,
  safeHostFileName,
} from "../src/engines/adapters/host-resolver.js";
import type { DownloadEngine, DownloadStatus } from "../src/engines/types.js";
import { parseLink, type DownloadableLink } from "../src/utils/link-parser.js";

describe("host resolver parsing helpers", () => {
  it("decodes common HTML entities and creates safe portable filenames", () => {
    expect(decodeHtmlEntities("a &amp; b &#x41; &#66; &quot;c&quot;")).toBe(
      'a & b A B "c"',
    );
    expect(safeHostFileName("folder/My Video.mp4")).toBe("My Video.mp4");
    expect(safeHostFileName("..\\secret\\CON.txt")).toBe("_CON.txt");
    expect(safeHostFileName("bad\x1bname?.zip")).toBe("badname_.zip");
    expect(safeHostFileName("..")).toBeUndefined();
    expect(safeHostFileName("")).toBeUndefined();
  });

  it("extracts MediaFire direct links from either attribute order", () => {
    expect(
      parseMediafireHtml(
        '<a class="x" id="downloadButton" href="https://download1.mediafire.com/a.zip?x=1&amp;y=2">Download</a>',
      ),
    ).toBe("https://download1.mediafire.com/a.zip?x=1&y=2");
    expect(
      parseMediafireHtml(
        '<a href="https://download2.mediafire.com/b.zip" id="downloadButton">Download</a>',
      ),
    ).toBe("https://download2.mediafire.com/b.zip");
    expect(parseMediafireHtml("<p>No link here</p>")).toBeUndefined();
  });

  it("extracts 1fichier form tokens and direct links", () => {
    expect(
      parse1fichierAdz('<input type="hidden" value="TOKEN123" name="adz" />'),
    ).toBe("TOKEN123");
    expect(
      parse1fichierDirect(
        '<a href="https://dl.1fichier.test/file.zip" class="ok btn-general">Click here to download</a>',
      ),
    ).toBe("https://dl.1fichier.test/file.zip");
    expect(parse1fichierDirect("<p>Waiting</p>")).toBeUndefined();
  });

  it("generates a deterministic Gofile website token per account and time slot", () => {
    const first = gofileWebsiteToken(
      HOST_USER_AGENT,
      "account",
      1_700_000_000_000,
    );
    expect(
      gofileWebsiteToken(HOST_USER_AGENT, "account", 1_700_000_000_000),
    ).toBe(first);
    expect(
      gofileWebsiteToken(HOST_USER_AGENT, "other", 1_700_000_000_000),
    ).not.toBe(first);
    expect(
      gofileWebsiteToken(HOST_USER_AGENT, "account", 1_700_000_000_000 + 1000),
    ).toBe(first);
    expect(
      gofileWebsiteToken(
        HOST_USER_AGENT,
        "account",
        1_700_000_000_000 + 4 * 3600 * 1000,
      ),
    ).not.toBe(first);
  });
});

describe("resolveHostUrl with mocked fetch", () => {
  it("resolves MediaFire pages and rejects pages without a direct link", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          '<a id="downloadButton" href="https://download1.mediafire.com/file/a.zip">Download</a>',
          { status: 200, headers: { "content-type": "text/html" } },
        ),
    );
    const [file] = await resolveHostUrl(
      "https://www.mediafire.com/file/abc/a.zip/file",
      fetchMock,
    );
    expect(file?.url).toBe("https://download1.mediafire.com/file/a.zip");
    expect(file?.headers).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Referer: https://"),
        expect.stringMatching(/User-Agent:/),
      ]),
    );

    const missing = vi.fn(
      async () => new Response("<p>File removed</p>", { status: 200 }),
    );
    await expect(
      resolveHostUrl("https://www.mediafire.com/file/abc/a.zip/file", missing),
    ).rejects.toThrow("direct download link");
  });

  it("resolves 1fichier pages by posting the hidden form token", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        expect(String(init.body)).toContain("adz=ADZ_TOKEN");
        return new Response(
          '<a href="https://dl.1fichier.test/archive.rar" class="ok btn-general">Click here to download</a>',
          { status: 200 },
        );
      }
      return new Response(
        '<form><input type="hidden" name="adz" value="ADZ_TOKEN"></form>',
        { status: 200 },
      );
    });
    const [file] = await resolveHostUrl(
      "https://1fichier.com/?abc123",
      fetchMock,
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(file?.url).toBe("https://dl.1fichier.test/archive.rar");
    expect(file?.headers?.[0]).toBe("Referer: https://1fichier.com/?abc123");
  });

  it("resolves Pixeldrain files directly and expands folder lists", async () => {
    const noFetch = vi.fn();
    const [direct] = await resolveHostUrl(
      "https://pixeldrain.com/u/AbCd12",
      noFetch,
    );
    expect(direct?.url).toBe("https://pixeldrain.com/api/file/AbCd12?download");
    expect(noFetch).not.toHaveBeenCalled();

    const listFetch = vi.fn(
      async (_url: string) =>
        new Response(
          JSON.stringify({
            files: [
              { id: "one", name: "a.bin" },
              { id: "two", name: "b.bin" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    const files = await resolveHostUrl(
      "https://pixeldrain.com/l/list1",
      listFetch,
    );
    expect(files.map((file) => file.url)).toEqual([
      "https://pixeldrain.com/api/file/one?download",
      "https://pixeldrain.com/api/file/two?download",
    ]);
    expect(String(listFetch.mock.calls[0]?.[0])).toContain("/api/list/list1");
  });

  it("resolves Gofile files and nested folders with an anonymous account", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/accounts")) {
        expect(init?.method).toBe("POST");
        return new Response(
          JSON.stringify({ status: "ok", data: { token: "guest-token" } }),
          { status: 200 },
        );
      }
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer guest-token");
      if (url.includes("/contents/rootId")) {
        return new Response(
          JSON.stringify({
            status: "ok",
            data: {
              type: "folder",
              children: {
                a: {
                  type: "file",
                  name: "a.bin",
                  link: "https://store1.gofile.io/download/1/a.bin",
                },
                b: { type: "folder", id: "folder2", name: "sub" },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/contents/folder2")) {
        return new Response(
          JSON.stringify({
            status: "ok",
            data: {
              type: "folder",
              children: {
                c: {
                  type: "file",
                  name: "b.bin",
                  link: "https://store1.gofile.io/download/2/b.bin",
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    });
    const files = await resolveHostUrl("https://gofile.io/d/rootId", fetchMock);
    expect(files.map((file) => file.fileName)).toEqual([
      "a.bin",
      "sub - b.bin",
    ]);
    expect(
      files.every((file) =>
        file.headers?.some((h) =>
          h.includes("Cookie: accountToken=guest-token"),
        ),
      ),
    ).toBe(true);
  });

  it("maps SourceForge project URLs to direct download hosts", async () => {
    const fetchMock = vi.fn();
    const [file] = await resolveHostUrl(
      "https://sourceforge.net/projects/proj/files/folder/file.zip/download",
      fetchMock,
    );
    expect(file?.url).toBe(
      "https://downloads.sourceforge.net/project/proj/folder/file.zip",
    );
    const [direct] = await resolveHostUrl(
      "https://downloads.sourceforge.net/project/proj/file.zip",
      fetchMock,
    );
    expect(direct?.url).toBe(
      "https://downloads.sourceforge.net/project/proj/file.zip",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports HTTP failures and unknown hosts clearly", async () => {
    await expect(
      resolveHostUrl(
        "https://pixeldrain.com/l/missing",
        vi.fn(async () => new Response("no", { status: 404 })),
      ),
    ).rejects.toThrow("HTTP 404");
    await expect(
      resolveHostUrl("https://example.com/file.zip", vi.fn()),
    ).rejects.toThrow("No host resolver");
  });
});

describe("HostEngine", () => {
  function fakeAria2() {
    const states = new Map<string, DownloadStatus>();
    let next = 0;
    const aria: DownloadEngine & {
      add: ReturnType<typeof vi.fn>;
      pause: ReturnType<typeof vi.fn>;
      resume: ReturnType<typeof vi.fn>;
      remove: ReturnType<typeof vi.fn>;
    } = {
      add: vi.fn(async (link: DownloadableLink, dir: string) => {
        next++;
        const id = `a${next}`;
        const fileName =
          link.kind === "https" ? (link.fileName ?? "file.bin") : "file.bin";
        const path = `${dir}/${fileName}`;
        states.set(id, {
          id,
          state: "active",
          totalBytes: 10,
          completedBytes: 2,
          bytesPerSecond: 1,
          files: [
            {
              index: 1,
              path,
              totalBytes: 10,
              completedBytes: 2,
              selected: true,
            },
          ],
        });
        return id;
      }),
      status: vi.fn(async (id: string) => {
        const state = states.get(id);
        if (!state) throw new Error("missing");
        return state;
      }),
      pause: vi.fn(async (id: string) => {
        const state = states.get(id)!;
        states.set(id, { ...state, state: "paused", bytesPerSecond: 0 });
      }),
      resume: vi.fn(async (id: string) => {
        const state = states.get(id)!;
        states.set(id, { ...state, state: "active", bytesPerSecond: 1 });
      }),
      remove: vi.fn(async (id: string) => {
        states.delete(id);
      }),
      close: vi.fn(async () => undefined),
    };
    return { aria, states };
  }

  it("resolves multiple files and aggregates their status, pause, resume and remove", async () => {
    const { aria, states } = fakeAria2();
    const resolver = vi.fn(async () => [
      { url: "https://dl.test/a.bin", fileName: "a.bin" },
      { url: "https://dl.test/b.bin", fileName: "b.bin" },
    ]);
    const host = new HostEngine(async () => aria, resolver);
    const link = parseLink("https://gofile.io/d/rootId") as DownloadableLink;
    const id = await host.add(link, "/tmp");
    expect(resolver).toHaveBeenCalledWith("https://gofile.io/d/rootId");
    expect(aria.add).toHaveBeenCalledTimes(2);
    expect(aria.add.mock.calls[0]?.[0]).toMatchObject({
      kind: "https",
      engine: "aria2",
      url: "https://dl.test/a.bin",
      fileName: "a.bin",
    });
    expect(await host.status(id)).toMatchObject({
      id,
      state: "active",
      totalBytes: 20,
      completedBytes: 4,
      bytesPerSecond: 2,
      files: [{ path: "/tmp/a.bin" }, { path: "/tmp/b.bin" }],
    });

    await host.pause(id);
    expect(aria.pause).toHaveBeenCalledTimes(2);
    expect((await host.status(id)).state).toBe("paused");
    await host.resume(id);
    expect(aria.resume).toHaveBeenCalledTimes(2);
    expect((await host.status(id)).state).toBe("active");

    for (const [childId, state] of states)
      states.set(childId, {
        ...state,
        state: "completed",
        completedBytes: 10,
        bytesPerSecond: 0,
      });
    expect((await host.status(id)).state).toBe("completed");

    await host.remove(id);
    expect(aria.remove).toHaveBeenCalledTimes(2);
  });

  it("cleans up partial children if a later direct transfer fails", async () => {
    const { aria } = fakeAria2();
    const succeed = aria.add.getMockImplementation()!;
    aria.add
      .mockImplementationOnce(succeed)
      .mockRejectedValueOnce(new Error("bad link"));
    const host = new HostEngine(
      async () => aria,
      async () => [
        { url: "https://dl.test/a.bin", fileName: "a.bin" },
        { url: "https://dl.test/b.bin", fileName: "b.bin" },
      ],
    );
    await expect(
      host.add(parseLink("https://gofile.io/d/x") as DownloadableLink, "/tmp"),
    ).rejects.toThrow("bad link");
    expect(aria.remove).toHaveBeenCalledWith("a1");
  });
});
