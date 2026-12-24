/** Makes a backup now, also while the forum is running. Usage: npm run backup */
import { backup } from "./backup.ts";
import { db } from "./db.ts";

console.log(`Saved and checked: ${await backup(/^[a-z0-9-]{1,40}$/.test(process.argv[2] ?? "") ? process.argv[2] : "manual")}`);
db.close();
