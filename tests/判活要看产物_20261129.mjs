/**
 * 验证：判"活干成没干成"要看**产物**，不是"调过工具"（2026-11-29 23:3x）
 *
 * 【现场病例】
 *   11-29 23:20「哨兵系统·每日巡检」被判成功（lastRunDate=2026-11-29），
 *   但 `哨兵巡检.log` 里那天一条记录都没有、`哨兵状态.json` 也没更新。
 *   翻会话文件：整轮只有 4 次工具调用（glob + read×2 + pwsh 探路），然后被 disposed 关掉。
 *
 * 【我最初想错的方向（如实记）】
 *   一开始想按"是不是只读工具"来判。但一验就发现：那轮**调过 pwsh**，
 *   按"只读"根本挡不住它 ⇒ 方向错了。
 *   真正该问的是：**活干成没有？有没有产物？**
 *
 * 【最后落地的判据】
 *   沿用项目一贯纪律「判活只认产出物足迹」——
 *   任务表里配 `expectFiles` 的，跑完要**逐个查产物在不在、是不是今天写的**；
 *   不配的任务行为完全不变（不给人强加新判据）。
 *
 * 本自测钉住：
 *   ① 代码里真的有这道产物校验，而且它**能推翻**"工具跑过就算成功"
 *   ② 没配 expectFiles ⇒ 不误伤（行为不变）
 *   ③ 配了但产物没出来 ⇒ 判失败（并说清哪一项）
 */
import { readFileSync } from 'node:fs'

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('✅ ' + name) }
  else { fail++; console.error('❌ ' + name + (extra ? '  —— ' + extra : '')) }
}

const SRC = readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/plugin/index.js', 'utf8')

console.log('=== ① 判据在不在、会不会推翻"工具跑过" ===')
ok('1-1 有产物校验函数 checkExpectedOutputs',
  /function checkExpectedOutputs/.test(SRC), '')
ok('1-2 产物校验支持 expectFiles',
  /t\?\.expectFiles/.test(SRC) || /t\.expectFiles/.test(SRC), '')
ok('1-3 「工具跑过」那条路里**真的调了**产物校验',
  /if \(usedTool\) \{[\s\S]{0,900}checkExpectedOutputs\(t\)/.test(SRC), '')
ok('1-4 产物没过时**会抛错**（推翻"算成功"）',
  /_out\.checked > 0 && !_out\.ok[\s\S]{0,600}throw new Error/.test(SRC), '')
ok('1-5 抛错文案点明"判据是产物足迹，不是调过工具"',
  /判据是产物足迹/.test(SRC), '')

console.log('\n=== ② 没配 expectFiles 不许误伤 ===')
ok('2-1 没配（数组空）时直接返回 ok:true',
  /if \(!Array\.isArray\(spec\) \|\| spec\.length === 0\) return \{ ok: true, checked: 0 \}/.test(SRC), '')
ok('2-2 只在 checked > 0 时才判失败（没查就不判）',
  /_out\.checked > 0 && !_out\.ok/.test(SRC), '')

console.log('\n=== ③ 关键：这个病例本身 ===')
ok('3-1 代码注释里记了现场（11-29 23:20 那轮）',
  /11-29 23:20/.test(SRC), '')
ok('3-2 注释里承认了"调过工具证明不了干成事"',
  /光"调过工具"证明不了"干成了活"/.test(SRC) || /证明不了/.test(SRC), '')
ok('3-3 没留下"只读工具"那条错误方向（已清掉）',
  !/onlyReadTools/.test(SRC), '')
ok('3-4 没留下死代码 toolsUsedInSession',
  !/toolsUsedInSession/.test(SRC), '')

console.log('\n=== ④ 现有任务里谁配了产物判据 ===')
{
  const p = '<WORKSPACE_ROOT>/管理/哨兵系统/哨兵任务.json'
  let items = []
  try {
    const j = JSON.parse(readFileSync(p, 'utf8'))
    items = j.items || []
  } catch { /* 读不到就跳过 */ }
  const withExpect = items.filter((t) => Array.isArray(t.expectFiles) && t.expectFiles.length)
  console.log('   配了 expectFiles 的任务:', withExpect.length, '/', items.length)
  for (const t of withExpect.slice(0, 6)) {
    console.log('     · ' + String(t.id).slice(0, 34) + '  →  ' + JSON.stringify(t.expectFiles).slice(0, 70))
  }
  ok('4-1 确实有任务在用这个判据（不是我加的摆设）',
    withExpect.length > 0, String(withExpect.length))
}

console.log('\n通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
