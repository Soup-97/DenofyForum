/** Makes a backup now, also while the forum is running. Usage: npm run backup */
import { backup } from "./backup.ts";
import { db } from "./db.ts";

console.log(`Saved and checked: ${await backup("manual")}`);
db.close();
