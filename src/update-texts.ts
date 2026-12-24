/** Why an update isn't possible or didn't work. Shown in the administration and on the command line. */
export const REASONS = {
  unsigned: "Releases of Denofy aren't signed yet, so updating from here isn't possible. Without a signature, nobody could tell a real version from a forged one.",
  none: "There is no release yet.",
  network: "The server with the releases can't be reached.",
  signature: "The signature doesn't fit. This version doesn't come from the makers of Denofy, or it was changed on the way.",
  manifest: "The description of the release can't be read.",
  hash: "The downloaded file is not the one that was signed.",
  archive: "The downloaded archive contains something that doesn't belong there.",
  older: "That version is older than the one in use.",
  node: "The new version needs a newer Node.js than the one on this server. Run install.sh again, it takes care of that.",
  space: "There is not enough free space on the disk.",
  trial: "The new version doesn't run on this server. The forum was not touched.",
  backup: "The backup failed, so the old version stays.",
  start: "The new version didn't start, so the old one is back.",
  down: "The new version didn't start, and the old one doesn't either. Look at the log on the server.",
  interrupted: "The update was interrupted, for example by a restart of the server. The old version is back.",
  other: "Something unexpected happened. The log says more.",
} as const;
export type Reason = keyof typeof REASONS;
export const STEPS = {
  looking: "Looking for the newest version", downloading: "Downloading", checking: "Checking and unpacking", trial: "Trying whether it runs here",
  backup: "Stopping the forum and making a backup", starting: "Starting the new version", undoing: "Going back to the old version",
} as const;
export type Step = keyof typeof STEPS;
