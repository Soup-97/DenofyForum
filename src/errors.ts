/** Error log for administrators. Equal errors are counted, not repeated. */
import { db } from "./db.ts";
import { DAY, sha256 } from "./util.ts";

const KEEP = 30 * DAY, MAX = 200;

/** `place` is a route pattern or a part of the program, never an address with its secrets. Never throws. */
export function logError(place: string, e: unknown) {
  console.error(`${place}:`, e);
  try {
    const now = Date.now();
    const message = String(e instanceof Error ? e.message : e).slice(0, 500);
    const stack = String(e instanceof Error ? e.stack ?? "" : "").slice(0, 4000);
    // Numbers differ from case to case, the lines in the program don't.
    const hash = sha256(place + (stack.split("\n").slice(1, 4).join("\n") || message.replace(/\d+/g, "#")));
    db.run(`INSERT INTO errors VALUES (?1, ?2, ?3, ?4, 1, ?5, ?5)
      ON CONFLICT (hash) DO UPDATE SET count = count + 1, last_at = excluded.last_at, message = excluded.message, stack = excluded.stack`, hash, place, message, stack, now);
    db.run("DELETE FROM errors WHERE last_at < ? OR hash NOT IN (SELECT hash FROM errors ORDER BY last_at DESC LIMIT ?)", now - KEEP, MAX);
  } catch (again) { console.error("The error could not be stored:", again); }
}
export const errors = () => db.all("SELECT * FROM errors ORDER BY last_at DESC LIMIT 50");
export const clearErrors = () => db.run("DELETE FROM errors");
export const expireErrors = (now = Date.now()) => db.run("DELETE FROM errors WHERE last_at < ?", now - KEEP);
