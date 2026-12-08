/**
 * 真并发验证（2026-10-21）——用**真插件 API**，不靠逻辑副本。
 *
 * 场景：模拟两个会话同时动哨兵任务表
 *   会话A：建一条任务 → 再写一次
 *   会话B：改另一条任务的时刻
 *   → A 的写回不能抹掉 B 的改动；B 的写回不能抹掉 A 新建的
 *
 * 用法：node test_concurrent_real_20261021.mjs [端口]
 *   不传端口就用 DSH GUI 的 URL（从环境或默认 52573）。
 * ⚠️ 前提：插件已加载**修过的那份**（含合并写）。
 */
import http from 'http';

const PORT = process.argv[2] || process.env.DSH_PORT || '52573';
const BASE = 'http://127.0.0.1:' + PORT;

function post(path, payload) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(payload), 'utf8');
    const req = http.request(BASE + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length },
    }, (res) => {
      let b = '';
      res.on('data', c => b += c);
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(new Error(b.slice(0, 200))); } });
    });
    req.on('error', reject);
    req.write(data); req.end();
  });
}
function get(path) {
  return new Promise((resolve, reject) => {
    http.get(BASE + path, (res) => {
      let b = '';
      res.on('data', c => b += c);
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(new Error(b.slice(0, 200))); } });
    }).on('error', reject);
  });
}

let pass = 0, fail = 0;
const chk = (n, c, x) => { if (c) { pass++; console.log('  ✅ ' + n); } else { fail++; console.log('  ❌ ' + n + (x ? ' | ' + x : '')); } };

(async () => {
  console.log('=== 0. 问「跑的是哪份代码」===');
  const sc = await get('/api/sentinel/selfcheck');
  console.log('  port =', PORT, '| pluginVersion =', sc.pluginVersion, '| mergeWrite =', sc.marks && sc.marks.mergeWrite);

  console.log('\n=== 1. 造两个并发改动 ===');
  const TA = 'TMP_并发A_' + Date.now();
  const list0 = await get('/api/sentinel/own-tasks');
  const victim = list0.items.find(t => t.id === '财务数据月更');
  const origAt = victim.at;
  const newAt = (victim.at === '13:30') ? '13:31' : '13:30';

  const rA = await post('/api/sentinel/own-task', {
    op: 'create', title: TA, prompt: '并发验证A', at: '23:58',
    cwd: '<WORKSPACE_ROOT>\\管理', runKind: 'daily', mode: 'daily',
  });
  chk('会话A 建任务成功', rA.ok === true, JSON.stringify(rA).slice(0, 150));

  const rB = await post('/api/sentinel/own-task', { op: 'update', id: victim.id, at: newAt });
  chk('会话B 改时刻成功', rB.ok === true, JSON.stringify(rB).slice(0, 150));

  console.log('\n=== 2. 会话A 再写一次（模拟旧快照回写）===');
  const rA2 = await post('/api/sentinel/own-task', { op: 'update', id: TA, prompt: '并发验证A-改' });
  chk('会话A 二次写成功', rA2.ok === true, JSON.stringify(rA2).slice(0, 150));

  console.log('\n=== 3. 核实：两个人的改动都在吗 ===');
  const list1 = await get('/api/sentinel/own-tasks');
  const a = list1.items.find(t => t.id === TA);
  const v = list1.items.find(t => t.id === victim.id);
  chk('A 的任务还在', !!a, JSON.stringify(list1.items.map(t => t.id).slice(-5)));
  chk('A 的改动生效了', !!a && a.prompt === '并发验证A-改', a ? a.prompt : '');
  chk('B 的时刻改动没被 A 抹掉', !!v && v.at === newAt, v ? v.at + '（期望 ' + newAt + '）' : '没了');

  console.log('\n=== 4. 还原 + 清理 ===');
  await post('/api/sentinel/own-task', { op: 'update', id: victim.id, at: origAt });
  await post('/api/sentinel/own-task', { op: 'delete', id: TA });
  const list2 = await get('/api/sentinel/own-tasks');
  chk('A 的临时任务已清干净', !list2.items.find(t => t.id === TA));
  chk('B 的时刻已还原', list2.items.find(t => t.id === victim.id).at === origAt);

  console.log('\n结果：通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('ERROR: ' + String(e && e.message || e)); process.exit(2); });
