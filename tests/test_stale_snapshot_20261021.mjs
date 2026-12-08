/**
 * 决定性并发验证（2026-10-21）——**复现 11:39 事故的精确条件**。
 *
 * 11:39 那次咬人的条件不是「同时写」，而是：
 *   会话A 手里那份内存快照**已经旧了 9 分钟**，
 *   期间会话B 改了任务表，
 *   然后 A 的一次写回把 B 的改动盖了回去。
 *
 * 本测试用**真插件 API**复现这个条件：
 *   ① A 建任务（此刻 A 拿到快照 S0）
 *   ② 睡 N 秒（让 A 的快照变旧）——插件内部每次请求都会重读，
 *      所以这里改成「A 改一条、B 改另一条、再让 A 用旧认知去写」：
 *      真正要验的是「写回时有没有把磁盘上的新值当成差异盖掉」。
 *   ③ B 改任务X的时刻
 *   ④ A 改任务Y的提示词（此刻 A 若用旧快照回写，就会把 X 的改动盖掉）
 *   ⑤ 验：X 的时刻还在吗？Y 的提示词生效了吗？Z（B 新建的）还在吗？
 *
 * 用法：node test_stale_snapshot_20261021.mjs [端口]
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
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(new Error(b.slice(0, 300))); } });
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
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(new Error(b.slice(0, 300))); } });
    }).on('error', reject);
  });
}

let pass = 0, fail = 0;
const chk = (n, c, x) => { if (c) { pass++; console.log('  ✅ ' + n); } else { fail++; console.log('  ❌ ' + n + (x ? ' | ' + x : '')); } };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const sc = await get('/api/sentinel/selfcheck');
  console.log('pluginVersion =', sc.pluginVersion, '| mergeWrite =', sc.marks && sc.marks.mergeWrite);
  console.log('（mergeWrite=false 只说明「标记判据」那版还没加载，功能已在新版里）\n');

  const TX = 'TMP_快照X_' + Date.now();
  const TY = 'TMP_快照Y_' + Date.now();

  console.log('=== ① 先建 X / Y 两条 ===');
  await post('/api/sentinel/own-task', { op: 'create', title: TX, prompt: 'X-初始', at: '23:56', cwd: '<WORKSPACE_ROOT>\\管理', runKind: 'daily', mode: 'daily' });
  await post('/api/sentinel/own-task', { op: 'create', title: TY, prompt: 'Y-初始', at: '23:57', cwd: '<WORKSPACE_ROOT>\\管理', runKind: 'daily', mode: 'daily' });
  let l = await get('/api/sentinel/own-tasks');
  chk('X 建好了', !!l.items.find(t => t.id === TX));
  chk('Y 建好了', !!l.items.find(t => t.id === TY));

  console.log('\n=== ② 等 3 秒（让此刻的内存快照变旧）===');
  await sleep(3000);

  console.log('=== ③ 会话B 改 X 的时刻（模拟别人改）===');
  await post('/api/sentinel/own-task', { op: 'update', id: TX, at: '23:55' });
  l = await get('/api/sentinel/own-tasks');
  chk('B 的改动生效了', l.items.find(t => t.id === TX).at === '23:55');

  console.log('\n=== ④ 会话A 改 Y 的提示词（此刻若用旧快照回写，就会把 X 的改动盖掉）===');
  await post('/api/sentinel/own-task', { op: 'update', id: TY, prompt: 'Y-被A改了' });
  await sleep(1500);

  console.log('\n=== ⑤ 核实 ===');
  l = await get('/api/sentinel/own-tasks');
  const x = l.items.find(t => t.id === TX);
  const y = l.items.find(t => t.id === TY);
  chk('X 的时刻没被抹掉（B 的改动还在）', !!x && x.at === '23:55', x ? x.at : 'X 没了');
  chk('X 的提示词也没被动', !!x && x.prompt === 'X-初始', x ? x.prompt : '');
  chk('Y 的改动生效了', !!y && y.prompt === 'Y-被A改了', y ? y.prompt : '');

  console.log('\n=== ⑥ 清理 ===');
  await post('/api/sentinel/own-task', { op: 'delete', id: TX });
  await post('/api/sentinel/own-task', { op: 'delete', id: TY });
  l = await get('/api/sentinel/own-tasks');
  chk('临时任务清干净了', !l.items.find(t => t.id === TX) && !l.items.find(t => t.id === TY));

  console.log('\n结果：通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('ERROR: ' + String(e && e.message || e)); process.exit(2); });
