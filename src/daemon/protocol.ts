import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";

/** Methods accepted by the authenticated local daemon. */
export const requestSchema = z.object({
  token: z.string().min(1),
  method: z.enum([
    "status",
    "list",
    "add",
    "pause",
    "resume",
    "cancel",
    "forget",
    "delete-files",
    "priority",
    "move",
    "configure",
    "extract",
    "extractions",
    "settings",
    "save-settings",
    "stop",
  ]),
  id: z.number().int().positive().optional(),
  target: z.string().min(1).max(16_384).optional(),
  output: z.string().min(1).optional(),
  priority: z.number().int().min(0).max(100).optional(),
  speedLimit: z.number().int().nonnegative().optional(),
  files: z.array(z.number().int().positive()).min(1).optional(),
  confirmed: z.boolean().optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
});

/** Public methods exposed to local clients. */
export type DaemonMethod = z.infer<typeof requestSchema>["method"];
/** Parameters excluding authentication and routing fields. */
export type DaemonParams = Omit<
  z.infer<typeof requestSchema>,
  "token" | "method"
>;

/** Derive a short per-user socket path, including Windows named-pipe support. */
export function socketPath(
  configDir: string,
  platform = process.platform,
): string {
  const hash = createHash("sha256")
    .update(resolve(configDir))
    .digest("hex")
    .slice(0, 24);
  return platform === "win32"
    ? `\\\\.\\pipe\\crux-${hash}`
    : join(tmpdir(), `crux-${hash}.sock`);
}
