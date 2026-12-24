/** Restores a backup. The forum has to be stopped. Usage: npm run restore -- <file> */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { list, restore } from "./backup-files.ts";
import { config } from "./config.ts";

/** Only for the updater, which takes back an update right after the backup. */
const fresh = process.argv[3] === "--fresh";
const name = process.argv[2];
if (!name) {
  console.log("Usage: npm run restore -- <file>\n\nAvailable backups:");
  for (const f of list()) console.log(`  ${f.name}  ${(f.size / 1024 / 1024).toFixed(1)} MB`);
  process.exit(1);
}
try {
  const kept = restore(existsSync(name) ? name : join(config.backupDir, name), undefined, fresh);
  console.log(`Restored ${name}. Start the forum again.${kept ? `\nThe previous database is kept as ${kept}` : ""}`);
  if (!fresh) console.log("Accounts and posts that were deleted after this backup are back. Delete them again if people asked for it.");
} catch (e) {
  console.error(`Not restored, nothing was changed: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}
