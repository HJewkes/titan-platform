import { hostname } from "node:os";
import { join } from "node:path";
import type { Command } from "commander";
import { stateRoots } from "../config/report.js";
import { hostDoctor, type HostDoctorReport } from "./doctor.js";
import { registerServices, type ServicesIo } from "./services/cli-services.js";

type HostIo = ServicesIo;

export function registerHost(program: Command, io: HostIo): void {
  const host = program.command("host").description("Check and converge this host's coordination setup");
  registerDoctor(host, io);
  registerServices(host, io);
}

function registerDoctor(host: Command, io: HostIo): void {
  host
    .command("doctor")
    .description("Run the product doctors, check each product and tool CLI version, and stat every inventory path")
    .option("--json", "print the report as one JSON object")
    .action(async (opts: { json?: boolean }) => {
      const projectsRoot = io.env.TITAN_PROJECTS_ROOT ?? join(io.home, "projects");
      const roots = stateRoots(io.env, io.home);
      const report = await hostDoctor(io.ports, { host: hostname(), platform: io.platform, home: io.home, projectsRoot, ...roots });
      io.stdout(opts.json ? `${JSON.stringify(report)}\n` : renderReport(report));
      io.setExitCode(report.ok ? 0 : 1);
    });
}

function renderReport(report: HostDoctorReport): string {
  const lines = report.rows.map((row) => `${row.status.padEnd(7)} ${row.id.padEnd(40)} ${row.detail}`);
  const failing = report.rows.filter((row) => row.status === "fail" || row.status === "missing").length;
  lines.push(failing === 0 ? "\nNothing failing on this host." : `\n${failing} rows failing.`);
  return `${lines.join("\n")}\n`;
}
