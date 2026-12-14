#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { Command } from "commander";
import { download } from "./download.js";

const VERSION = "0.0.1";

const program = new Command();

program
  .name("crux")
  .description("Universal terminal download manager — everything you download, one terminal.")
  .version(VERSION, "-v, --version")
  .argument("[target]", "URL, magnet link or .torrent file to download")
  .option("-o, --output <dir>", "destination folder for this download")
  .action(async (target: string | undefined, options: { output?: string }) => {
    if (!target) {
      program.help();
      return;
    }
    try {
      await download(target, options.output);
    } catch (error) {
      console.error(`CRUX: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  });

const daemon = program.command("daemon").description("manage the CRUX background daemon");

for (const action of ["start", "stop", "status"] as const) {
  daemon
    .command(action)
    .description(`${action} the daemon`)
    .action(() => {
      console.log(`CRUX: 'daemon ${action}' todavía no está implementado (Fase 1).`);
    });
}

await program.parseAsync();
