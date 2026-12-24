/** How this forum was installed, and so how it can be updated. */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { config } from "./config.ts";

export type Way = "button" | "docker" | "git" | "hand";
const near = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
/** Only install.sh sets UPDATE_DIR, and with it a service that carries out updates. */
export const way = (): Way => config.updateDir && existsSync(`${config.updateDir}/inbox`) ? "button"
  : existsSync("/.dockerenv") || existsSync("/run/.containerenv") ? "docker" : existsSync(near(".git")) ? "git" : "hand";
/** What to type on the server. */
export const commands: Record<Exclude<Way, "button">, string[]> = {
  docker: ["docker compose exec forum node src/make-backup.ts", "git pull   # or, without git: sh install.sh --docker", "docker compose up -d --build"],
  git: ["npm run backup", "git pull", "sudo systemctl restart denofy"],
  hand: ["npm run backup", "# replace the source code with the new one", "sudo systemctl restart denofy"],
};
