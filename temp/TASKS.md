# Remaining Engineering Work

Internal continuation notes, not a public release checklist. Completed implementation steps have been removed. The public usage guide is the root README.

## Download Reliability

- Exercise authorized live MEGA files/folders, YouTube and other public services; cover quotas, expired links and service-specific errors.
- Make MEGA staging recovery durable across daemon restarts and clean up abandoned staging files safely.
- Persist individual speed overrides and torrent file selection across restarts.
- Apply one bandwidth budget across aria2, MEGA and media adapters.
- Add safe relocation for partial and completed downloads.
- Resolve redirected Windows Downloads known-folder locations natively.
- Verify torrent metadata handoff, large multi-file torrents, seeding behavior and retry recovery with real fixtures.

## Archive Work

- Support encrypted archives with a password flow that does not leak secrets into command arguments, logs or history.
- List and extract compressed TAR layers transparently.
- Exercise cancellation, corrupt archives and malicious archive fixtures against current 7-Zip on all supported systems.
- Consider resource sandboxing and limits while external extraction is running, not only before and after it.

## Acceptance and Distribution

- Run the configured Windows/macOS/Linux CI matrix with the minimum supported Node versions.
- Manually exercise keyboard navigation, terminal resizing, multiple open dashboards and screen readers on all platforms.
- Validate desktop notifications and macOS ISO mounting in actual graphical sessions.
- Validate the Homebrew development formula after pushing the implementation.
- Confirm npm package-name availability, choose a release version and establish trusted publishing before publishing. No package has been published by this implementation.
- Remove these internal notes when the remaining engineering work is genuinely complete.
