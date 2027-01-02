// Doctor checks as the read-only commands see them: the same report that
// `rewa doctor` prints, or the replacement that tests pass as the
// `doctorReport` service so results do not depend on the tools on the machine.

import { type DoctorOptions, type DoctorReport, doctorReport } from "../../setup/doctor.js";
import { homeOf } from "../../setup/trust.js";
import type { CommandContext } from "../command.js";

export type DoctorService = (options: DoctorOptions) => Promise<DoctorReport>;

/** Runs doctor's checks for the folder of `ctx`, with the home and environment of the command. */
export function doctorFor(ctx: CommandContext, extra: Partial<Omit<DoctorOptions, "home" | "env" | "platform">> = {}): Promise<DoctorReport> {
  const options: DoctorOptions = {
    home: homeOf(ctx.env),
    env: ctx.env,
    platform: process.platform,
    cwd: ctx.cwd,
    ...extra,
  };
  const replaced = ctx.services.doctorReport;
  if (typeof replaced === "function") return (replaced as DoctorService)(options);
  return doctorReport(options);
}
