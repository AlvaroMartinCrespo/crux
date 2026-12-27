# CRUX

**Everything you download, one terminal.**

A terminal download manager for direct files, torrents, public MEGA shares and videos. An interactive dashboard connects to one background service, so closing the dashboard does not normally stop your downloads.

CRUX is under active development. Windows, macOS and Linux have platform-aware paths and local IPC, with a CI matrix for all three systems. External services and OS integrations still require real-world validation; see [Current Limits](#current-limits).

## Install From Source

Use a supported Node.js release: **22.22.2+ within Node 22, 24.15.0+ within Node 24, or Node 26+**. Node 24 LTS is recommended.

```sh
git clone https://github.com/AlvaroMartinCrespo/crux.git
cd crux
npm ci
npm run build
npm install -g .
crux doctor
```

There is no published npm release or official Homebrew tap yet. To run without installing globally, replace `crux` with `node dist/cli/index.js`.

### Download Tools

Public MEGA files and folders use the built-in `megajs` adapter. Other features use optional tools available on `PATH`:

| Tool                                       | Purpose                                                 |
| ------------------------------------------ | ------------------------------------------------------- |
| [aria2](https://aria2.github.io/)          | HTTP/HTTPS, FTP/SFTP, torrents and magnets              |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | YouTube and other supported video or public cloud pages |
| [FFmpeg](https://ffmpeg.org/)              | Merge separate high-quality video and audio tracks      |
| [7-Zip](https://www.7-zip.org/)            | List and extract archives and ISO images                |

macOS, with Homebrew:

```sh
brew install aria2 yt-dlp ffmpeg sevenzip
```

Debian/Ubuntu, using your system's package manager and `pipx`:

```sh
sudo apt install aria2 ffmpeg 7zip pipx
pipx install yt-dlp
```

On older distributions, the 7-Zip package may be called `p7zip-full`. Prefer a current 7-Zip release.

Windows, in PowerShell:

```powershell
winget install aria2.aria2
winget install yt-dlp.yt-dlp
winget install Gyan.FFmpeg
winget install 7zip.7zip
```

Restart the terminal after installation. Add executable folders to `PATH` when necessary, especially `C:\Program Files\7-Zip`. `crux doctor` reports missing tools and installation guidance. CRUX itself does not need administrator access and never installs system tools automatically.

## Start Downloading

Quote links containing `&`, `?`, `#` or other shell-sensitive characters.

```sh
crux "https://example.com/file.zip"
crux "https://example.com/file.iso" -o ./downloads
crux ./distribution.torrent
crux "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567"
crux "https://mega.nz/file/FILE_ID#DECRYPTION_KEY"
crux "https://www.youtube.com/watch?v=VIDEO_ID"
```

MEGA examples need a real public link, including its decryption key. Public folder links are also supported. YouTube, Vimeo, Twitch, Dailymotion, SoundCloud and public Google Drive file pages are routed to `yt-dlp`. Public Dropbox file shares are converted to download links. For another site supported by `yt-dlp`, select it explicitly:

```sh
crux --video "https://supported-site.example/video"
```

This is not a promise that every hosting service or arbitrary web page can be downloaded. Private content, expired links, quotas, login requirements, DRM and service restrictions still apply. Only download content you are authorized to save.

Run `crux` without a link to open the dashboard. Use `-b` to add a download without opening it:

```sh
crux "https://example.com/file.zip" --background
```

## Dashboard

The dashboard provides state filters, ASCII progress bars, speeds, details, torrent file progress, peer counts, settings and contextual actions. Compact terminals use a shorter table. Status is always written as text, not conveyed by color alone.

| Key                | Action                                                  |
| ------------------ | ------------------------------------------------------- |
| Up / Down          | Select a download or menu item                          |
| Tab / Left / Right | Change state filter                                     |
| Enter              | Open details or choose a menu item                      |
| Space              | Pause, resume or retry the selected transfer            |
| N                  | Add a download and choose its folder                    |
| A                  | Open file, folder, archive and download actions         |
| D                  | Choose cancellation, history removal or file deletion   |
| S                  | Edit settings                                           |
| ?                  | Open help                                               |
| Escape             | Return, cancel a dialog or abort interactive extraction |
| Q / Ctrl+C         | Close the dashboard                                     |

Deletion requires confirmation. Removing history keeps files. Cancelling keeps partial files unless file deletion is explicitly selected. The dashboard's **Delete** menu can delete only the downloaded files while keeping extracted folders intact and removing the completed entry from the list. File deletion only targets paths reported by the engine; it never recursively deletes the destination folder or follows symlinks.

### Screen Readers and Scripts

Use plain mode for output without animation, raw keyboard handling or ANSI escapes. It is also selected automatically when output is redirected or the terminal is not interactive.

```sh
crux --plain
crux "https://example.com/file.zip" --plain
crux list --json
crux details 1 --json
crux doctor --json
```

Plain mode with a link follows that transfer until completion or failure. `--json` emits a single snapshot rather than waiting. Automation can use explicit commands:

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

## Background Service

```sh
crux daemon start
crux daemon status
crux daemon stop
crux daemon restart
```

The service starts automatically, uses a Unix socket on macOS/Linux or a Windows named pipe, and authenticates clients with a private local token. An exclusive lock prevents concurrent terminals from starting duplicate engines.

History, file progress and destinations are stored in SQLite. An interrupted transfer is recovered as paused when its owning process is no longer alive. Resume it from the dashboard or with `crux resume <id>`. A service restart also pauses running transfers and retains partial files. It does not install a system startup service or continue through a computer shutdown.

## Settings

```sh
crux config show
crux config set maxConcurrentDownloads 3
crux config set downloadDir "/path/to/downloads"
crux config set onClose stopDownloads
crux config set autoExtract false
crux daemon restart
```

Settings include default and torrent folders, shared concurrency, aria2 connections and speed limits, close behavior, history, automatic extraction and desktop notifications. Engine and queue changes require a daemon restart. Desktop notifications depend on a graphical user session and OS notification support; they may be unavailable on headless systems.

The default close behavior is `keepDownloading`. Select `stopDownloads` to stop the daemon when leaving the dashboard or a followed plain download. Automatic extraction is on by default and writes to a separate `.extracted` folder without overwriting existing files. Each completed archive is extracted as soon as its own files are complete without waiting for unrelated downloads in the same batch; split archives wait only until all their volumes are complete. The dashboard shows a live extraction progress bar and percentage, and Actions includes **Extract / descomprimir archive(s)** to run extraction manually. Extraction errors are logged without changing the download to failed.

Configuration and history live in:

- macOS/Linux: `$XDG_CONFIG_HOME/crux` or `~/.config/crux`.
- Windows: `%APPDATA%\crux`.
- Any platform: an absolute `CRUX_CONFIG_DIR` overrides the location.

Download destinations default to the user's Downloads folder, respecting Linux XDG directory settings. Configure `downloadDir` on Windows if Downloads is redirected to a different known-folder location.

**Privacy:** the local database contains original links, including MEGA decryption keys and signed download URLs. Keep the configuration directory private and do not attach it to public bug reports.

## Archives

```sh
crux archive list ./archive.zip
crux archive list ./archive.zip --json
crux archive extract ./archive.zip
crux archive extract ./archive.zip --here
crux archive extract ./archive.zip -o ./unpacked --file docs/readme.txt
crux archive mount ./image.iso
```

The archive actions are also available from the dashboard. Listing and extraction use system 7-Zip (`7zz`, `7z` or `7za`), also checking standard installation folders such as `C:\Program Files\7-Zip` on Windows and `/opt/homebrew/bin` or `/usr/bin` on macOS/Linux when 7-Zip is not on `PATH`. Recognized formats include ZIP, RAR, 7z, TAR, GZIP, BZIP2, XZ and ISO. Compressed TAR archives may require extracting the compression layer and then the TAR. Read-only ISO mounting currently uses macOS `hdiutil`; other platforms can extract ISO contents.

Extraction validates member names, rejects links and special files, uses private staging, checks actual output, and copies files exclusively. It refuses overwrites, nonportable paths, more than 100,000 listed members or declared expanded data beyond the safe limit: at least 20 GiB, up to four times the packed archive size and capped at 256 GiB. Keep 7-Zip up to date; these checks are not a replacement for an OS sandbox when handling hostile archives.

## Current Limits

- Only public MEGA shares with keys are supported, not accounts or encrypted `mega://` containers. Interrupted MEGA files restart to preserve full-file integrity checks; existing completed files are compared before reuse. Retained staging folders may need manual cleanup after an interrupted process.
- Hosted services have not been verified against live accounts in this development environment. `yt-dlp` support changes over time; keep it current. Google Drive support is for public files, not general folder synchronization.
- Global and individual speed settings currently apply to aria2, not a shared bandwidth budget across all engines. Live file selections and speed overrides are not yet durable across daemon restarts.
- Moving partially downloaded or completed files, encrypted-archive prompts and automatic multi-layer archive extraction are not implemented.
- CI is configured for Windows, macOS and Linux, but passing hosted CI runs and manual OS acceptance tests are still required before a stable release.

## Development

```sh
npm run dev -- --help
npm run check
npm run build
npm pack --dry-run
```

`check` runs TypeScript, ESLint, Prettier and Vitest. Tests cover link routing, persistence, queueing, IPC authentication, concurrent daemon starts, MEGA integrity failures, video child processes, terminal interaction and file-path safety. Real local HTTP and ZIP integration tests run when aria2 and 7-Zip are installed; otherwise they are explicitly skipped. They do not download third-party media.

The development Homebrew formula is in [Formula/crux.rb](Formula/crux.rb). Once the implementation is pushed to the repository, it can be tried with `brew install --HEAD ./Formula/crux.rb`. It has not yet been validated through Homebrew or published as a tap.

## License

[MIT](LICENSE)
