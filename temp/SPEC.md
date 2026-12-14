# CRUX Engineering Notes

## Product

CRUX is an interactive terminal download manager for Windows, macOS and Linux. A user can submit a link without selecting a protocol and manage transfers from one keyboard-driven dashboard. Plain and JSON commands are first-class alternatives for accessibility and automation.

The root README is the public usage guide. Remaining work is tracked in `TASKS.md`; a feature must not be described as released or verified merely because an adapter or CI job exists.

## Architecture

- Commander parses CLI operations.
- Ink and React render the terminal dashboard; there is no browser interface or web stylesheet.
- One detached Node service owns downloads and serializes mutations and progress polling.
- Local IPC uses Unix sockets or Windows named pipes with a per-user authentication token.
- An exclusive lock prevents duplicate services and engines.
- SQLite migrations preserve state, transfer details, priorities and operation history.
- The download manager enforces a queue across adapters and isolates per-transfer failures.
- Engines are started lazily, so opening the dashboard or downloading a MEGA share does not require aria2.

## Engines

| Input                                                | Implementation                                    |
| ---------------------------------------------------- | ------------------------------------------------- |
| Direct HTTP/HTTPS, FTP/SFTP                          | aria2 JSON-RPC                                    |
| Torrents and magnets                                 | aria2 JSON-RPC, including metadata successor IDs  |
| Public MEGA files and folders                        | megajs, with complete-file integrity verification |
| Recognized video pages and public Google Drive files | yt-dlp child processes                            |
| Other yt-dlp-compatible pages                        | Explicit `--video` routing                        |
| Public Dropbox file shares                           | Direct-download URL normalization, then aria2     |

Do not implement HTTP, BitTorrent or service cryptography from scratch. Use the existing engine contract and mature libraries. Execute external tools with argument arrays, never a shell or interpolated command string.

## Interaction

The dashboard provides All, Active, Queued, Paused, Completed and Failed filters, an explicit selection marker, textual states, progress, speed, details and contextual actions. It must remain usable without color. Compact layouts avoid relying on a wide terminal.

New-download and settings dialogs use labeled fields. Destructive actions require confirmation with cancellation as the default. History removal, cancellation with partial preservation and tracked-file deletion are distinct operations.

Plain output must not emit cursor-control sequences. JSON commands must return valid JSON without banners. Remote filenames, diagnostic output and URLs must be sanitized before being rendered as terminal text.

## Lifecycle

Closing the panel normally leaves transfers in the background. The saved close policy can request a service shutdown instead. Stopping the service closes engines and retains partial files. Transfers interrupted by dead processes become paused on recovery; users can explicitly resume or retry them.

The service is not an OS login agent or startup service. Computer shutdown interrupts transfers. Changing engine or queue settings currently requires restarting the service.

## File Safety

Never delete destination folders recursively. Delete only known regular files within the configured root, reject symlink ancestors, and distinguish proposed remote paths from files actually installed by CRUX.

MEGA transfers use private staging files and install verified contents without replacing an existing different file. A full-length stream that fails its integrity check is still a failed download.

Archive operations use system 7-Zip. Inspect member paths before extraction, reject traversal, absolute paths, links, special files, NTFS streams and conflicting portable names. Extract into private staging, inspect actual output and copy exclusively. Existing files are never silently overwritten. Keep archive tooling current and document the lack of an OS sandbox.

Original links may contain credentials, signed tokens or MEGA keys. Treat the configuration directory, SQLite database and daemon token as private user data. Never print authentication tokens in process arguments or diagnostics.

## Verification

Run focused tests after each implementation change, then `npm run check` and `npm run build` before handoff. Unit and process tests must work offline. Tool-dependent integration tests must explicitly skip when their executables are unavailable; skipping must never be reported as a successful real download.

The CI matrix covers all three operating systems and the declared minimum supported Node branches. Live service acceptance, native graphical integrations and publishing require separate verification. Do not publish packages or create releases without explicit authorization.
