import type { DownloadStatus } from "./types.js";

/** Combine child statuses into one durable snapshot for a group of transfers. */
export function aggregateStatus(
  id: string,
  statuses: DownloadStatus[],
): DownloadStatus {
  if (!statuses.length)
    return {
      id,
      state: "failed",
      totalBytes: 0,
      completedBytes: 0,
      bytesPerSecond: 0,
      error: "No underlying transfers were found.",
    };
  const has = (state: DownloadStatus["state"]): boolean =>
    statuses.some((status) => status.state === state);
  let state: DownloadStatus["state"];
  if (has("active")) state = "active";
  else if (has("failed")) state = "failed";
  else if (has("paused")) state = "paused";
  else if (has("queued")) state = "queued";
  else if (statuses.every((status) => status.state === "removed"))
    state = "removed";
  else if (statuses.every((status) => status.state === "completed"))
    state = "completed";
  else
    state =
      statuses.find((status) => status.state !== "completed")?.state ??
      "completed";

  const errors = [
    ...new Set(
      statuses
        .map((status) => status.error?.trim())
        .filter((error): error is string => Boolean(error)),
    ),
  ];
  const files = statuses
    .flatMap((status) => status.files ?? [])
    .map((file, index) => ({ ...file, index: index + 1 }));
  const totalBytes = statuses.reduce(
    (sum, status) => sum + status.totalBytes,
    0,
  );
  const completedBytes = statuses.reduce(
    (sum, status) => sum + status.completedBytes,
    0,
  );
  return {
    id,
    state,
    totalBytes,
    completedBytes,
    bytesPerSecond: statuses.reduce(
      (sum, status) => sum + status.bytesPerSecond,
      0,
    ),
    connections: statuses.reduce(
      (sum, status) => sum + (status.connections ?? 0),
      0,
    ),
    seeders: statuses.reduce((sum, status) => sum + (status.seeders ?? 0), 0),
    ...(statuses.some((status) => status.files) ? { files } : {}),
    ...(errors.length ? { error: errors.join(" | ") } : {}),
  };
}
