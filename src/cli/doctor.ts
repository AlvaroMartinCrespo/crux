import { execFile } from "node:child_process";
import { promisify } from "node:util";

/** Version probes and installation guidance for optional download tools. */
const TOOLS = [
  {
    name: "aria2c",
    args: ["--version"],
    purpose: "Files, FTP/SFTP and torrents",
    install:
      "macOS: brew install aria2 | Linux: apt install aria2 | Windows: winget install aria2.aria2",
  },
  {
    name: "yt-dlp",
    args: ["--version"],
    purpose: "YouTube and supported video/cloud sites",
    install:
      "macOS: brew install yt-dlp | Linux: pipx install yt-dlp | Windows: winget install yt-dlp.yt-dlp",
  },
  {
    name: "ffmpeg",
    args: ["-version"],
    purpose: "Merge high-quality video and audio",
    install:
      "macOS: brew install ffmpeg | Linux: apt install ffmpeg | Windows: winget install Gyan.FFmpeg",
  },
  {
    name: "7zz",
    args: ["i"],
    purpose: "Archive listing and extraction (7z also supported)",
    install:
      "macOS: brew install sevenzip | Linux: apt install 7zip | Windows: winget install 7zip.7zip (add its folder to PATH)",
  },
];

/** Probe executables without changing the system or invoking a shell. */
export async function doctor(json = false): Promise<void> {
  const run = promisify(execFile);
  const tools = await Promise.all(
    TOOLS.map(async (tool) => {
      for (const executable of tool.name === "7zz"
        ? ["7zz", "7z", "7za"]
        : [tool.name]) {
        try {
          const result = await run(executable, tool.args, {
            timeout: 5000,
            maxBuffer: 128 * 1024,
            windowsHide: true,
          });
          return {
            ...tool,
            executable,
            available: true,
            version: result.stdout.trim().split("\n").find(Boolean),
          };
        } catch {
          /* Try the next platform-specific executable name. */
        }
      }
      return { ...tool, available: false };
    }),
  );
  if (json) {
    console.log(
      JSON.stringify(
        {
          platform: process.platform,
          node: process.version,
          mega: "built-in public-link adapter",
          tools,
        },
        null,
        2,
      ),
    );
    return;
  }
  console.log(
    `CRUX / SYSTEM CHECK\nNode ${process.version} / ${process.platform}\nMEGA: Ready (built-in public-link adapter)\n`,
  );
  for (const tool of tools)
    console.log(
      `${tool.available ? "Ready  " : "Missing"} ${tool.name} - ${tool.purpose}${tool.available ? "" : `\n        ${tool.install}`}\n`,
    );
  console.log(
    "Install only the tools you need, then restart your terminal. CRUX never requires administrator access to run.",
  );
}
