/**
 * Clasificación de la entrada del usuario (SPEC §2.1).
 *
 * `parseLink` recibe el texto tal cual lo escribió el usuario (`crux <target>`)
 * y decide qué tipo de descarga es y qué motor debe gestionarla. No hace
 * ninguna petición de red ni toca el disco: solo analiza texto.
 */

/** Motor que debe encargarse de la descarga. */
export type EngineId = "aria2" | "mega" | "media";

export interface HttpLink {
  kind: "http" | "https" | "ftp" | "sftp";
  engine: "aria2";
  raw: string;
  /** URL normalizada. */
  url: string;
}

export interface MagnetLink {
  kind: "magnet";
  engine: "aria2";
  raw: string;
  /** URI magnet completa, sin espacios alrededor. */
  uri: string;
  /** Info hash: hex en minúsculas (40) o base32 en mayúsculas (32); BTv2 en hex (64). */
  infoHash: string;
  /** Nombre sugerido (`dn`), si existe. */
  displayName?: string;
  /** Trackers (`tr`). */
  trackers: string[];
}

export interface TorrentLink {
  kind: "torrent";
  engine: "aria2";
  raw: string;
  /** `file`: fichero local; `url`: URL http(s) que apunta a un `.torrent`. */
  source: "file" | "url";
  /** Ruta del fichero o URL normalizada. */
  location: string;
}

export interface MegaLink {
  kind: "mega";
  engine: "mega";
  raw: string;
  url: string;
}

/** Video page handled by yt-dlp rather than downloaded as HTML. */
export interface MediaLink {
  /** Link category. */
  kind: "media";
  /** Adapter responsible for resolving the video. */
  engine: "media";
  /** Original user input. */
  raw: string;
  /** Normalized video page URL. */
  url: string;
}

export interface UnsupportedLink {
  kind: "unsupported";
  raw: string;
  /** Esquema no soportado (en minúsculas, sin `:`). */
  scheme: string;
  reason: string;
}

export interface InvalidLink {
  kind: "invalid";
  raw: string;
  reason: string;
}

export type ParsedLink =
  | HttpLink
  | MagnetLink
  | TorrentLink
  | MegaLink
  | MediaLink
  | UnsupportedLink
  | InvalidLink;

/** Resultado válido: algo que CRUX sabe descargar. */
export type DownloadableLink =
  HttpLink | MagnetLink | TorrentLink | MegaLink | MediaLink;

export function isDownloadable(link: ParsedLink): link is DownloadableLink {
  return link.kind !== "invalid" && link.kind !== "unsupported";
}

const MEGA_HOSTS = new Set(["mega.nz", "mega.co.nz", "mega.io"]);
const MEDIA_HOSTS = [
  "youtube.com",
  "youtu.be",
  "youtube-nocookie.com",
  "vimeo.com",
  "twitch.tv",
  "dailymotion.com",
  "dai.ly",
  "soundcloud.com",
  "drive.google.com",
];
const WEB_SCHEMES = new Set(["http", "https", "ftp", "sftp"]);

/** Esquema de al menos 2 letras, para no confundir `C:\ruta` con un esquema. */
const SCHEME_RE = /^([a-z][a-z0-9+.-]+):/i;

function invalid(raw: string, reason: string): InvalidLink {
  return { kind: "invalid", raw, reason };
}

/** Quita espacios y un par de comillas simples o dobles que rodeen el texto. */
function clean(input: string): string {
  let text = input.trim();
  if (text.length >= 2) {
    const first = text[0];
    const last = text[text.length - 1];
    if ((first === '"' || first === "'") && first === last)
      text = text.slice(1, -1).trim();
  }
  return text;
}

function isMegaHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, "");
  return MEGA_HOSTS.has(host);
}

function hasTorrentExtension(pathname: string): boolean {
  return /\.torrent$/i.test(pathname);
}

function parseMagnet(raw: string, text: string): ParsedLink {
  const query = text.slice(text.indexOf("?") + 1);
  if (!text.includes("?") || query === "")
    return invalid(raw, "The magnet link is empty.");

  const params = new URLSearchParams(query);
  const topics = params.getAll("xt");

  let infoHash: string | undefined;
  for (const topic of topics) {
    const v1 = /^urn:btih:([0-9a-f]{40}|[a-z2-7]{32})$/i.exec(topic);
    if (v1?.[1]) {
      const hash = v1[1];
      infoHash = hash.length === 40 ? hash.toLowerCase() : hash.toUpperCase();
      break;
    }
    const v2 = /^urn:btmh:1220([0-9a-f]{64})$/i.exec(topic);
    if (v2?.[1]) {
      infoHash = v2[1].toLowerCase();
      break;
    }
  }

  if (!infoHash) {
    return invalid(
      raw,
      topics.length === 0
        ? "The magnet link is missing its xt parameter (info hash)."
        : "The magnet link contains an invalid info hash.",
    );
  }

  const displayName = params.get("dn")?.trim();
  return {
    kind: "magnet",
    engine: "aria2",
    raw,
    uri: text,
    infoHash,
    ...(displayName ? { displayName } : {}),
    trackers: params.getAll("tr").filter((tracker) => tracker.trim() !== ""),
  };
}

