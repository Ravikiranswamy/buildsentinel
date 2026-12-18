import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface SupervisorWindow { startedAt: string; endsAt: string; durationHours: number; }

export async function resumeSupervisorWindow(file: string, hours: number, now = Date.now()): Promise<SupervisorWindow> {
  if (!Number.isFinite(hours) || hours <= 0 || hours > 6) throw new Error("The autonomous window must be greater than 0 and at most six hours");
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as SupervisorWindow;
    const ends = Date.parse(parsed.endsAt);
    const started = Date.parse(parsed.startedAt);
    if (!Number.isFinite(ends) || !Number.isFinite(started) || ends <= started || ends - started > 6 * 60 * 60_000) throw new Error("Invalid persisted supervisor window");
    return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const window = { startedAt: new Date(now).toISOString(), endsAt: new Date(now + hours * 60 * 60_000).toISOString(), durationHours: hours };
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${now}.tmp`;
  await writeFile(temporary, `${JSON.stringify(window, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  await rename(temporary, file);
  return window;
}

export function remainingSupervisorMs(window: SupervisorWindow, now = Date.now()): number {
  return Math.max(0, Date.parse(window.endsAt) - now);
}

export function supervisorWindowExpired(window: SupervisorWindow, now = Date.now()): boolean {
  return remainingSupervisorMs(window, now) === 0;
}
