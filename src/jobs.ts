/** Regular work in the background. */
import { dailyBackup } from "./backup.ts";
import { cleanUp } from "./cases.ts";
import * as drafts from "./drafts.ts";
import * as files from "./files.ts";
import { renderAgain } from "./forum.ts";
import * as community from "./community.ts";
import { pushDue } from "./push.ts";
import { queueWeekly } from "./mails.ts";
import { runJobs } from "./hooks.ts";
import * as webhooks from "./webhooks.ts";
import * as stats from "./stats.ts";
import * as team from "./team.ts";
import * as links from "./links.ts";
import * as pictures from "./pictures.ts";
import * as incoming from "./incoming.ts";
import * as mailings from "./mailings.ts";
import * as stops from "./stops.ts";
import * as updates from "./updates.ts";
import { expireErrors, logError } from "./errors.ts";
import { MIN } from "./util.ts";

export function startJobs() {
  let counted = 0;
  const round = async () => {
    try { cleanUp(); expireErrors(); drafts.cleanUp(); files.cleanUp(); links.cleanUp(); team.cleanUp(); webhooks.cleanUp(); community.cleanUp(); stops.cleanUp(); pictures.cleanUp(); } catch (e) { logError("Cleaning up", e); }
    try { community.promote(); community.awardBadges(); } catch (e) { logError("Groups and badges", e); }
    try { queueWeekly(); } catch (e) { logError("Weekly letter", e); }
    try { await updates.daily(); } catch (e) { logError("Looking for a new version", e); }
    try { await dailyBackup(); } catch (e) { logError("Daily backup", e); }
  };
  const soon = async () => {
    try { if (Date.now() - counted > MIN) { counted = Date.now(); stats.flush(); } } catch (e) { logError("Statistics", e); }
    try { drafts.publishDue(); } catch (e) { logError("Scheduled topics", e); }
    try { community.remindDue(); } catch (e) { logError("Reminders", e); }
    try { mailings.sendDue(); } catch (e) { logError("Messages to members", e); }
    try { await pushDue(); } catch (e) { logError("Push messages", e); }
    void runJobs();
    try { await webhooks.deliver(); } catch (e) { logError("Webhooks", e); }
    void incoming.readDue().catch((e) => logError("Feeds", e));
    try { await links.fetchLinks(renderAgain); } catch (e) { logError("Link previews", e); }
  };
  setInterval(() => void soon(), 5000).unref();
  try { pictures.reconcile(); } catch (e) { logError("Pictures", e); }
  try { files.reconcile(); } catch (e) { logError("Files", e); }
  void round();
  setInterval(() => void round(), 10 * MIN).unref();
}
