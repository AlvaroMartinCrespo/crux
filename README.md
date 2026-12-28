<div align="center">

# CRUX

**Everything you download, one terminal.**

A fast, accessible terminal download manager for direct files, torrents, public MEGA shares, videos and popular file hosts. One background daemon keeps transfers moving while you use any number of dashboards or scripts.

[![Node.js](https://img.shields.io/badge/Node.js-22.22.2%2B%20%7C%2024.15%2B%20%7C%2026%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-4C8BF5)](#quick-start)
[![License](https://img.shields.io/badge/license-MIT-22C55E)](LICENSE)

</div>

---

**Explore:** [Features](#features) · [Preview](#preview) · [Quick Start](#quick-start) · [Usage](#usage) · [Dashboard](#dashboard) · [Automatic Extraction](#automatic-extraction) · [Background Service](#background-service) · [Settings](#settings) · [Current Limits](#current-limits) · [Development](#development)

## Features

- **One daemon, many clients.** Start downloads from the TUI, CLI or scripts and reconnect from another terminal without interrupting active transfers.
- **Many sources, one queue.** HTTP/HTTPS, FTP/SFTP, torrents, magnets, public MEGA shares, video pages through `yt-dlp`, and host resolvers for Gofile, 1fichier, MediaFire, Pixeldrain and SourceForge.
- **Multi-part and bundles.** Group several links or split archives into one tracked download; split RAR volumes are extracted only when all volumes are ready.
- **Automatic extraction with live progress.** Completed archives are extracted in the background to `.extracted` folders, with a progress bar and percentage in the dashboard. Extraction failures are logged without changing the download from `completed` to `failed`.
- **Safe by default.** Archive extraction validates paths, rejects links and special files, uses private staging and never overwrites existing files.
- **Accessible terminal UI.** Full-screen responsive layout, clear focus markers, text and symbols alongside color, semantic labels for screen readers, plain output and JSON for automation.
- **Thoughtful cleanup.** Delete downloaded files while keeping extracted folders, or remove history without touching files. Destructive actions always ask for confirmation.
- **Durable state.** SQLite stores history, file progress and destinations; interrupted transfers recover as paused and can be resumed.

## Preview

```text
╭──────────────────────────────────────────────────────────────────────────────────────────────────╮
│ ◆ CRUX / DOWNLOADS                                            ● 1 active  ○ 0 queued  12.0 MiB/s │
╰──────────────────────────────────────────────────────────────────────────────────────────────────╯
  ALL 3   ACTIVE 1   QUEUED 0   PAUSED 1   COMPLETED 1   FAILED 0
╭──────────────────────────────────────────────────────────────────────────────────────────────────╮
│     # NAME                           PROGRESS              SPEED       ETA    STATUS             │
│ > #1  Example.Game.part1.rar        [######--------]  44% 12.0 MiB/s  7m 26s ● ACTIVE            │
│   #2  Archive.zip                   [#######-------]  50% 0 B/s       --     ◐ PAUSED            │
│   #3  Photo pack.zip                [#########-----]  67% 0 B/s       --     ◐ EXTRACTING 67%    │
╰──────────────────────────────────────────────────────────────────────────────────────────────────╯
────────────────────────────────────────────────────────────────────────────────────────────────────
 ● 1 active  ○ 0 queued  ✓ 1 completed  ✕ 0 failed                                        12.0 MiB/s
 ↑↓ Select  Tab/←→ Filter  Enter Details  Space Pause/Resume  A Actions  D Delete
 N New  M Multi-part  S Settings  W Delete all  ? Help  Q Quit
```

The dashboard uses the full terminal with a clean alternate screen, adapts to narrow widths and keeps every status readable without relying on color alone.

## Quick Start

Use a supported Node.js release: **22.22.2+ within Node 22, 24.15.0+ within Node 24, or Node 26+**. Node 24 LTS is recommended.

### Automatic installation

The installer works on **macOS, Linux and Windows**. It downloads or updates CRUX, installs its dependencies, builds it, adds the `crux` command to your user PATH and checks that the command runs. It does **not** need `sudo` or administrator rights.

**macOS / Linux**

```sh
curl -fsSL https://raw.githubusercontent.com/AlvaroMartinCrespo/crux/main/install.sh | sh
```

Or run the installer from a cloned repository:

```sh
git clone https://github.com/AlvaroMartinCrespo/crux.git
cd crux
chmod +x install.sh
./install.sh
```

**Windows (PowerShell)**

```powershell
irm https://raw.githubusercontent.com/AlvaroMartinCrespo/crux/main/install.ps1 | iex
```

Or from a cloned repository:

```powershell
git clone https://github.com/AlvaroMartinCrespo/crux.git
cd crux
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

You can also double-click `install.cmd` inside the cloned folder.

What the installer does:

1. Verifies Node.js and npm (and warns if your Node.js version is outside the recommended range).
2. On a new machine, downloads CRUX into `~/.local/share/crux` on macOS/Linux or `%LOCALAPPDATA%\Crux\source` on Windows. Running the installer again updates that copy.
3. Runs `npm ci` and `npm run build` (the build also marks the CLI as executable).
4. Installs the `crux` command inside a user folder, without global permissions: `~/.local/bin/crux` on macOS/Linux or `%LOCALAPPDATA%\Crux\crux.cmd` on Windows.
5. Adds that folder to `PATH` in your shell profile (`~/.zshrc`, `~/.bashrc`, `~/.profile` or fish config) or to your Windows user `PATH`.
6. Runs `crux --version` to confirm the installation.

Close and reopen the terminal, then run:

```sh
crux doctor
```

`crux doctor` checks the optional download tools (`aria2`, `yt-dlp`, `ffmpeg`, `7-Zip`) and tells you how to install any that are missing. The CRUX installer itself only installs CRUX and never installs system packages or asks for administrator access.

Optional installer flags: `--source <folder>` (build from a specific checkout), `--install-dir <folder>` (where the downloaded source lives), `--prefix <folder>` (user prefix for the executable) and `--no-path` (do not modify `PATH`). The equivalent environment variables are `CRUX_SOURCE_DIR`, `CRUX_INSTALL_DIR`, `CRUX_PREFIX` and `CRUX_NO_PATH=1`.

### Manual installation

If you prefer to install it yourself:

```sh
git clone https://github.com/AlvaroMartinCrespo/crux.git
cd crux
npm ci
npm run build
npm install -g .
crux doctor
```

There is no published npm release or official Homebrew tap yet. To run without installing globally, use `node dist/cli/index.js` instead of `crux`.

### Download Tools

Public MEGA files and folders use the built-in `megajs` adapter. Other features use optional tools available on `PATH`:

| Tool                                       | Used for                                                |
| ------------------------------------------ | ------------------------------------------------------- |
| [aria2](https://aria2.github.io/)          | HTTP/HTTPS, FTP/SFTP, torrents and magnets              |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | YouTube and other supported video or public cloud pages |
| [FFmpeg](https://ffmpeg.org/)              | Merging separate high-quality video and audio tracks    |
| [7-Zip](https://www.7-zip.org/)            | Listing and extracting archives and ISO images          |

Install them with your package manager:

```sh
# macOS (Homebrew)
brew install aria2 yt-dlp ffmpeg sevenzip

# Debian/Ubuntu
sudo apt install aria2 ffmpeg 7zip pipx
pipx install yt-dlp

# Windows (PowerShell)
winget install aria2.aria2
winget install yt-dlp.yt-dlp
winget install Gyan.FFmpeg
winget install 7zip.7zip
```

On older Linux distributions, the 7-Zip package may be called `p7zip-full`; prefer a current 7-Zip release. CRUX also checks standard installation folders such as `C:\Program Files\7-Zip` on Windows and `/opt/homebrew/bin` or `/usr/bin` on macOS/Linux when 7-Zip is not on `PATH`. Restart the terminal after installing tools.

`crux doctor` reports what is ready, what is missing and how to install it. CRUX never requires administrator access to run and never installs system tools automatically.

## Usage

Quote links containing `&`, `?`, `#` or other shell-sensitive characters.

```sh
# Direct file
crux "https://example.com/file.zip"

# Choose a destination
crux "https://example.com/file.iso" -o ./downloads

# Torrent file or magnet
crux ./distribution.torrent
crux "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567"

# Public MEGA share
crux "https://mega.nz/file/FILE_ID#DECRYPTION_KEY"

# Supported video page
crux "https://www.youtube.com/watch?v=VIDEO_ID"

# Supported file host
crux "https://gofile.io/d/CONTENT_ID"
crux "https://1fichier.com/?FILE_ID"
crux "https://www.mediafire.com/file/.../file.zip/file"
crux "https://pixeldrain.com/u/FILE_ID"

# Several links as one multi-part download
crux "https://host/a.part1.rar" "https://host/a.part2.rar" "https://host/a.part3.rar"

# Add without opening the dashboard
crux "https://example.com/file.zip" --background
```

MEGA examples need a real public link, including its decryption key. Public folder links are also supported. YouTube, Vimeo, Twitch, Dailymotion, SoundCloud and public Google Drive file pages are routed to `yt-dlp`. Public Dropbox file shares are converted to download links. For another site supported by `yt-dlp`, select it explicitly:

```sh
crux --video "https://supported-site.example/video"
```

This is not a promise that every hosting service or arbitrary web page can be downloaded. Private content, expired links, quotas, login requirements, DRM and service restrictions still apply. Only download content you are authorized to save.

## Dashboard

Run `crux` without a link to open the interactive dashboard. It provides state filters, progress bars, speeds, ETAs, details, torrent file progress, peer counts, settings, archive inspection and contextual actions.

| Key               | Action                                                            |
| ----------------- | ----------------------------------------------------------------- |
| `↑` / `↓`         | Select a download, menu item or file row                          |
| `Tab` / `←` / `→` | Change state filter                                               |
| `Enter`           | Open details or choose a menu item                                |
| `Space`           | Pause, resume or retry the selected transfer                      |
| `N`               | Add a download and choose its folder                              |
| `M`               | Add a multi-part download step by step                            |
| `A`               | Open details, folder, copy, queue, archive and extraction actions |
| `D`               | Delete options: delete everything or remove from list only        |
| `W`               | Delete everything: stop, remove file from folder and list entry   |
| `S`               | Edit settings with friendly labels and hints                      |
| `?`               | Open the scrollable keyboard and accessibility reference          |
| `Escape`          | Return, cancel a dialog or abort interactive extraction           |
| `Q` / `Ctrl+C`    | Close the dashboard                                               |

### Delete Options

- **`W` — Delete everything:** asks for confirmation, stops the download if needed, deletes the tracked file from its folder and removes the entry from the list.
- **`D` — Delete menu:**
  - **Delete everything (file and list):** same as `W`, with confirmation.
  - **Remove from list only (keep file):** stops the download if needed and removes the entry from the list without deleting the file from its folder.

Deletion requires confirmation. File deletion only targets paths reported by the engine; it never recursively deletes the destination folder, keeps `.extracted` folders intact and never follows symlinks.

### Screen Readers and Accessibility

- Status is always written as text plus a distinct symbol; color is reinforcement, not the only signal.
- Focus is always marked with `>`, and selected menus use both weight and color.
- **Extract / descomprimir archive(s)** starts extraction from the daemon and shows live progress.
- `INK_SCREEN_READER=true crux` enables Ink's screen-reader mode. Rows, filters, menus, settings and inputs expose semantic labels instead of decorative borders and progress art.
- `--plain` produces stable text without animation, raw keyboard handling or ANSI escapes. It is selected automatically when output is redirected or the terminal is not interactive.
- `--json` emits one machine-readable snapshot without opening the dashboard.

```sh
crux --plain
crux "https://example.com/file.zip" --plain
crux list --json
crux details 1 --json
crux doctor --json
```

## Automatic Extraction

Automatic extraction is **on by default** (`autoExtract: true`).

- Completed archives are extracted to a separate `<archive>.extracted` folder without overwriting existing files.
- Each completed archive is extracted as soon as its own files are complete, without waiting for unrelated downloads in the same batch.
- Split archives wait only until all volumes of that same archive are complete.
- The dashboard shows a live extraction progress bar and percentage in the main list and in details.
- Actions includes **Extract / descomprimir archive(s)** for manual extraction.
- Extraction errors are logged to history without changing the download from `completed` to `failed`.
- The daemon reports live extraction snapshots separately, keeping the download record model flat and simple.

Extraction validates member names, rejects links and special files, uses private staging, checks actual output, and copies files exclusively. It refuses overwrites, nonportable paths, more than 100,000 listed members, or declared expanded data beyond the safe limit: **at least 20 GiB, up to four times the packed archive size and capped at 256 GiB**. Keep 7-Zip up to date; these checks are not a replacement for an OS sandbox when handling hostile archives.

### Archives CLI

```sh
crux archive list ./archive.zip
crux archive list ./archive.zip --json
crux archive extract ./archive.zip
crux archive extract ./archive.zip --here
crux archive extract ./archive.zip -o ./unpacked --file docs/readme.txt
crux archive mount ./image.iso
```

Listing and extraction use system 7-Zip (`7zz`, `7z` or `7za`). Recognized formats include ZIP, RAR, 7z, TAR, GZIP, BZIP2, XZ and ISO. Compressed TAR archives may require extracting the compression layer and then the TAR. Read-only ISO mounting currently uses macOS `hdiutil`; other platforms can extract ISO contents.

## Background Service

```sh
crux daemon start
crux daemon status
crux daemon stop
crux daemon restart
```

The service starts automatically, uses a Unix socket on macOS/Linux or a Windows named pipe, and authenticates clients with a private local token. An exclusive lock prevents concurrent terminals from starting duplicate engines.

History, file progress and destinations are stored in SQLite. An interrupted transfer is recovered as paused when its owning process is no longer alive. Resume it from the dashboard or with `crux resume <id>`. A service restart also pauses running transfers and retains partial files. CRUX does not install a system startup service or continue through a computer shutdown.

## Scripts and CLI Commands

Automation can use explicit commands:

```sh
crux pause 1
crux resume 1
crux cancel 1
crux priority 1 10
crux limit 1 1048576
crux select 1 1,3,5
crux move 1 ./another-folder
crux forget 1 --yes
crux delete-files 1 --yes
```

`limit` and `select` currently apply to aria2 downloads. `move` only changes the destination before any bytes have downloaded and while no engine owns that transfer. Non-interactive destructive commands require `--yes`.

## Settings

```sh
crux config show
crux config set maxConcurrentDownloads 3
crux config set downloadDir "/path/to/downloads"
crux config set onClose stopDownloads
crux config set autoExtract false
crux daemon restart
```

| Setting                     | Default           | Description                                                 |
| --------------------------- | ----------------- | ----------------------------------------------------------- |
| `downloadDir`               | system Downloads  | Default destination folder                                  |
| `torrentDir`                | `null`            | Torrent destination; empty uses `downloadDir`               |
| `maxConcurrentDownloads`    | `3`               | Shared simultaneous download limit (1–20)                   |
| `maxConnectionsPerDownload` | `8`               | Connections per aria2 download (1–16)                       |
| `globalSpeedLimit`          | `0`               | Global aria2 speed limit in bytes/s; `0` is unlimited       |
| `perDownloadSpeedLimit`     | `0`               | Per-download aria2 speed limit in bytes/s; `0` is unlimited |
| `onClose`                   | `keepDownloading` | `keepDownloading` or `stopDownloads` when leaving CRUX      |
| `keepHistory`               | `true`            | Keep completed download history                             |
| `autoExtract`               | `true`            | Automatically extract completed archives                    |
| `notifications`             | `true`            | Desktop completion notifications                            |

Engine and queue changes require a daemon restart. `onClose: stopDownloads` stops the daemon when leaving the dashboard or a followed plain download. Desktop notifications depend on a graphical user session and OS notification support; they may be unavailable on headless systems.

Configuration and history live in:

- **macOS/Linux:** `$XDG_CONFIG_HOME/crux` or `~/.config/crux`
- **Windows:** `%APPDATA%\crux`
- **Any platform:** an absolute `CRUX_CONFIG_DIR` overrides the location

Download destinations default to the user's Downloads folder, respecting Linux XDG directory settings. Configure `downloadDir` on Windows if Downloads is redirected to a different known-folder location.

> **Privacy:** the local database contains original links, including MEGA decryption keys and signed download URLs. Keep the configuration directory private and do not attach it to public bug reports.

## Current Limits

- Only public MEGA shares with keys are supported, not accounts or encrypted `mega://` containers. Interrupted MEGA files restart to preserve full-file integrity checks; existing completed files are compared before reuse. Retained staging folders may need manual cleanup after an interrupted process.
- Hosted services have not been verified against live accounts in every environment. `yt-dlp` support changes over time; keep it current. Google Drive support is for public files, not general folder synchronization.
- Global and individual speed settings currently apply to aria2, not a shared bandwidth budget across all engines. Live file selections and speed overrides are not yet durable across daemon restarts.
- Moving partially downloaded or completed files, encrypted-archive prompts and automatic multi-layer archive extraction are not implemented.
- Windows, macOS and Linux paths and local IPC are implemented, but manual OS acceptance testing is still required before a stable release.
- There is no published npm package, official Homebrew tap or system startup service yet.

## Development

```sh
npm run dev -- --help
npm run check
npm run build
npm pack --dry-run
```

`npm run check` runs TypeScript, ESLint, Prettier and Vitest. The test suite covers link routing, persistence, queueing, IPC authentication, concurrent daemon starts, MEGA integrity failures, video child processes, archive safety, terminal interaction, extraction tracking and file-path deletion. Real local HTTP and ZIP integration tests run when aria2 and 7-Zip are installed; otherwise they are explicitly skipped. They do not download third-party media.

The development Homebrew formula is in [Formula/crux.rb](Formula/crux.rb). Once the implementation is available in the repository, it can be tried with `brew install --HEAD ./Formula/crux.rb`. It has not yet been validated through Homebrew or published as a tap.

## License

[MIT](LICENSE)
