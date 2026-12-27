import { describe, expect, it } from "vitest";
import {
  isDownloadable,
  normalizeTargetInput,
  parseLink,
  splitTargetLines,
  usesAria2,
  usesTorrentDirectory,
  type DownloadableLink,
} from "../src/utils/link-parser.js";

const HEX = "0123456789abcdef0123456789abcdef01234567";
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

describe("parseLink: URLs convencionales", () => {
  it.each(["http", "https", "ftp", "sftp"] as const)(
    "clasifica %s",
    (scheme) => {
      const link = parseLink(`${scheme}://example.com/archivo.zip`);
      expect(link).toMatchObject({
        kind: scheme,
        engine: "aria2",
        url: `${scheme}://example.com/archivo.zip`,
      });
    },
  );

  it("normaliza la URL y conserva el texto original en raw", () => {
    const link = parseLink("HTTPS://Example.COM");
    expect(link).toMatchObject({ kind: "https", url: "https://example.com/" });
    expect(link.raw).toBe("HTTPS://Example.COM");
  });

  it("acepta puerto, credenciales y query", () => {
    const link = parseLink("ftp://user:pass@host.test:2121/a/b.iso?x=1");
    expect(link.kind).toBe("ftp");
  });

  it("ignora espacios y comillas alrededor", () => {
    expect(parseLink('  "https://example.com/a.zip"  ').kind).toBe("https");
    expect(parseLink("'https://example.com/a.zip'").kind).toBe("https");
  });

  it("rechaza espacios dentro de la URL", () => {
    expect(parseLink("https://example.com/mi archivo.zip").kind).toBe(
      "invalid",
    );
  });

  it("rechaza URLs sin host", () => {
    expect(parseLink("https://").kind).toBe("invalid");
    expect(parseLink("http:///ruta").kind).toBe("invalid");
  });
});

describe("parseLink: magnet", () => {
  it("extrae info hash hex en minúsculas, nombre y trackers", () => {
    const uri = `magnet:?xt=urn:btih:${HEX.toUpperCase()}&dn=Fedora%20Live&tr=udp%3A%2F%2Ft1.test%3A80&tr=udp%3A%2F%2Ft2.test%3A80`;
    expect(parseLink(uri)).toEqual({
      kind: "magnet",
      engine: "aria2",
      raw: uri,
      uri,
      infoHash: HEX,
      displayName: "Fedora Live",
      trackers: ["udp://t1.test:80", "udp://t2.test:80"],
    });
  });

  it("acepta info hash en base32", () => {
    const link = parseLink(`magnet:?xt=urn:btih:${BASE32.toLowerCase()}`);
    expect(link).toMatchObject({
      kind: "magnet",
      infoHash: BASE32,
      trackers: [],
    });
  });

  it("acepta BitTorrent v2 (btmh)", () => {
    const hash = "a".repeat(64);
    expect(parseLink(`magnet:?xt=urn:btmh:1220${hash}`)).toMatchObject({
      kind: "magnet",
      infoHash: hash,
    });
  });

  it("es insensible a mayúsculas en el esquema", () => {
    expect(parseLink(`MAGNET:?xt=urn:btih:${HEX}`).kind).toBe("magnet");
  });

  it("busca el hash válido entre varios xt", () => {
    expect(
      parseLink(`magnet:?xt=urn:sha1:zzz&xt=urn:btih:${HEX}`),
    ).toMatchObject({
      infoHash: HEX,
    });
  });

  it("no incluye displayName si dn está vacío", () => {
    expect(parseLink(`magnet:?xt=urn:btih:${HEX}&dn=`)).not.toHaveProperty(
      "displayName",
    );
  });

  it.each([
    ["sin parámetros", "magnet:"],
    ["sin interrogante", "magnet:xt=urn:btih:" + HEX],
    ["vacío tras ?", "magnet:?"],
    ["sin xt", "magnet:?dn=algo"],
    ["hash demasiado corto", "magnet:?xt=urn:btih:abc123"],
    ["hash con caracteres no hex", `magnet:?xt=urn:btih:${"z".repeat(40)}`],
  ])("rechaza magnet %s", (_nombre, uri) => {
    expect(parseLink(uri).kind).toBe("invalid");
  });
});

