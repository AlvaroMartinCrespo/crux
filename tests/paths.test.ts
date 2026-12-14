import { describe, expect, it } from "vitest";
import {
  getConfigDir,
  getConfigFilePath,
  getDownloadsDir,
  parseXdgDownloadDir,
  resolveDownloadDir,
  resolveTorrentDir,
  type PathEnv,
} from "../src/config/index.js";

function makeEnv(
  overrides: Partial<PathEnv> & { files?: Record<string, string> },
): PathEnv {
  const { files = {}, ...rest } = overrides;
  return {
    platform: "linux",
    env: {},
    homeDir: "/home/ana",
    readTextFile: (p) => files[p] ?? null,
    ...rest,
  };
}

describe("parseXdgDownloadDir", () => {
  it("expande $HOME", () => {
    expect(
      parseXdgDownloadDir('XDG_DOWNLOAD_DIR="$HOME/Descargas"\n', "/home/ana"),
    ).toBe("/home/ana/Descargas");
  });

  it("acepta rutas absolutas y comentarios alrededor", () => {
    const content =
      '# comentario\nXDG_DESKTOP_DIR="$HOME/Escritorio"\nXDG_DOWNLOAD_DIR="/data/dl/"\n';
    expect(parseXdgDownloadDir(content, "/home/ana")).toBe("/data/dl");
  });

  it("devuelve null si no está definida", () => {
    expect(
      parseXdgDownloadDir('XDG_MUSIC_DIR="$HOME/Música"', "/home/ana"),
    ).toBeNull();
  });

  it("devuelve null si apunta al propio HOME (carpeta desactivada)", () => {
    expect(
      parseXdgDownloadDir('XDG_DOWNLOAD_DIR="$HOME/"', "/home/ana"),
    ).toBeNull();
    expect(
      parseXdgDownloadDir('XDG_DOWNLOAD_DIR="$HOME"', "/home/ana"),
    ).toBeNull();
  });

  it("devuelve null si la ruta no es absoluta", () => {
    expect(
      parseXdgDownloadDir('XDG_DOWNLOAD_DIR="Descargas"', "/home/ana"),
    ).toBeNull();
  });
});

describe("getDownloadsDir", () => {
  it("macOS: ~/Downloads", () => {
    expect(
      getDownloadsDir(makeEnv({ platform: "darwin", homeDir: "/Users/ana" })),
    ).toBe("/Users/ana/Downloads");
  });

  it("Linux: usa user-dirs.dirs si existe", () => {
    const env = makeEnv({
      files: {
        "/home/ana/.config/user-dirs.dirs":
          'XDG_DOWNLOAD_DIR="$HOME/Descargas"',
      },
    });
    expect(getDownloadsDir(env)).toBe("/home/ana/Descargas");
  });

  it("Linux: respeta XDG_CONFIG_HOME", () => {
    const env = makeEnv({
      env: { XDG_CONFIG_HOME: "/cfg" },
      files: {
        "/cfg/user-dirs.dirs": 'XDG_DOWNLOAD_DIR="$HOME/Telechargements"',
      },
    });
    expect(getDownloadsDir(env)).toBe("/home/ana/Telechargements");
  });

  it("Linux: vuelve a ~/Downloads sin user-dirs.dirs", () => {
    expect(getDownloadsDir(makeEnv({}))).toBe("/home/ana/Downloads");
  });

  it("Linux: ignora XDG_CONFIG_HOME relativo", () => {
    const env = makeEnv({
      env: { XDG_CONFIG_HOME: "relativo" },
      files: { "/home/ana/.config/user-dirs.dirs": 'XDG_DOWNLOAD_DIR="/dl"' },
    });
    expect(getDownloadsDir(env)).toBe("/dl");
  });

  it("Windows: %USERPROFILE%\\Downloads", () => {
    const env = makeEnv({
      platform: "win32",
      homeDir: "C:\\Users\\ana",
      env: { USERPROFILE: "D:\\Perfil" },
    });
    expect(getDownloadsDir(env)).toBe("D:\\Perfil\\Downloads");
  });

  it("Windows: usa el home si falta USERPROFILE", () => {
    const env = makeEnv({ platform: "win32", homeDir: "C:\\Users\\ana" });
    expect(getDownloadsDir(env)).toBe("C:\\Users\\ana\\Downloads");
  });

  it("otros sistemas (freebsd): ~/Downloads", () => {
    expect(getDownloadsDir(makeEnv({ platform: "freebsd" }))).toBe(
      "/home/ana/Downloads",
    );
  });
});

describe("resolveDownloadDir / resolveTorrentDir", () => {
  const env = makeEnv({ platform: "darwin", homeDir: "/Users/ana" });

  it("usa la carpeta configurada si existe", () => {
    expect(resolveDownloadDir({ downloadDir: "/tmp/dl" }, env)).toBe("/tmp/dl");
  });

  it("usa Descargas del sistema si downloadDir es null", () => {
    expect(resolveDownloadDir({ downloadDir: null }, env)).toBe(
      "/Users/ana/Downloads",
    );
  });

  it("torrents: carpeta propia, o la de descargas si es null", () => {
    expect(
      resolveTorrentDir({ downloadDir: "/dl", torrentDir: "/tor" }, env),
    ).toBe("/tor");
    expect(
      resolveTorrentDir({ downloadDir: "/dl", torrentDir: null }, env),
    ).toBe("/dl");
    expect(
      resolveTorrentDir({ downloadDir: null, torrentDir: null }, env),
    ).toBe("/Users/ana/Downloads");
  });
});

describe("getConfigDir / getConfigFilePath", () => {
  it("Linux/macOS: ~/.config/crux/config.json", () => {
    expect(getConfigFilePath(makeEnv({}))).toBe(
      "/home/ana/.config/crux/config.json",
    );
  });

  it("respeta XDG_CONFIG_HOME", () => {
    expect(getConfigDir(makeEnv({ env: { XDG_CONFIG_HOME: "/cfg" } }))).toBe(
      "/cfg/crux",
    );
  });

  it("Windows: %APPDATA%\\crux", () => {
    const env = makeEnv({
      platform: "win32",
      homeDir: "C:\\Users\\ana",
      env: { APPDATA: "C:\\Users\\ana\\AppData\\Roaming" },
    });
    expect(getConfigFilePath(env)).toBe(
      "C:\\Users\\ana\\AppData\\Roaming\\crux\\config.json",
    );
  });

  it("CRUX_CONFIG_DIR tiene prioridad", () => {
    expect(getConfigDir(makeEnv({ env: { CRUX_CONFIG_DIR: "/mi/cfg" } }))).toBe(
      "/mi/cfg",
    );
  });

  it("ignora CRUX_CONFIG_DIR relativo", () => {
    expect(getConfigDir(makeEnv({ env: { CRUX_CONFIG_DIR: "rel" } }))).toBe(
      "/home/ana/.config/crux",
    );
  });
});
