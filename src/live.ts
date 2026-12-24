/**
 * Tells open pages that something changed. Only "something": the page then asks for the details, and every
 * question goes through the usual permission checks.
 */
import type { ServerResponse } from "node:http";

interface Client { userId: number; topicId: number; res: ServerResponse }
const clients = new Set<Client>();
const MAX = 5000, PER_PERSON = 8, HOUR = 3600_000;

let waiting = new Map<Client, Set<string>>();
function tell(who: (c: Client) => boolean, event: string) {
  if (!clients.size) return;
  if (!waiting.size) setImmediate(() => {
    const now = waiting;
    waiting = new Map();
    for (const [c, events] of now) for (const e of events) c.res.write(`event: ${e}\ndata: 1\n\n`);
  });
  for (const c of clients) if (who(c)) waiting.set(c, (waiting.get(c) ?? new Set()).add(event));
}
export const tellTopic = (topicId: number) => tell((c) => c.topicId === topicId, "posts");

/** Members who got something new, for push messages. */
export const news = new Map<number, number>();
export function tellUser(userId: number, push = true) {
  tell((c) => c.userId === userId, "status");
  if (push && !news.has(userId)) news.set(userId, Date.now());
}

export function connect(res: ServerResponse, userId: number, topicId: number) {
  const mine = [...clients].filter((c) => c.userId === userId);
  if (clients.size >= MAX) return void res.end();
  if (mine.length >= PER_PERSON) mine[0].res.end();
  const client = { userId, topicId, res };
  clients.add(client);
  res.write("retry: 10000\n\n");
  const end = setTimeout(() => res.end(), HOUR);
  end.unref();
  res.on("close", () => { clients.delete(client); waiting.delete(client); clearTimeout(end); });
}
// Without a sign of life, proxies close quiet connections.
setInterval(() => { for (const c of clients) c.res.write(": \n\n"); }, 25_000).unref();
export const closeAll = () => { for (const c of clients) c.res.end(); };
