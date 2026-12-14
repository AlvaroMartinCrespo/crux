#!/usr/bin/env node
import { Command } from "commander";

const VERSION = "0.0.1";

const program = new Command();

program
  .name("crux")
  .description("Universal terminal download manager — everything you download, one terminal.")
  .version(VERSION, "-v, --version")
  .argument("[target]", "URL, magnet link or .torrent file to download")
  .option("-o, --output <dir>", "destination folder for this download")
  .action((target: string | undefined, options: { output?: string }) => {
    if (!target) {
      console.log("CRUX: la interfaz TUI todavía no está implementada (Fase 1).");
      return;
    }
    console.log(`CRUX: descarga recibida (aún no implementada): ${target}`);
    if (options.output) console.log(`      destino: ${options.output}`);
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

program.parse();
