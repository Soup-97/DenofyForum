import { db, type Row } from "./db.ts";

export const ACCENTS: Record<string, string> = { green: "Bottle green", blue: "Ink blue", red: "Wine red", slate: "Slate", violet: "Violet", orange: "Burnt orange" };
const defaults = {
  name: "Denofy",
  tagline: "A forum for everything that should outlast a chat.",
  /** A folder in themes/ or an uploaded theme, see themes.ts. */
  theme: "modern",
  /** Members may choose one of the installed themes for themselves. */
  themeChoice: "0",
  /** Empty = as the theme has it, one of ACCENTS, or "own" for the two colours below. */
  accent: "",
  colorBar: "#174a38",
  colorAccent: "#17634a",
  /** See FONTS and CORNERS in style.ts. */
  font: "",
  fontHeads: "",
  corners: "",
  /** Empty = as the theme has it, plain or color. */
  header: "",
  /** Where the menu is: "top", "side", or empty for the theme's choice. */
  menu: "",
  /** Where the author of a post stands: "flow" = above the text, "column" = beside it, with picture and rank, or empty for the theme's choice. */
  posts: "",
  css: "",
  /** Text below the heading on the first page, on top of the picture if there is one. */
  bannerText: "",
  /** The latest topics of this forum are shown as tiles on the first page. 0 = none. */
  newsForum: "0",
  /** An own page as the first page of the site, by number. 0 = the forums. */
  frontPage: "0",
  /** More entries for the menu, one per line: Label | https://… | symbol */
  menuLinks: "",
  /** Footer: a few words about the forum, more links (as in the menu), and profiles elsewhere, one address per line. */
  footerText: "",
  footerLinks: "",
  socialLinks: "",
  registration: "1",
  /** How many approved posts a member needs before new ones appear right away. 0 = off. */
  approval: "0",
  /** Members must confirm their address before posting. Only applies when email is set up. */
  confirmEmail: "1",
  /** Team members only get their rights with two-factor login. */
  staff2fa: "0",
  /** Links are reviewed until a member has this many posts. 0 = off. */
  holdLinks: "3",
  /** Asked at sign-up when set. Several answers are separated by commas. */
  signupQuestion: "",
  signupAnswer: "",
  /** Members who agreed to the rules before this time have to agree again. 0 = nobody. */
  rulesSince: "0",
  /** Let search engines list public topics. */
  indexing: "1",
  /** Ask programs that collect text for AI training to stay away, and refuse the known ones. */
  blockAi: "1",
  /** More programs to refuse, by part of their name, one per line. */
  blockedAgents: "",
  /** Minutes members can change or delete their own posts. 0 = always. */
  editMinutes: "0",
  /** Besides images. */
  fileTypes: "pdf, txt, csv, zip, docx, xlsx, odt, ods",
  linkPreviews: "1",
  /** Members can agree to news by email, see mailings.ts. */
  news: "0",
  /** Pictures from other sites through this server, see pictures.ts. Space for the copies in MB. */
  outsidePictures: "0",
  pictureCache: "500",
  pictureSecret: "",
  mailingRate: "600",
  /** Hide a post after this many reports from regular members. 0 = off. */
  hideReports: "3",
  /** Ask a spam database at sign-up: 0 = no, hold = review the posts of hits, refuse. */
  spamDb: "0",
  /** Who besides the team may invite others: staff (nobody), regular, members. */
  invites: "staff",
  /** Shown to new members on the first page, with a link to the forum for introductions. */
  welcomeText: "Good to have you here. Have a look around, and don't be shy: nobody was born an expert.",
  introForum: "0",
  /** First steps after the setup: open while they are offered. Forums from before never had it. */
  guide: "",
  /** Members may change their name themselves, days between two changes, and how many days the old name stays on the profile. */
  nameChange: "0",
  nameWait: "90",
  nameShow: "365",
  /** Created when needed. */
  pushKey: "",
  /** Signs logins for other sites. Created when needed. */
  oidcKey: "",
  /** Ask once a day whether there is a new version: "" = nobody has decided yet, then nothing is asked. */
  updateCheck: "",
  /** The newest version found (JSON, see updates.ts), when it was looked for, and why that failed. */
  updateFound: "",
  updateAt: "0",
  updateError: "",
  /** Administrators have been told about this version. */
  updateTold: "",
  maintenance: "0",
  maintenanceText: "",
  extensions: "[]",
  /** For guests whose browser asks for nothing we have, for feeds, and for members who haven't chosen. */
  language: "en",
};
/** The language of a member, or of the forum if they haven't chosen one. */
export const languageOf = (u?: Row) => u?.language || settings().language;
export type Settings = typeof defaults;

export function settings(): Settings {
  const stored = Object.fromEntries(db.all("SELECT key, value FROM settings").map((r) => [r.key, r.value]));
  return { ...defaults, ...stored };
}
export function saveSettings(values: Partial<Settings> | Record<string, string>) {
  db.tx(() => {
    for (const [k, v] of Object.entries(values)) {
      db.run("INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", k, v!);
    }
  });
}
