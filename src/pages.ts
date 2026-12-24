/** Rules, privacy policy, imprint and the text above the contact form. */
import { db, type Row } from "./db.ts";
import { renderMarkdown } from "./markdown.ts";
import { saveSettings, settings } from "./settings.ts";

export const PAGES: Record<string, { title: string; hint: string; starter: string }> = {
  rules: { title: "Rules", hint: "New members agree to them when they sign up.", starter: `## In short

Be kind, stay on topic, and help others the way you would like to be helped.

## What is not allowed

- Insults, threats, discrimination and harassment
- Illegal content, or links to it
- Advertising without permission from the team
- Publishing private information about other people
- Texts and pictures you don't have the rights to

## How we moderate

People moderate this forum. New members' first posts or links may be held back until a moderator has looked at them. If something breaks these rules, we can remove it, warn the author, or ban the account for a while or permanently. Warnings carry points that expire. A certain number of points leads to a ban automatically.

We always tell you what we decided and why. You can object once within six months, even if you are banned.

If you see something that breaks the rules, use "Report" below the post. For illegal content there is [a form that works without an account](/report).

## Changes

If these rules change in an important way, we ask you to agree to them again.
` },
  privacy: { title: "Privacy", hint: "Describes what this software really stores. Add what is specific to you.", starter: `## Who is responsible

[[Name, address and email of the person or organisation running this forum]]

## What we store when you use this forum

- **Your account:** name, email address, a password that can't be read back (hash), and what you add to your profile yourself
- **What you write:** posts and their earlier versions, private messages, reactions, votes, reports and objections
- **Drafts and files:** unfinished texts, for up to 90 days, and files you upload. We remove the place, time and camera from photos. Files you don't use anywhere are deleted after a week
- **Notes by the team** about members, for example about earlier problems
- **What you set up:** followed and muted things, bookmarks, groups, badges, where you stopped reading, and who invited you
- **Messages from the browser,** if you turn them on: an address at the message service of your browser (for example Google, Mozilla, Apple or Microsoft). We send no content there, only that something is new
- **Keys and connections,** if you set them up: passkeys (only the public part), keys for the programming interface, your number at another service you log in with, and which sites you log in to with your account here. Those sites get only what you agreed to
- **Logins:** when you logged in and the type of browser and system, for example "Firefox on Windows", so that you can recognise your devices
- **Decisions about your account or posts,** with the reasons

The database does not contain IP addresses. The server only keeps them in memory for a short time to stop attacks and overload.

[[Your web server or hosting provider may keep its own logs with IP addresses. Describe what is logged and for how long.]]

## Why, and on what legal basis

We need this data to run the forum for you (Art. 6(1)(b) GDPR) and to keep it safe and lawful (Art. 6(1)(c) and (f) GDPR). [[Check whether this fits your case.]]

## Cookies

We only use cookies the forum needs: \`sid\` keeps you logged in, \`dev\` recognises your browser so that we can warn you about unknown logins, \`mfa\`, \`trip\` and \`visitor\` are used for some minutes while you log in, \`lang\` and \`closed\` remember the language you chose and the announcements you closed, and \`flash\` shows short messages. There is no tracking and no advertising.

## Who else gets data

[[Hosting provider and email provider, with address. Is there a data processing agreement?]]

Public posts can be read by everyone and found by search engines. If a post contains a picture from another website, your browser loads it from there, and that website sees your IP address. Videos from YouTube or Vimeo only load after you click them. For links in public posts, our server fetches the title of the page; the website doesn't learn anything about you.

## How long we keep it

Your account stays until you delete it. You can do that yourself in the settings; your posts then remain without your name unless you choose to remove their text as well. Messages from the contact form and reports without an account are deleted one year after we answered them. Technical error messages are deleted after 30 days. Backups contain earlier versions for up to five weeks.

## Your rights

You can download your data in the settings at any time. You also have the right to information, correction, deletion, restriction, portability and objection, and you can complain to a data protection authority. [[Name the authority responsible for you.]]
` },
  imprint: { title: "Imprint", hint: "Required in some countries, for example Germany and Austria.", starter: `## Provider

[[Full name or company]]
[[Street and number]]
[[Postcode, town, country]]

## Contact

Email: [[address]]
[[Phone number or another fast way to reach you]]

## Point of contact under the Digital Services Act

Authorities and users can reach us at the email address above, in [[languages]].
` },
  contact: { title: "Contact", hint: "Optional text above the contact form. The form also works without it.", starter: "" },
};
export type Slug = keyof typeof PAGES;

export const page = (slug: string): Row | undefined => db.get("SELECT * FROM pages WHERE slug = ?", slug);
export const published = (): Set<string> => new Set(db.all("SELECT slug FROM pages").map((r) => r.slug));

/** Returns an error message or an empty string. An empty text takes the page offline. */
export function savePage(slug: string, body: string, agreeAgain: boolean): string {
  if (body.includes("[[")) return "Fill in or remove the parts in [[double brackets]] first.";
  if (body.length > 60_000) return "The text is too long.";
  const now = Date.now();
  db.tx(() => {
    if (!body) db.run("DELETE FROM pages WHERE slug = ?", slug);
    // The page title is the h1, so "##" in the text becomes h2.
    else db.run("INSERT OR REPLACE INTO pages VALUES (?, ?, ?, ?)", slug, body,
      renderMarkdown(body, () => undefined).html.replace(/(<\/?h)([3-6])>/g, (_, tag, n) => `${tag}${Math.max(2, n - 2)}>`), now);
    if (slug === "rules" && (agreeAgain || !body)) saveSettings({ rulesSince: body ? String(now) : "0" });
  });
  return "";
}
export const agree = (userId: number) => db.run("UPDATE users SET rules_at = ? WHERE id = ?", Date.now(), userId);
export const rulesPublished = () => !!page("rules");
export const rulesSince = () => Number(settings().rulesSince);
