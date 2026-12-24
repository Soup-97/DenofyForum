/** `npm run denofy -- update`. Everything happens before cli.ts opens the database, which the update replaces, and without waiting for anything. */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { commands, way } from "./update-ways.ts";

if (process.argv[2] === "update") {
  const updater = fileURLToPath(new URL("../server/update.ts", import.meta.url));
  let code = 1;
  if (existsSync(fileURLToPath(new URL("../../../install.json", import.meta.url)))) {
    if (process.getuid?.() === 0) code = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", updater, ...process.argv.slice(3)], { stdio: "inherit" }).status ?? 1;
    else console.log("Only root can replace the program: sudo denofy update");
  } else {
    const w = way();
    console.log(`This forum wasn't installed with install.sh, so update it like this, ${w === "docker" ? "in the folder with compose.yaml" : "in the folder of the forum"}:\n`);
    for (const c of commands[w === "button" ? "hand" : w]) console.log(`  ${c}`);
    console.log("\nMore in docs/BACKUPS.md under Updating.");
  }
  process.exit(code);
}
