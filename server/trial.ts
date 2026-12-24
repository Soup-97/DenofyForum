/** Loads the whole forum with an empty database in memory, to find out whether a version runs on this server at all. */
await import("../src/app.ts");
console.log("ok");
process.exit(0);
