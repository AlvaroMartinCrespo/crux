/**
 * Clasificación de la entrada del usuario (SPEC §2.1).
 *
 * `parseLink` recibe el texto tal cual lo escribió el usuario (`crux <target>`)
 * y decide qué tipo de descarga es y qué motor debe gestionarla. No hace
 * ninguna petición de red ni toca el disco: solo analiza texto.
 */

/** Motor que debe encargarse de la descarga. */
export type EngineId = "aria2" | "mega";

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
  HttpLink | MagnetLink | TorrentLink | MegaLink | UnsupportedLink | InvalidLink;

/** Resultado válido: algo que CRUX sabe descargar. */
export type DownloadableLink = HttpLink | MagnetLink | TorrentLink | MegaLink;

export function isDownloadable(link: ParsedLink): link is DownloadableLink {
  return link.kind !== "invalid" && link.kind !== "unsupported";
}

const MEGA_HOSTS = new Set(["mega.nz", "mega.co.nz", "mega.io"]);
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
    if ((first === '"' || first === "'") && first === last) text = text.slice(1, -1).trim();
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
  if (!text.includes("?") || query === "") return invalid(raw, "El enlace magnet está vacío");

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
        ? "El enlace magnet no contiene el parámetro xt (info hash)"
        : "El info hash del enlace magnet no es válido",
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
  if (/\s/.test(text) || [...text].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) {
    return invalid(raw, "La URL contiene espacios o caracteres de control");
  }

  // `new URL` es permisivo: "http:///ruta" lo lee como host "ruta". Exigimos
  // que haya un host explícito justo después de "//".
  if (!/^[a-z][a-z0-9+.-]*:\/\/[^/?#\\]/i.test(text)) {
    return invalid(raw, "La URL no tiene nombre de host");
  }

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return invalid(raw, "La URL no es válida");
  }
  if (url.hostname === "") return invalid(raw, "La URL no tiene nombre de host");

  if (isMegaHost(url.hostname)) {
    if (scheme !== "http" && scheme !== "https") {
      return invalid(raw, "Los enlaces de MEGA deben usar http o https");
    }
    return { kind: "mega", engine: "mega", raw, url: url.href };
  }

  if ((scheme === "http" || scheme === "https") && hasTorrentExtension(url.pathname)) {
    return { kind: "torrent", engine: "aria2", raw, source: "url", location: url.href };
  }

  return { kind: scheme as HttpLink["kind"], engine: "aria2", raw, url: url.href };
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
  if (text === "") return invalid(raw, "La entrada está vacía");

  const schemeMatch = SCHEME_RE.exec(text);
  if (schemeMatch?.[1]) {
    const scheme = schemeMatch[1].toLowerCase();

    if (scheme === "magnet") return parseMagnet(raw, text);

    if (scheme === "mega") {
      if (!/^mega:\/\/\S+$/i.test(text)) return invalid(raw, "El enlace mega:// no es válido");
      return { kind: "mega", engine: "mega", raw, url: text };
    }

    if (WEB_SCHEMES.has(scheme)) return parseWebUrl(raw, text, scheme);

    return {
      kind: "unsupported",
      raw,
      scheme,
      reason: `El protocolo "${scheme}" no está soportado`,
    };
  }

  if (hasTorrentExtension(text)) {
    return { kind: "torrent", engine: "aria2", raw, source: "file", location: text };
  }

  return invalid(raw, "No es una URL, un enlace magnet ni un fichero .torrent");
}