describe("parseLink: torrent", () => {
  it("detecta un fichero .torrent local", () => {
    expect(parseLink("archivo.torrent")).toMatchObject({
      kind: "torrent",
      engine: "aria2",
      source: "file",
      location: "archivo.torrent",
    });
  });

  it("acepta rutas relativas, absolutas, con espacios y extensión en mayúsculas", () => {
    expect(parseLink("./dir/Mi Archivo.TORRENT")).toMatchObject({
      source: "file",
    });
    expect(parseLink("/home/ana/x.torrent")).toMatchObject({ source: "file" });
    expect(parseLink("~/Descargas/x.torrent")).toMatchObject({
      source: "file",
    });
  });

  it("acepta rutas de Windows sin confundir la unidad con un esquema", () => {
    expect(parseLink("C:\\Users\\ana\\x.torrent")).toMatchObject({
      kind: "torrent",
      source: "file",
      location: "C:\\Users\\ana\\x.torrent",
    });
  });

  it("detecta una URL http(s) que apunta a un .torrent", () => {
    expect(
      parseLink("https://example.com/dist/x.torrent?token=1"),
    ).toMatchObject({
      kind: "torrent",
      source: "url",
      location: "https://example.com/dist/x.torrent?token=1",
    });
  });

  it("un .torrent por ftp se trata como URL normal", () => {
    expect(parseLink("ftp://example.com/x.torrent").kind).toBe("ftp");
  });

  it("no confunde nombres que solo contienen 'torrent'", () => {
    expect(parseLink("https://example.com/torrent.zip").kind).toBe("https");
    expect(parseLink("torrent.zip").kind).toBe("invalid");
  });
});

describe("parseLink: MEGA", () => {
  it.each([
    "https://mega.nz/file/AbCdEf12#KeyKeyKey",
    "https://mega.nz/folder/AbCdEf12#KeyKeyKey",
    "https://mega.nz/#!AbCdEf12!KeyKeyKey",
    "https://www.mega.nz/file/x#y",
    "https://mega.co.nz/#!x!y",
    "http://MEGA.NZ/file/x#y",
  ])("clasifica %s", (url) => {
    expect(parseLink(url)).toMatchObject({ kind: "mega", engine: "mega" });
  });

  it("acepta el esquema mega://", () => {
    expect(parseLink("mega://enc?abc")).toMatchObject({
      kind: "mega",
      engine: "mega",
    });
  });

  it("rechaza mega:// vacío", () => {
    expect(parseLink("mega://").kind).toBe("invalid");
  });

  it("no confunde dominios parecidos", () => {
    expect(parseLink("https://notmega.nz/file/x").kind).toBe("https");
    expect(parseLink("https://mega.nz.evil.test/file/x").kind).toBe("https");
  });

  it("MEGA solo por http(s)", () => {
    expect(parseLink("ftp://mega.nz/file/x").kind).toBe("invalid");
  });
});

describe("parseLink: video pages", () => {
  it("supports explicit media routing and public cloud file links", () => {
    expect(parseLink("video:https://example.com/watch/1")).toMatchObject({
      kind: "media",
      engine: "media",
      url: "https://example.com/watch/1",
    });
    expect(parseLink("video:video:https://example.com/watch/1").kind).toBe(
      "invalid",
    );
    expect(parseLink("https://drive.google.com/file/d/example/view").kind).toBe(
      "media",
    );
    expect(
      parseLink("https://www.dropbox.com/s/abc/file.zip?dl=0"),
    ).toMatchObject({
      engine: "aria2",
      url: "https://www.dropbox.com/s/abc/file.zip?dl=1",
    });
  });
  it.each([
    "https://www.youtube.com/watch?v=example",
    "https://youtu.be/example",
    "https://m.youtube.com/shorts/example",
    "https://vimeo.com/123456",
  ])("routes %s to the media adapter", (url) => {
    expect(parseLink(url)).toMatchObject({
      kind: "media",
      engine: "media",
      url,
    });
  });

  it("does not route lookalike domains to the media adapter", () => {
    expect(parseLink("https://youtube.com.evil.test/watch?v=x").kind).toBe(
      "https",
    );
    expect(parseLink("https://notyoutube.com/video").kind).toBe("https");
  });
});

