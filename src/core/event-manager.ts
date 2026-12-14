import { EventEmitter } from "node:events";
import type { DownloadStatus } from "../engines/types.js";
import type { DownloadRecord } from "../storage/repositories/downloads.js";

export class EventManager extends EventEmitter<{
  progress: [record: DownloadRecord, status: DownloadStatus];
  state: [record: DownloadRecord];
}> {}
