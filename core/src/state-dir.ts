import { homedir } from "node:os";
import { join } from "node:path";

export function defaultStateDir(): string {
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "Hato");
  return join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "hato");
}
