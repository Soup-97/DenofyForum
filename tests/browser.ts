import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";

let port = 0;
export async function listen(server: Server, wanted = 0) {
  await new Promise<void>((ok) => server.listen(wanted, "127.0.0.1", ok));
  port = (server.address() as AddressInfo).port;
}

/** For a forum that runs in a process of its own. */
export const usePort = (p: number) => { port = p; };

export interface Answer { status: number; location: string; text: string; headers: Record<string, any> }
/** A tiny browser: keeps cookies and sends forms like a real one. */
export class Browser {
  jar = new Map<string, string>();
  /** The last one that was typed. The administration asks for it again after a while, and this browser answers like a person would. */
  password = "";
  /** Off for tests about that question itself. */
  confirms = true;
  send(method: string, path: string, body?: Record<string, string> | Buffer, headers: Record<string, string> = {}): Promise<Answer> {
    const data = body instanceof Buffer ? body : body && new URLSearchParams(body as Record<string, string>).toString();
    return new Promise((ok, fail) => {
      const req = request({ port, method, path, headers: {
        cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "),
        ...(data === undefined ? {} : { "content-length": String(Buffer.byteLength(data)) }), ...(method === "POST" ? { origin: `http://localhost:${port}`, host: `localhost:${port}` } : {}), ...headers } }, (res) => {
        let text = "";
        res.setEncoding("utf8").on("data", (d) => (text += d)).on("end", () => {
          for (const c of res.headers["set-cookie"] ?? []) { const [k, v] = c.split(";")[0].split("="); v ? this.jar.set(k, v) : this.jar.delete(k); }
          ok({ status: res.statusCode!, location: res.headers.location ?? "", text, headers: res.headers });
        });
      });
      req.on("error", fail);
      req.end(data);
    });
  }
  async get(path: string) { return this.again(await this.send("GET", path), () => this.send("GET", path)); }
  private async again(r: Answer, once: () => Promise<Answer>): Promise<Answer> {
    if (!this.confirms || !this.password || !(r.location.startsWith("/admin/confirm?") || (r.status === 403 && r.text.includes('action="/admin/confirm"')))) return r;
    const answer = await this.send("POST", "/admin/confirm", { next: "/admin", current: this.password });
    return answer.status === 303 ? once() : r;
  }
  async post(path: string, body: Record<string, string> = {}, headers = {}) {
    if (body.password) this.password = body.password;
    return this.again(await this.send("POST", path, body, headers), () => this.send("POST", path, body, headers));
  }
}