describe("parseLink: public file hosts", () => {
  it.each([
    ["https://gofile.io/d/AbCd12", "gofile.io"],
    ["https://www.gofile.io/d/AbCd12", "gofile.io"],
    ["https://1fichier.com/?abc123", "1fichier.com"],
    ["https://www.mediafire.com/file/abc/name.zip/file", "mediafire.com"],
    ["https://pixeldrain.com/u/AbCd12", "pixeldrain.com"],
    [
      "https://sourceforge.net/projects/x/files/y.zip/download",
      "sourceforge.net",
    ],
  ])("routes %s to the host resolver", (url, host) => {
    expect(parseLink(url)).toMatchObject({
      kind: "host",
      engine: "host",
      url,
      host,
    });
  });

  it("does not route lookalike host domains or FTP", () => {
    expect(parseLink("https://gofile.io.evil.test/d/x").kind).toBe("https");
    expect(parseLink("https://notmediafire.com/file/x").kind).toBe("https");
    expect(parseLink("ftp://gofile.io/d/x").kind).toBe("ftp");
  });
});

describe("parseLink: multi-part bundles", () => {
  it("groups newline-separated links into one bundle", () => {
    const target =
      "https://host.test/archive.part1.rar\nhttps://host.test/archive.part2.rar\n";
    expect(parseLink(target)).toMatchObject({
      kind: "bundle",
      engine: "multi",
      parts: [
        { kind: "https", url: "https://host.test/archive.part1.rar" },
        { kind: "https", url: "https://host.test/archive.part2.rar" },
      ],
    });
  });

  it("supports mixed engines in one bundle", () => {
    const link = parseLink(
      [
        "https://mega.nz/file/example#key",
        "https://gofile.io/d/abc",
        "magnet:?xt=urn:btih:" + HEX,
      ].join("\n"),
    );
    expect(link).toMatchObject({
      kind: "bundle",
      parts: [{ engine: "mega" }, { engine: "host" }, { engine: "aria2" }],
    });
    expect(link.kind === "bundle" && usesTorrentDirectory(link)).toBe(true);
    expect(link.kind === "bundle" && usesAria2(link)).toBe(true);
    expect(
      parseLink("https://mega.nz/file/example#key") as DownloadableLink,
    ).toMatchObject({ engine: "mega" });
    expect(
      usesAria2(
        parseLink("https://mega.nz/file/example#key") as DownloadableLink,
      ),
    ).toBe(false);
    expect(
      usesAria2(parseLink("https://gofile.io/d/abc") as DownloadableLink),
    ).toBe(true);
  });

  it("reports the invalid part number and rejects nesting", () => {
    expect(parseLink("https://host.test/a.zip\nhola").kind).toBe("invalid");
    expect(parseLink("https://host.test/a.zip\nhola")).toMatchObject({
      reason: expect.stringContaining("Link 2:"),
    });
  });

  it("normalizes whitespace-separated links only when the text is not one link", () => {
    expect(
      normalizeTargetInput(
        "https://host.test/a.part1.rar https://host.test/a.part2.rar",
      ),
    ).toBe("https://host.test/a.part1.rar\nhttps://host.test/a.part2.rar");
    expect(normalizeTargetInput("My File.torrent")).toBe("My File.torrent");
    expect(splitTargetLines("\n a \r\n\r\nb \n")).toEqual(["a", "b"]);
  });
});

describe("parseLink: otros casos", () => {
  it("protocolos no soportados", () => {
    expect(parseLink("gopher://example.com/x")).toMatchObject({
      kind: "unsupported",
      scheme: "gopher",
    });
    expect(parseLink("file:///etc/passwd").kind).toBe("unsupported");
  });

  it.each(["", "   ", '""'])("entrada vacía %j", (input) => {
    expect(parseLink(input).kind).toBe("invalid");
  });

  it.each(["archivo.zip", "example.com/archivo.zip", "hola mundo"])(
    "texto sin esquema ni .torrent: %s",
    (input) => {
      expect(parseLink(input).kind).toBe("invalid");
    },
  );
});

describe("isDownloadable", () => {
  it("distingue lo descargable de lo inválido o no soportado", () => {
    expect(isDownloadable(parseLink("https://example.com/a.zip"))).toBe(true);
    expect(isDownloadable(parseLink(`magnet:?xt=urn:btih:${HEX}`))).toBe(true);
    expect(isDownloadable(parseLink("a.torrent"))).toBe(true);
    expect(isDownloadable(parseLink("https://mega.nz/file/x#y"))).toBe(true);
    expect(isDownloadable(parseLink("gopher://x"))).toBe(false);
    expect(isDownloadable(parseLink(""))).toBe(false);
  });
});
