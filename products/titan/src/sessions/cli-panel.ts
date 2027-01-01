import { dirname, join } from "node:path";
import type { Command } from "commander";
import { onMac, warn, type SessionsIo } from "./on-mac.js";
import { readPanelAssets } from "./panel/assets.js";
import { startPanelListener } from "./panel/listener.js";
import { SnapshotService } from "./panel/snapshot-service.js";
import { removeUrlFile, writeUrlFile } from "./panel/url-file.js";
import { clean } from "./text.js";

export function registerPanel(sessions: Command, io: SessionsIo): void {
  sessions
    .command("panel")
    .description("Serve the sessions panel to a browser on this Mac until stopped")
    .action(() => onMac(io, () => servePanel(io)));
}

async function servePanel(io: SessionsIo): Promise<void> {
  const assets = readPanelAssets(join(dirname(io.titanBin), "panel"));
  const onError = (error: unknown): void => warn(io, `panel: ${error instanceof Error ? error.message : String(error)}`);
  const listener = await startPanelListener({ service: new SnapshotService(io, onError), assets, onError });
  // Asked for before the file exists, so no signal can leave the file behind.
  const stopped = io.ports.stopSignal();
  try {
    const file = writeUrlFile(io, listener.url);
    io.stdout(`The panel is running. Its private address is in ${clean(file)}\nPress Ctrl-C to stop it.\n`);
    await stopped;
  } finally {
    removeUrlFile(io, listener.url);
    await listener.close();
  }
}
