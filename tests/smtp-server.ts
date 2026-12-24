import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { TLSSocket } from "node:tls";

export interface Received { from: string; to: string; subject: string; text: string; raw: string; login: string; encrypted: boolean }

/** A mail server for tests. It collects mails instead of delivering them. */
export class FakeSmtp {
  inbox: Received[] = [];
  /** Answers for the next recipients, e.g. "451 later". */
  refuse: string[] = [];
  server: Server;
  port = 0;
  constructor(o: { tls?: { key: string; cert: string }; password?: string } = {}) {
    this.server = createServer((s) => this.talk(s, o, false));
  }
  async start() {
    await new Promise<void>((ok) => this.server.listen(0, "127.0.0.1", ok));
    this.port = (this.server.address() as AddressInfo).port;
  }
  private talk(s: Socket, o: { tls?: { key: string; cert: string }; password?: string }, encrypted: boolean) {
    let buf = "", data = false, from = "", to = "", login = "";
    const say = (l: string) => s.write(l + "\r\n");
    s.on("error", () => {});
    if (!encrypted) say("220 test");
    s.on("data", (d) => {
      buf += d.toString("latin1");
      for (;;) {
        if (data) {
          const end = buf.indexOf("\r\n.\r\n");
          if (end < 0) return;
          const raw = buf.slice(0, end).replace(/^\.\./gm, ".");
          buf = buf.slice(end + 5);
          data = false;
          const [head, body] = raw.split("\r\n\r\n");
          const subject = /^Subject: ((?:.|\r\n )*)$/m.exec(head)![1].replace(/\r\n /g, "").replace(/=\?UTF-8\?B\?(.*?)\?=/g, (_, b) => Buffer.from(b, "base64").toString());
          this.inbox.push({ from, to, subject, text: Buffer.from(body, "base64").toString(), raw, login, encrypted });
          say("250 ok");
        }
        const nl = buf.indexOf("\r\n");
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        if (line.startsWith("EHLO")) say(`250-test\r\n${o.tls && !encrypted ? "250-STARTTLS\r\n" : ""}250 AUTH PLAIN LOGIN`);
        else if (line === "STARTTLS") {
          say("220 go");
          s.removeAllListeners("data");
          this.talk(new TLSSocket(s, { isServer: true, ...o.tls }), o, true);
          return;
        } else if (line.startsWith("AUTH PLAIN")) {
          login = Buffer.from(line.slice(11), "base64").toString();
          say(!o.password || login.endsWith("\0" + o.password) ? "235 ok" : "535 wrong password");
        } else if (line.startsWith("MAIL")) { from = line.slice(11, -1); say("250 ok"); }
        else if (line.startsWith("RCPT")) { to = line.slice(9, -1); say(this.refuse.shift() ?? "250 ok"); }
        else if (line === "DATA") { data = true; say("354 go"); }
        else if (line === "QUIT") { say("221 bye"); s.end(); }
        else say("500 what?");
      }
    });
  }
}
