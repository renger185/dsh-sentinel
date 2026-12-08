(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const tabs = [
    { name: '哨兵任务', probe: '不会出现在 DSH 的自动化任务页' },
    { name: '现行脚本', probe: '只管 Windows 计划任务' },
    { name: '历史完成', probe: '只放哨兵任务跑完的记录' },
    { name: '任务回收站', probe: '删掉的任务会先来这里' },
    { name: '待办事项', probe: '要做的事按四象限排好' },
  ]
  const out = { version: '', tabs: {} }
  try {
    // 先点左下角「哨兵」入口，把哨兵系统界面打开（首页默认落在「新会话」）
    const entry = document.querySelector('[title*="哨兵"]') || document.querySelector('[aria-label*="哨兵"]')
    if (entry) entry.click()
    await sleep(2500)
    if (!(document.body.innerText || '').includes('界面 ')) {
      const e2 = [...document.querySelectorAll('button,div,span,a')].find((x) =>
        (x.innerText || '').trim() === '哨兵' && x.getAttribute('role') !== 'tab')
      if (e2) e2.click()
      await sleep(2500)
    }

    const body = document.body.innerText || ''
    const vm = body.match(/界面\s*(\S+)/)
    out.version = vm ? vm[1] : ''

    const tabBtn = (name) => [...document.querySelectorAll('button')]
      .find((x) => (x.innerText || '').trim() === name)

    for (const t of tabs) {
      const r = { tabClicked: false, bigTitleLeaf: null, qCount: 0, tipAfterNew: null, clickShows: null }
      const btn = tabBtn(t.name)
      if (!btn) { out.tabs[t.name] = { ...r, err: 'no-tab-button' }; continue }
      btn.click()
      await sleep(2000)
      r.tabClicked = true

      // ① 还有没有「大标题」叶子节点（不含按钮，文本正好等于页名）
      const leaves = [...document.querySelectorAll('div,span,h1,h2,h3,h4')].filter((el) => {
        if (el.children && el.children.length > 0) return false
        const s = (el.innerText || '').trim()
        return s === t.name
      })
      r.bigTitleLeaf = leaves.length
      // 也扫一下有没有 h1-h6 正好是页名
      const heads = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')]
        .filter((h) => (h.innerText || '').trim() === t.name)
      r.bigTitleHead = heads.length

      // ② 页面上「?」数量
      const qs = [...document.querySelectorAll('button')].filter((x) => (x.innerText || '').trim() === '?')
      r.qCount = qs.length

      // ③ 哨兵任务：问号是否紧跟在「＋ 新建哨兵任务」后面
      if (t.name === '哨兵任务') {
        const newBtn = [...document.querySelectorAll('button')]
          .find((x) => (x.innerText || '').trim() === '＋ 新建哨兵任务')
        if (newBtn && qs[0]) {
          const kids = [...newBtn.parentElement.children]
          const after = kids[kids.indexOf(newBtn) + 1]
          r.tipAfterNew = !!(after && after.querySelector && after.querySelector('button') &&
            (after.innerText || '').trim() === '?')
        }
        r.hasSearch = !!(document.querySelector('input[placeholder*="搜索"]') ||
          [...document.querySelectorAll('input')].some((i) => (i.placeholder || '').indexOf('搜索') >= 0))
      }

      // ④ 点问号 → 说明出来
      if (qs[0]) {
        qs[0].click()
        await sleep(600)
        r.clickShows = (document.body.innerText || '').includes(t.probe)
      }
      out.tabs[t.name] = r
    }

    // 收尾回到「哨兵任务」并把它的「?」点开，方便截一张给boss看的图
    const ownBtn = tabBtn('哨兵任务')
    if (ownBtn) {
      ownBtn.click()
      await sleep(1800)
      const q2 = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === '?')
      if (q2) { q2.click(); await sleep(600) }
    }
  } catch (e) {
    out.error = String(e && e.message ? e.message : e)
  }
  return JSON.stringify(out)
})()