/** Runs a command of the forum as its user and with its settings: run.ts <src/file.ts> [arguments] */
import { join } from "node:path";
import { appFolder, asForum, readInstall } from "./common.ts";

const [file, ...args] = process.argv.slice(2), app = appFolder();
process.exit((await asForum(readInstall(app), [join(app, "current", file), ...args], { show: true })).code);
