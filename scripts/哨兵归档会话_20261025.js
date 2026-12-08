// 哨兵 · 归档会话（2026-10-25 12:2x）
//   与「哨兵还原未看会话_20261025.js」同款签名算法（自签本地 cookie + Typert Gateway）。
//   用途：把指定会话重新归档（测试回滚 / boss手动处理前的状态复原）。
//
// 用法：node 哨兵归档会话_20261025.js <sid1> [sid2 ...] [--dry-run]
import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

const CRED = "<DSH_CREDENTIALS>";
const b64url = (b) => Buffer.from(b).toString("base64").replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
const b64urlDec = (s) => Buffer.from(s.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (s.length % 4)) % 4), "base64");

function makeCookie(authority) {
  const text = readFileSync(CRED, "utf8");
  const i = text.indexOf("client-connection/browser-session:");
  const secretB64 = text.slice(i, i + 400).match(/secret:\s*([A-Za-z0-9_\-]+)/)[1];
  const now = Date.now();
  const expiresAt = now + 30 * 24 * 3600 * 1000;
  const payload = { version: 1, authority, issuedAt: now, expiresAt };
  const body = b64url(Buffer.from(JSON.stringify(payload), "utf8"));
  const sig = b64url(createHmac("sha256", b64urlDec(secretB64)).update(body).digest());
  const name = "dsh-auth-" + b64url(createHash("sha256").update(authority).digest());
  return `${name}=v1.${body}.${sig}`;
}

async function call(authority, cookie, method, args) {
  const rpcId = randomUUID();
  const r = await fetch(`http://${authority}/api/${method}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId, method, payload: { args } }),
  });
  const t = await r.text();
  try { return JSON.parse(t); } catch { return { ok: false, raw: t, status: r.status }; }
}

const dry = process.argv.includes("--dry-run");
const sids = process.argv.slice(2).filter((a) => !a.startsWith("--") && !a.startsWith("authority="));
const authority = process.argv.find((a) => a.startsWith("authority="))?.slice("authority=".length) || "127.0.0.1:45123";

console.log(`要归档 ${sids.length} 条 ｜ ${dry ? "DRY-RUN" : "真执行"}`);
if (dry) { for (const s of sids) console.log("  " + s); process.exit(0); }

const cookie = makeCookie(authority);
let ok = 0, fail = 0;
for (const sid of sids) {
  const r = await call(authority, cookie, "workspace/archiveSession", { request: { sessionId: sid } });
  if (r?.result?.ok === true) { ok++; console.log("  ✅ " + sid); }
  else { fail++; console.log("  ❌ " + sid + "  " + JSON.stringify(r?.result?.error || r).slice(0, 160)); }
}
console.log(`\n完成：成功 ${ok} ｜ 失败 ${fail}`);
