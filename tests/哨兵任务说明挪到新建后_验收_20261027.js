(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const res = {}
  try {
    for (const b of document.querySelectorAll('button')) {
      if ((b.innerText || '').trim().startsWith('哨兵')) { b.click(); break }
    }
    await sleep(2400)

    const body0 = document.body.innerText || ''
    const vm = body0.match(/界面\s*(\S+)/)
    res.version = vm ? vm[1] : ''

    const newBtn = [...document.querySelectorAll('button')]
      .find((x) => (x.innerText || '').trim() === '＋ 新建哨兵任务')
    res.hasNewBtn = !!newBtn

    const qs = [...document.querySelectorAll('button')]
      .filter((x) => (x.innerText || '').trim() === '?')
    res.qCount = qs.length

    if (newBtn && qs[0]) {
      const nb = newBtn.parentElement
      const kids = [...nb.children]
      const newIdx = kids.indexOf(newBtn)
      // 紧跟在新建按钮后面的是不是那个问号（InfoTip 外层是个 span，里面一个 ? 按钮）
      const after = kids[newIdx + 1]
      res.tipIsNextSibling = !!(after && after.querySelector && after.querySelector('button') &&
        (after.innerText || '').trim() === '?')
      // 视觉上问号在新建按钮右侧
      const a = newBtn.getBoundingClientRect()
      const b = qs[0].getBoundingClientRect()
      res.tipRightOfNew = b.left >= a.right - 2
    }

    // 标题「哨兵任务」旁边还有没有问号（应该挪走了）
    const heading = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')]
      .find((h) => (h.textContent || '').trim() === '哨兵任务')
    if (heading) {
      const nx = heading.nextElementSibling
      res.tipStillAtTitle = !!(nx && nx.querySelector && nx.querySelector('button') &&
        (nx.innerText || '').trim() === '?')
    } else {
      res.tipStillAtTitle = 'no-heading-found'
    }

    // 点击问号 → 说明出不出来
    if (qs[0]) {
      qs[0].click()
      await sleep(700)
      res.clickShowsText = (document.body.innerText || '').includes('不会出现在 DSH 的自动化任务页')
    }
  } catch (e) {
    res.error = String(e && e.message ? e.message : e)
  }
  return JSON.stringify(res)
})()