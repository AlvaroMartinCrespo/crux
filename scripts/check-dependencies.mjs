import { spawnSync } from "node:child_process";

/** Probe tools without installing software, invoking a shell or failing npm install. */
function available(executable, args = ["--version"]) {
  return (
    spawnSync(executable, args, {
      stdio: "ignore",
      timeout: 3000,
      windowsHide: true,
    }).status === 0
  );
}

const missing = [];
if (!available("aria2c")) missing.push("aria2 (files and torrents)");
if (!available("yt-dlp")) missing.push("yt-dlp (video)");
if (!available("ffmpeg", ["-version"]))
  missing.push("ffmpeg (video/audio merging)");
if (!["7zz", "7z", "7za"].some((tool) => available(tool, ["i"])))
  missing.push("7-Zip (archives)");
if (missing.length) {
  console.log(`CRUX: optional tools not found: ${missing.join(", ")}.`);
  console.log(
    "Run crux doctor after installation for macOS, Linux and Windows instructions. Public MEGA links work without external tools.",
  );
}
