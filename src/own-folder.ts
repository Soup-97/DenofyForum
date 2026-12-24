/**
 * The folder for what administrators add themselves: extensions/, themes/ and languages/. Updates replace the program, never this folder.
 * Something in it comes before what Denofy brings along under the same name.
 */
import { existsSync, readdirSync, symlinkSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.ts";

type Kind = "extensions" | "themes";
const program = (kind: Kind) => kind === "themes" ? config.themesDir : config.extensionsDir;
const own = (kind: string) => join(config.ownDir, kind);
const FILE: Record<Kind, string> = { extensions: "extension.json", themes: "theme.json" };

export const folderOf = (kind: Kind, id: string): string => existsSync(join(own(kind), id, FILE[kind])) ? join(own(kind), id) : join(program(kind), id);
/** Names of all folders, own ones included. */
export const foldersIn = (kind: Kind): string[] => [...new Set([own(kind), program(kind)].flatMap((dir) => existsSync(dir)
  ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && /^[a-z][a-z0-9-]*$/.test(d.name) && existsSync(join(dir, d.name, FILE[kind]))).map((d) => d.name) : []))].sort();
/** Where a new one belongs: the own folder if there is one. */
export const newFolder = (kind: Kind, id: string): string => join(existsSync(config.ownDir) ? own(kind) : program(kind), id);

/** Extensions import from ../../src. From the own folder, a link leads there. Returns what is missing. */
export function linkSource(): string {
  const link = join(config.ownDir, "src"), source = dirname(fileURLToPath(import.meta.url));
  if (existsSync(join(link, "extension.ts"))) return "";
  try { symlinkSync(relative(config.ownDir, source), link); return ""; } catch { return `${link} is missing. Create it on the server: ln -s ${relative(config.ownDir, source)} ${link}`; }
}
