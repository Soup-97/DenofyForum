/** Minimal SMTP client: EHLO, STARTTLS, AUTH, one message per connection. */
import { connect as tcp, type Socket } from "node:net";
import { connect as tls } from "node:tls";
import { hostname } from "node:os";

/** `permanent` means the server will never accept this message, so retrying is pointless. */
export class SmtpError extends Error {
  readonly permanent: boolean;
  constructor(message: string, permanent = false) { super(message); this.permanent = permanent; }
}
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);
const TIMEOUT = 20_000;

class Conn {
  private buffer = "";
  private lines: string[] = [];
  private wake?: () => void;
  private error?: Error;
  readonly socket: Socket;

  constructor(socket: Socket) {
    this.socket = socket;
    const fail = (e: Error) => { this.error ??= e; this.wake?.(); };
    socket.setEncoding("utf8");
    socket.setTimeout(TIMEOUT, () => fail(new SmtpError("The mail server took too long to answer.")));
    socket.on("error", (e) => fail(new SmtpError(e.message || "Connection failed.")));
    socket.on("close", () => fail(new SmtpError("The mail server closed the connection.")));
    socket.on("data", (d) => {
      this.buffer += d;
      if (this.buffer.length > 100_000) return fail(new SmtpError("The mail server sent too much data."));
      const parts = this.buffer.split(/\r?\n/);
      this.buffer = parts.pop()!;
      this.lines.push(...parts);
      this.wake?.();
    });
  }
  /** Reads one complete (possibly multi-line) reply. */
  async reply(): Promise<{ code: number; text: string }> {
    for (;;) {
      const end = this.lines.findIndex((l) => /^\d{3}(?: |$)/.test(l));
      if (end >= 0) {
        const lines = this.lines.splice(0, end + 1);
        return { code: Number(lines[end].slice(0, 3)), text: lines.map((l) => l.slice(4)).join("\n") };
      }
      if (this.error) throw this.error;
      await new Promise<void>((ok) => { this.wake = ok; });
    }
  }
  async send(line: string, expect: number, label = line): Promise<string> {
    this.socket.write(line + "\r\n");
    const r = await this.reply();
    if (Math.floor(r.code / 100) !== expect) throw new SmtpError(`${label}: ${r.code} ${r.text}`.slice(0, 300), r.code >= 500);
    return r.text;
  }
  /** Anything received before encryption starts could have been injected by a third party. */
  get clean() { return !this.buffer && !this.lines.length; }
}

const ready = (s: Socket, event: string) => new Promise<void>((ok, fail) => {
  s.once(event, ok);
  s.once("error", (e) => fail(new SmtpError(e.message || "Connection failed.")));
  s.setTimeout(TIMEOUT, () => { s.destroy(); fail(new SmtpError("The mail server took too long to answer.")); });
});

export async function smtpSend(server: URL, from: string, to: string, message: string): Promise<void> {
  const secure = server.protocol === "smtps:";
  const host = server.hostname.replace(/^\[|\]$/g, "");
  const port = Number(server.port) || (secure ? 465 : 587);
  const servername = /^[\d.]+$|:/.test(host) ? undefined : host;
  let socket: Socket = secure ? tls({ host, port, servername }) : tcp({ host, port });
  try {
    await ready(socket, secure ? "secureConnect" : "connect");
    let c = new Conn(socket);
    const hello = await c.reply();
    if (hello.code !== 220) throw new SmtpError(`Greeting: ${hello.code} ${hello.text}`);
    const ehlo = `EHLO ${hostname().replace(/[^\w.-]/g, "") || "localhost"}`;
    let features = await c.send(ehlo, 2);
    let encrypted = secure;
    if (!secure && /^STARTTLS$/im.test(features)) {
      await c.send("STARTTLS", 2);
      if (!c.clean) throw new SmtpError("Unexpected data before encryption started.");
      socket.removeAllListeners("data");
      const plain = socket;
      socket = tls({ socket: plain, host, servername });
      await ready(socket, "secureConnect");
      c = new Conn(socket);
      features = await c.send(ehlo, 2);
      encrypted = true;
    }
    if (!encrypted && !LOCAL.has(server.hostname)) throw new SmtpError("The mail server offers no encryption. Nothing was sent.");
    if (server.username) {
      const user = decodeURIComponent(server.username), pass = decodeURIComponent(server.password);
      const b64 = (s: string) => Buffer.from(s).toString("base64");
      try {
        if (/^AUTH\b.*\bPLAIN\b/im.test(features)) await c.send(`AUTH PLAIN ${b64(`\0${user}\0${pass}`)}`, 2, "Login");
        else {
          await c.send("AUTH LOGIN", 3, "Login");
          await c.send(b64(user), 3, "Login");
          await c.send(b64(pass), 2, "Login");
        }
      } catch (e) { throw new SmtpError((e as Error).message); } // wrong credentials are our problem, not the message's
    }
    try { await c.send(`MAIL FROM:<${from}>`, 2); } catch (e) { throw new SmtpError((e as Error).message); }
    await c.send(`RCPT TO:<${to}>`, 2, "Recipient");
    await c.send("DATA", 3);
    await c.send(message.replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..") + "\r\n.", 2, "Message");
    socket.write("QUIT\r\n");
  } finally {
    socket.end();
    setTimeout(() => socket.destroy(), 1000).unref();
  }
}
