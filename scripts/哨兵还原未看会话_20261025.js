// 哨兵 · 还原「boss还没看过」的哨兵会话（2026-10-25 12:1x）
//
// 为什么做这件事：
//   10-24 boss令「6 小时内我发过消息的留下，其余归档」⇒ 判据套错对象
//   （哨兵会话是任务自己开的，boss**不需要**发消息 ⇒ 必然全被判「没消息⇒待归档」）。
//   10-25 boss纠正：「新建的任务我还没看过，你总不能归档吧」。
//
// 判据（用哨兵自己的「看没看过」口径，不另造）：
//   看过 = ① 点过「看这次」记进 哨兵已读.json 的 runs
//         ② 跑完之后boss又聊过（DSH 自己的 lastPromptAt）
//   两个都没有 ⇒ 真没看过 ⇒ 豁免归档、还原回来。
//
// 通道：走 DSH 官方 API（workspace/unarchiveSession），**不改 workspace.json**
//   —— DSH 内存是 single 布局权威，改文件必须配重启，改 API 立即生效。
//
// 用法：node 哨兵还原未看会话_20261025.js <plan.json> [--dry-run]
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

const planPath = process.argv[2];
const dry = process.argv.includes("--dry-run");
const authority = process.argv.find((a) => a.startsWith("authority="))?.slice("authority=".length) || "127.0.0.1:45123";

const plan = JSON.parse(readFileSync(planPath, "utf8"));
const targets = plan.unseen_archived || [];
console.log(`要还原 ${targets.length} 条 ｜ ${dry ? "DRY-RUN（不真动）" : "真执行"}`);
console.log(`目标: http://${authority}\n`);

if (dry) {
  for (const s of targets) console.log("  " + s);
  process.exit(0);
}

const cookie = makeCookie(authority);

// 先探一条，确认通道与响应格式（失败就停，绝不硬来）
const probe = await call(authority, cookie, "workspace/unarchiveSession", { request: { sessionId: targets[0] } });
console.log("探针响应:", JSON.stringify(probe).slice(0, 400));
if (!probe || probe?.result?.ok === false) {
  console.error("探针失败，停止。");
  process.exit(1);
}

let ok = 0, fail = 0;
const errors = new Map();
for (let i = 0; i < targets.length; i++) {
  const sid = targets[i];
  try {
    const r = await call(authority, cookie, "workspace/unarchiveSession", { request: { sessionId: sid } });
    if (r?.result?.ok === true) ok++;
    else {
      fail++;
      const code = r?.result?.error?.code || r?.type || "unknown";
      errors.set(code, (errors.get(code) || 0) + 1);
    }
  } catch (e) {
    fail++;
    errors.set("EXC:" + e.message, (errors.get("EXC:" + e.message) || 0) + 1);
  }
  if ((i + 1) % 10 === 0) console.log(`  进度 ${i + 1}/${targets.length}  成功 ${ok} 失败 ${fail}`);
}
console.log(`\n完成：成功 ${ok} ｜ 失败 ${fail}`);
for (const [c, n] of errors) console.log(`  ${c}: ${n}`);
