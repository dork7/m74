// Removes the throwaway data directory (users, resolutions, rules) created for this run.
import { rmSync } from "node:fs";

export default function removeDataDirectory() {
  const directory = process.env.PORTAL_E2E_DATA_DIR;
  if (directory) rmSync(directory, { recursive: true, force: true });
}