function parseWebUrl(raw: string, text: string, scheme: string): ParsedLink {
  if (
    /\s/.test(text) ||
    [...text].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  ) {
    return invalid(raw, "The URL contains spaces or control characters.");
  }

  // `new URL` es permisivo: "http:///ruta" lo lee como host "ruta". Exigimos
  // que haya un host explícito justo después de "//".
  if (!/^[a-z][a-z0-9+.-]*:\/\/[^/?#\\]/i.test(text)) {
    return invalid(raw, "The URL is missing a hostname.");
  }

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return invalid(raw, "The URL is invalid.");
  }
  if (url.hostname === "")
    return invalid(raw, "The URL is missing a hostname.");

  if (isMegaHost(url.hostname)) {
    if (scheme !== "http" && scheme !== "https") {
      return invalid(raw, "MEGA links must use http or https.");
    }
    return { kind: "mega", engine: "mega", raw, url: url.href };
  }

  if (
    (scheme === "http" || scheme === "https") &&
    ["dropbox.com", "www.dropbox.com"].includes(url.hostname) &&
    /^\/(s|scl\/fi)\//.test(url.pathname)
  )
    url.searchParams.set("dl", "1");

  if (
    (scheme === "http" || scheme === "https") &&
    hasTorrentExtension(url.pathname)
  ) {
    return {
      kind: "torrent",
      engine: "aria2",
      raw,
      source: "url",
      location: url.href,
    };
  }

  if (
    (scheme === "http" || scheme === "https") &&
    MEDIA_HOSTS.some(
      (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
    )
  ) {
    return { kind: "media", engine: "media", raw, url: url.href };
  }

  return {
    kind: scheme as HttpLink["kind"],
    engine: "aria2",
    raw,
    url: url.href,
  };
}

/**
 * Clasifica la entrada del usuario.
 *
 * Reglas, por orden:
 *  1. `magnet:` → magnet (se valida el info hash).
 *  2. `mega://` → MEGA.
 *  3. `http(s)`, `ftp`, `sftp` → URL; si el host es de MEGA → MEGA; si http(s)
 *     apunta a un `.torrent` → torrent remoto.
 *  4. Cualquier otro esquema (de 2+ letras) → no soportado.
 *  5. Sin esquema y acabado en `.torrent` → fichero torrent local.
 *  6. Cualquier otra cosa → inválido.
 */
export function parseLink(input: string): ParsedLink {
  const raw = input;
  const text = clean(input);
  if (text === "") return invalid(raw, "Enter a download link.");

  const schemeMatch = SCHEME_RE.exec(text);
  if (schemeMatch?.[1]) {
    const scheme = schemeMatch[1].toLowerCase();

    if (scheme === "video") {
      const videoUrl = text.slice("video:".length);
      const nestedScheme = /^(https?):\/\//i.exec(videoUrl)?.[1]?.toLowerCase();
      if (!nestedScheme)
        return invalid(raw, "Video downloads require an http or https URL.");
      const nested = parseWebUrl(raw, videoUrl, nestedScheme);
      if (
        nested.kind !== "http" &&
        nested.kind !== "https" &&
        nested.kind !== "media"
      )
        return invalid(raw, "Video downloads require an http or https URL.");
      return { kind: "media", engine: "media", raw, url: nested.url };
    }

    if (scheme === "magnet") return parseMagnet(raw, text);

    if (scheme === "mega") {
      if (!/^mega:\/\/\S+$/i.test(text))
        return invalid(raw, "The mega:// link is invalid.");
      return { kind: "mega", engine: "mega", raw, url: text };
    }

    if (WEB_SCHEMES.has(scheme)) return parseWebUrl(raw, text, scheme);

    return {
      kind: "unsupported",
      raw,
      scheme,
      reason: `The "${scheme}" protocol is not supported.`,
    };
  }

  if (hasTorrentExtension(text)) {
    return {
      kind: "torrent",
      engine: "aria2",
      raw,
      source: "file",
      location: text,
    };
  }

  return invalid(raw, "Expected a URL, a magnet link or a .torrent file.");
}
