(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

  // 打开哨兵插件（页签行第一个按钮文本以「哨兵」开头）
  for (const b of document.querySelectorAll('button')) {
    if ((b.innerText || '').trim().startsWith('哨兵')) { b.click(); break }
  }
  await sleep(2200)

  const body = document.body.innerText || ''
  const out = { tabs: [], nativeGone: true, bannerGone: true, backupTitle: '', version: '' }

  // ① 页签清单：把页签行里所有按钮文字收齐
  const tabButtons = [...document.querySelectorAll('button')]
    .filter((b) => ['哨兵任务', '现行脚本', '历史完成', '任务回收站', '待办事项', '原生任务']
      .includes((b.innerText || '').trim()))
  out.tabs = tabButtons.map((b) => b.innerText.trim())
  out.nativeGone = !out.tabs.includes('原生任务')

  // ② 常显说明条：原来那句「每天 23:00 自动备份一次全部自动化任务」不应再铺在正文里
  out.bannerGone = !body.includes('每天 23:00 自动备份一次全部自动化任务')

  // ③ 「自动备份」按钮的悬浮说明（title）里应该带着那句说明
  const ab = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === '自动备份')
  out.backupTitle = ab ? (ab.getAttribute('title') || '') : 'NOT FOUND'

  // ④ 界面版本号（右上角小字）
  const vm = body.match(/界面\s*(\S+)/)
  out.version = vm ? vm[1] : ''

  return out
})()