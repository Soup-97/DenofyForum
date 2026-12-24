/**
 * The menu of the administration, and which part of it a page belongs to.
 * A new page needs one line here. Pages that aren't listed work, too, but only full administrators can open them.
 */
export const AREAS = {
  general: ["General", "Name, language, registration, email, statistics"],
  looks: ["Looks and pages", "Layout, themes, style, own pages, legal texts"],
  forums: ["Forums", "Forums, their permissions, labels"],
  members: ["Members", "Members, groups, profile fields, badges"],
  moderation: ["Moderation", "Warnings, rules, announcements"],
} as const satisfies Record<string, [string, string]>;
export type Area = keyof typeof AREAS;
export const isArea = (s: string): s is Area => Object.hasOwn(AREAS, s);
/** Extensions, logins, webhooks and backups lead to everything else, so this can't be given to anybody in part. */
export const FULL = "full";

export interface AdminPage {
  href: string; label: string;
  /** Who may open it, if that differs from the group of the menu. */
  area?: Area | typeof FULL | Area[];
  /** Further addresses that belong to it although they start differently. */
  also?: string[];
  /** Further pages in which the search looks for settings. */
  find?: string[];
  /** Nothing to find here. */
  silent?: boolean;
}
export interface MenuGroup { area: Area | typeof FULL; label: string; icon: string; pages: AdminPage[] }

export const MENU: MenuGroup[] = [
  { area: "general", label: "General", icon: "gear", pages: [
    { href: "/admin", label: "Overview", silent: true },
    { href: "/admin/settings", label: "Settings", also: ["/admin/test-mail"] },
    { href: "/admin/start", label: "First steps", silent: true },
    { href: "/admin/stats", label: "Statistics", silent: true },
  ] },
  { area: "looks", label: "Looks and pages", icon: "palette", pages: [
    { href: "/admin/home", label: "Layout" },
    { href: "/admin/themes", label: "Themes" },
    { href: "/admin/style", label: "Style" },
    { href: "/admin/pages", label: "Pages", find: ["/admin/pages/own/new"] },
  ] },
  { area: "forums", label: "Forums", icon: "forums", pages: [
    { href: "/admin/forums", label: "Forums", find: ["/admin/forums/new"] },
    { href: "/admin/permissions/copy", label: "Copy permissions" },
    { href: "/admin/permissions", label: "Explain a permission", area: ["forums", "members"] },
    { href: "/admin/labels", label: "Labels" },
    { href: "/admin/feeds", label: "Feeds", area: FULL },
  ] },
  { area: "members", label: "Members", icon: "people", pages: [
    { href: "/admin/members", label: "Members" },
    { href: "/admin/groups", label: "Groups", find: ["/admin/groups/2/rights", "/admin/groups/2/limits"] },
    { href: "/admin/fields", label: "Profile fields" },
    { href: "/admin/mailings", label: "Messages", area: FULL },
    { href: "/admin/badges", label: "Badges", also: ["/admin/ranks"] },
  ] },
  { area: "moderation", label: "Moderation", icon: "shield", pages: [
    { href: "/admin/warnings", label: "Warnings" },
    { href: "/admin/rules", label: "Rules" },
    { href: "/admin/announcements", label: "Announcements" },
  ] },
  { area: FULL, label: "Technology", icon: "wrench", pages: [
    { href: "/admin/pictures", label: "Pictures" },
    { href: "/admin/logins", label: "Logins" },
    { href: "/admin/webhooks", label: "Webhooks" },
    { href: "/admin/extensions", label: "Extensions" },
    { href: "/admin/log", label: "Logs", silent: true },
    { href: "/admin/system", label: "System" },
  ] },
];
/** Pages of extensions. They have a group of their own at the end. */
const own: MenuGroup = { area: FULL, label: "From extensions", icon: "plug", pages: [] };
export const menu = (): MenuGroup[] => own.pages.length ? [...MENU, own] : MENU;
export function addAdminPage(href: string, label: string): () => void {
  const page = { href, label };
  own.pages.push(page);
  return () => { const i = own.pages.indexOf(page); if (i >= 0) own.pages.splice(i, 1); };
}

export const areasFor = (g: MenuGroup, p: AdminPage) => [p.area ?? g.area].flat();
const starts = (path: string, href: string) => path === href || (href !== "/admin" && path.startsWith(`${href}/`));
/** The page of the menu an address belongs to. The most exact one counts. */
export function pageAt(path: string): { group: MenuGroup; page: AdminPage } | undefined {
  let best: { group: MenuGroup; page: AdminPage } | undefined, length = 0;
  for (const group of menu()) for (const page of group.pages) for (const href of [page.href, ...page.also ?? []]) {
    if (starts(path, href) && href.length > length) { best = { group, page }; length = href.length; }
  }
  return best;
}
/** Which areas open this address. Without an entry only full administrators may. */
export function areasAt(path: string): readonly string[] {
  if (path === "/admin/search" || path === "/admin/confirm" || path === "/admin/confirm/again") return Object.keys(AREAS);
  const at = pageAt(path);
  return at ? areasFor(at.group, at.page) : [FULL];
}
