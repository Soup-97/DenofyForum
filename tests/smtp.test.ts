import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as tls from "node:tls";
import { smtpSend } from "../src/smtp.ts";
import { FakeSmtp } from "./smtp-server.ts";

const dir = mkdtempSync(join(tmpdir(), "denofy-"));
const servers: FakeSmtp[] = [];
after(() => { servers.forEach((s) => s.server.close()); rmSync(dir, { recursive: true }); });
const start = async (o = {}) => { const s = new FakeSmtp(o); await s.start(); servers.push(s); return s; };
const MSG = "Subject: Hi\r\n\r\n" + Buffer.from("text").toString("base64");

test("Never sends unencrypted to another machine", async () => {
  const s = await start();
  // 0.0.0.0 reaches this machine but isn't one of the names treated as local
  await assert.rejects(smtpSend(new URL(`smtp://user:secret@0.0.0.0:${s.port}`), "a@x.example", "b@x.example", MSG), /no encryption/);
  assert.equal(s.inbox.length, 0);
});

test("STARTTLS: checks the certificate, then logs in and sends encrypted", async (t) => {
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k"), "-out", join(dir, "c"), "-days", "2",
      "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"], { stdio: "ignore" });
  } catch { return t.skip("openssl not available"); }
  const key = readFileSync(join(dir, "k"), "utf8"), cert = readFileSync(join(dir, "c"), "utf8");
  const s = await start({ tls: { key, cert }, password: "p@ss/word" });
  const at = (pw: string) => new URL(`smtp://user:${encodeURIComponent(pw)}@localhost:${s.port}`);
  await assert.rejects(smtpSend(at("p@ss/word"), "a@x.example", "b@x.example", MSG), /self.signed/i);
  assert.equal(s.inbox.length, 0);

  if (!("setDefaultCACertificates" in tls)) return;
  tls.setDefaultCACertificates([...tls.getCACertificates("default"), cert]);
  await assert.rejects(smtpSend(at("wrong"), "a@x.example", "b@x.example", MSG), (e: any) => /535/.test(e.message) && !e.permanent && !e.message.includes("wrong\0"));
  await smtpSend(at("p@ss/word"), "a@x.example", "b@x.example", MSG);
  assert.equal(s.inbox.length, 1);
  assert.equal(s.inbox[0].encrypted, true);
});

test("An unreachable server gives a clear error", async () => {
  await assert.rejects(smtpSend(new URL("smtp://127.0.0.1:1"), "a@x.example", "b@x.example", MSG), /ECONNREFUSED/);
});
