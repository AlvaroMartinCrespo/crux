import { createHash } from "node:crypto";

/** A direct file URL returned by a host resolver. */
export interface ResolvedHostFile {
  url: string;
  fileName?: string;
  /** Extra request headers for aria2, e.g. Referer and Cookie. */
  headers?: string[];
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Browser-like identity required by a few public host pages. */
export const HOST_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const MAX_PAGE_BYTES = 5 * 1024 * 1024;
const GOFILE_API = "https://api.gofile.io";

/** Decode the small HTML entity set commonly found in download attributes. */
export function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, decimal: string) =>
      String.fromCodePoint(Number(decimal)),
    );
}

/** Remove tags so anchor text can be inspected without loading a DOM parser. */
function plainText(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/** Keep only a portable, non-empty basename for use as an aria2 output name. */
export function safeHostFileName(name: string | undefined): string | undefined {
  if (!name) return undefined;
  let base = [...decodeHtmlEntities(name).replace(/\\/g, "/").split("/").pop()!]
    .filter((character) => {
      const code = character.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join("")
    .replace(/[<>:"|?*]/g, "_")
    .trim();
  if (!base) return undefined;
  base = base.replace(/[. ]+$/g, "");
  if (!base || base === "." || base === "..") return undefined;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(base))
    base = `_${base}`;
  return base;
}

async function readLimitedText(
  response: Response,
  maxBytes = MAX_PAGE_BYTES,
): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error("The host page is too large to resolve safely.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function responseCookies(response: Response): string {
  const headers = response.headers as Headers & {
    getSetCookie?: () => string[];
  };
  const values = headers.getSetCookie?.() ?? [];
  return values
    .map((value) => value.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
}

function mergeCookies(...values: string[]): string {
  const map = new Map<string, string>();
  for (const value of values)
    for (const part of value.split(";")) {
      const index = part.indexOf("=");
      if (index <= 0) continue;
      map.set(part.slice(0, index).trim(), part.slice(index + 1).trim());
    }
  return [...map].map(([key, value]) => `${key}=${value}`).join("; ");
}

const baseHeaders = {
  "User-Agent": HOST_USER_AGENT,
  Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};

async function requestText(
  url: string,
  init: RequestInit,
  fetchImpl: FetchLike,
): Promise<{ response: Response; text: string; cookie: string }> {
  const response = await fetchImpl(url, {
    redirect: "follow",
    ...init,
    headers: { ...baseHeaders, ...(init.headers as Record<string, string>) },
    signal: init.signal ?? AbortSignal.timeout(20_000),
  });
  if (!response.ok)
    throw new Error(
      `The host returned HTTP ${response.status} ${response.statusText}.`.trim(),
    );
  return {
    response,
    text: await readLimitedText(response),
    cookie: responseCookies(response),
  };
}

async function requestJson(
  url: string,
  init: RequestInit,
  fetchImpl: FetchLike,
): Promise<{ response: Response; data: unknown }> {
  const { response, text } = await requestText(url, init, fetchImpl);
  try {
    return { response, data: JSON.parse(text) as unknown };
  } catch {
    throw new Error("The host returned an invalid JSON response.");
  }
}

function dedupeNames(files: ResolvedHostFile[]): ResolvedHostFile[] {
  const used = new Map<string, number>();
  return files.map((file) => {
    const name = safeHostFileName(file.fileName);
    if (!name) return file;
    const key = name.toLowerCase();
    const count = (used.get(key) ?? 0) + 1;
    used.set(key, count);
    if (count === 1) return { ...file, fileName: name };
    const dot = name.lastIndexOf(".");
    const numbered =
      dot > 0
        ? `${name.slice(0, dot)} (${count})${name.slice(dot)}`
        : `${name} (${count})`;
    return { ...file, fileName: numbered };
  });
}

/** MediaFire exposes the real file URL in its download button or page script. */
export function parseMediafireHtml(html: string): string | undefined {
  const patterns = [
    /<a\b[^>]*\bid=["']downloadButton["'][^>]*\bhref=["']([^"']+)["']/i,
    /<a\b[^>]*\bhref=["']([^"']+)["'][^>]*\bid=["']downloadButton["']/i,
    /\bhref=["'](https?:\/\/download[^"']*mediafire\.com[^"']+)["']/i,
    /(https?:\/\/download[^"'\s<>]*mediafire\.com[^"'\s<>]+)/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(html)?.[1];
    if (match) {
      const direct = decodeHtmlEntities(match).trim();
      if (/^https?:\/\//i.test(direct)) return direct;
    }
  }
  return undefined;
}

async function resolveMediafire(
  url: string,
  fetchImpl: FetchLike,
): Promise<ResolvedHostFile[]> {
  const { response, text, cookie } = await requestText(
    url,
    { method: "GET", headers: { Referer: "https://www.mediafire.com/" } },
    fetchImpl,
  );
  const direct = parseMediafireHtml(text);
  if (!direct) {
    if (/password protected|enter password|decryption key/i.test(text))
      throw new Error(
        "This MediaFire link is password protected. Public links are supported.",
      );
    throw new Error(
      "MediaFire did not provide a direct download link. The file may be removed, private or rate-limited.",
    );
  }
  const headers = [
    `Referer: ${response.url || url}`,
    `User-Agent: ${HOST_USER_AGENT}`,
    ...(cookie ? [`Cookie: ${cookie}`] : []),
  ];
  return [{ url: direct, headers }];
}

/** Find the hidden 1fichier form token and the direct link after posting it. */
export function parse1fichierAdz(html: string): string | undefined {
  return (
    /<input\b[^>]*\bname=["']adz["'][^>]*\bvalue=["']([^"']+)["']/i.exec(
      html,
    )?.[1] ??
    /<input\b[^>]*\bvalue=["']([^"']+)["'][^>]*\bname=["']adz["']/i.exec(
      html,
    )?.[1]
  );
}

export function parse1fichierDirect(html: string): string | undefined {
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attributes = match[1] ?? "";
    const label = plainText(match[2] ?? "");
    if (
      /click here to download/i.test(label) ||
      /ok\s+btn-general/i.test(attributes)
    ) {
      const href = /\bhref=["']([^"']+)["']/i.exec(attributes)?.[1];
      if (href) {
        const direct = decodeHtmlEntities(href).trim();
        if (/^https?:\/\//i.test(direct)) return direct;
      }
    }
  }
  const fallback =
    /\bhref=["'](https?:\/\/[^"']+)["'][^>]*>\s*Click here to download/i.exec(
      html,
    )?.[1];
  return fallback ? decodeHtmlEntities(fallback).trim() : undefined;
}

async function resolveOneFichier(
  url: string,
  fetchImpl: FetchLike,
): Promise<ResolvedHostFile[]> {
  const page = await requestText(url, { method: "GET" }, fetchImpl);
  let cookie = page.cookie;
  let direct = parse1fichierDirect(page.text);
  const adz = parse1fichierAdz(page.text);
  if (!direct && adz) {
    const body = new URLSearchParams({
      adz,
      did: "0",
      dlinline: "on",
    }).toString();
    const posted = await requestText(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Referer: url,
          Origin: "https://1fichier.com",
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body,
      },
      fetchImpl,
    );
    cookie = mergeCookies(cookie, posted.cookie);
    direct = parse1fichierDirect(posted.text);
    if (!direct)
      throw new Error(
        /wait|premium|limit|slot/i.test(posted.text)
          ? "1fichier requires a waiting period or reports a free-download limit. Retry later."
          : "1fichier did not return a direct download link. The file may be removed, password-protected or require a browser challenge.",
      );
  }
  if (!direct)
    throw new Error(
      "1fichier did not provide a download form. The file may be removed, password-protected or require a waiting period.",
    );
  const headers = [
    `Referer: ${url}`,
    `User-Agent: ${HOST_USER_AGENT}`,
    ...(cookie ? [`Cookie: ${cookie}`] : []),
  ];
  return [{ url: direct, headers }];
}

/** Gofile uses an anonymous account token plus a time-slot website token. */
export function gofileWebsiteToken(
  userAgent: string,
  accountToken: string,
  now = Date.now(),
): string {
  const slot = Math.floor(now / 1000 / 14400);
  const raw = `${userAgent}::en-US::${accountToken}::${slot}::12af056dacea0b`;
  return createHash("sha256").update(raw).digest("hex");
}

function gofileId(url: URL): string {
  const match =
    /^\/d\/([^/?#]+)/i.exec(url.pathname) ?? /[?&]c=([^&#]+)/i.exec(url.search);
  if (!match?.[1])
    throw new Error(
      "A Gofile link must look like https://gofile.io/d/CONTENT_ID.",
    );
  return decodeURIComponent(match[1]);
}

async function resolveGofile(
  url: URL,
  fetchImpl: FetchLike,
): Promise<ResolvedHostFile[]> {
  const id = gofileId(url);
  const accountResponse = await fetchImpl(`${GOFILE_API}/accounts`, {
    method: "POST",
    headers: {
      ...baseHeaders,
      "X-Website-Token": gofileWebsiteToken(HOST_USER_AGENT, ""),
      "X-BL": "en-US",
      Origin: "https://gofile.io",
      Referer: "https://gofile.io/",
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!accountResponse.ok)
    throw new Error(
      `Gofile account creation failed with HTTP ${accountResponse.status}.`,
    );
  const account = JSON.parse(await readLimitedText(accountResponse)) as {
    status?: string;
    data?: { token?: string };
    message?: string;
  };
  const token = account.data?.token;
  if (!token)
    throw new Error(
      `Gofile account creation failed${account.message ? `: ${account.message}` : "."}`,
    );

  const headers = {
    ...baseHeaders,
    Authorization: `Bearer ${token}`,
    Cookie: `accountToken=${token}`,
    "X-Website-Token": gofileWebsiteToken(HOST_USER_AGENT, token),
    "X-BL": "en-US",
    Origin: "https://gofile.io",
    Referer: "https://gofile.io/",
  };
  const files: ResolvedHostFile[] = [];
  const seenFolders = new Set<string>();
  const directHeaders = [
    `Referer: https://gofile.io/`,
    `User-Agent: ${HOST_USER_AGENT}`,
    `Cookie: accountToken=${token}`,
  ];

  async function walk(contentId: string, prefix: string): Promise<void> {
    if (seenFolders.has(contentId)) return;
    seenFolders.add(contentId);
    const endpoint = `${GOFILE_API}/contents/${encodeURIComponent(contentId)}?cache=true&sortField=createTime&sortDirection=1`;
    const response = await fetchImpl(endpoint, {
      headers,
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok)
      throw new Error(
        `Gofile content lookup failed with HTTP ${response.status}.`,
      );
    const payload = JSON.parse(await readLimitedText(response)) as {
      status?: string;
      message?: string;
      data?: {
        type?: string;
        name?: string;
        link?: string;
        children?: Record<
          string,
          { id?: string; type?: string; name?: string; link?: string }
        >;
      };
    };
    if (payload.status !== "ok" || !payload.data)
      throw new Error(
        `Gofile refused the link${payload.message ? `: ${payload.message}` : "."} It may be private, expired or password protected.`,
      );
    const data = payload.data;
    const joinName = (name: string | undefined): string =>
      prefix && name ? `${prefix} - ${name}` : (name ?? prefix);
    if (data.type === "file" || data.link) {
      if (data.link)
        files.push({
          url: data.link,
          fileName: joinName(data.name),
          headers: directHeaders,
        });
      return;
    }
    for (const child of Object.values(data.children ?? {})) {
      if (child.type === "file" && child.link) {
        files.push({
          url: child.link,
          fileName: joinName(child.name),
          headers: directHeaders,
        });
      } else if (child.type === "folder" && child.id) {
        await walk(child.id, joinName(child.name));
      }
    }
  }

  await walk(id, "");
  if (!files.length)
    throw new Error(
      "Gofile returned no downloadable files. The folder may be empty, private or password protected.",
    );
  return dedupeNames(files);
}

async function resolvePixeldrain(
  url: URL,
  fetchImpl: FetchLike,
): Promise<ResolvedHostFile[]> {
  let fileMatch = /^\/u\/([^/]+)/i.exec(url.pathname);
  const listMatch = /^\/l\/([^/]+)/i.exec(url.pathname);
  if (fileMatch?.[1])
    return [
      {
        url: `https://pixeldrain.com/api/file/${encodeURIComponent(fileMatch[1])}?download`,
      },
    ];
  if (/^\/api\/file\/[^/]+/i.test(url.pathname)) return [{ url: url.href }];
  if (!listMatch) {
    // /f/FILE_ID is an alias used by some share tools.
    fileMatch = /^\/f\/([^/]+)/i.exec(url.pathname);
    if (fileMatch?.[1])
      return [
        {
          url: `https://pixeldrain.com/api/file/${encodeURIComponent(fileMatch[1])}?download`,
        },
      ];
    throw new Error("Use a Pixeldrain file (/u/ID) or list (/l/ID) link.");
  }
  const listId = listMatch[1];
  const { data } = await requestJson(
    `https://pixeldrain.com/api/list/${encodeURIComponent(listId!)}`,
    { method: "GET" },
    fetchImpl,
  );
  const files = (data as { files?: { id?: string; name?: string }[] }).files;
  if (!Array.isArray(files) || !files.length)
    throw new Error("Pixeldrain returned an empty or unavailable list.");
  return dedupeNames(
    files
      .filter((file): file is { id: string; name?: string } => Boolean(file.id))
      .map((file) => ({
        url: `https://pixeldrain.com/api/file/${encodeURIComponent(file.id)}?download`,
        fileName: file.name,
      })),
  );
}

function resolveSourceForge(url: URL): ResolvedHostFile[] {
  const hostname = url.hostname.toLowerCase();
  if (
    hostname.startsWith("downloads.") ||
    hostname.startsWith("master.") ||
    hostname.startsWith("netix.") ||
    hostname.startsWith("phoenixnap.")
  )
    return [{ url: url.href }];
  const match = /^\/projects\/([^/]+)\/files\/(.+?)\/download\/?$/i.exec(
    url.pathname,
  );
  if (!match?.[1] || !match[2])
    throw new Error(
      "Use a SourceForge file link ending in /files/.../download.",
    );
  return [
    {
      url: `https://downloads.sourceforge.net/project/${match[1]}/${match[2]}${url.search}`,
    },
  ];
}

/** Resolve a supported public file-host page into one or more direct URLs. */
export async function resolveHostUrl(
  url: string,
  fetchImpl: FetchLike = fetch,
): Promise<ResolvedHostFile[]> {
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    throw new Error("File-host links must use http or https.");
  const hostname = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (hostname === "gofile.io") return resolveGofile(parsed, fetchImpl);
  if (hostname === "mediafire.com") return resolveMediafire(url, fetchImpl);
  if (hostname === "1fichier.com") return resolveOneFichier(url, fetchImpl);
  if (hostname === "pixeldrain.com")
    return resolvePixeldrain(parsed, fetchImpl);
  if (hostname.endsWith("sourceforge.net")) return resolveSourceForge(parsed);
  throw new Error(`No host resolver is available for ${parsed.hostname}.`);
}
