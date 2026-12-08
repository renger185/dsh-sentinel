/**
 * writeOwnTasks 合并写 · 离线自测（2026-10-21 第二版·对齐最终设计）
 * 不碰生产文件：全部在临时目录里跑。
 *
 * 最终设计（比第一版更严）：
 *   · patches  —— 只写调用方**明确声明**的字段
 *   · additions —— 只新增调用方**明确声明**要加的条目
 *   · removedIds —— 只删调用方**明确声明**要删的条目
 *   · 其余磁盘内容**一律不碰**（不再靠「内存 vs 磁盘不同」推断，那是 11:39 事故的根因）
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge_test2_'));
const ownTasksFile = path.join(tmpDir, '哨兵任务.json');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeFileSync = fs.writeFileSync;
const unlinkSync = fs.unlinkSync;
const fmtLocal = () => '2026-10-21 14:00:00';

function writeOwnTasks(items, opts) {
  const removed = new Set((opts && opts.removedIds) || []);
  const patches = (opts && opts.patches) || null;
  const additions = (opts && opts.additions) || null;
  let diskItems = [];
  try {
    const raw = readJson(ownTasksFile);
    if (raw && Array.isArray(raw.items)) diskItems = raw.items;
  } catch { }
  const byId = new Map();
  for (const d of diskItems) byId.set(String(d.id), d);
  if (patches) {
    for (const [id, fields] of Object.entries(patches)) {
      const d = byId.get(String(id));
      if (!d) continue;
      Object.assign(d, fields);
    }
  }
  if (additions) {
    for (const a of additions) {
      if (!a || !a.id) continue;
      if (byId.has(String(a.id))) continue;
      diskItems.push(a);
      byId.set(String(a.id), a);
    }
  }
  if (removed.size) {
    diskItems = diskItems.filter((t) => !removed.has(String(t.id)));
  }
  const payload = JSON.stringify({ updatedAt: fmtLocal(), items: diskItems }, null, 2) + '\n';
  writeFileSync(ownTasksFile, payload, 'utf8');
  return diskItems;
}

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name + (extra ? ' | ' + extra : '')); }
}
function seed(items) { writeFileSync(ownTasksFile, JSON.stringify({ updatedAt: 'x', items }, null, 2), 'utf8'); }
function disk() { return readJson(ownTasksFile).items; }
function get(id) { return disk().find(x => x.id === id); }

console.log('=== ① 别人同时改了同一条的另一字段 → 我的写回不能抹掉它 ===');
seed([{ id: 'A', at: '07:00', prompt: 'pA', enabled: true }]);
// 别人把 A 的 prompt 改了
seed([{ id: 'A', at: '07:00', prompt: 'pA-NEW-BY-OTHER', enabled: true }]);
// 我只声明改 at
writeOwnTasks([{ id: 'A', at: '07:00', prompt: 'pA', enabled: true }],
  { patches: { A: { at: '07:10' } } });
check('别人的改动（prompt）保住了', get('A').prompt === 'pA-NEW-BY-OTHER', JSON.stringify(get('A')));
check('我改的（at）生效了', get('A').at === '07:10');

console.log('=== ② 别人同时改了另一条任务 → 不能抹掉 ===');
seed([{ id: 'A', at: '07:00' }, { id: 'B', at: '09:00', prompt: 'pB' }]);
seed([{ id: 'A', at: '07:00' }, { id: 'B', at: '09:30', prompt: 'pB-NEW' }]);
writeOwnTasks([{ id: 'A', at: '07:00' }, { id: 'B', at: '09:00', prompt: 'pB' }],
  { patches: { A: { at: '07:10' } } });
check('B 完全没被动', get('B').at === '09:30' && get('B').prompt === 'pB-NEW', JSON.stringify(get('B')));

console.log('=== ③ 别人同时新增了一条 → 不能被我抹掉 ===');
seed([{ id: 'A', at: '07:00' }]);
seed([{ id: 'A', at: '07:00' }, { id: 'OTHER_NEW', at: '20:00', prompt: '别人刚加的' }]);
writeOwnTasks([{ id: 'A', at: '07:00' }], { patches: { A: { at: '07:10' } } });
check('别人新增的条目保住了', !!get('OTHER_NEW'), JSON.stringify(disk().map(x => x.id)));

console.log('=== ④ 我新建的任务 → 落盘 ===');
seed([{ id: 'A', at: '07:00' }]);
writeOwnTasks([], { additions: [{ id: 'NEW', at: '12:00', prompt: 'pNEW' }] });
check('新任务落盘了', !!get('NEW'), JSON.stringify(disk().map(x => x.id)));
check('老任务没丢', !!get('A'));

console.log('=== ⑤ 我删的任务 → 真删掉 ===');
seed([{ id: 'A', at: '07:00' }, { id: 'DEL', at: '11:00' }]);
writeOwnTasks([], { removedIds: ['DEL'] });
check('删掉的不在了', !get('DEL'), JSON.stringify(disk().map(x => x.id)));
check('没删的还在', !!get('A'));

console.log('=== ⑥ 磁盘有、内存里没有 → 保留（不能误当删除） ===');
seed([{ id: 'A', at: '07:00' }, { id: 'KEEP', at: '21:00' }]);
writeOwnTasks([], { patches: { A: { at: '07:10' } } });
check('KEEP 保住了', !!get('KEEP'), JSON.stringify(disk().map(x => x.id)));

console.log('=== ⑦ patches 只写指定字段，其余保持磁盘版 ===');
seed([{ id: 'A', at: '07:00', prompt: 'pA', enabled: true, lastRunAt: '08:00' }]);
writeOwnTasks([{ id: 'A', at: '07:00', prompt: 'pA', enabled: true, lastRunAt: '08:00' }],
  { patches: { A: { lastRunAt: '14:30' } } });
check('指定字段更新了', get('A').lastRunAt === '14:30');
check('没指定的字段原样', get('A').prompt === 'pA' && get('A').at === '07:00' && get('A').enabled === true);

console.log('=== ⑧ patches 打在不存在的 id 上 → 不炸、不新增 ===');
seed([{ id: 'A', at: '07:00' }]);
try {
  writeOwnTasks([], { patches: { GHOST: { at: '99:99' } } });
  check('没抛异常', true);
  check('没有凭空多出条目', disk().length === 1, JSON.stringify(disk().map(x => x.id)));
} catch (e) { check('没抛异常', false, String(e)); }

console.log('=== ⑨ 派发器记账场景：只写记账字段，不碰别的 ===');
seed([{ id: 'A', at: '07:00', prompt: 'pA', lastRunDate: '2026-10-20', lastRunAt: '2026-10-20 08:00:00', runs: [{ at: 'x' }] }]);
// 派发器只声明记账字段
writeOwnTasks([{ id: 'A', at: '07:00', prompt: 'pA' }], { patches: { A: {
  lastRunDate: '2026-10-21', lastRunAt: '2026-10-21 07:50:00', lastSlot: '2026-10-21 07:50',
  lastSessionId: 'sess-1', lastError: '', lastSkip: '', lastSkipSlot: '', needsCatchUp: false,
  runs: [{ at: '2026-10-21 07:50', ok: true }],
} } });
const A = get('A');
check('记账字段全更新了', A.lastRunDate === '2026-10-21' && A.lastSlot === '2026-10-21 07:50' && A.runs.length === 1, JSON.stringify(A));
check('没声明的字段（at/prompt）原样', A.at === '07:00' && A.prompt === 'pA');

console.log('\n结果：通过 ' + pass + ' 项，失败 ' + fail + ' 项');
try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { }
process.exit(fail ? 1 : 0);
