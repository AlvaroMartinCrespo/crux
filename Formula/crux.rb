class Crux < Formula
  desc "Terminal download manager for files, torrents, MEGA and video"
  homepage "https://github.com/AlvaroMartinCrespo/crux"
  head "https://github.com/AlvaroMartinCrespo/crux.git", branch: "main"
  license "MIT"

  depends_on "node"
  depends_on "aria2"
  depends_on "yt-dlp"
  depends_on "ffmpeg"
  depends_on "sevenzip"

  def install
    system "npm", "ci", "--ignore-scripts"
    system "npm", "run", "build"
    system "npm", "prune", "--omit=dev", "--ignore-scripts"
    libexec.install "dist", "node_modules", "package.json", "scripts"
    chmod 0755, libexec/"dist/cli/index.js"
    (bin/"crux").write_env_script libexec/"dist/cli/index.js",
                                PATH: "#{Formula["node"].opt_bin}:#{ENV["PATH"]}"
  end

  test do
    assert_match "crux", shell_output("#{bin}/crux --help")
    assert_match "tools", shell_output("#{bin}/crux doctor --json")
  end
end