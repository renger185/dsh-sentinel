/**
 * 哨兵系统 — 浏览器半边。
 *
 * 左下角「设置」旁边一个特种车辆式的旋转警报灯（boss 2026-10-19 定的形象）：
 *   · 一切正常   → 绿灯（慢转）
 *   · 任务异常   → 红灯（快转，更显眼）
 *   · 没巡检过   → 黑灯（不转，不谎报正常）
 * 点它打开哨兵面板，再从面板进「自定义编辑」独立页。
 *
 * 数据走本机同源 /api/sentinel/*（Host 半边提供），不用 host.call——
 * 那条路没在本机验证过，同源接口有先例（our-free-model）。
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-sentinel',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useState, useMemo, useRef } = React;

    const PANEL_KEY = 'sentinel';
    const EDIT_KEY = 'sentinel-edit';
    const API = '/api/sentinel';
    // ⚠️ 2026-10-26 15:3x boss拍板：30 秒 → **10 秒**（「把轮询的 30 秒改成 10 秒」）。
    //   代价实测过：状态接口 11–1611 毫秒（首慢后快）、历史接口 14–305 毫秒 ⇒ 10 秒一轮不重。
    const POLL_MS = 10000;
    /**
     * 「立刻刷新顶部状态」通知器（2026-10-26 15:3x boss选方案 A）。
     *
     * 为什么要有：boss点「看这次」看完一条 → 那条的未读**当场**没了（同一次点击里记账＋重拉），
     *   但**顶部那盏黄灯／+N 是另一份数据**，只跟着 10 秒轮询走
     *   ⇒ 会出现「黄标已经没了、顶部还写着 +1」这种自相矛盾，最长挂 10 秒。
     *   boss的口径：「我点击打开会话，未读消失」——**要的是当场一致**，不是等一轮。
     *
     * 做法：一个模块级的订阅集合（面板顶部的灯 ＋ 侧边栏那个入口都订阅它），
     *   前端在记账成功后调一次 `bumpStatusNow()`，两边立刻各自重取一次 /status。
     *   不引入新依赖、不改后端、不新增轮询。
     */
    let statusBumpTick = 0;
    const statusBumpListeners = new Set();
    function bumpStatusNow() {
      statusBumpTick++;
      for (const fn of Array.from(statusBumpListeners)) {
        try { fn(statusBumpTick) } catch { /* 一个订阅者挂了不影响别人 */ }
      }
    }
    function useStatusBump() {
      const [n, setN] = useState(statusBumpTick);
      useEffect(() => {
        const fn = (v) => setN(v);
        statusBumpListeners.add(fn);
        return () => { statusBumpListeners.delete(fn) };
      }, []);
      return n;
    }
    /**
     * 界面版本号（2026-10-24 加）。
     *
     * 为什么要有：改完客户端代码后，**浏览器里开着的老页面不会自己换脚本**，
     *   boss看到的现象会像「bug 没修好」。有了这个号，面板上一眼能看出
     *   现在跑的是哪一版 —— 看不到这个号或号不对，就是页面旧了，刷新即可。
     * 改界面代码时把这里 +1。
     */
    const CLIENT_VERSION = '2026-12-02-1710';

    /**
     * 插件运行时上下文（apply 时塞进来）。
     * ⚠️ 2026-10-24：原来没声明，靠「隐式全局」在用 —— 现在显式声明，
     *   免得以后开严格模式时整片代码报错。
     */
    let ctxRef = null;

    /**
     * 点侧边栏哨兵图标时，**该落到哪一页**（boss 2026-10-24 定）。
     *
     * boss原话：「当哨兵任务亮黄灯的时候，说明任务已经完成了，
     *   那么这个时候你点击哨兵图标，应该是自动转跳，历史完成任务。」
     *   ⇒ 黄灯（有跑完没看的）→ 直接开「历史完成」；
     *     绿 / 红 / 没巡检 → 还是开「哨兵任务」（默认页）。
     *
     * ⚠️ 为什么用「模块级变量 + 自定义事件」两条路：
     *   · 面板没开时点图标 → 组件重新挂载 → 挂载时读这个变量；
     *   · 面板已经开着时再点 → 不会重新挂载 → 靠事件通知里面跳页。
     *   两条都覆盖，才不会出现「有时跳有时不跳」。
     */
    let pendingTabFromIcon = '';
    const OPEN_TAB_EVENT = 'sentinel:open-tab';
    // ⚠️ 2026-11-22：通道清单变了（地址/备注改了）⇒ 广播一下，
    //   让任务列表那一列的下拉跟着刷新（否则还显示旧的 P1 / 没有新备注）。
    const CHANNELS_CHANGED_EVENT = 'sentinel:channels-changed';

    // ══════════════════════════════════════════════════════════════
    // 日期模式（2026-10-21 23:10 boss 22:45 定的结构）
    // ══════════════════════════════════════════════════════════════
    //
    // 上半「什么时候跑（触发方式）」= 每天几点 / 时间段（区间）/ 间隔重复
    // 下半「哪些日子跑（日期模式）」= 下面这六档
    //
    // ⚠️ 「只做 1 次」原来放在上半，那是**维度错位**——
    //   「每天几点」（触发方式）跟「每天」（日期模式）本来就是同一件事说了两遍。
    //   「只做 1 次」是「哪天跑」的事，属于下半。
    //
    // ⚠️ 每一档都要有说明（boss原话：「这些都需要在下方点击时出现说明」）。
    const DAY_MODE_HINT = {
      daily: '每天都跑。上面选的时刻就是每天的跑点。',
      once: '只跑一次。到上面的时刻跑一次，跑完就不再排下一次了（任务仍留在清单里，标成「已跑完」）。'
        + '适合「临时做一次」的事，比如一次性补跑、临时核对。',
      trade: '只在 A 股交易日跑（周一至周五，且交易所不开市的那天不跑）。'
        + '判据用研究侧那份交易日历，行情那边重算一次这里就跟着变。',
      holiday: '只在法定工作日跑（周一至周五上班，含周末调休补班日；法定节假日放假的日子不跑）。'
        + '放假安排**要联网拉**（官方每年放一次安排），一年算一次存本地，平时只读本地不联网。'
        + '过了 12 月 30 号会提示你更新一次——明年元旦前别忘了。',
      weekly: '按你勾的星期几跑。适合「每周一三五」这种固定节奏。'
        + '（跟上面的「每天几点」是两回事：那管几点、这管周几。）',
      lunar: '按农历几月几号跑。适合生日、纪念日这类——每年公历日期不一样，但农历是固定的。'
        + '农历换算是**本地算的，不用联网**（断网也能算，覆盖到 2100 年），'
        + '所以这一档没有「数据过期」的问题。',
      monthly: '按「几月几号」跑。适合「每月 1 号」「每季 1 号（1/4/7/10 月）」「每年 1 月 1 日」这类'
        + '**数据不会天天变**的活——财务数据、年度日历这种。'
        + '上面选几月、下面选几号，两个条件是「同时满足」才跑；月份不选 = 每个月都算，'
        + '几号不选 = 每个月的每一天都算。判据是**本地算的，不用联网**。'
        + '⚠️ **多一个「年份」框：填了 = 只跑那一年（一次性的，明年不会再跑）；不填 = 每年都跑。**',
      // ⚠️ 2026-10-24 新增：指定某一天（补功能缺口）
      ondate: '**只在指定的那一天跑一次**。适合「3~5 个交易日后回看验证」这类'
        + '「就那一天」的一次性活。'
        + '跟「只做 1 次」的区别：那个是「今天没跑过就跑」（今天建会立刻补跑），'
        + '这个是「就那天跑」（今天建，今天不跑，到那天才跑）；日期过了就过期。'
        + '判据是**本地算的，不用联网**。',
      // ⚠️ 2026-12-02 加：每隔 N 天（boss要的「间隔多少天执行一次」）
      everyndays: '**从「算起那天」起，每 N 天跑一次**。适合「每 3 天清一次」「每 10 天对一次账」这类'
        + '按天数走节奏的活。'
        + '判法：从算起那天数日子，第 0 天是算起日，之后第 N、2N、3N… 天跑（**固定锚点，不随漏跑漂移**）。'
        + '⚠️ 错过的节点**不补**（跟「按月选日」同口径）——要保证不漏，请另配一条「每天」型任务兜底。'
        + '判据是**本地算的，不用联网**。',
    };

    // 农历月份/日的中文名（界面上显示用；跟 Python 端 sentinel_daymodes.py 同源）
    const LUNAR_MONTH_NAMES = {
      1: '正月', 2: '二月', 3: '三月', 4: '四月', 5: '五月', 6: '六月',
      7: '七月', 8: '八月', 9: '九月', 10: '十月', 11: '冬月', 12: '腊月',
    };
    const LUNAR_DAY_NAMES = {
      1: '初一', 2: '初二', 3: '初三', 4: '初四', 5: '初五', 6: '初六',
      7: '初七', 8: '初八', 9: '初九', 10: '初十', 11: '十一', 12: '十二',
      13: '十三', 14: '十四', 15: '十五', 16: '十六', 17: '十七', 18: '十八',
      19: '十九', 20: '二十', 21: '廿一', 22: '廿二', 23: '廿三', 24: '廿四',
      25: '廿五', 26: '廿六', 27: '廿七', 28: '廿八', 29: '廿九', 30: '三十',
    };
    const LUNAR_MONTH_OPTIONS = Object.keys(LUNAR_MONTH_NAMES)
      .map((k) => ({ v: Number(k), t: LUNAR_MONTH_NAMES[k] }));
    const LUNAR_DAY_OPTIONS = Object.keys(LUNAR_DAY_NAMES)
      .map((k) => ({ v: Number(k), t: LUNAR_DAY_NAMES[k] }));

    /**
     * 旋转警报灯。
     * 透明度统一收在 0~40%（半透明上限 0.4），其余为不透明，
     * 这样它在浅色和深色底上都清楚，不会糊成一团（boss 2026-10-19 定的口径）。
     */
    /**
     * 哨兵图标 —— 动态雷达（boss 2026-10-20 定）。
     *
     * 参考boss给的两张图，选了**简洁那版**（大圆环 + 扫描扇区 + 光点）：
     * 因为它在侧边栏只有 30 像素，细节多的那版（刻度圈 + 网格 + 角落数据块）
     * 缩下去会糊成一团，看不出颜色。
     *
     * 三态（boss原话）：
     *   · 系统正常运转        → **绿色**
     *   · 有自动化任务跑完（还没点开看） → **黄色**
     *   · 任务中断 / 失败      → **红色预警**
     *
     * 动态：
     *   · 扫描扇区一直转（绿/黄/红都转，转得越快 = 越需要你看）
     *   · 中间光点脉冲（呼吸感）
     *   · 红态闪得快，让人一眼注意到
     *
     * 颜色全部走 CSS 变量 `--sent`，一处改全变，不用每个元素写一遍。
     */
    /**
     * @param {string} state     任务系统状态：ok / warn / bad / off
     * @param {number} scriptBad 脚本异常条数（**独立于灯色**，只管光点）
     * @param {number} modelDot  模型层要不要闪紫点：**0 = 不闪，1 = 闪**
     *
     *   ⚠️ 2026-10-24 改（boss定的口径）：
     *     「闪紫点，应该是 5 个备用模型都有问题才闪。如果只是其中 1、2 个或 3 个的话，
     *      不用闪，因为我们有一个主模型是可以用的；如果其中有一个备用模型支持，
     *      那就 OK 了，说明有备份」
     *     ⇒ 后端算好「备用链还有几个能用」，**全坏才给 1**，前端只看这个 0/1。
     *     ⚠️ 参数名还叫 modelBad（历史名字），含义已经变成「紫点决策」，
     *        别再往里传「坏模型条数」——那样一两个坏就闪，正是boss要纠掉的。
     */
    function Beacon({ state, size, scriptBad, modelBad, title }) {
      const s = size || 30;
      /**
       * ⚠️ 这里有**两套独立的东西**，别再混（boss 2026-10-20 纠正过两次）：
       *
       * ① **灯（扫描盘 + 环）= 任务系统状态**
       *    绿=一切正常｜黄=有跑完没看的｜红=任务系统出异常
       *
       * ② **光点 = 脚本监控层**（boss原话：「只是在绿灯的时候**加了一层对脚本的监控**」）
       *    正常 = 绿点｜**有脚本跑挂了 = 闪红点，且红点是正常的 1.5 倍**
       *
       * boss为什么这么设计（照抄他的理由）：
       *   「因为脚本是常态运营的，所以短时间内看不到无所谓，
       *     只要任务恢复正常绿灯，异常我们就能够看得到」
       *   —— 意思是：脚本挂了**不要**把整个灯变红（那会跟任务系统的红混一起，
       *   分不清是哪个层面出了问题），而是**在绿灯的盘上闪红点**，
       *   一眼扫过去看到红点就知道「有脚本出问题了」。
       */
      const hasScriptBad = Number(scriptBad || 0) > 0;
      // ⚠️ 2026-10-23 20:25 加（boss 20:1x 定的）：**模型问题用紫色**，不跟脚本的红点混。
      //   boss原话：「这个不是监控的脚本吗？怎么变成监控模型了……如果是监控模型的话，
      //   我建议你用另一个高亮色」⇒ 红点＝脚本、紫点＝模型，两层一眼分得开。
      //   颜色（boss 20:2x 拍板）：**紫色 #7c5cff**
      //   · 红 #f43146 = 脚本跑挂了
      //   · 黄 #e8a33c = 灯（有跑完没看）
      //   · 绿 #0d9458 = 正常
      //   · 紫 #7c5cff = 模型出问题（新增）
      const hasModelBad = Number(modelBad || 0) > 0;
      const MODEL_BAD_COLOR = '#7c5cff';

      // 灯：按任务系统状态走三态
      const tone = state === 'bad' ? { main: '#f43146', dim: 'rgba(244,49,70,.35)' }
        : state === 'warn' ? { main: '#e8a33c', dim: 'rgba(232,163,60,.35)' }
          : state === 'ok' ? { main: '#0d9458', dim: 'rgba(13,148,88,.35)' }
            : { main: '#5a616b', dim: 'rgba(90,97,107,.3)' };
      // 转多快：任务系统出异常最快（催你看），正常最慢（安静）
      const spin = state === 'bad' ? 0.9 : state === 'warn' ? 1.4 : state === 'ok' ? 2.4 : 0;

      /**
       * 光点（boss 2026-10-20 定的完整要求）：
       *   · 数量 **随机 3~5 个**
       *   · 位置**不固定**（每次渲染随机撒在内圈和外圈之间）
       *   · 每个点**出现的频率错开**
       *   · **同一时刻最多 2 个亮着**
       *   · **正常 = 绿点**；**脚本异常 = 红点，且红点大小是正常的 1.5 倍**
       *
       * 实现思路：把时间轴切成一个总循环（dotsCycle 秒），
       *   给每个点分配一个**只属于它的时间窗**，窗口长度 = show。
       *   相邻两点的窗口**首尾错开**（第 i 个的起点 = i × cycle/n，再让窗口短于间隔），
       *   这样同一时刻落进窗口的点最多 2 个。
       *
       * ⚠️ 异常时点变红 + 放大 1.5 倍（boss原话「红点的大小是正常的1.5倍」）：
       *   放大用 r 直接乘 1.5 实现，不是 CSS scale——
       *   因为 CSS 缩放会跟淡入淡出的 scale 动画打架，两者叠一起会抖。
       */
      const dotsSeed = useMemo(() => {
        if (state === 'off') return { dots: [], cycle: 8 };
        // ⚠️ 点变红**只看 scriptBad**（脚本监控层），**不看灯的状态**。
        //    灯是任务系统的事，脚本挂了不该把灯变红（boss 2026-10-20 纠正）。
        // ⚠️ 2026-10-23 20:25：点**变紫**看 modelBad（模型层，boss 20:1x 定的第三层）。
        //    两层**可以同时出现**：红点＝脚本、紫点＝模型，一眼分得开是哪儿出的问题。
        const isScriptBad = Number(scriptBad || 0) > 0;
        const isModelBad = Number(modelBad || 0) > 0;
        // 正常 = 绿点；脚本异常 = 红点；模型异常 = 紫点
        // ⚠️ 两层同时坏 ⇒ **一半红一半紫**（交替撒），一眼看得出是两层都有问题
        const dotColor = isScriptBad ? '#f43146' : (isModelBad ? MODEL_BAD_COLOR : '#0d9458');
        const dotColorAlt = (isScriptBad && isModelBad) ? MODEL_BAD_COLOR : null;
        // 3~5 个
        const n = 3 + Math.floor(Math.random() * 3);
        const CY = 9;                 // 总循环 9 秒
        // 异常时闪得更勤（总循环缩短到 5.4 秒 = 快 1.67 倍）
        const cycle = (isScriptBad || isModelBad) ? 5.4 : CY;
        const slot = cycle / n;       // 每个点分到的间隔
        // 亮的时间占间隔 45% → 间隔至少还剩 55%，保证同时最多 2 个
        const show = slot * (isScriptBad ? 0.5 : 0.45);
        const dots = [];
        for (let i = 0; i < n; i++) {
          // 撒点：半径在内圈(5)到外圈(12.6)之间，角度全随机
          const ang = Math.random() * Math.PI * 2;
          const rad = 5.2 + Math.random() * 7.4;
          const baseR = 1.35 + Math.random() * 0.85;
          // ⚠️ 脚本异常时 ×1.5（boss明确要求的 1.5 倍）
          const big = (isScriptBad || isModelBad);
          dots.push({
            x: +(16 + Math.cos(ang) * rad).toFixed(2),
            y: +(16 + Math.sin(ang) * rad).toFixed(2),
            // 异常时 ×1.5（boss明确要求的 1.5 倍）
            r: +(big ? baseR * 1.5 : baseR).toFixed(2),
            // 起点错开：第 i 个从 i*slot 开始；再加一点随机抖动，看着更自然
            start: +(i * slot + Math.random() * (slot - show)).toFixed(2),
            show: +show.toFixed(2),
            // ⚠️ 2026-10-23 20:25：两层都坏 ⇒ **红紫交替**（i 偶数红、奇数紫）
            color: (dotColorAlt && i % 2 === 1) ? dotColorAlt : dotColor,
          });
        }
        return { dots, cycle };
      }, [state, scriptBad, modelBad]);
      const dots = dotsSeed.dots;
      const dotsCycle = dotsSeed.cycle;

      return h(
        'span',
        {
          // ⚠️ 2026-10-29 boss定的「红灯悬浮显示具体情况」：
          //   title 原生悬浮提示，内容由外面的 sentinelHoverTitle() 组装好传进来。
          ...(title ? { title } : {}),
          style: {
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            width: s, height: s, flexShrink: 0, lineHeight: 0,
            // 把颜色塞进 CSS 变量，下面所有元素用 var(--sent) 取
            '--sent': tone.main,
            '--sent-dim': tone.dim,
          },
        },
        h(
          'svg',
          {
            viewBox: '0 0 32 32', width: s, height: s, 'aria-hidden': true,
            style: { display: 'block', overflow: 'visible' },
          },
          h('style', null,
            '@keyframes sent-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}'
            + '@keyframes sent-pulse{0%,100%{opacity:.85;transform:scale(1)}50%{opacity:.35;transform:scale(.86)}}'
            // 光点闪烁：平时完全透明，轮到自己那 55% 的时间窗才淡入淡出亮一下。
            // 用 steps 会让它显得生硬，所以用百分比缓动，看着像雷达扫到东西。
            + '@keyframes sent-blink{'
            + '0%{opacity:0}'
            + '3%{opacity:.95;transform:scale(1)}'
            + '8%{opacity:.65;transform:scale(.92)}'
            + '13%{opacity:.95;transform:scale(1)}'
            + '18%{opacity:0}'
            + '100%{opacity:0}'
            + '}'),

          // ① 外环（最外那圈，细一点，透出雷达感）
          h('circle', {
            cx: 16, cy: 16, r: 14.2, fill: 'none',
            stroke: 'var(--sent)', strokeWidth: 1.5, opacity: 0.95,
          }),
          // ② 中环
          h('circle', {
            cx: 16, cy: 16, r: 8.6, fill: 'none',
            stroke: 'var(--sent)', strokeWidth: 1.4, opacity: 0.85,
          }),
          // ③ 内环（雷达心）
          h('circle', {
            cx: 16, cy: 16, r: 3.4, fill: 'none',
            stroke: 'var(--sent)', strokeWidth: 1.3, opacity: 0.95,
          }),

          // ④ 扫描扇区（会转的那块，扇形拖尾）
          state !== 'off' && h('g', {
            style: {
              transformOrigin: '16px 16px',
              animation: 'sent-spin ' + spin + 's linear infinite',
            },
          },
            // 扇形：从圆心出去、带弧边，做出「扫描到一片」的感觉
            h('path', {
              d: 'M16 16 L16 2.2 A13.8 13.8 0 0 1 27.2 9.4 Z',
              fill: 'var(--sent)',
              opacity: 0.55,
            }),
            // 扇区前沿那根辐条（亮一点，像扫描线）
            h('line', {
              x1: 16, y1: 16, x2: 16, y2: 2.2,
              stroke: 'var(--sent)', strokeWidth: 1.6, opacity: 1,
            }),
          ),

          // ⑤ 光点（boss 2026-10-20 定：**随机 3~5 个、位置不固定、
          //    每个点的出现节奏错开、同一时刻最多只有 2 个亮着**）
          //
          // 怎么做到「最多同时 2 个」：
          //   每个点用一个独立的 keyframes，由「出现偏移 + 周期 + 亮多久」算出来。
          //   把每个点的**亮起时间窗**排成互不重叠（两两错开），
          //   周期用同一个总循环长度，各点在自己的窗口里亮相，其余时间完全透明。
          //   这样任意时刻最多只有 2 个在窗口内。
          state !== 'off' && h('g', null,
            dots.map((d, i) => h('circle', {
              key: 'dot-' + i,
              cx: d.x, cy: d.y, r: d.r,
              // 每个点用自己的颜色：正常/待看跟着灯色，异常时固定红（boss要的）
              fill: d.color || 'var(--sent)',
              opacity: 0,
              style: {
                transformOrigin: d.x + 'px ' + d.y + 'px',
                // 每个点自己的淡入淡出：总周期 dotsCycle 秒，只在 [start, start+show] 这段亮
                animation: 'sent-blink ' + dotsCycle + 's linear infinite',
                animationDelay: (-d.start) + 's',
              },
            })),
          ),

          // ⑥ 警告：红态时最外圈再加一道粗描边，远看也醒目
          state === 'bad' && h('circle', {
            cx: 16, cy: 16, r: 14.9, fill: 'none',
            stroke: 'var(--sent)', strokeWidth: 0.9, opacity: 0.5,
          }),
        ),
      );
    }

    /**
     * 回收站图标（boss 2026-10-19 定的：删除按钮用回收站图标）。
     * 线条式垃圾桶，描边用 currentColor，跟着按钮颜色走。
     */
    function TrashIcon({ size, color }) {
      const s = size || 14;
      return h('svg', {
        viewBox: '0 0 24 24', width: s, height: s, 'aria-hidden': true,
        style: { display: 'block', flexShrink: 0 },
        fill: 'none', stroke: color || 'currentColor',
        strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round',
      },
        h('polyline', { points: '3 6 5 6 21 6' }),
        h('path', { d: 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2' }),
        h('line', { x1: 10, y1: 11, x2: 10, y2: 17 }),
        h('line', { x1: 14, y1: 11, x2: 14, y2: 17 }),
      );
    }

    /**
     * 任务开关（boss 2026-10-20 定）：
     *   「哨兵系统里面的所有任务开关都改成这样，配色用绿白。脚本和任务都是一样的。」
     *
     * 样子：胶囊滑块——
     *   开 = 绿底、小圆点在**右边**
     *   关 = 灰底、小圆点在**左边**
     * boss给的那张图就是 iOS 那种开关，所以这里照它做。
     *
     * ⚠️ 为什么做成一个共用组件：
     *   原来「现行脚本」页是「停/启」文字按钮、「哨兵任务」页是「启用/停用」文字按钮，
     *   两页各写一套。boss要求「脚本和任务都是一样的」——那就必须是**同一个组件**，
     *   不是两处分别改（否则改一处忘一处，又变成两套口径）。
     *
     * @param {boolean} on      现在是不是开着
     * @param {Function} onToggle 点了要干什么
     * @param {boolean} busy    正在提交（转圈、禁点）
     * @param {string}  title   悬停提示
     */
    function TaskSwitch({ on, onToggle, busy, title }) {
      const W = 28, H = 18, DOT = 12, PAD = 3;
      return h('button', {
        type: 'button', className: 'sentinel-task-switch',
        disabled: !!busy,
        onClick: (e) => { e.stopPropagation(); if (!busy) onToggle(); },
        title: title || (on ? '点一下停用' : '点一下启用'),
        'aria-label': on ? '已启用，点一下停用' : '已停用，点一下启用',
        'aria-pressed': on ? 'true' : 'false',
        style: {
          position: 'relative', display: 'inline-flex', alignItems: 'center',
          width: W, height: H, minWidth: W, maxWidth: W, minHeight: H, maxHeight: H,
          flex: '0 0 ' + W + 'px', flexShrink: 0, padding: 0, borderRadius: H / 2,
          boxSizing: 'border-box', alignSelf: 'center',
          cursor: busy ? 'wait' : 'pointer',
          border: 'none',
          // 开 = 绿（boss要的绿白配色）；关 = 中性灰
          background: on
            ? 'var(--dsw-alias-success-color, #0d9458)'
            : 'var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.42))',
          opacity: busy ? 0.55 : 1,
          transition: 'background .18s ease',
        },
      },
        // 那个会滑的小圆点（白）
        h('span', {
          style: {
            position: 'absolute', top: PAD, left: on ? (W - DOT - PAD) : PAD,
            width: DOT, height: DOT, borderRadius: '50%',
            background: '#ffffff',
            boxShadow: '0 1px 2.5px rgba(0,0,0,.28)',
            transition: 'left .18s ease',
          },
        }),
      );
    }

    /**
     * 一组「只能选一个」的选项按钮（**选中要有颜色提示**）。
     *
     * ⚠️ boss 2026-10-22 23:15 提的：
     *   「定时关机任务里面选项不够清晰，不知道自己选的是哪个，
     *     应该有颜色提示，选中哪个应该会有提示。」
     *
     * 原来怎么做的（不够）：
     *   选中时只是 `fontWeight: 600` + 边框颜色深一点 ——
     *   **底色不变、颜色不变、也没有任何标记**，
     *   深浅主题下都几乎看不出选了哪个（boss截图里就是这个问题）。
     *
     * 现在怎么做的（一眼能看出来）：
     *   ① 选中项：边框**加粗**成主色 ＋ 文字变主色 ＋ 前面一个 **✓ 对勾**
     *   ② 没选中：淡边框、正常字色、没有对勾
     *   ③ 全部用**主题变量**（`--dsw-alias-brand-primary` 等），
     *      浅色主题自动变深蓝、深色主题自动变浅蓝 —— 两套主题下都清楚。
     *
     * ⚠️ 行为一个字没动：还是原来那个 `onChange(value)` 调用。
     *
     * @param options  [{ v, t }] 一组选项
     * @param value    现在选中的那个 v
     * @param onChange 选了就调它，传新的 v
     */
    function SegChoice({ options, value, onChange, ariaLabel }) {
      return h('div', {
        style: { display: 'flex', gap: 8, flexWrap: 'wrap' },
        role: 'radiogroup',
        'aria-label': ariaLabel || '',
      },
        options.map((x) => {
          const on = value === x.v;
          return h('button', {
            key: x.v,
            type: 'button',
            onClick: () => onChange(x.v),
            'aria-pressed': on ? 'true' : 'false',
            title: x.hint || x.t,
            style: {
              ...UI.seg,
              display: 'inline-flex', alignItems: 'center', gap: 6,
              fontFamily: 'inherit',
              fontWeight: on ? 600 : 400,
              color: on ? UI.selection.fg : 'var(--dsw-alias-body-text-color, inherit)',
              border: on ? '1.5px solid ' + UI.selection.border : '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.32))',
              background: on ? UI.selection.bg : 'transparent',
              boxShadow: on ? UI.selection.shadow : 'none',
              transition: 'border-color .12s ease, color .12s ease',
            },
          },
            // 选中的那个前面加一个对勾 —— 最直接的「我选的是这个」
            on ? h('span', { style: { fontSize: 11, fontWeight: 700, lineHeight: 1 } }, '✓') : null,
            x.t,
          );
        }),
      );
    }

    /**
     * 一个「开关 + 说明」的设置行（用来替代裸 checkbox）。
     *
     * 跟裸 checkbox 的区别：
     *   裸 checkbox 只有一个小方框，**看不出现在是开还是关**（要靠方框里有没有勾）；
     *   这里左边写清楚「这是什么开关」，右边是**绿白胶囊开关**（跟任务列表里那个一样），
     *   开关本身就是状态 —— 不用猜。
     */
    function SwitchRow({ title, hint, on, onToggle, tone }) {
      return h('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: 12,
          padding: '10px 13px', borderRadius: 10,
          border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.18))',
          background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.05))',
        },
      },
        h('div', { style: { minWidth: 0, flex: 1 } },
          h('div', { style: { fontSize: 13, fontWeight: 600 } }, title),
          hint && h('div', { style: { fontSize: 13, opacity: 0.68, marginTop: 2, lineHeight: 1.7 } }, hint),
        ),
        tone && h('span', {
          style: {
            fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap',
            padding: '3px 10px', borderRadius: 999,
            color: tone.color, background: tone.bg,
          },
        }, tone.text),
        h(TaskSwitch, {
          on: !!on,
          onToggle,
          title: on ? '现在是开着，点一下关掉' : '现在是关着，点一下打开',
        }),
      );
    }

    function useFetch(url, initial) {
      const [data, setData] = useState(initial);
      const [error, setError] = useState(null);
      // tick 用来做「手动重取」：改一次 tick，effect 重跑一次
      const [tick, setTick] = useState(0);
      useEffect(() => {
        let alive = true;
        let timer = null;
        let controller = null;
        const load = async () => {
          // 上一轮没回来就取消它：不让 10 秒轮询叠成一排，也不让旧结果盖新结果。
          if (controller) controller.abort();
          controller = new AbortController();
          try {
            const res = await fetch(url, { cache: 'no-store', signal: controller.signal });
            const body = await res.json();
            if (alive) { setData(body); setError(null); }
          } catch (cause) {
            if (alive && cause && cause.name !== 'AbortError') {
              setError(String(cause && cause.message ? cause.message : cause));
            }
          }
        };
        load();
        timer = setInterval(load, POLL_MS);
        return () => {
          alive = false;
          if (timer) clearInterval(timer);
          if (controller) controller.abort();
        };
      }, [url, tick]);
      return { data, error, reload: () => setTick((n) => n + 1) };
    }

    /**
     * ⚡ 只取一次（2026-11-03 A3 · 性能优化）。
     *   跟 useFetch 的唯一区别：**不挂 10 秒轮询** —— 挂载时拉一次，之后靠 reload() 手动重取。
     *   给「近乎静态的字典」用：模型清单 /models、来源脚本清单 /script-catalog、日期模式 /modes。
     */
    function useFetchOnce(url, initial) {
      const [data, setData] = useState(initial);
      const [error, setError] = useState(null);
      const [tick, setTick] = useState(0);
      useEffect(() => {
        let alive = true;
        (async () => {
          try {
            const res = await fetch(url, { cache: 'no-store' });
            const body = await res.json();
            if (alive) { setData(body); setError(null); }
          } catch (cause) {
            if (alive) setError(String(cause && cause.message ? cause.message : cause));
          }
        })();
        return () => { alive = false; };
      }, [url, tick]);
      return { data, error, reload: () => setTick((n) => n + 1) };
    }

    /**
     * ⚡ 共享状态灯（2026-11-03 A1 · 性能优化）。
     *
     * 【病根】侧边栏入口、面板顶部、插件详情页区块**三处各自 useFetch('/status')**，
     *   各挂一个 10 秒 setInterval、各存一份数据。面板开着时同一个重接口每 10 秒被打 2~3 次，
     *   而后端 /status 每次都做实时判据重算，三路轮询把这套重算**放大 2~3 倍**——纯浪费。
     * 【改法】整套系统只跑**一路** /status 轮询（模块级单例），三处消费方都从这一份订阅。
     * 【按需启动】**只有真的有人订阅（组件挂载）才起定时器**；订阅者清零就 clearInterval 停掉。
     * 【刷新触发】点「看这次」看完一条 → bumpStatusNow() → 顶部灯当场变。
     *   这里把「bump 触发重取」收进单例**只重取一次**，不再几路各自 reload。
     */
    const sentinelStatusStore = {
      data: null, error: null, tick: 0,
      timer: null, loading: false,
      subs: new Set(),   // 订阅者函数集合
    };
    function statusNotify() {
      for (const fn of Array.from(sentinelStatusStore.subs)) {
        try { fn(sentinelStatusStore.data, sentinelStatusStore.error); } catch { /* 一个挂了不影响别人 */ }
      }
    }
    async function statusLoad() {
      if (sentinelStatusStore.loading) return;
      sentinelStatusStore.loading = true;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch(API + '/status', { cache: 'no-store', signal: controller.signal });
        const body = await res.json();
        sentinelStatusStore.data = body;
        sentinelStatusStore.error = null;
      } catch (cause) {
        sentinelStatusStore.error = cause && cause.name === 'AbortError'
          ? '状态核对超过 8 秒，显示上一次真实结果，后台会继续核对'
          : String(cause && cause.message ? cause.message : cause);
      } finally {
        clearTimeout(timeout);
        sentinelStatusStore.loading = false;
        sentinelStatusStore.tick++;
        statusNotify();
      }
    }
    function statusStart() {
      if (sentinelStatusStore.timer) return;
      statusLoad();
      sentinelStatusStore.timer = setInterval(statusLoad, POLL_MS);
    }
    function statusStop() {
      if (sentinelStatusStore.timer) { clearInterval(sentinelStatusStore.timer); sentinelStatusStore.timer = null; }
    }
    /** 手动重取一次（等价原来每处的 reload）。 */
    function statusReload() { statusLoad(); }
    /** 订阅共享状态灯。返回 { data, error, reload }，用法跟原 useFetch 一致。 */
    function useSentinelStatus() {
      const [snap, setSnap] = useState(() => ({ data: sentinelStatusStore.data, error: sentinelStatusStore.error }));
      useEffect(() => {
        const fn = (d, e) => setSnap({ data: d, error: e });
        sentinelStatusStore.subs.add(fn);
        statusStart();                       // 有订阅者才起轮询
        // 已经有现成数据就先同步一份，免得订阅者空等一轮
        if (sentinelStatusStore.data || sentinelStatusStore.error) {
          setSnap({ data: sentinelStatusStore.data, error: sentinelStatusStore.error });
        }
        return () => {
          sentinelStatusStore.subs.delete(fn);
          if (sentinelStatusStore.subs.size === 0) statusStop();   // 没人用了就停
        };
      }, []);
      return { data: snap.data, error: snap.error, reload: statusReload };
    }
    // bump（看完一条）→ 单例只重取一次。模块级注册一次，不随组件增减。
    statusBumpListeners.add(() => { statusReload(); });

    /**
     * ⚡ 任务→业务系统 分类（boss 2026-11-03：「打了的在二级显示，没打的在一级显示」）。
     *   只给真正「一个系统挂了多条任务、成体系」的打标签；其余返回空串 = 留一级平铺。
     *   判据：按任务名关键词，规则表只有一份。顺序敏感（特殊的先判）。
     *   纯前端展示层分组，不动后端/调度/判据。
     * @returns {string} 系统标签名；'' = 不打标签、留一级平铺
     */
    /**
     * ⚡ 十六进制颜色 → rgba（带透明度）。
     *   为什么需要：直接 '#2563eb' + '26' 拼出来是 #2563eb26 —— **无效 CSS 颜色**，
     *   浏览器会**整条忽略** ⇒ 合集底色根本没生效，看着全是同一个色。
     *   ⇒ 统一转成 rgba(r, g, b, a)，alpha 给 0.15（浅底不压字）。
     */
    function hexToRgba(hex, alpha) {
      const h = String(hex || '').trim().replace('#', '');
      const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
      if (!/^[0-9a-fA-F]{6}$/.test(full)) return 'rgba(37,99,235,' + alpha + ')';
      const n = parseInt(full, 16);
      const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
      return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
    }
    function systemOfTask(t) {
      const name = String((t && (t.title || t.id)) || '');
      const has = (s) => name.indexOf(s) >= 0;
      if (has('晨报')) return '晨报系统';
      if (has('缠论')) return '缠论系统';
      if (has('期权')) return '期权系统';
      if (has('产业链')) return '产业链系统';
      if (has('数据库') || has('备份治理')) return '数据库系统';
      if (has('GBrain') || has('做梦') || has('语义探针')) return 'GBrain 与记忆';
      if (has('哨兵') || has('定时任务存活') || has('路径体检')) return '哨兵内务';
      return '';
    }
    // 打了标签的系统按这个固定顺序显示（没出现的不显示）
    const SYSTEM_ORDER = ['晨报系统', '缠论系统', '期权系统', '产业链系统', '数据库系统', 'GBrain 与记忆', '哨兵内务'];
    /**
     * 灯态（boss 2026-10-20 定·三态）：
     *   bad  = 红：有任务中断 / 失败
     *   warn = 黄：有自动化任务跑完了、但还没点开看
     *   ok   = 绿：系统正常运转，没有待看的东西
     *   off  = 灰：查不到数据
     *
     * 判定顺序很讲究：**异常优先于待看**。
     *   因为「有任务挂了」比「有结果等你看」更要紧，
     *   两个同时存在时必须先报红的。
     */
    function lampState(data, error) {
      if (error || !data) return 'off';
      if (data.state === 'error') return 'bad';
      // 黄：有跑完没看的（unread > 0 就是「跑完了还没点开看」）
      const unread = typeof data.unread === 'number' ? data.unread : 0;
      if (unread > 0) return 'warn';
      if (data.state === 'ok') return 'ok';
      return 'off';
    }

    /**
     * 红灯/黄灯的**逐条明细**（2026-10-29 boss定的优化）。
     *
     * boss原话：「亮红灯我们不清楚是哪里出现问题，现在需要鼠标悬浮的时候，
     *   显示出现问题的具体情况。」
     *
     * 以前悬浮只有一句「2 个任务异常（要看）」——不知道是**哪** 2 个。
     * 现在把后端 /status 里三份明细拼成一行一条的白话：
     *   ① data.problems      Windows 侧任务系统异常（染红灯）——谁被停了/没登记/跑挂了
     *   ② data.sentinelRed   哨兵任务中断/没跑起来超 30 分钟（染红灯）——到点没跑还是卡住、几分钟了
     *   ③ data.scriptProblems 哨兵任务上次跑挂的原因（红点层，不染灯）
     * 同一条只出现一次（按「名字+原因」去重），不编造、后端没有就不显示。
     *
     * @param {Object|null} data  GET /api/sentinel/status 的返回
     * @returns {string[]} 每条「任务名：具体情况」
     */
    function sentinelProblemLines(data) {
      if (!data || typeof data !== 'object') return [];
      const lines = [];
      const seen = new Set();
      const push = (name, why) => {
        const nm = String(name || '').trim() || '未知任务';
        const wy = String(why || '').trim() || '原因不明';
        const key = nm + '|' + wy;
        if (seen.has(key)) return;
        seen.add(key);
        lines.push(nm + '：' + wy);
      };
      // ① Windows 侧任务系统异常（染红灯的那层）
      for (const p of Array.isArray(data.problems) ? data.problems : []) {
        if (!p) continue;
        const kind = String(p.kind || '').trim();
        const reason = String(p.reason || '').trim();
        push(p.cn_name || p.id, reason && reason !== kind ? (kind ? kind + '——' + reason : reason) : kind);
      }
      // ② 哨兵任务中断 / 没跑起来（超 30 分钟，染红灯的那层）
      for (const r of Array.isArray(data.sentinelRed) ? data.sentinelRed : []) {
        if (!r) continue;
        push(r.id || r.cn_name, [r.kind, r.detail].filter(Boolean).join('——'));
      }
      // ③ 脚本层（红点，不染灯）：上次跑挂的原因
      for (const b of Array.isArray(data.scriptProblems) ? data.scriptProblems : []) {
        if (!b) continue;
        push(b.cn_name || b.id, String(b.reason || '跑挂了').slice(0, 120));
      }
      return lines;
    }

    /**
     * 悬浮在哨兵灯上的**完整提示**（2026-10-29 boss定的优化）。
     *
     * 用在哪：①左边侧边栏底部「哨兵」入口 ②哨兵面板顶部那盏灯。
     * 第一行 = 总述（跟状态栏那一句话同源，data.reason）；
     * 后面 = 逐条明细（sentinelProblemLines），最多列 10 条，多则提示点开看；
     * 红灯时只说红灯的事（2026-10-24 boss定的措辞口径）；不红时附带任务量
     * 和「跑完没看」的条数，让悬浮一眼有数。
     *
     * @param {Object|null} data GET /api/sentinel/status 的返回
     * @param {string|null} error useFetch 的报错
     * @returns {string} 多行文本（\n 分行，原生 tooltip 认换行）
     */
    function sentinelHoverTitle(data, error) {
      if (error || !data) return '哨兵系统：查不到状态（接口没响应，等 10 秒自动重试）';
      const lines = ['哨兵系统：' + (data.reason || (data.state === 'error' ? '有异常' : '正常'))];
      const problems = sentinelProblemLines(data);
      const MAX = 10;
      for (const l of problems.slice(0, MAX)) lines.push('· ' + l);
      if (problems.length > MAX) lines.push('……还有 ' + (problems.length - MAX) + ' 条，点开哨兵看全部');
      if (problems.length) {
        // 红着的时候不掺「不染灯」的层（跟 status_reason.js 同一个措辞口径）
        if (data.unread > 0) lines.push('· 另有 ' + data.unread + ' 条跑完了还没看');
        // ⚠️ 2026-10-29：后端现在对「被停/没了」实时复核——有核对时间先说核对时间，
        //    让boss一眼分清「这是 09:21 巡检的旧话」还是「刚刚才核对过」
        if (data.recheckAt) lines.push('· 问题核对时间：' + data.recheckAt);
        // 红灯的料来自巡检快照（一天一轮）——带上时间，一眼看出这说法是新是旧
        //    （2026-10-29 实况：上午任务被停后自愈 10:15 已修回，快照还停在 09:21 ⇒ 红着的是旧话）
        if (data.checkedAt) lines.push('· 巡检时间：' + data.checkedAt);
      } else {
        lines.push('· ' + (typeof data.total === 'number' ? data.total : '?') + ' 条任务，今天完成 ' + (data.completedToday || 0) + ' 条');
        if (data.unread > 0) lines.push('· 其中 ' + data.unread + ' 条跑完了还没看');
        if (data.checkedAt) lines.push('· 巡检时间：' + data.checkedAt);
        // 模型层（不染灯）：紫点/坏模型数，绿灯时才附带
        if (data.modelDot > 0) lines.push('⚠ 备用模型 ' + (data.fallbackTotal || 5) + ' 个全部不可用（图标上闪紫点）');
        else if (data.modelBad > 0) lines.push('ℹ 有 ' + data.modelBad + ' 个模型不可用'
          + (typeof data.fallbackOk === 'number' ? '，备用链还剩 ' + data.fallbackOk + ' 个能用' : '（备用情况未知）'));
      }
      lines.push('（每 10 秒自动刷新）');
      return lines.join('\n');
    }

    const CN = {
      SentinelDailyCheck: '哨兵系统·每日巡检',
      TouzhenMorningStageA: '晨报·采集生成',
      TouzhenMorningStageC: '晨报·校验收尾',
      TouzhenKlineDaily: 'K线日更',
      TouzhenSchedCheck_Daily: '定时任务存活巡检',
      "路径体检·断链即报": '路径体检·断链即报',
      "定时任务存活巡检": '定时任务存活巡检',
      "池位再平衡": '池位再平衡',
      "期权监控·登录启动": '期权监控·登录启动',
      "期权数据日更": '期权数据日更',
      "观察池审核": '观察池审核',
      "产业链节点巡检": '产业链节点巡检',
      "晨报·校验收尾": '晨报·校验收尾',
      "晨报·采集生成": '晨报·采集生成',
      "K线日更": 'K线日更',
      "财务数据月更": '财务数据月更',
      "数据库体检": '数据库体检',
      "数据库护栏巡检": '数据库护栏巡检',
      "产业链研究排期": '产业链研究排期',
      "交易日历年度续期": '交易日历年度续期',
      "交易日历检查": '交易日历检查',
      "数据库每日备份": '数据库每日备份',
      "备份治理": '备份治理',
      "公告采集": '公告采集',
      "每日会话总结": '每日会话总结',
      "哨兵系统·每日巡检": '哨兵系统·每日巡检',
      "夜间·知识库增量同步": '夜间·知识库增量同步',
      "语义探针·混入检查": '语义探针·混入检查',
      "GBrain 九检体检": 'GBrain 九检体检',
      "GBrain 六检体检": 'GBrain 六检体检（Windows 旧件·已停用留档）',
      "夜间做梦·记忆沉淀": '夜间做梦·记忆沉淀',
      "晨报·交付看门狗": '晨报·交付看门狗',
      "晨报·交付兜底复查": '晨报·交付兜底复查',
    };
    const KIND = { Daily: '每天', Weekly: '每周', Time: '定时', Logon: '登录时', Boot: '开机时', Monthly: '每月', Sentinel: '会话' };

    function cardStyle(extra) {
      return Object.assign({
        background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.06))',
        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.16))',
        borderRadius: 10,
        padding: '18px 18px',
      }, extra || {});
    }

    /**
     * 两个页签共用的界面模板（boss 2026-10-20：「合并在一起」）。
     *
     * 「现行脚本」和「哨兵任务」是两回事（一个跑脚本、一个开会话），
     * 但**长一个样**——看的人换页签时不用重新适应排版。
     *
     * 配置各管各的（boss定的「完全分开」）：
     *   · 现行脚本 —— 不管模型，模型只在哨兵任务里配
     *   · 哨兵任务 —— 有时刻（可改）、有提示词（可改）、有模型（可改）
     */
    /**
     * ══════════════════════════════════════════════════════════════
     * 全局设计尺度（2026-10-24 13:40 加·boss 13:30 提的）
     * ══════════════════════════════════════════════════════════════
     *
     * 【为什么要有这一份】
     *   boss 13:30 原话：「关于我们上面说的待办事项的需求重新做一版，
     *     尤其是界面和弹跳出来的信息。**关键是里面的一些文字按键符号，
     *     基本上字体什么东西都要调整成一致性的，不要每个界面风格都不一样，
     *     看起来太别扭了。**」
     *
     * 【实测的病根（不是凭感觉，是浏览器量出来的）】
     *   改动前 5 个 tab 各自的取值（`tests\cdp_measure_tabs.js` 实测）：
     *     · **字号 12 种**：10 / 10.5 / 11 / 11.5 / 12 / 12.5 / 13 / 13.33 / 14 / 16 / 18 / 19
     *     · **圆角  9 种**：4 / 6 / 8 / 10 / 10.5 / 12 / 14 / 50% / 999
     *     · **行高 14 种**（1.5 / 1.6 / 1.7 / 1.8 / 1.85 / 1.9 混着用）
     *     · **gap  9 种**：2 / 3 / 4 / 5.75 / 6 / 8 / 10 / 12 / 14 / 15
     *   表头那层其实**已经统一**（11px / 700 / 0.8px / 11px 16px），
     *   差的是**正文和按钮**：
     *     · 历史完成「删除」   11px / 2px 7px  / 圆角 6
     *     · 历史完成「看这次」 11.5px / 3px 9px / 圆角 6
     *     · 回收站「一键恢复」 11.5px / 4px 10px / 圆角 6
     *     · 现行脚本「改」    11.5px / 3px 8px  / 圆角 6
     *     · 待办  「详情」    11.5px / 3px 10px / 圆角 8   ← 圆角还不一样
     *   ⇒ **同一个界面里按钮长得都不一样**，这就是boss说的"太别扭"。
     *
     * 【尺度表（拍板就用这一套，各页不许自己写）】
     *   字号：11（表头/小标签）· 12（辅助信息）· 13（正文/按钮）· 15（弹窗标题）· 19（面板主标题）
     *   圆角：6（小按钮/标签）· 8（按钮/输入框）· 10（卡片/表格）· 16（浮层面板）· 999（胶囊）
     *   行高：1.5（表格单元）· 1.7（短文）· 1.9（长文/正文）
     *   间距：4 / 6 / 8 / 10 / 12 / 16
     *
     * ⚠️ 为什么单独开一份而不是改 `SHARED`：
     *   `SHARED` 是**表格那一套**（th/td/field/btn），另外几个页签
     *   （现行脚本、历史完成、回收站、待办）各自又写了一套按钮和文字样式 ⇒
     *   五页五套。⇒ 新开一份 `UI`，**把"同一类元素"的样式集中到一处**，
     *   各页改成引用 `UI.xxx`（少写一套 = 少一处走样）。
     */
    const UI = {
      // ── 字号 ──
      fs: {
        tiny: 11,     // 表头、小标签、角标
        small: 12,    // 辅助信息、时间戳、次要说明
        body: 13,     // 正文、按钮文字（**所有可点文字统一这个**）
        title: 15,    // 浮层标题
        hero: 19,     // 面板主标题
      },
      // ── 圆角 ──
      r: {
        sm: 6,        // 小按钮、标签
        md: 8,        // 按钮、输入框
        lg: 10,       // 卡片、表格外壳
        panel: 16,    // 浮层面板
        pill: 999,    // 胶囊标签
      },
      // ── 行高 ──
      lh: {
        tight: 1.5,   // 表格单元
        normal: 1.7,  // 短文
        loose: 1.9,   // 长文正文
      },
      // ── 间距 ──
      gap: {
        xs: 4, sm: 6, md: 8, lg: 10, xl: 12, xxl: 16,
      },
      // ── 配色（2026-10-28 22:30 boss：每个页面的配色也做一下）──
      /**
       * 【为什么要有这一张表】
       *   原来颜色**散在 157 处**各处硬写，同一个意思好几个写法：
       *     · 警告黄有两个：#e8a33c（表单里）vs #e8862c（状态标签里）——同一档两个黄；
       *     · 错误红两个变量名：--dsw-alias-error-color vs --dsw-alias-state-error-primary；
       *     · 淡底（标签底色）十几处各写各的 rgba(13,148,88,.14) / rgba(244,49,70,.14) …
       *   ⇒ 同一个界面里看着就是"颜色不统一"。
       *   ⇒ **收口到一处**，改一次全页跟着变。
       *
       * 【色相一律不改】
       *   红=失败、绿=成功、黄=警告、蓝=主操作、灰=中性——
       *   这是boss 10-20 定的语义，**动色相等于改判据**（boss会误判任务状态）。
       *   这里只做两件事：① 同一个语义只留一个写法；② 每个页面给一个主色，一眼分得清在哪个页面。
       */
      color: {
        /** 成功 / 正常 / 运行中 */
        ok: {
          fg: 'var(--dsw-alias-success-color, #0d9458)',
          bg: 'rgba(13,148,88,.13)',
          bd: 'var(--dsw-alias-success-color, #0d9458)',
        },
        /** 警告 / 停用 / 快到期 —— 原来有两个黄（#e8a33c / #e8862c），统一到 state-warning-primary */
        warn: {
          fg: 'var(--dsw-alias-state-warning-primary, #e8a33c)',
          bg: 'rgba(232,163,60,.13)',
          bd: 'var(--dsw-alias-state-warning-primary, #e8a33c)',
        },
        /** 失败 / 出错 / 危险操作 */
        bad: {
          fg: 'var(--dsw-alias-error-color, #f43146)',
          bg: 'rgba(244,49,70,.13)',
          bd: 'var(--dsw-alias-error-color, #f43146)',
        },
        /** 主操作 / 链接 / 选中 */
        info: {
          fg: 'var(--dsw-alias-brand-primary, #2563eb)',
          bg: 'rgba(37,99,235,.11)',
          bd: 'var(--dsw-alias-brand-primary, #2563eb)',
        },
        /** 中性 / 不用强调 / 已停用这类"不亮眼"的状态 */
        mute: {
          fg: 'var(--dsw-alias-interface-primary-text-color, #6b7280)',
          bg: 'rgba(127,127,127,.10)',
          bd: 'var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
        },
      },
      /**
       * 【五个页面各一个主色】
       *   boss在哪个页面，**一眼看得出来**（页签选中态用自己那档的颜色）。
       *   ⚠️ 颜色只用在**页签标题这一层**，不往下渗——
       *   状态色（红=失败/绿=成功）是判据，不能被页面色盖掉。
       */
      pageTone: {
        own: { fg: 'var(--dsw-alias-brand-primary, #2563eb)', bg: 'rgba(37,99,235,.12)' },
        current: { fg: 'var(--dsw-alias-info-color, #0891b2)', bg: 'rgba(8,145,178,.12)' },
        history: { fg: 'var(--dsw-alias-success-color, #0d9458)', bg: 'rgba(13,148,88,.12)' },
        recycle: { fg: 'var(--dsw-alias-interface-primary-text-color, #6b7280)', bg: 'rgba(127,127,127,.12)' },
        todo: { fg: 'var(--dsw-alias-state-warning-primary, #e8a33c)', bg: 'rgba(232,163,60,.14)' },
        // 2026-10-29 加：流程监控（用紫色，跟其它五页都不撞——boss要「一眼看出在哪个页面」）
        pipeline: { fg: 'var(--dsw-alias-state-purple-primary, #7c3aed)', bg: 'rgba(124,58,237,.12)' },
        // 2026-11-18 加：执行路由（用青色，跟上面六页都不撞）
        router: { fg: 'var(--dsw-alias-state-teal-primary, #0d9488)', bg: 'rgba(13,148,136,.12)' },
      },
      // ── 选中与主操作（2026-11-21 统一：实底＋勾选，不能只靠淡灰）──
      selection: {
        bg: 'var(--dsw-alias-brand-primary, #2563eb)',
        fg: '#ffffff',
        border: 'var(--dsw-alias-brand-primary, #2563eb)',
        shadow: '0 2px 7px rgba(37,99,235,.22)',
      },
      // ── 按钮（三档：主 / 次 / 小）──
      /** 行内小按钮：表格「操作」列里那些（删除 / 看这次 / 一键恢复 / 详情 / 改 …） */
      btnSm: {
        fontSize: 12, padding: '3px 9px', borderRadius: 6, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
        background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
        whiteSpace: 'nowrap',
      },
      /** 普通按钮（弹窗里那些：标记完成 / 搁置 / 放回待办 / 关闭 …） */
      btn: {
        fontSize: 13, padding: '6px 13px', borderRadius: 8, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
        background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
        whiteSpace: 'nowrap',
      },
      /** 危险按钮（删除这条 / 删除任务） */
      btnDanger: {
        fontSize: 13, padding: '6px 13px', borderRadius: 8, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-error-color, #f43146)',
        background: 'transparent', color: 'var(--dsw-alias-error-color, #f43146)',
        whiteSpace: 'nowrap',
      },
      /** 页签按钮（顶部那一排：哨兵任务 / 现行脚本 / …） */
      tab: {
        fontSize: 13, padding: '8px 16px', borderRadius: 10, cursor: 'pointer',
      },
      /** 主按钮（新建 / 保存这类，比普通按钮再大一号） */
      btnPrimary: {
        fontSize: 13, padding: '8px 16px', borderRadius: 10, cursor: 'pointer',
        fontWeight: 700, border: '1px solid var(--dsw-alias-brand-primary, #2563eb)',
        background: 'var(--dsw-alias-brand-primary, #2563eb)', color: '#ffffff',
        boxShadow: '0 2px 7px rgba(37,99,235,.20)',
      },
      /** 分段切换按钮（日期模式那几档） */
      seg: {
        fontSize: 13, padding: '7px 14px', borderRadius: 8, cursor: 'pointer',
      },
      /** 输入框 / 下拉 */
      field: {
        width: '100%', boxSizing: 'border-box', fontSize: 13, padding: '7px 9px',
        borderRadius: 8,
        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
        background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
      },
      /** 浮层里的小节标题（「说明」「出处」那种） */
      sectionLabel: {
        fontSize: 11, fontWeight: 700, letterSpacing: '.8px', opacity: 0.6, marginBottom: 6,
      },
      /**
       * ══════════════════════════════════════════════════════════════
       * 共用列宽表（2026-10-24 14:35 加·boss 14:23 定的）
       * ══════════════════════════════════════════════════════════════
       *
       * 【为什么要有】
       *   boss 14:23 原话：「**其他几个 tab 页面都是居中的，就唯独待办事项是靠左对齐的？
       *     你还是没有统一，对吧。我们可以看到，哨兵任务跟脚本里面的文字也是不一样的。
       *     我们都说了，你尽量要统一，否则看起来太丑了。**」
       *
       * 【实测的病根（`tests\cdp_measure_columns.js`，1366 宽）】
       *   同样是「任务」这一列，五页宽度分别是：
       *     哨兵任务 440（实测 204）｜现行脚本 **114**｜历史完成 450｜回收站 460｜待办 420
       *   ⇒ 任务名的**截断位置、视觉重心**全不一样 ⇒ 换页签时眼睛要重新适应 ⇒ "丑"。
       *   另外「工作区」列有的是 92px、有的是没有；「操作」列 180/190/200/74 各不相同。
       *
       * 【口径（boss 14:25 / 14:40 两次拍板）】
       *   · **列宽全统一**（不是只统一第一列）
       *   · **任务列＝320px**（14:25 先拍 440px，14:40 改 320px —— 见下面「为什么不是 440」）
       *   · **同名列五页用同一个值**
       *
       * 【⚠️ 为什么任务列最后是 320px 而不是 440px】
       *   boss 14:25 拍的是 440px；但**1366 宽下容器只有 1070px**，实测各页所需总宽：
       *     哨兵任务  7 列 需要 1306（超 236）｜现行脚本 10 列 需要 1486（超 416）
       *     历史完成  6 列 需要 1080（超  10）｜回收站    5 列 需要 1036（够）
       *   ⇒ 440px 会让**三页都挤爆**（`minmax(0,440px)` 被压扁 ⇒ 截断位置又不一样了，
       *     反而更不统一）⇒ boss 14:40 改拍 **320px**（五页都不超）。
       *
       * 【怎么用】
       *   各页把 `gridTemplateColumns` 改成引用这里的片段，例如：
       *     哨兵任务：`UI.cols.task + ' ' + UI.cols.workspace + ' ' + UI.cols.state + ...`
       */
      cols: {
        task: 'minmax(0, 320px)',   // 任务/要做的事（boss 14:40 拍板 320px）
        workspace: '92px',           // 工作区
        state: '142px',              // 运行状态
        time: '110px',               // 时间
        next: '96px',                // 下次运行
        action: '190px',             // 操作（放两个按钮 + 余量）
        // ⚠️ 2026-11-21 加：推送通道列（boss要的「每个任务推不同机器人」）
        // ⚠️ 2026-11-30 加宽：两个下拉 + 两个胶囊，148px 不够
        channel: '200px',
        model: '176px',              // 主模型
        duty: '180px',               // 职责（现行脚本页）
        freq: '70px',                // 频率
        at: '88px',                  // 时刻
        result: '92px',              // 结果
        done: '138px',               // 完成时间
        session: '78px',             // 会话
        delTime: '170px',            // 删除时间
        remain: '104px',             // 还剩
        todoTime: '108px',           // 提出时间（待办页）
      },
    };

    const SHARED = {
      // 表头：没有底色（boss 2026-10-20 定的），靠字重和下边线区分
      th: {
        fontSize: 13, fontWeight: 700, letterSpacing: '.4px', textAlign: 'left',
        padding: '9px 10px', whiteSpace: 'nowrap', opacity: 0.9,
      },
      // 表格单元
      // ⚠️ boss 2026-10-22 20:05 提的：
      //   「你应该对每一列的文字有限制，超过了就应该换行，
      //     否则就会出现日期跟其他的重叠在一起的情况」
      // → 每个单元**默认允许换行**、**超长时断行**（`anywhere` 能断开无空格的长串），
      //   加上 `minWidth: 0`（grid 子项默认 min-width:auto，不加的话长内容会**撑破列宽**
      //   压到隔壁列上——就是boss截图里那个「日期和别的字叠一起」）。
      //   不想换行的（如时刻 10:50、日期）自己加 `whiteSpace: 'nowrap'` 覆盖。
      //
      // ⚠️ boss 20:45 补的：「表格里面的线条是否把它隔离出来」
      //   → 单元之间加**竖线**（左边框），列与列**分隔开**，一眼看得出哪格是哪列。
      td: {
        fontSize: 13, padding: '9px 10px', verticalAlign: 'middle',
        minWidth: 0, maxWidth: '100%',
        overflowWrap: 'anywhere', wordBreak: 'break-word', lineHeight: 1.5,
        borderLeft: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.13))',
      },
      cell: { fontSize: 13, opacity: 0.8, minWidth: 0 },
      // 输入框
      field: {
        width: '100%', boxSizing: 'border-box', fontSize: 13, padding: '7px 9px',
        borderRadius: 8,
        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
        background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
      },
      // 按钮
      btn: {
        fontSize: UI.fs.body, padding: '6px 13px', borderRadius: UI.r.md, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
        background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
      },
      // 小按钮（表格行内用）
      btnSm: {
        fontSize: UI.fs.small, padding: '3px 9px', borderRadius: UI.r.sm, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
        background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
      },
      // 提示条
      hint: { fontSize: 13, opacity: 0.7, margin: '0 0 12px', lineHeight: 1.7 },
    };

    /**
     * 表格的统一外观（boss 2026-10-21 11:5x：「哨兵界面的表格形式你再优化一下」）。
     *
     * 【表头不许有底色】（boss 11:5x 原话：「尤其是表头部分不要用底色充填，
     *   这样会破坏整体的美感」）
     *   ⚠️ 这条 10-20 就说过一次（「表头：没有底色，靠字重和下边线区分」），
     *   但当时**只有一处**改了（现行任务页），
     *   **「哨兵任务」页和「历史完成」页的表头还留着深色底**（`#1c242e`）→ 这轮补齐。
     *
     * 【为什么表头用「字重 + 字距 + 下边线」而不是底色】
     *   底色把表头从内容里「抬」出来，像另起一块；
     *   细字重 + 稍小字号 + 一条下边线，则表格是一整块、层次靠对齐和留白说话。
     *
     * 【每行悬停有反馈】——原来鼠标移上去完全没反应，看不出哪行能点。
     *
     * ⚠️ 所有表格**共用这一份**样式：三处各写一套必然走样（一处改了另一处没改）。
     */
    // 象限显示名（boss 2026-10-24 09:43 拍板「按四象限排序」）。
    // ⚠️ 跟后端 `index.js` 里的 `QUADRANT_NAMES` 是同一套口径，两边都要改。
    const QUADRANT_LABEL = {
      I: '象限 I · 紧急且重要',
      II: '象限 II · 紧急不重要',
      III: '象限 III · 重要不紧急',
      IV: '象限 IV · 不重要不紧急',
    };

    /**
     * 极简 Markdown 渲染（2026-10-24 12:5x 加）。
     *
     * 【为什么要有】
     *   boss 12:4x 反馈：「点进详情去，连里面的内容都看不到」。
     *   查出来的真因**不是浮层没内容**（实测浮层里有 289 字），
     *   而是**内容是 Markdown 原文**：`①**10-22 及更早的对话日志还没分流**`
     *   这种 `**加粗**` 标记、裸换行符，全糊在屏幕上 ⇒ 看着像"没内容"。
     *
     * 【只做三件事，别的都不做】（够用就好，不引第三方 Markdown 库）
     *   ① `**加粗**` → 真正的加粗
     *   ② 行内 `` `代码` `` → 等宽底色
     *   ③ 段落（空行分段）／单换行 → 正常换行
     *
     * 【为什么不引库】
     *   插件是**本地零依赖**（package.json 里没有 dependencies），
     *   引一个 Markdown 库要装包、要跟着升级 ⇒ 不划算。
     *   待办正文本来就是**我们自己写进去的短文本**，够用就行。
     */
    function renderInline(text) {
      // ⚠️ 先清掉**落单的** `**`（台账里 7 条标题原文就这样），再渲染成对的
      const src = stripLoneStars(text);
      // 切成「普通段 + 加粗段 + 代码段」的序列
      const out = [];
      const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
      let last = 0;
      let m;
      while ((m = re.exec(src)) !== null) {
        if (m.index > last) out.push(src.slice(last, m.index));
        const tok = m[0];
        if (tok.startsWith('**')) {
          out.push(h('b', { key: 'b' + out.length }, tok.slice(2, -2)));
        } else {
          out.push(h('code', {
            key: 'c' + out.length,
            style: {
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              fontSize: '0.92em', padding: '1px 5px', borderRadius: 6,
              background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.12))',
            },
          }, tok.slice(1, -1)));
        }
        last = m.index + tok.length;
      }
      if (last < src.length) out.push(src.slice(last));
      return out;
    }

    /**
     * 清理**不成对**的 `**`（boss 12:4x 反馈「内容都看不到」的一处来源）。
     *
     * ⚠️ 为什么需要：
     *   台账里有 7 条标题**本身**就是单边星号（实测 25 条里 7 条），
     *   比如「退役链要不要做「物理清退」**（把 81 条从库里真删掉）。」
     *   —— 原文就少一个星号，不是渲染器的锅。
     *   但界面上露出一个孤零零的 `**` ⇒ 一眼看去像乱码、像没内容。
     *   ⇒ **孤立的 `**` 直接去掉**（不是补成对，是去掉更诚实：
     *   原文本来就只强调了一半，补成对等于我替boss改意思）。
     *
     * ⚠️ 判定口径：数一下 `**` 的出现次数（**连续的**），
     *   奇数 ⇒ 有落单的 ⇒ 去掉其中不该出现的那一个。
     *   实测口径（`tests\_查标题裸露星号_20261024.py`）：
     *   25 条里 7 条标题有落单星号，desc/detail **0 条**。
     */
    function stripLoneStars(text) {
      const src = String(text == null ? '' : text);
      if (src.indexOf('**') < 0) return src;
      // 连续星号成对情况：`**` 计数（正则只认两个一组的）
      const total = (src.match(/\*\*/g) || []).length;
      if (total % 2 === 0) {
        // 偶数个：可能是 `***` 这种，落单的仍要清
        // 找出所有**连续 2+ 星号**的片段，只保留成对的部分
        return src.replace(/\*{3,}/g, (mm) => '*'.repeat(mm.length % 2));
      }
      // 奇数个 ⇒ 有一个落单的：把**最后一个**落单的删掉
      //   （通常落单的在句尾，如「…改成带日期的**（…」）
      let idx = -1;
      const re = /\*\*/g;
      let mm;
      const hits = [];
      while ((mm = re.exec(src)) !== null) hits.push(mm.index);
      if (hits.length % 2 === 1) idx = hits[hits.length - 1];
      if (idx < 0) return src;
      return src.slice(0, idx) + src.slice(idx + 2);
    }

    /**
     * 把一段 Markdown 文本渲染成 React 节点（分段 ＋ 行内加粗）。
     * @param {string} text 原文
     * @param {object} opts { fontSize, lineHeight, opacity, color }
     */
    function MarkdownText({ text, fontSize, lineHeight, opacity, color }) {
      const src = stripLoneStars(text);
      if (!src.trim()) return null;
      // 按空行分段；每段内部按单换行分行
      const paras = src.replace(/\r\n/g, '\n').split(/\n{2,}/);
      return h('div', {
        style: {
          fontSize: fontSize || 13,
          lineHeight: lineHeight || 1.85,
          opacity: opacity == null ? 1 : opacity,
          color: color || 'var(--dsw-alias-body-text-color, inherit)',
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
        },
      },
        paras.map((p, pi) => h('div', { key: 'p' + pi, style: { marginTop: pi === 0 ? 0 : 10 } },
          p.split('\n').map((line, li) => h('div', { key: 'l' + li },
            li === 0 ? null : h('br'),
            renderInline(line),
          )),
        )),
      );
    }

    /**
     * 这条待办的 `desc`（台账里的第二个字段）**是真正的说明，还是只是"出处"**？
     *
     * 【为什么要有这个判断】（2026-10-24 18:0x）
     *   boss 17:38 反馈：「待办事项这个表格会不会太紧密了？其他几个 type 完全都没这么紧密。」
     *   实测（`tests\cdp_measure_density.js`，1366 宽）：
     *     页签        行高    **行内文字行数**
     *     哨兵任务    138px   **6 行**（任务名＋来源＋上次跳过＋状态…）
     *     现行脚本     67px   2 行
     *     历史完成  51-83px  1-3 行
     *     任务回收站   51px   1 行
     *     **待办事项   53px   1 行** ← 只剩标题一行 ⇒ 挤成一坨
     *   ⇒ 别的页行高**大是因为内容多行**，不是靠留白撑开的。
     *   ⇒ 光加行距不够 ⇒ 要让待办页**也有第二行**。
     *
     * 【台账里 desc 的两种性质】（实测 25 条：3 条说明型 ＋ 22 条出处型）
     *   · **说明型**：真正的正文摘要（例："dsh-skin v1.8.0（提示音三根因全修…）"）
     *   · **出处型**：只写了"这条是从哪段对话捞出来的"
     *     （例："出处：14:15-14:45 主题：boss一刀切「这些是项目…」"）
     *   ⇒ 出处型**不放在列表里**（22 条全是"出处：…"反而更啰嗦），只在浮层里看。
     *
     * @param {object} it 待办条目
     * @returns {string} 说明摘要；没有就返回空串
     */
    function todoSummary(it) {
      const d = String((it && it.desc) || '').trim();
      if (!d) return '';
      if (d.indexOf('出处：') === 0) return '';   // 出处型 ⇒ 列表不显示
      // ⚠️ 2026-10-24 20:55：列宽砍到 360px 后、摘要**可以换行到两行**了
      //   ⇒ 不再截 110 字（那是为了"单行显示"才截的），
      //     只压掉换行符、取**前两句**（完整内容在浮层里）。
      const flat = d.replace(/\s*\n+\s*/g, ' ').trim();
      const two = flat.split(/(?<=[。；;])/).slice(0, 2).join('').trim();
      return two.length > 220 ? two.slice(0, 220) + '…' : two;
    }

    const TABLE = {
      // 表格外壳：圆角 + 一圈淡边，不再是「灰底卡片」
      shell: {
        borderRadius: 10,
        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.2))',
        overflow: 'hidden',
        background: 'transparent',
        // boss 2026-10-22 19:30 提的：「你的列为什么要分得这么开呢？
        //   左边顶头，右边顶尾，中间空这么多。」
        // → 表**按内容收紧**（不撑满整个窗口）。
        //   （列宽都在 gridTemplateColumns 里定死了，`1fr` 那列吃剩下的，
        //     不限制的话文件名一短就空一大片，后面几列被顶到最右边。）
        //
        // ⚠️ `fit-content` 没用——里面的 `1fr` 会把它撑开。
        //    → 用 `max-content`：表格按内容收紧；`1fr` 那列按最长内容算
        //      （并且已经在 gridTemplateColumns 里给它设了上限）。
        //    → 超宽时横向滚动，不裁。
        width: 'max-content', maxWidth: '100%', overflowX: 'auto',
        // boss 2026-10-22 19:55 补的：「你是不是应该居中啊，而不是整个表都是左对齐？」
        // → 表在页面里**居中**（`margin: 0 auto`），不再贴左边。
        margin: '0 auto',
      },
      // 表头：**有底色 + 下边线**（boss 2026-10-22 20:45：
      //   「一些重点没有体现出来，比如表格里面的线条是否把它隔离出来…要一目了然」
      //   → 表头要**一眼就跟表体分开**：淡底 + 加粗的下边线；
      //     列与列之间也有**竖线**（跟数据行对齐）。
      head: {
        fontSize: 11, fontWeight: 700, letterSpacing: '.8px',
        opacity: 0.72,
        // ⚠️ 2026-10-24 14:50 修正（boss 14:23：「还是没有统一，看起来太丑了」）：
        //   实测发现**表头与表体逐列错开**（五页都错）：
        //     · 表体整行左内缩 16px（`TABLE.row` 的 `padding: '12px 16px'`），
        //       列内又缩 10px（`td` 的 `padding: '9px 10px'`）⇒ 表体文字起点 = 行左 + 26px
        //     · 表头行原本不缩、列也不缩 ⇒ 表头文字起点 = 列框左
        //   ⇒ 表头与内容**看着没对齐**＝表格不正；也是现行脚本页溢出 7px 的来源。
        //   ⇒ 修法（**两边都归到同一套**）：
        //     · 表头**行**补 16px 左内缩（跟 `TABLE.row` 一致）
        //     · 表头**列**左边距 10px（跟 `td` 一致）
        //   ⇒ 表头文字起点 == 表体文字起点，**五页逐列严格对齐**，
        //     且表头总宽不增加（列少 10px ＋ 行多 16px ⇒ 净 +6px/行，仍在容器内）。
        padding: '11px 16px 11px 10px',
        whiteSpace: 'nowrap',
        background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.08))',
        borderBottom: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.34))',
        borderLeft: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.13))',
      },
      // 数据行
      // ⚠️ boss 20:45：行与行之间要有**看得见的线**（原来 .08 太淡，等于没有）
      row: {
        padding: '12px 16px',
        borderBottom: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.16))',
        transition: 'background .12s ease',
      },
      rowLast: { borderBottom: 'none' },
      // 悬停反馈（原来鼠标移上去完全没反应，看不出哪行能点）
      hover: { background: 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.05))' },
      // 哨兵任务页的**数据格**（这一页的格子不是用 `td`，是手写的 span）
      // ⚠️ boss 2026-10-22 20:45：「表格里面的线条是否把它隔离出来…要一目了然」
      // → 每一格之间加**竖线**，列与列分隔开。
      cell: {
        minWidth: 0, maxWidth: '100%',
        overflowWrap: 'anywhere', wordBreak: 'break-word', lineHeight: 1.5,
        borderLeft: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.13))',
      },
      // 可点的那一格
      link: { cursor: 'pointer' },
      /**
       * 每个 tab 顶部的**标题栏**。
       * ⚠️ boss 2026-10-22 21:05：「剩下几个 tab 里面的界面，该美化的都美化一下」
       * → 四个 tab（哨兵任务 / 现行脚本 / 历史完成 / 任务回收站）**用同一套**：
       *   标题 + 说明在左，**一条横线**在下面，各 tab 视觉一致。
       */
      tabTitle: {
        fontSize: 15, fontWeight: 700, letterSpacing: '.2px',
      },
      tabSub: {
        fontSize: 12, opacity: 0.65, marginTop: 3, lineHeight: 1.65,
      },
      // 标题栏下面那条**分隔线**
      tabRule: {
        height: 1, marginBottom: 14,
        background: 'var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.16))',
      },
      // 工具条（勾选框 + 批量按钮）：跟表格分开
      toolbar: {
        display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10,
        flexWrap: 'wrap', fontSize: 13,
      },
      // 结果药丸（跑通/失败）
      pill: (color, bg) => ({
        display: 'inline-block', fontSize: 11, fontWeight: 600,
        padding: '2px 10px', borderRadius: 999, whiteSpace: 'nowrap',
        color, background: bg,
      }),
      // 小圆点（状态指示）
      dot: (color) => ({
        display: 'inline-block', width: 6, height: 6, borderRadius: '50%',
        background: color, marginRight: 6, verticalAlign: 'middle',
        flexShrink: 0,
      }),
    };

    /**
     * 表格里的「工作区」格（boss 2026-10-24 要的列：**任务列后面加一列工作区**）。
     *
     * 显示什么：`<WORKSPACE_ROOT>` 的**一级目录名**（研究 / 管理 / 生活事情）。
     *   口径跟 2026-10-21 定的「工作区只关联一级目录」一致 ——
     *   `<WORKSPACE_ROOT>/<工作区产物目录>\scripts` 显示的是 **研究**，不是二级目录名。
     *   数据由后端给（own-tasks / own-history / recycle 都带 `workspace` 字段）。
     * 读不到（目录不在 <WORKSPACE_ROOT> 下面、老任务没留下目录）→ 显示「—」，**不猜**。
     * 鼠标悬停显示完整路径，方便核对。
     */
    function wsCell(name, fullPath) {
      const n = String(name || '');
      if (!n) {
        return h('span', {
          style: { ...TABLE.cell, opacity: 0.4 },
          title: fullPath ? String(fullPath) : '这条没记下工作目录（不知道属于哪个工作区）',
        }, '—');
      }
      return h('span', { style: TABLE.cell },
        h('span', {
          title: (fullPath ? String(fullPath) : n) + '（工作区只算 <WORKSPACE_ROOT> 的一级目录）',
          style: {
            fontSize: 13, fontWeight: 600, padding: '2px 9px', borderRadius: 999,
            whiteSpace: 'nowrap', display: 'inline-block',
            border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.28))',
            color: 'var(--dsw-alias-body-text-color, inherit)',
            background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.07))',
          },
        }, n));
    }

    /**
     * 打开一个历史会话（三处共用：历史完成 / 哨兵任务详情 / 现行脚本）。
     *
     * ⚠️⚠️ 2026-10-24 修「点『再看看』打不开会话窗口」（boss报的 bug）。
     *
     * 【根因（读 DSH 客户端源码读出来的）】
     *   DSH 打开会话走 `sessions.retain(id)`，里面第一句就是：
     *     `if (!this.sessions.has(id) && !this.summaries.some(s => s.sessionId === id))`
     *       `throw new Error('sessions.retain: unknown session ' + id)`
     *   —— 也就是说：**这个页面自己记的那份「会话清单」里没有这条，就直接抛错、什么都不打开**。
     *   而「页面里的会话清单」是页面打开时拉的一份 + 之后收事件增量；
     *   **页面开久了 / 中间断过连接 / 新会话是后台定时任务开出来的**，
     *   清单就可能比主机少几条 —— 于是：
     *     · 网页版（刚打开、清单新）→ 点得开
     *     · 一直开着的窗口（清单旧）→ 点了没反应（老代码还把这句错吞掉了）
     *   这跟boss说的「网页版看得到、harness 上看不到」完全对得上。
     *
     * 【修法】
     *   ① 打开前**先刷一次会话清单**（sessions.refresh），让这条会话先「进清单」；
     *   ② 再刷投影（供内容显示），但**最多等 1.2 秒**——不能因为它慢就让点击看着没反应；
     *   ③ 调 openSession 打开；
     *   ④ 再显式把主面板切回会话（有的版本 openSession 自己会切，有的不会）；
     *   ⑤ **回读**：如果主面板还停在哨兵这一页，就如实报「没切过去、请刷新页面」，
     *      不再假装成功。
     *
     * @param {string} sid 会话 id
     * @returns {Promise<{ok: boolean, error?: string}>}
     */
    async function openSessionByTarget(sid) {
      const id = String(sid || '')
      if (!id) return { ok: false, error: '没有会话 id，打不开' }
      const ctx = ctxRef
      const get = (name) => {
        try { return ctx ? (ctx[name] || (typeof ctx.get === 'function' ? ctx.get(name) : null)) : null } catch { return null }
      }
      const ws = get('uiWorkspace')
      const sessions = get('sessions')
      if (!ws || typeof ws.openSession !== 'function') {
        const names = ws ? Object.keys(ws).slice(0, 12).join('、') : ''
        return {
          ok: false,
          error: '打不开：这个页面里没有「打开会话」的接口'
            + (names ? '（实际有的：' + names + '）' : '')
            // ⚠️ 2026-10-26：原来提示的是「刷新页面再试」——boss用的是**桌面客户端**，
            //   没有页面刷新这回事，这句从 10-24 起一直在误导。改成客户端能做的动作。
            + ' —— 请把「哨兵」插件停用再启用一次（或重启应用）',
        }
      }
      // ① 刷会话清单：不刷的话，清单里没有这条会话 ⇒ DSH 直接抛 unknown session
      //
      //   ⚠️️ 2026-10-26 14:0x 修（boss报「历史完成里点『看这次』打不开会话」）：
      //   **10-24 那次修复调的方法根本不存在，所以它一直是空转。**
      //     · 原来写的是 `sessions.refresh()`
      //     · 但 DSH 的 `SessionManager`（就是 `resolveTarget` 抛 unknown session 那个类）
      //       上**只有 `refreshList()` 和 `refreshProjections()`，没有 `refresh()`**
      //       —— 从 app.asar 扒出来核过：`refresh()` 属于另一个类 `SessionEventStream`，
      //          是事件流的内部方法，不是拉清单的。
      //     · 而这里外面套着 `typeof sessions.refresh === 'function'` 守卫
      //       ⇒ 方法不存在 ⇒ **整个 if 块被静默跳过**，一次都没刷过清单
      //       ⇒ 「先刷清单再打开」这个修复**从来没生效**。
      //   ⇒ 症状完全对上：后台定时任务开出来的新会话不在页面清单里 ⇒ 点「看这次」必报
      //      `sessions.retain: unknown session`（boss截图那条红字）。
      //
      //   改法：① 调**真存在**的 `refreshList()`（保留 refresh() 作旧版本兜底）；
      //        ② 刷完**回读确认这条进清单了没**，没进去就**再刷一次**（最多 2 轮）；
      //        ③ 超时放宽到 4 秒 —— refreshList 要等一次远端 list 往返，1.5 秒本来就偏紧
      //          （10-24 定 1.5 秒时它压根没被调用过，那个时限没经过实测）。
      const refreshListFn = sessions && (
        typeof sessions.refreshList === 'function' ? sessions.refreshList
          : (typeof sessions.refresh === 'function' ? sessions.refresh : null))
      // ⚠️️ 2026-10-26 14:3x 加**自报诊断**（boss报「改成 1410 了还是报同一个错」）：
      //   上一轮我判断「调错方法名导致空转」，但换成 refreshList 后**症状一模一样**
      //   ⇒ 说明还有别的一环断了，而我不能再靠猜（10-26 已经猜错两次：
      //     第一次「读盘 vs 内存」被 archiveCompare 否掉；第二次「探针证明这条在页面清单里」
      //     是我搜页面全文搜到了哨兵自己那张表，**量错了**，证据作废）。
      //   ⇒ 这一版把**失败时的真实状态**直接打进红字里：
      //     插件拿到的 sessions 对象上到底有哪些方法、清单里到底有几条、
      //     这条在不在、刷了几次、有没有超时。看一眼红字就知道断在哪。
      const diag = { fn: refreshListFn ? (typeof sessions.refreshList === 'function' ? 'refreshList' : 'refresh') : 'none', pulls: 0, timedOut: false, listSize: -1, inList: 'n/a' }
      const snapOf = () => {
        try {
          if (typeof sessions.getListSnapshot === 'function') return sessions.getListSnapshot()
          if (Array.isArray(sessions.summaries)) return { items: sessions.summaries }
          return null
        } catch { return null }
      }
      if (refreshListFn) {
        const pullOnce = async () => {
          diag.pulls++
          let done = false
          try {
            await Promise.race([
              Promise.resolve(refreshListFn.call(sessions)).then(() => { done = true }),
              new Promise((r) => setTimeout(r, 4000)),
            ])
          } catch { /* 刷失败也继续往下试 */ }
          if (!done) diag.timedOut = true
          return done
        }
        const inList = () => {
          try {
            const snap = snapOf()
            const arr = (snap && (snap.items || snap.list || snap.summaries)) || snap
            if (!Array.isArray(arr)) { diag.listSize = -2; return null }
            diag.listSize = arr.length
            const hit = arr.some((x) => String(x?.sessionId || x?.id || '') === id)
            return hit
          } catch { return null }
        }
        await pullOnce()
        let r = inList()
        diag.inList = String(r)
        if (r === false) { await pullOnce(); r = inList(); diag.inList = String(r) }
      }
      // ② 刷新投影（内容），但**不挡打开**：最多等 1.2 秒
      if (sessions && typeof sessions.refreshProjections === 'function') {
        try {
          await Promise.race([
            sessions.refreshProjections(id),
            new Promise((r) => setTimeout(r, 1200)),
          ])
        } catch { /* 内容刷不出来也要能打开 */ }
      }
      // ③ 真打开
      try {
        ws.openSession(id)
      } catch (e) {
        const msg = String(e && e.message ? e.message : e)
        // ⚠️️ 2026-10-26 14:3x：把**自报诊断**打进红字（boss报「1410 了还是同一个错」）。
        //   同时**删掉了「刷新页面再试」那句**——boss用的是**桌面客户端，刷不了**，
        //   这句提示从 10-24 起一直在误导（把网页版的办法塞给客户端）。
        const keys = (() => {
          try {
            return ctxRef ? Object.keys(ctxRef).slice(0, 14).join('、') : 'ctxRef 为空'
          } catch { return '读不到' }
        })()
        const sessKeys = (() => {
          try {
            return sessions ? Object.keys(sessions).slice(0, 14).join('、') : '（sessions 拿不到）'
          } catch { return '读不到' }
        })()
        const errText = '打不开这个会话：' + msg
          + (/unknown session/i.test(msg)
            ? '　【诊断】刷清单方法=' + diag.fn
              + '｜刷了 ' + diag.pulls + ' 次' + (diag.timedOut ? '(超时)' : '')
              + '｜清单条数=' + diag.listSize
              + '｜这条在不在=' + diag.inList
              + '｜ctx 键=' + keys
              + '｜sessions 键=' + sessKeys
            : '')
        // ⚠️ 2026-10-26 15:0x：诊断**同时落盘**（boss报「红字一闪就消失，我拿不到」）。
        //   不再靠boss的眼睛当传感器 —— assistant直接读 哨兵系统\打开会话诊断.jsonl。
        try {
          fetch(API + '/open-diag', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: id, err: errText, diag }),
          }).catch(() => { /* 落盘失败不影响报错本身 */ })
        } catch { /* 同上 */ }
        return { ok: false, error: errText }
      }
      // ④ 保险：显式把主面板切回会话
      try {
        if (ctx && ctx.layout && typeof ctx.layout.selectPanel === 'function') ctx.layout.selectPanel(null)
      } catch { /* 切不了也不影响会话本身 */ }
      // ⑤ 回读：主面板还停在哨兵这一页 ⇒ 如实说没切过去
      try {
        const info = ctx && ctx.layout && ctx.layout.panelInfo
        if (info && typeof info.getSnapshot === 'function') {
          await new Promise((r) => setTimeout(r, 1000))
          const snap = info.getSnapshot()
          if (snap && snap.activePanelId === EDIT_KEY) {
            return {
              ok: false,
              error: '会话已经选中了，但主界面没切过去 —— 请把「哨兵」插件停用再启用一次再点'
                + '（你现在这个页面可能还是旧版本；桌面客户端没有刷新页面这一说）',
            }
          }
        }
      } catch { /* 读不到状态就当成功 */ }
      return { ok: true }
    }

    /**
     * 「说明文字」改成**悬浮才出来**（boss 2026-10-24 10:0x 定）。
     *
     * boss原话：「哨兵系统里面，每一页对于文字的详细介绍功能，把它隐藏，
     *   当鼠标悬浮在一个按钮上面的时候，再跳出来介绍它是干嘛的」
     *
     * 用法：h(InfoTip, { text: '这一页是干什么的…' })
     *   · 平时只显示一个很小的「?」圆点，不占地方
     *   · 鼠标悬浮（或键盘 Tab 聚焦）→ 弹出说明卡片
     *   · 按钮上同时挂原生 `title`：万一弹层被别的层挡住，悬停一会儿也会出原生提示
     *   · 点一下也能钉住（触屏/手机没有 hover）
     */
    function InfoTip({ text, width }) {
      const [open, setOpen] = useState(false);
      const t = String(text || '');
      if (!t) return null;
      return h('span', {
        style: { position: 'relative', display: 'inline-flex', alignItems: 'center', flexShrink: 0 },
        onMouseEnter: () => setOpen(true),
        onMouseLeave: () => setOpen(false),
      },
        h('button', {
          type: 'button', className: 'sentinel-info-tip',
          title: t,
          'aria-label': t,
          onFocus: () => setOpen(true),
          onBlur: () => setOpen(false),
          onClick: (e) => { e.preventDefault(); e.stopPropagation(); setOpen((v) => !v); },
          style: {
            width: 17, height: 17, flexShrink: 0, padding: 0, borderRadius: 999,
            fontSize: 11, fontWeight: 700, lineHeight: '15px', cursor: 'help',
            border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.45))',
            background: 'transparent', color: 'inherit', opacity: 0.55,
          },
        }, '?'),
        open && h('div', {
          style: {
            position: 'absolute', left: 0, top: 23, zIndex: 90,
            width: width || 400, maxWidth: '72vw',
            padding: '10px 13px', borderRadius: 10,
            fontSize: 12, lineHeight: 1.7, whiteSpace: 'pre-wrap',
            textAlign: 'left', fontWeight: 400, letterSpacing: 0,
            color: 'var(--dsw-alias-body-text-color, inherit)',
            background: 'var(--dsw-alias-bg-layer-2, #ffffff)',
            border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.35))',
            boxShadow: 'var(--dsw-elevation-prominent, 0 12px 32px rgba(0,0,0,.3))',
            pointerEvents: 'none',
          },
        }, t),
      );
    }

    /**
     * 每个 tab 顶部的**标题栏**（标题 + 说明 + 一条分隔线）。
     *
     * ⚠️ 2026-10-24：说明文字**不再常显**，收进标题右边的「?」里，悬浮才出来
     *   （boss：「每一页对于文字的详细介绍功能，把它隐藏」）。
     */
    function TabHeader({ title, sub, right, leftTools, tone }) {
      // ⚠️ 2026-10-27 boss拍板：页签栏已经写了这一页叫什么，标题栏里那行**重复的大标题不要了**；
      //   保留有用的控件（条数 / 搜索 / 时间范围…）和说明「?」。
      const showTop = !!(title || right || sub);
      return h('div',
        {
          style: {
            marginBottom: leftTools ? 12 : 0,
            // ⚠️ 2026-10-28 22:30：每页左边加一条**本页主色**的竖条。
            //   翻页时色标跟着变 ⇒ 一眼就知道自己在哪个页面（boss：每个页面的配色也做一下）。
            ...(tone ? { borderLeft: '3px solid ' + tone.fg, paddingLeft: 10 } : {}),
          },
        },
        showTop && h('div', {
          style: {
            display: 'flex', alignItems: 'flex-start', gap: 12,
            marginBottom: leftTools ? 10 : 12, paddingBottom: 11,
            borderBottom: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.18))',
          },
        },
          h('div', { style: { minWidth: 0, flex: 1 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
              title && h('div', { style: SHARED.tabTitle }, title),
              // 说明收进这里：悬浮才弹出来（点一下也能钉住）
              h(InfoTip, { text: sub }),
            ),
          ),
          right && h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0, flexWrap: 'wrap' } }, right),
        ),
        // 左对齐的工具行（boss 23:15：「新建哨兵任务应该是向左对齐」）
        leftTools && h('div', {
          style: {
            display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
            paddingBottom: 11, borderBottom: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.18))',
          },
        }, leftTools),
        );
    }

    /**
     * 全局模型链（boss 2026-10-20 定的「只调整一次」；
     *  2026-10-23 18:5x boss加：「**一个主模型，后面 5 个备用模型，全部都放在里面**」）。
     *
     * 规矩很简单：
     *   **主模型 + 5 个备用**都是**全局统一**的一份，所有任务共用。
     *   改一次，所有任务跟着改——不用一条条去点。
     *
     * ⚠️ 为什么主模型要搬进来（boss 18:4x 问「主模型在哪儿设置」）：
     *   原来主模型在 DSH「设置」里改、备用链在这个面板里改 ⇒ **两处分开** ⇒ 极易配错。
     *   ⇒ 现在一处看得全：链的第一位是主模型，后面 5 个是备用。
     *   ⇒ 主模型留空 = 沿用 DSH 默认模型（老行为不变）。
     *
     * 下拉框显示「渠道 / 模型」：光看模型名认不出是哪条线路
     * （deepseek-flash 好几家都有）。
     */
    // ⚠️ 2026-11-22 20:5x boss拍板：点顶部「模型链（全局）」**直接弹编辑窗**，
    //   不再先展开面板再点「编辑」。⇒ 本组件只渲染弹窗内容，由父级用 Overlay 包裹。
    function GlobalFallbacks({ onSaved, onClose }) {
      const models = useFetchOnce(API + '/models', null);
      const settings = useFetch(API + '/settings', null);
      const [primary, setPrimary] = useState('');
      const [picks, setPicks] = useState(['', '', '', '', '']);
      const [msg, setMsg] = useState(null);
      const [busy, setBusy] = useState(false);
      const [inited, setInited] = useState(false);

      const modelList = models.data && models.data.ok ? models.data.items : [];

      // 只在第一次拿到数据时装一次；之后别被轮询覆盖（不然用户正在选就被刷掉）
      useEffect(() => {
        if (inited) return;
        const s = settings.data;
        if (!s || !s.ok) return;
        // ⚠️ 2026-11-22 14:2x：后端 fallbacks 现在是固定 5 槽（空槽 = null），
        //   按槽位原样装进来，位置一一对应，不做任何压缩/前移。
        const arr = Array.isArray(s.fallbacks) ? s.fallbacks : [];
        const next = ['', '', '', '', ''];
        for (let i = 0; i < 5; i++) next[i] = arr[i] ? (arr[i].id || '') : '';
        setPicks(next);
        setPrimary(s.primary ? (s.primary.id || '') : '');
        setInited(true);
      }, [settings.data, inited]);

      const save = async () => {
        setBusy(true);
        setMsg(null);
        try {
          const byId = {};
          for (const m of modelList) byId[m.id] = m;
          // ⚠️ 2026-11-22 14:2x：5 个槽位全部发过去，空槽发 null ——
          //   后端按槽位原样存盘，位置固定，不会把后面的往前挪。
          // ⚠️ 2026-11-22 22:2x boss加去重：同一个「渠道::模型」不能重复选
          //   （不同渠道的同名模型可以，因为 id 含渠道）。这里再兜底扫一遍，
          //   重复的槽位发 null，前端下拉里也会把已选的 option 禁用。
          const seenIds = new Set();
          if (primary) seenIds.add(primary);
          const fallbacks = picks.map((id) => {
            if (!id) return null;
            if (seenIds.has(id)) return null; // 同渠道同模型已被前面的槽/主模型占用
            seenIds.add(id);
            return byId[id] || null;
          });
          const primaryItem = primary ? byId[primary] : null;
          const res = await fetch(API + '/edit', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              op: 'setGlobalFallbacks',
              fallbacks,
              primary: primaryItem || null,
            }),
          });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '保存失败');
          // 返回的 items 同样是 5 槽（空槽 = null），按槽位回填，位置一分不差
          const items = Array.isArray(body.items) ? body.items : [];
          const next = ['', '', '', '', ''];
          for (let i = 0; i < 5; i++) next[i] = items[i] ? items[i].id : '';
          setPicks(next);
          // ⚠️ 2026-10-23 19:35：主模型**留空时也要清空**。
          //   原来只在 `body.primaryItem` 存在时才 set ⇒ 用户把主模型清空后保存，
          //   框里还显示着**上次的旧值** ⇒ 看着像「没保存成功」（其实是显示没跟上）。
          setPrimary(body.primaryItem ? body.primaryItem.id : '');
          const cnt = items.filter(Boolean).length;
          setMsg({
            kind: 'ok',
            text: (body.primaryItem ? ('已保存主模型「' + body.primaryItem.label + '」＋ ') : '已保存（主模型留空，沿用 DSH 默认模型）＋ ')
              + cnt + ' 个备用模型（5 个位置固定，空槽保留），所有任务通用',
          });
          if (onClose) onClose();
          if (onSaved) onSaved();
        } catch (cause) {
          setMsg({ kind: 'bad', text: String(cause && cause.message ? cause.message : cause) });
        } finally {
          setBusy(false);
        }
      };

      // 上下移动：跟相邻槽位**整体交换**（空槽也参与交换，位置语义不变）
      const move = (idx, dir) => {
        const j = idx + dir;
        if (j < 0 || j >= 5) return;
        setPicks((old) => {
          const list = old.slice();
          const t = list[idx];
          list[idx] = list[j];
          list[j] = t;
          return list;
        });
      };

      const field = {
        width: '100%', boxSizing: 'border-box', fontSize: 13, padding: '7px 9px',
        borderRadius: 8,
        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
        background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
      };

      const arrowBtn = {
        fontSize: 12, lineHeight: 1, padding: '4px 8px', borderRadius: 6, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
        background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
      };

      // ⚠️ 2026-11-22 22:2x boss加去重：同一个「渠道::模型」选过就不能再选
      //   （不同渠道的同名模型可以 —— id 是 `渠道::模型`，天然区分渠道）。
      //   已被主模型或其他备选槽占用的 option 直接禁用；自己当前的值保持可选。
      const usedElsewhere = (idx) => {
        const s = new Set(picks.filter((v, i) => i !== idx && v));
        if (primary) s.add(primary);
        return s;
      };
      const primaryUsed = new Set(picks.filter(Boolean));

      return h('div', null,
        h('div', { style: { fontSize: 12, opacity: 0.65, marginBottom: 10 } },
          '一个主模型 + 5 个备用，所有任务共用这一份，改一次全部跟着改。5 个备选位置固定，空槽也占位；用 ↑ ↓ 手动调整上下顺序，保存后位置原样落盘，不会自动往前挪。限流时等 10 秒换下一个接着跑。'),
        msg && h('div', {
          style: Object.assign({ fontSize: 13, marginBottom: 12, padding: '8px 12px', borderRadius: 10 },
            cardStyle({
              color: msg.kind === 'bad' ? 'var(--dsw-alias-error-color, #f43146)'
                                       : 'var(--dsw-alias-success-color, #0d9458)',
              borderColor: msg.kind === 'bad' ? 'var(--dsw-alias-error-color, #f43146)'
                                               : 'var(--dsw-alias-success-color, #0d9458)',
            })),
        }, msg.text),
        // ── 主模型（链的第一位）──
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 } },
          h('span', { style: { fontSize: 13, opacity: 0.7, minWidth: 58 } }, '主模型'),
          h('select', {
            value: primary,
            onChange: (e) => setPrimary(e.target.value),
            style: Object.assign({}, field, { cursor: 'pointer', flex: 1, fontSize: 13 }),
          },
            h('option', { value: '' }, '（空＝沿用 DSH 默认模型）'),
            modelList.map((m) => h('option', {
              key: m.id, value: m.id,
              disabled: primaryUsed.has(m.id),
            }, m.label + (primaryUsed.has(m.id) ? '（已在备选中）' : ''))),
          ),
        ),
        // ── 5 个备用：纵轴排列，↑↓ 手动交换，保存不前移 ──
        picks.map((v, idx) => h('div', {
          key: idx,
          style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 },
        },
          h('span', { style: { fontSize: 13, opacity: 0.75, minWidth: 52 } }, '备选 ' + (idx + 1)),
          h('select', {
            value: v,
            onChange: (e) => {
              const val = e.target.value;
              setPicks((old) => {
                const list = old.slice();
                list[idx] = val;
                return list;
              });
            },
            style: Object.assign({}, field, { cursor: 'pointer', flex: 1, fontSize: 13 }),
          },
            h('option', { value: '' }, '（空＝这个位置不用）'),
            modelList.map((m) => h('option', {
              key: m.id, value: m.id,
              disabled: usedElsewhere(idx).has(m.id),
            }, m.label + (usedElsewhere(idx).has(m.id) ? '（已选）' : ''))),
          ),
          h('button', {
            onClick: () => move(idx, -1),
            disabled: idx === 0,
            title: '上移一位',
            'aria-label': '备选 ' + (idx + 1) + ' 上移',
            style: Object.assign({}, arrowBtn, idx === 0 ? { opacity: 0.4, cursor: 'default' } : {}),
          }, '↑'),
          h('button', {
            onClick: () => move(idx, 1),
            disabled: idx === 4,
            title: '下移一位',
            'aria-label': '备选 ' + (idx + 1) + ' 下移',
            style: Object.assign({}, arrowBtn, idx === 4 ? { opacity: 0.4, cursor: 'default' } : {}),
          }, '↓'),
        )),
        h('div', { style: { display: 'flex', gap: 10, marginTop: 14 } },
          h('button', {
            onClick: save,
            disabled: busy,
            style: { fontSize: 13, padding: '7px 16px', borderRadius: 8, cursor: busy ? 'default' : 'pointer',
                     border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                     background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)' },
          }, busy ? '保存中…' : '保存模型链'),
          h('button', {
            onClick: () => { if (onClose) onClose(); },
            style: { fontSize: 13, padding: '7px 16px', borderRadius: 8, cursor: 'pointer',
                     border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                     background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)' },
          }, '取消'),
        ),
      );
    }

    /**
     * 自动备份（boss 2026-10-21 21:31 定）。
     *
     * 干什么：每天 23:00 自动备份一次**所有**自动化任务，
     * 防止插件崩溃重启的时候任务丢了。
     *
     * 为什么这个必须有（不是吓唬人，是查出来的）：
     *   哨兵自己的 29 条会话型任务，**只存在 哨兵任务.json 这一个文件里**。
     *   平时那个「巡检」只能事后报「少了」，**救不回来**——
     *   巡检的恢复能力只覆盖 Windows 计划任务（靠 XML留痕），
     *   会话型任务没有留原件。
     *   ⇒ 真出事（磁盘坏、文件被误删、并发写覆盖）这 29 条一起没，没东西能救。
     *
     * 面板上写清楚 4 件事：
     *   开关开没开 / 23:00 那个定时任务在不在 / 最近一份备份是什么时候 / 备份了多少条
     * —— 目的只有一个：**一眼看出防线在不在**，不是走过场。
     */
    /**
     * 定时关机（boss 2026-10-21 22:03 定）。
     *
     * 两种模式：
     *   ① 指定时间，到点关机
     *   ② 绑定一条哨兵任务，它跑完后 10 分钟关机
     * 频次四档：一次 / 每天 / 自定义星期几 / 法定工作日
     *
     * ⚠️ 关机是不可逆动作，所以这个面板**首要是让人看清状态**：
     *   开没开 / 演练还是真关 / 今天会不会关 / 什么时候关 / 还有几分钟。
     * boss 22:10 定：「默认关闭，造全之后先演练一次」
     *   → 默认是关的，默认是演练模式（只发通知不关机）。
     */
    // ⚠️ 2026-11-24 boss拍板：「AI自动化任务」设置弹窗（默认关闭，胶囊开启即生效）。
    //   最小权限：不自动销账、不自动续跑；白名单初始为空，由boss逐条批准；白名单为空时写入恒不执行。
    function AiAutoPanel({ onChanged, onClose }) {
      const data = useFetch(API + '/ai-auto', null);
      const [msg, setMsg] = useState(null);
      const [busy, setBusy] = useState(false);
      const [form, setForm] = useState(null);
      const [inited, setInited] = useState(false);
      const [run, setRun] = useState(null);
      // ⚠️ 2026-11-29 08:4x 加：「执行记录」按钮用
      const [showHist, setShowHist] = useState(false);
      const [hist, setHist] = useState([]);
      const [histTotal, setHistTotal] = useState(0);
      const [histLoading, setHistLoading] = useState(false);
      const [histErr, setHistErr] = useState(null);

      const st = data.data && data.data.ok ? data.data : null;
      const settings = st ? st.settings : null;

      useEffect(() => {
        if (inited || !settings) return;
        setForm({ ...settings });
        setInited(true);
      }, [settings, inited]);

      const post = async (path, payload) => {
        const res = await fetch(API + path, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload || {}),
        });
        const body = await res.json();
        if (!body.ok) throw new Error(body.error || '操作失败');
        return body;
      };
      const reload = () => { data.reload && data.reload(); onChanged && onChanged(); };
      // ⚠️ 2026-11-29 08:4x 加：读「执行记录」（每轮一句话）
      //   只读接口，不动任何状态；失败只在面板里提示，不弹全局错误。
      const loadHist = async () => {
        setHistLoading(true); setHistErr(null);
        try {
          const res = await fetch(API + '/ai-auto/history?limit=30');
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '读取失败');
          setHist(Array.isArray(body.items) ? body.items : []);
          setHistTotal(body.total || 0);
        } catch (e) {
          setHistErr('读取执行记录失败：' + String(e && e.message ? e.message : e));
        } finally { setHistLoading(false); }
      };
      // ⚠️ 2026-11-27 界面最简化：checkNow / readonlyRun / writeRun / rescueNow / closeNow
      //   这五个调试期函数已随「更多操作」的 6 个测试按钮一起删除。
      const decide = async (todoId, decision) => {
        setBusy(true); setMsg(null);
        try {
          const body = await post('/ai-auto/decide', { todoId, decision, scope: '仅该工作区内新建普通交付物' });
          setMsg({ kind: 'ok', text: body.note });
          reload();
        } catch (e) { setMsg({ kind: 'bad', text: String(e && e.message ? e.message : e) }) }
        finally { setBusy(false); }
      };
      const toggleRule = async (id, enabled) => {
        setBusy(true); setMsg(null);
        try {
          await post('/ai-auto/whitelist', { id, op: 'toggle', enabled });
          setMsg({ kind: 'ok', text: enabled ? '已启用该白名单' : '已停用该白名单' });
          reload();
        } catch (e) { setMsg({ kind: 'bad', text: String(e && e.message ? e.message : e) }) }
        finally { setBusy(false); }
      };
      // 2026-11-26 新增：完整跑一轮（扫描→执行→销账→续跑）
      const runFull = async () => {
        setBusy(true); setMsg(null);
        try {
          const body = await post('/ai-auto/run', {});
          setRun(body);
          const bits = [];
          if (body.executed && body.executed.length) bits.push('执行 ' + body.executed.length + ' 条');
          if (body.closed && body.closed.length) bits.push('销账 ' + body.closed.length + ' 条');
          if (body.rescued && body.rescued.length) bits.push('续跑 ' + body.rescued.length + ' 个会话');
          setMsg({ kind: 'ok', text: bits.length ? ('这一轮：' + bits.join('，')) : ('这一轮没动手：' + ((body.notes || [])[0] || '无可执行事项')) });
          reload();
        } catch (e) { setMsg({ kind: 'bad', text: String(e && e.message ? e.message : e) }) }
        finally { setBusy(false); }
      };
      // ⚠️ 2026-11-26 00:2x boss拍板：「开关看不懂，要点哪个是开、哪个是执行、哪个是关；
      //   默认关闭，点击之后就应该开启；建议用胶囊按键，开启跟关闭一目了然。」
      //   ⇒ 改成：胶囊总开关点一下**立刻存盘生效**（不再需要「保存设置」按钮）；
      //     下面单开「手动执行」区，跟开关彻底分开，避免把「开」当成「执行」。
      const patch = async (partial, okText) => {
        setBusy(true); setMsg(null);
        try {
          await post('/ai-auto/settings', partial);
          setForm((f) => ({ ...(f || {}), ...partial }));
          setMsg({ kind: 'ok', text: okText || '已保存，立刻生效' });
          data.reload && data.reload(); onChanged && onChanged();
        } catch (e) { setMsg({ kind: 'bad', text: String(e && e.message ? e.message : e) }) }
        finally { setBusy(false); }
      };

      const field = {
        width: '100%', boxSizing: 'border-box', fontSize: 13, padding: '7px 9px',
        borderRadius: 8, border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
        background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
      };
      const row = { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' };
      const btn = {
        fontSize: 13, padding: '7px 12px', borderRadius: 8, cursor: busy ? 'wait' : 'pointer',
        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
        background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
      };
      const sec = { fontSize: 13, fontWeight: 700, margin: '14px 0 8px' };
      const small = { fontSize: 12, opacity: 0.78, lineHeight: 1.6 };

      // 胶囊总开关（本弹窗唯一「开/关」入口）
      const switchOn = !!(form && form.enabled);
      // 主执行按钮（现在就完整跑一轮）——蓝色，突出就这一个
      const btnPrimary = {
        background: 'var(--dsw-alias-brand-primary, #2563eb)',
        borderColor: 'var(--dsw-alias-brand-primary, #2563eb)',
        color: '#ffffff', fontWeight: 700,
      };
      const pill = {
        display: 'inline-flex', alignItems: 'center', gap: 10, cursor: busy ? 'wait' : 'pointer',
        padding: '4px 6px 4px 18px', borderRadius: 999, border: 'none',
        fontSize: 16, fontWeight: 700, letterSpacing: 0.5,
        background: switchOn ? 'var(--dsw-alias-success-color, #2da44e)' : 'rgba(127,127,127,.30)',
        color: switchOn ? '#ffffff' : 'var(--dsw-alias-body-text-color, inherit)',
        boxShadow: switchOn ? '0 2px 10px rgba(45,164,78,.32)' : 'none',
        transition: 'background-color .18s ease, box-shadow .18s ease',
      };
      const knob = {
        width: 34, height: 34, borderRadius: '50%', background: '#fff',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        fontSize: 15, fontWeight: 700, lineHeight: 1,
        color: switchOn ? '#2da44e' : 'rgba(127,127,127,.95)',
        boxShadow: '0 1px 3px rgba(0,0,0,.25)',
      };

      const m = st ? st.model : null;
      const todos = st ? st.todos : null;
      const rules = st ? st.whitelist : [];
      const caps = st ? st.capabilities : {};

      // ── 2026-11-27 界面最简化（boss原话：「历史遗留测试用的按钮都可以删除，
      //   交互页面最简化处理。重新设计交互界面，开启按钮正常，
      //   其他几项也是以开启胶囊按钮为例。」）
      //   ⇒ 四个能力开关统一用顶部「已开启」那种胶囊样式：绿底＋✓＝开，灰底＋✕＝关。
      //     抽成一个小组件，四处复用，样式完全一致。
      // ⚠️ 2026-11-27 22:5x boss：「胶囊太大了，按照正常的按钮来改就可以了，不需要这么大」
      //   ⇒ 缩成普通按钮尺寸（跟下面「现在就跑一轮」同档字号），圆角 8，不再用 999 大胶囊；
      //     开/关仍靠绿底+白字 / 透明底+灰框区分，前面带 ✓ / ✕，一眼能看出状态。
      const CapToggle = ({ on, label, hint, onToggle }) =>
        h('button', {
          type: 'button', disabled: busy, 'aria-pressed': !!on,
          title: (hint ? hint + '｜' : '') + (on ? '现在：开。点一下＝关' : '现在：关。点一下＝开'),
          style: {
            display: 'inline-flex', alignItems: 'center', gap: 4,
            padding: '5px 10px', borderRadius: 8, lineHeight: 1.4,
            border: '1px solid ' + (on
              ? 'var(--dsw-alias-success-color, #2da44e)'
              : 'var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))'),
            cursor: busy ? 'wait' : 'pointer', fontSize: 12, fontWeight: 600,
            background: on ? 'var(--dsw-alias-success-color, #2da44e)' : 'transparent',
            color: on ? '#ffffff' : 'var(--dsw-alias-body-text-color, inherit)',
            transition: 'background-color .18s ease',
          },
          onClick: onToggle,
        },
          h('span', null, (on ? '✓ ' : '✕ ') + label),
        );

      return h('div', null,
        // ── 第一大块：开 / 关（唯一入口，点一下立刻生效）────────────────
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap',
                             padding: '14px 16px', borderRadius: 12, marginBottom: 4,
                             background: switchOn ? 'rgba(45,164,78,.10)' : 'rgba(127,127,127,.08)',
                             border: '1px solid ' + (switchOn ? 'rgba(45,164,78,.45)' : 'rgba(127,127,127,.24)') } },
          h('button', {
            type: 'button', style: pill, disabled: busy,
            'aria-pressed': switchOn,
            title: switchOn ? '现在：已开启。点一下＝关闭' : '现在：已关闭。点一下＝开启',
            onClick: () => patch({ enabled: !switchOn }, switchOn ? '已关闭（不会再自动扫描/写入）' : '已开启（按间隔自动扫描）'),
          },
            h('span', null, switchOn ? '已开启' : '已关闭'),
            h('span', { style: knob }, switchOn ? '✓' : '✕'),
          ),
          h('div', { style: { flex: 1, minWidth: 200 } },
            h('div', { style: { fontSize: 14, fontWeight: 700 } }, 'AI 自动化任务',
            ),
            h('div', { style: small },
              switchOn
                ? '正在按下面设定的间隔自动跑。想停就点左边那个胶囊。'
                : '目前是关闭状态，什么都不会自动做。点左边那个胶囊即可开启。'),
          ),
        ),

        // ── 运行方式（2026-11-27 最简化：阶段下拉与说明框已删——功能已全开，
        //   不再让boss选档位。后端保持第 4 档全能力，无需任何选择）────────────
        h('div', { style: { ...small, margin: '10px 0 4px', opacity: 0.85 } },
          '白名单内的待办自动干活、自动销账、自动续跑；重要事项永远只列出来等你拍板，不会自动执行。'),

        // ── 四个自动能力开关（2026-11-27 统一成胶囊样式，跟顶部「已开启」一致）──
        h('div', { style: { ...row, marginTop: 12 } },
          h(CapToggle, {
            on: !!(form && form.todoEnabled), label: '待办自动执行',
            hint: '白名单内的待办会不会被自动干活',
            onToggle: () => patch({ todoEnabled: !(form && form.todoEnabled) }, (form && form.todoEnabled) ? '待办自动执行：已关' : '待办自动执行：已开'),
          }),
          h(CapToggle, {
            on: !!(form && form.autoCloseEnabled), label: '自动销账',
            hint: '有硬证据（交付物真实存在/会话判定跑完）时把待办标完成',
            onToggle: () => patch({ autoCloseEnabled: !(form && form.autoCloseEnabled) }, (form && form.autoCloseEnabled) ? '自动销账：已关' : '自动销账：已开'),
          }),
          h(CapToggle, {
            on: !!(form && form.rescueEnabled), label: '自动续跑',
            hint: '对未归档、被中断的会话只发一句「继续」把它接着做完',
            onToggle: () => patch({ rescueEnabled: !(form && form.rescueEnabled) }, (form && form.rescueEnabled) ? '自动续跑：已关' : '自动续跑：已开'),
          }),
          h(CapToggle, {
            on: !!(form && form.watcherEnabled), label: '模型链自愈',
            hint: '模型体检结果过期或全坏时，自动重跑一次体检再干活',
            onToggle: () => patch({ watcherEnabled: !(form && form.watcherEnabled) }, (form && form.watcherEnabled) ? '模型链自愈：已关' : '模型链自愈：已开'),
          }),
        ),

        // ── 主操作区（2026-11-26 精简：只留一个主按钮，其余收进折叠）────────
        // ⚠️ 2026-11-29 08:4x boss原话：
        //   「我觉得不能光加一行文字，应该有一个专门的按钮，比如叫『执行记录』。
        //     点进去的话，可以看到每一次的执行记录，用一句话总结就可以了。」
        //   ⇒ 在「现在就跑一轮」旁边加一个「执行记录」按钮；点开在下方展开列表，
        //     每轮一行、一句话，时间在最前。默认不展开，不占地方。
        h('div', { style: { marginTop: 16, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' } },
          h('button', { style: { ...btn, ...btnPrimary, padding: '12px 26px', fontSize: 15 }, disabled: busy, onClick: runFull,
            title: '完整跑一轮：扫描 → 按白名单干活 → 销账 → 续跑' }, '▶ 现在就跑一轮'),
          h('button', {
            style: { ...btn, padding: '12px 20px', fontSize: 15 }, disabled: busy,
            title: '看每一轮都干了什么（一句话一条）',
            onClick: () => { setShowHist((v) => !v); if (!showHist) loadHist(); },
          }, (showHist ? '▲ 执行记录' : '▼ 执行记录')),
          h('span', { style: small }, '平时开着上面的胶囊就会自动跑；左边是「立刻跑一次」'),
        ),
        // 执行记录列表（boss点「执行记录」才展开）
        showHist && h('div', {
          style: {
            marginTop: 10, maxHeight: 300, overflowY: 'auto', padding: 10, borderRadius: 10,
            border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.24))',
            background: 'rgba(127,127,127,.05)',
          },
        },
          histLoading && h('div', { style: small }, '读取中…'),
          histErr && h('div', { style: { ...small, color: 'var(--dsw-alias-error-color, #f43146)' } }, histErr),
          !histLoading && !histErr && hist.length === 0 && h('div', { style: small }, '还没有执行记录。'),
          hist.map((it, i) => h('div', {
            key: (it.at || '') + i,
            style: { fontSize: 12, padding: '7px 4px', lineHeight: 1.6,
              borderBottom: i === hist.length - 1 ? 'none' : '1px dashed rgba(127,127,127,.18)' },
          },
            h('span', { style: { opacity: 0.6, marginRight: 8 } }, String(it.at || '').slice(5, 16)),
            h('span', { style: { color: it.ok ? 'inherit' : 'var(--dsw-alias-error-color, #f43146)' } }, it.sentence),
          )),
          hist.length > 0 && h('div', { style: { ...small, marginTop: 8, opacity: 0.65 } },
            '共 ' + histTotal + ' 轮，这里显示最近 ' + hist.length + ' 轮'),
        ),
        msg && h('div', { style: { fontSize: 13, margin: '8px 0 4px', color: msg.kind === 'ok' ? 'var(--dsw-alias-success-color, #2da44e)' : 'var(--dsw-alias-error-color, #f43146)' } }, msg.text),

        // ── 运行参数（2026-11-27 最简化：调试期的 6 个测试按钮与对应函数已全部
        //   移除；正常运行只留「现在就跑一轮」。参数不常改，收进折叠）────────────
        h('details', { style: { marginTop: 12 } },
          h('summary', { style: { fontSize: 12, opacity: 0.75, cursor: 'pointer' } }, '运行参数（一般不用改）'),
          h('div', { style: { ...row, marginTop: 8 } },
            h('span', { style: small }, '扫描间隔(分)'),
            h('input', { type: 'number', min: 5, max: 1440, style: { ...field, width: 70 }, disabled: busy,
              value: form ? form.scanMinutes : 30,
              onChange: (e) => setForm((f) => ({ ...(f || {}), scanMinutes: Number(e.target.value) })),
              onBlur: (e) => patch({ scanMinutes: Number(e.target.value) }, '已保存') }),
            h('span', { style: small }, '每轮条数'),
            h('input', { type: 'number', min: 1, max: 3, style: { ...field, width: 56 }, disabled: busy,
              value: form ? form.batchSize : 1,
              onChange: (e) => setForm((f) => ({ ...(f || {}), batchSize: Number(e.target.value) })),
              onBlur: (e) => patch({ batchSize: Number(e.target.value) }, '已保存') }),
            h('span', { style: small }, '换会话(小时)'),
            h('input', { type: 'number', min: 1, max: 24, style: { ...field, width: 56 }, disabled: busy,
              value: form ? form.sessionHours : 4,
              onChange: (e) => setForm((f) => ({ ...(f || {}), sessionHours: Number(e.target.value) })),
              onBlur: (e) => patch({ sessionHours: Number(e.target.value) }, '已保存') }),
          ),
        ),

        h('div', { style: { ...small, margin: '10px 0 4px', opacity: 0.85 } },
          (function () {
            if (!todos) return '待办：加载中…';
            const wl = (todos.counts || {}).whitelist || 0;
            const modelTxt = m ? (m.fresh && m.anyOk ? '模型可用' : '模型不可用') : '';
            return '待办 ' + todos.total + ' 条｜白名单内可自动执行 ' + wl + ' 条｜' + modelTxt
              + (st && st.lastRunAt ? '｜上次跑：' + st.lastRunAt : '');
          })(),
        ),

        h('div', { style: { ...sec, margin: '18px 0 8px' } }, '需要你拍板的待办（授权后才会被自动执行）'),
        (function () {
          const pend = (todos && todos.items ? todos.items : []).filter((t) => t.bucket === 'review' || t.bucket === 'important');
          if (!pend.length) return h('div', { style: small }, '当前没有需要拍板的待办。');
          return h('div', { style: { maxHeight: 240, overflowY: 'auto', marginTop: 6, border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.2))', borderRadius: 8, padding: 8 } },
            pend.map((t) => h('div', { key: t.id, style: { fontSize: 12, padding: '6px 4px', borderBottom: '1px dashed rgba(127,127,127,.18)' } },
              h('div', { style: { fontWeight: 600 } }, t.title),
              h('div', { style: small }, '工作区：' + (t.workspace || '未指定') + '｜' + (t.why || '')),
              h('div', { style: { marginTop: 4, display: 'flex', gap: 6 } },
                h('button', { style: { ...btn, fontSize: 12, padding: '3px 8px' }, disabled: busy, onClick: () => decide(t.id, 'once') }, '仅本次授权'),
                h('button', { style: { ...btn, fontSize: 12, padding: '3px 8px' }, disabled: busy, onClick: () => decide(t.id, 'whitelist'), title: '只授权这一条待办，不连带该工作区其他待办' }, '只授权这一条'),
                h('button', { style: { ...btn, fontSize: 12, padding: '3px 8px' }, disabled: busy, onClick: () => decide(t.id, 'reject') }, '不批准'),
              ),
            )),
          );
        })(),

        h('div', { style: { ...sec, margin: '18px 0 8px' } }, '白名单（逐条待办授权：批哪条就只跑哪条）'),
        rules.length === 0
          ? h('div', { style: small }, '空。白名单只放boss确认过的「普通交付物新建」类动作；重要事项永远不进白名单自动执行。')
          : h('div', null, rules.map((r) => h('div', { key: r.id, style: { fontSize: 12, padding: '6px 4px', borderBottom: '1px dashed rgba(127,127,127,.18)', display: 'flex', alignItems: 'center', gap: 8 } },
              h('span', { style: { flex: 1 } }, r.workspace + '｜' + (r.scope || r.action) + '｜批准于 ' + String(r.approvedAt || '').slice(0, 16)),
              h('button', { style: { ...btn, fontSize: 12, padding: '3px 8px' }, disabled: busy,
                onClick: () => toggleRule(r.id, !r.enabled) }, r.enabled ? '停用' : '启用'),
            ))),

        h('details', { style: { marginTop: 12 } },
          h('summary', { style: { fontSize: 12, opacity: 0.75, cursor: 'pointer' } }, '运行详情（模型链 / 能力实况 / 最近结果）'),
          h('div', { style: { ...small, marginTop: 8 } },
            m ? ('模型链：最近检查 ' + (m.checkedAt || '无') + '｜共 ' + m.chainTotal + ' 个，可用 ' + m.chainOk + '，异常 ' + m.chainBad
              + '｜' + (m.fresh ? (m.anyOk ? '有可用模型' : '无可用模型') : '已过期')) : '模型链：未读到健康状态'),
          h('div', { style: { ...small, marginTop: 6 } },
            '能力实况：自动写入 ' + (caps.automaticWrite ? '开' : '关')
            + '｜自动销账 ' + (caps.automaticClose ? '开' : '关')
            + '｜自动续跑 ' + (caps.automaticRescue ? '开' : '关')
            + '｜模型链自愈 ' + (caps.autoHealModel ? '开' : '关')),
          st && st.lastRunAt && h('div', { style: { ...small, marginTop: 6 } }, '上次完整跑：' + st.lastRunAt),
          run && h('pre', { style: { ...small, marginTop: 8, maxHeight: 200, overflow: 'auto', background: 'rgba(127,127,127,.08)', padding: 8, borderRadius: 8, whiteSpace: 'pre-wrap' } },
            JSON.stringify(run, null, 2).slice(0, 4000)),
        ),

        h('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: 16 } },
          h('button', { style: btn, onClick: onClose }, '关闭')),
      );
    }

    function ShutdownPanel({ onChanged, onClose, closeReq }) {
      const [st, setSt] = useState(null);
      const [tasks, setTasks] = useState([]);
      const [err, setErr] = useState('');
      const [msg, setMsg] = useState('');
      const [busy, setBusy] = useState(false);
      const [tick, setTick] = useState(0);
      // 表单草稿（改完点「保存」才生效）
      const [form, setForm] = useState(null);
      // ⚠️ 关闭弹窗时的「顺带取消」开关（boss 22:45 强调「不能点开之后就无法取消」）：
      //   正有倒计时在跑时，关闭弹窗**默认顺手把这次关机也取消掉**——
      //   boss以为「关掉了 = 没事了」，结果电脑照样关，那就成了「点开就没法取消」。
      //   想只关界面、保留关机计划，就把这个勾去掉。
      const [cancelOnClose, setCancelOnClose] = useState(true);
      // 正在「因为关闭而取消」的动作状态
      const [closing, setClosing] = useState(false);
      // 「试跑」的结果（2026-10-22 01:15 加：验功能不许碰生产配置）
      const [probe, setProbe] = useState(null);

      const load = async () => {
        try {
          const res = await fetch(API + '/shutdown', { cache: 'no-store' });
          const body = await res.json();
          if (body && body.ok) {
            setSt(body);
            setForm((old) => old || {
              enabled: body.enabled,
              dryRun: body.dryRun,
              mode: body.mode,
              at: body.at || '23:00',
              freq: body.freq || 'once',
              weekdays: body.weekdays || [],
              taskId: body.taskId || '',
              afterMinutes: body.afterMinutes || 10,
            });
          } else setErr(String((body && body.error) || '读状态失败'));
        } catch (e) {
          setErr(String(e && e.message ? e.message : e));
        }
        try {
          const res2 = await fetch(API + '/shutdown-tasks', { cache: 'no-store' });
          const b2 = await res2.json();
          if (b2 && b2.ok) setTasks(b2.items || []);
        } catch { /* 任务清单读不到，模式二选不了 */ }
      };

      useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [tick]);

      const act = async (op, extra) => {
        setBusy(true); setErr(''); setMsg('');
        try {
          const res = await fetch(API + '/shutdown', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(Object.assign({ op }, extra || {})),
          });
          const body = await res.json();
          if (body && body.ok) {
            if (body.status) setSt(body.status);
            else await load();
            const tips = {
              save: '已保存',
              cancel: '已取消这次关机，电脑不会关',
              testNotify: body.notified ? '测试通知已发出，看屏幕上有没有弹出来' : '通知没发出去：' + (body.error || '原因不明'),
              dryRunNow: '演练跑完：只发了通知，电脑没有关',
              dryRunCheck: '试跑完成（没改设置、没关机）',
            };
            // 「试跑」的结果单独放（它返回的是 steps，不是 status）
            if (op === 'dryRunCheck') {
              setProbe(body);
              setMsg(tips[op]);
            } else {
              setMsg(tips[op] || '完成');
            }
            if (op === 'save') setForm(null);
            if (onChanged) onChanged();
          } else {
            setErr(String((body && body.error) || '操作失败'));
            await load();
          }
        } catch (e) {
          setErr(String(e && e.message ? e.message : e));
        } finally { setBusy(false); }
      };

      /**
       * 关闭这个弹窗。
       *
       * ⚠️ boss 2026-10-21 22:45 强调：「必须支持取消操作，不能点开之后就无法取消」。
       *   boss点「关闭」时的心理预期是「我把这件事处理完了、没事了」。
       *   如果正有倒计时在跑，光关界面 = 电脑照样关 → boss以为没事了，结果被关 ⇒ 白做。
       *
       *   ⇒ 默认行为：**关闭 = 顺带取消这次关机**。
       *   不想取消就把那个勾去掉（弹窗里有这个开关，说得很清楚）。
       */
      const closePanel = async () => {
        if (closing) return;
        const counting = st && ['countdown', 'notified', 'armed', 'pending-shutdown'].includes(st.phase);
        if (counting && cancelOnClose) {
          setClosing(true);
          setErr('');
          try {
            const res = await fetch(API + '/shutdown', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ op: 'cancel' }),
            });
            const body = await res.json();
            if (!body || !body.ok) {
              // 取消失败必须留在窗口里，不许让boss误以为关机已撤销。
              setErr('取消关机没有成功：' + String((body && body.error) || '接口没有确认。请保持这个窗口打开，再试一次。'));
              return;
            }
            if (body.status) setSt(body.status);
          } catch (e) {
            setErr('取消关机没有成功：' + String(e && e.message ? e.message : e) + '。请保持窗口打开，再试一次。');
            return;
          } finally { setClosing(false); }
        }
        if (onClose) onClose();
      };

      // 弹窗的 ESC / 点遮罩 → 也走 closePanel（保证「顺带取消」生效）
      const lastCloseReq = useRef(0);
      useEffect(() => {
        if (!closeReq) return;
        if (lastCloseReq.current === closeReq) return;
        lastCloseReq.current = closeReq;
        closePanel();
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [closeReq]);

      const f = form || {};
      const patch = (k, v) => setForm((old) => Object.assign({}, old || {}, { [k]: v }));

      /**
       * 保存设置。
       *
       * ⚠️ 2026-10-22 01:15 加（boss 00:55 事故的补救）：
       *   **从「演练」切到「真关机」必须二次确认**。
       *   事故经过：为了测「提前 10 分钟提醒」这个功能，
       *   我去改了生产配置的时刻 → 到点真的关了机 → 反复开关机，打断boss工作。
       *   ⇒ 现在：切真关机时，界面上弹一次确认（用界面内的确认条，**不用系统弹窗**）。
       */
      const [needConfirm, setNeedConfirm] = useState(false);
      const saveSettings = async (formObj) => {
        if (formObj && formObj.dryRun === false && st && st.dryRun !== false) {
          setNeedConfirm(true);
          return;
        }
        await act('save', Object.assign({}, formObj || {},
          needConfirm ? { confirmRealShutdown: true } : {}));
        setNeedConfirm(false);
      };      const WD = [
        { v: 1, t: '一' }, { v: 2, t: '二' }, { v: 3, t: '三' }, { v: 4, t: '四' },
        { v: 5, t: '五' }, { v: 6, t: '六' }, { v: 7, t: '日' },
      ];
      const FREQ = [
        { v: 'once', t: '一次' }, { v: 'daily', t: '每天' },
        { v: 'weekly', t: '自定义（星期几）' }, { v: 'workday', t: '法定工作日' },
      ];
      // 每一档频次的白话说明（boss 2026-10-22 23:15：
      //   「选中哪个应该会有提示」⇒ 选中的那一档下面要有一句话讲清它是什么）
      const FREQ_HINT = {
        once: '只关一次，关完就不再关；要再关得重新打开。',
        daily: '每天都关一次。',
        weekly: '只在你勾选的那几个星期几关。',
        workday: '只在法定工作日关（周末和放假日不关，补班日照关）。',
      };
      const box = { fontSize: 13, lineHeight: 1.9, padding: '10px 13px', borderRadius: 10, marginBottom: 12 };
      const lb = { opacity: 0.6, display: 'inline-block', width: 110 };
      const inp = {
        fontSize: 13, padding: '6px 9px', borderRadius: 8, boxSizing: 'border-box',
        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
        background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
      };
      const btn = {
        fontSize: UI.fs.body, padding: '6px 13px', borderRadius: UI.r.md, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
        background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
      };

      // ── 弹窗的外观（boss 2026-10-22 23:15：「界面尽量做美化一点」）──
      // 一段一段**分开成块**：左边一条竖线 + 淡底 + 圆角，
      // 跟「新建哨兵任务」那个表单用同一套视觉语言（两个弹窗看起来是一家人）。
      const seg = {
        position: 'relative',
        padding: '13px 15px 15px 17px',
        marginBottom: 13,
        borderRadius: 11,
        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.16))',
        background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.045))',
      };
      const segBar = {
        position: 'absolute', left: 0, top: 11, bottom: 11, width: 3,
        borderRadius: '0 3px 3px 0',
        background: 'var(--dsw-alias-brand-primary, #2563eb)',
      };
      const segTitle = {
        fontSize: 12, fontWeight: 700, letterSpacing: '.5px',
        opacity: 0.7, marginBottom: 9,
      };
      const segLabel = { fontSize: 13, fontWeight: 600, marginBottom: 6 };

      return h('div', null,
        // 弹窗标题栏（带关闭按钮 —— boss 22:45 强调「不能点开之后就无法取消」）
        h('div', {
          style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12,
                   paddingBottom: 10, flexWrap: 'wrap',
                   borderBottom: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.16))' },
        },
          h('span', { style: { fontSize: 15, fontWeight: 600 } }, '定时关机'),
          h('span', { style: { fontSize: 13, opacity: 0.65, flex: 1 } },
            '到点自动关电脑。关机不可逆，所以默认是关的、默认先演练（只弹通知，不真关）。'),
          h('button', {
            onClick: () => { closePanel(); },
            title: '关闭这个弹窗（快捷键 ESC 也可以）',
            disabled: closing,
            style: {
              fontSize: 13, padding: '5px 12px', borderRadius: 8, cursor: closing ? 'default' : 'pointer',
              border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
              background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
            },
          }, closing ? '处理中…' : '关闭'),
        ),

        // 状态一览
        h('div', { style: Object.assign({}, box, cardStyle({})) },
          h('div', null,
            h('span', { style: lb }, '定时关机'),
            h('b', { style: { color: st && st.enabled ? 'var(--dsw-alias-success-color, #0d9458)' : 'var(--dsw-alias-interface-primary-text-color, #6b7280)' } },
              st && st.enabled ? '已打开' : '已关闭'),
            h('span', { style: { opacity: 0.6, marginLeft: 14 } }, '模式'),
            h('b', null, st && st.mode === 'task' ? '任务跑完后关机' : '到点关机'),
          ),
          h('div', null,
            h('span', { style: lb }, '当前是'),
            h('b', { style: { color: st && st.dryRun ? 'var(--dsw-alias-state-warning-primary, #e8a33c)' : 'var(--dsw-alias-error-color, #f43146)' } },
              st && st.dryRun ? '演练（只发通知，不关机）' : '真关机（到点直接关）'),
          ),
          h('div', null,
            h('span', { style: lb }, '今天'),
            h('b', null, st && st.todayWillRun ? '会关' : '不关'),
            st && st.todayReason ? h('span', { style: { opacity: 0.6, marginLeft: 8 } }, st.todayReason) : null,
          ),
          st && st.remainMinutes
            ? h('div', null,
                h('span', { style: lb }, '还有'),
                h('b', null, st.remainMinutes + ' 分钟'),
                h('span', { style: { opacity: 0.6, marginLeft: 8 } }, st.lastResult || ''),
              )
            : null,
          st && st.lastResult
            ? h('div', null,
                h('span', { style: lb }, '上次结果'),
                h('span', null, st.lastResult),
              )
            : null,
        ),

        // ⚠️⚠️ 2026-10-22 01:28 加：**待关机倒计时横幅**（boss 01:16 定的）
        //   「任务关机前至少要提前 5 分钟跳出窗口提示，给出一个充分的反应时间以便取消。
        //     你不能直接上来就关机呀，要有个缓冲时间」
        //   ⇒ 这 5 分钟里，面板最上面就是这条红色横幅：
        //     · 还剩几分钟（大字）· 什么时候关（具体时刻）· 一个「立刻取消」的按钮
        //   放在最顶——boss一打开面板第一眼就看见，不用往下翻。
        st && st.phase === 'pending-shutdown' && st.pendingShutdown
          ? h('div', {
              style: {
                marginBottom: 14, padding: '12px 15px', borderRadius: 10, lineHeight: 1.7,
                border: '2px solid var(--dsw-alias-error-color, #f43146)',
                color: 'var(--dsw-alias-error-color, #f43146)',
              },
            },
              h('div', { style: { fontSize: 15, fontWeight: 700, marginBottom: 4 } },
                '⏳ 电脑将在 ' + st.pendingShutdown.remainMinutes + ' 分钟后关机'
                + '（' + String(st.pendingShutdown.at || '').slice(11, 16) + '）'),
              h('div', { style: { fontSize: 13, marginBottom: 9 } },
                '留了 ' + Math.round((st.pendingShutdown.bufferSeconds || 300) / 60)
                + ' 分钟缓冲，现在取消还来得及。'
                + '（系统那边也会弹一个全屏倒计时窗口。）'),
              h('button', {
                onClick: () => act('cancel'),
                disabled: busy,
                style: {
                  fontSize: 13, fontWeight: 700, padding: '8px 20px', borderRadius: 10,
                  cursor: 'pointer', fontFamily: 'inherit',
                  color: 'var(--dsw-alias-error-color, #f43146)',
                  border: '2px solid var(--dsw-alias-error-color, #f43146)',
                  background: 'transparent',
                },
              }, '🛑 立刻取消关机'),
            )
          : null,

        // 有问题就直说
        st && st.problems && st.problems.length
          ? h('div', {
              style: Object.assign({ fontSize: 13, marginBottom: 12, padding: '8px 12px', borderRadius: 10, lineHeight: 1.7 },
                cardStyle({
                  color: 'var(--dsw-alias-state-error-primary, #f43146)',
                  borderColor: 'var(--dsw-alias-state-error-primary, #f43146)',
                })),
            },
              h('div', { style: { fontWeight: 600, marginBottom: 4 } }, '⚠️ 有 ' + st.problems.length + ' 处要注意'),
              st.problems.map((p, i) => h('div', { key: i }, '· ' + p)),
            )
          : null,
        err
          ? h('div', {
              style: Object.assign({ fontSize: 13, marginBottom: 12, padding: '8px 12px', borderRadius: 10 },
                cardStyle({ color: 'var(--dsw-alias-error-color, #f43146)', borderColor: 'var(--dsw-alias-error-color, #f43146)' })),
            }, err)
          : null,
        msg
          ? h('div', {
              style: Object.assign({ fontSize: 13, marginBottom: 12, padding: '8px 12px', borderRadius: 10 },
                cardStyle({ color: 'var(--dsw-alias-success-color, #0d9458)', borderColor: 'var(--dsw-alias-success-color, #0d9458)' })),
            }, msg)
          : null,

        // ── 配置区（boss 23:15：分段做成卡片，一段一块，看得清）──
        // 「什么时候关」这一段
        h('div', { style: seg },
          h('span', { style: segBar }),
          h('div', { style: segTitle }, '什么时候关'),
          h('div', { style: { marginBottom: 10 } },
            h(SegChoice, {
              ariaLabel: '什么时候关',
              value: f.mode,
              onChange: (v) => patch('mode', v),
              options: [
                { v: 'time', t: '① 到点关机', hint: '到设定的时间点就关机' },
                { v: 'task', t: '② 哨兵任务跑完后关机', hint: '绑一条哨兵任务，它跑完后开始倒计时' },
              ],
            }),
            // 选中的是哪个，用一句话再讲一遍（颜色之外再加一道保险）
            h('div', {
              style: {
                fontSize: 12, marginTop: 7, lineHeight: 1.7,
                color: 'var(--dsw-alias-brand-primary, #2563eb)',
              },
            }, f.mode === 'task'
              ? '已选：② 等某条哨兵任务跑完，再等下面那个分钟数，然后关机。'
              : '已选：① 到下面那个时刻就关机。'),
          ),

          // 模式一：时刻
          f.mode === 'time'
            ? h('div', null,
                h('div', { style: segLabel }, '关机时刻'),
                h('input', {
                  type: 'time', value: f.at || '23:00',
                  onChange: (e) => patch('at', e.target.value),
                  style: Object.assign({}, inp, { width: 130 }),
                }),
              )
            : null,

          // 模式二：绑任务
          f.mode === 'task'
            ? h('div', { style: { marginTop: 10 } },
                h('div', { style: segLabel }, '绑哪条哨兵任务（它跑完后开始倒计时）'),
                h('select', {
                  value: f.taskId || '',
                  onChange: (e) => patch('taskId', e.target.value),
                  style: Object.assign({}, inp, { width: '100%', maxWidth: 420, cursor: 'pointer' }),
                },
                  h('option', { value: '' }, '— 选一条任务 —'),
                  tasks.map((t) => h('option', { key: t.id, value: t.id },
                    t.title + '（' + (t.at || '?') + '）' + (t.lastRunAt ? ' · 上次 ' + t.lastRunAt : ''))),
                ),
                h('div', { style: { marginTop: 8, display: 'flex', alignItems: 'center', gap: 8 } },
                  h('span', { style: { fontSize: 13, opacity: 0.7 } }, '跑完后过几分钟关机'),
                  h('input', {
                    type: 'number', min: 1, max: 120, value: f.afterMinutes || 10,
                    onChange: (e) => patch('afterMinutes', Number(e.target.value)),
                    style: Object.assign({}, inp, { width: 80 }),
                  }),
                  h('span', { style: { fontSize: 13, opacity: 0.7 } }, '分钟'),
                ),
              )
            : null,
        ),

        // 频次
        // ⚠️ 同上：换成 SegChoice，选中的那一档有颜色＋✓。
        h('div', { style: seg },
          h('span', { style: segBar }),
          h('div', { style: segTitle }, '多久关一次'),
          h('div', { style: { marginBottom: 10 } },
            h(SegChoice, {
              ariaLabel: '多久关一次',
              value: f.freq,
              onChange: (v) => patch('freq', v),
              options: FREQ.map((x) => ({ v: x.v, t: x.t, hint: FREQ_HINT[x.v] || '' })),
            }),
            // 当前这一档到底是什么，用一句话说明（选中态文字 + 说明）
            h('div', {
              style: {
                fontSize: 12, marginTop: 7, lineHeight: 1.7,
                color: 'var(--dsw-alias-brand-primary, #2563eb)',
              },
            }, '已选：' + (FREQ.find((x) => x.v === f.freq) || {}).t
              + ' —— ' + (FREQ_HINT[f.freq] || '')),
            f.freq === 'weekly'
              ? h('div', { style: { marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap' } },
                  WD.map((w) => {
                    const on = (f.weekdays || []).indexOf(w.v) >= 0;
                    return h('button', {
                      key: w.v,
                      type: 'button',
                      onClick: () => {
                        const cur = (f.weekdays || []).slice();
                        const i = cur.indexOf(w.v);
                        if (i >= 0) cur.splice(i, 1); else cur.push(w.v);
                        patch('weekdays', cur.sort());
                      },
                      'aria-pressed': on ? 'true' : 'false',
                      style: {
                        fontSize: UI.fs.body, padding: '6px 13px', borderRadius: UI.r.md, cursor: 'pointer',
                        fontFamily: 'inherit', display: 'inline-flex', alignItems: 'center', gap: 6,
                        fontWeight: on ? 600 : 400,
                        color: on ? UI.selection.fg : 'var(--dsw-alias-body-text-color, inherit)',
                        border: on ? '1.5px solid ' + UI.selection.border : '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.32))',
                        background: on ? UI.selection.bg : 'transparent',
                        boxShadow: on ? UI.selection.shadow : 'none',
                      },
                    }, on ? h('span', { style: { fontSize: 11, fontWeight: 700, lineHeight: 1 } }, '✓') : null, '周' + w.t);
                  }),
                )
              : null,
            f.freq === 'weekly' && !(f.weekdays || []).length
              ? h('div', { style: { marginTop: 6, fontSize: 12, color: 'var(--dsw-alias-state-error-primary, #f43146)' } },
                  '⚠️ 一天都没选 = 永远不会关。')
              : null,
            // ⚠️ once / workday 的说明**已经在上面那行「已选：…」里说过了**，
            //    这里不再重复一遍（重复＝看着啰嗦，boss 23:15 就要「清楚」不要「字多」）。
          ),
        ),

        // 三个开关
        // ⚠️ boss 2026-10-22 23:15：「选项不够清晰，不知道自己选的是哪个」
        //   → 裸 checkbox 换成「开关行」：左边写清是什么，右边是**能一眼看出开/关的胶囊开关**，
        //     状态用颜色标出来（开着=绿、演练=橙、真关机=红）。
        h('div', { style: seg },
          h('span', { style: segBar }),
          h('div', { style: segTitle }, '开关'),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
            h(SwitchRow, {
              title: '启用定时关机',
              hint: '关掉就完全不动电脑，到点也不会关。',
              on: f.enabled === true,
              onToggle: () => patch('enabled', !(f.enabled === true)),
              tone: f.enabled === true
                ? { text: '已打开', color: 'var(--dsw-alias-success-color, #0d9458)', bg: 'rgba(13,148,88,.14)' }
                : { text: '已关闭', color: 'var(--dsw-alias-interface-primary-text-color, #6b7280)', bg: 'rgba(127,127,127,.12)' },
            }),
            h(SwitchRow, {
              title: '演练模式（只发通知，不真关机）',
              hint: '开着＝到点只弹通知，电脑不关。关掉＝到点真关，不可逆。',
              on: f.dryRun !== false,
              onToggle: () => patch('dryRun', !(f.dryRun !== false)),
              tone: f.dryRun !== false
                ? { text: '演练中', color: 'var(--dsw-alias-state-warning-primary, #e8a33c)', bg: 'rgba(232,163,60,.14)' }
                : { text: '真关机', color: 'var(--dsw-alias-error-color, #f43146)', bg: 'rgba(244,49,70,.14)' },
            }),
            // ⚠️ 关闭弹窗时顺带取消（boss 22:45：「不能点开之后就无法取消」）
            h(SwitchRow, {
              title: '关掉这个弹窗时，顺带取消这次关机',
              hint: '正有倒计时在跑时，关闭弹窗默认顺手把这次关机也取消掉。只想收界面、保留关机计划，就把它关掉。',
              on: cancelOnClose,
              onToggle: () => setCancelOnClose(!cancelOnClose),
              tone: cancelOnClose
                ? { text: '会取消', color: 'var(--dsw-alias-success-color, #0d9458)', bg: 'rgba(13,148,88,.14)' }
                : { text: '不取消', color: 'var(--dsw-alias-interface-primary-text-color, #6b7280)', bg: 'rgba(127,127,127,.12)' },
            }),
          ),
          f.dryRun === false
            ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-error-color, #f43146)', marginTop: 10, lineHeight: 1.7 } },
                '⚠️ 演练模式已关：到点会真的关掉电脑，正在跑的东西会被打断。确定再保存。')
            : null,
        ),

        // ⚠️ 真关机二次确认（2026-10-22 01:15 加，boss 00:55 事故的补救）
        needConfirm
          ? h('div', {
              style: {
                fontSize: 13, marginBottom: 12, padding: '10px 13px', borderRadius: 10, lineHeight: 1.7,
                border: '2px solid var(--dsw-alias-error-color, #f43146)',
                color: 'var(--dsw-alias-error-color, #f43146)',
              },
            },
              h('div', { style: { fontWeight: 700, marginBottom: 4 } }, '⚠️ 最后确认：要打开「真关机」'),
              h('div', { style: { marginBottom: 8 } },
                '打开后，到点会**真的关掉电脑**（正在跑的东西会被打断，无法撤销）。'
                + '建议先用上面的「试跑」看一遍会发生什么。'),
              h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                h('button', {
                  onClick: async () => { setNeedConfirm(false); await act('save', Object.assign({}, f, { confirmRealShutdown: true })); },
                  style: Object.assign({}, btn, {
                    fontWeight: 600,
                    color: 'var(--dsw-alias-error-color, #f43146)',
                    borderColor: 'var(--dsw-alias-error-color, #f43146)',
                  }),
                }, '确定要真关机'),
                h('button', { onClick: () => setNeedConfirm(false), style: btn },
                  '算了，还是用演练模式'),
              ),
            )
          : null,

        // ⚠️ 2026-10-22 01:15：试跑结果（「试跑」按钮的输出）
        probe && probe.steps
          ? h('div', {
              style: {
                fontSize: 13, marginBottom: 12, padding: '10px 13px', borderRadius: 10, lineHeight: 1.7,
                border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.28))',
                background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.06))',
              },
            },
              h('div', { style: { fontWeight: 600, marginBottom: 6 } }, '试跑结果'),
              probe.steps.map((s, i) => h('div', { key: i }, s)),
              h('div', { style: { marginTop: 6, opacity: 0.75, fontSize: 13 } }, probe.note),
            )
          : null,

        // 操作按钮
        // ⚠️ boss 2026-10-22 23:15：「界面尽量做美化一点」
        //   → 按钮**分组**：左边「保存设置」（主操作，描边加重），
        //     右边一排「试跑类」（辅助操作，淡一点），
        //     「取消这次关机」单独一段（危险操作，红框隔开）——
        //     原来 5 颗按钮平铺一行，**看不出哪颗是主操作、哪颗危险**。
        h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' } },
          // ── 主操作：保存设置 ──
          h('button', {
            onClick: () => saveSettings(f), disabled: busy,
            style: Object.assign({}, btn, {
              fontWeight: 700, fontSize: 13,
              padding: '9px 20px', borderRadius: 8,
              borderColor: 'var(--dsw-alias-brand-primary, #2563eb)',
              color: 'var(--dsw-alias-brand-primary, #2563eb)',
            }),
          }, busy ? '处理中…' : '保存设置'),
          // ── 辅助操作：试跑 / 通知 / 演练 / 刷新 ──
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
            h('button', { onClick: () => act('dryRunCheck', f), disabled: busy, style: btn },
              '试跑（不改设置、不关机）'),
            h('button', { onClick: () => act('testNotify'), disabled: busy, style: btn },
              '发一条测试通知'),
            h('button', { onClick: () => act('dryRunNow'), disabled: busy, style: btn },
              '立刻演练一次'),
            h('button', { onClick: () => setTick(Date.now()), disabled: busy, style: btn },
              '刷新状态'),
          ),
        ),

        // ── 危险操作单独成块（红框隔开）——
        // 「取消这次关机」做成醒目的主按钮 ——
        //   boss 22:45 强调「必须支持取消操作，不能点开之后就无法取消」。
        //   倒计时在跑的时候，这颗按钮就是**唯一能救命的出口**，不能做得跟别的按钮一样。
        // ⚠️ 2026-10-22 01:26：**待关机倒计时（pending-shutdown）也要显示剩余时间**。
        //   boss 01:16 定的「关机前至少提前 5 分钟跳出窗口提示，给充分反应时间」——
        //   那 5 分钟里，这颗按钮就是唯一能拦住的出口，必须把「还剩几分钟」写在脸上。
        h('div', {
          style: {
            marginTop: 12, padding: '11px 13px', borderRadius: 10,
            display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
            border: '1px solid var(--dsw-alias-error-color, #f43146)',
            background: 'rgba(244,49,70,.06)',
          },
        },
          h('div', { style: { minWidth: 0, flex: 1, fontSize: 13, lineHeight: 1.7 } },
            h('b', { style: { color: 'var(--dsw-alias-error-color, #f43146)' } }, '要取消关机，点右边这颗红色按钮。'),
            h('div', { style: { opacity: 0.75, marginTop: 2 } },
              '默认在关闭弹窗时顺带取消这次关机；取消失败会留在窗口里提醒你。不想取消，请取消下面的勾选。'),
          ),
          h('button', {
            onClick: () => act('cancel'),
            disabled: busy,
            style: Object.assign({}, btn, {
              fontWeight: 700,
              fontSize: st && st.phase === 'pending-shutdown' ? 13.5 : undefined,
              padding: st && st.phase === 'pending-shutdown' ? '7px 16px' : undefined,
              color: 'var(--dsw-alias-error-color, #f43146)',
              borderColor: 'var(--dsw-alias-error-color, #f43146)',
              borderWidth: st && st.phase === 'pending-shutdown' ? 2 : 1,
            }),
          },
            st && st.phase === 'pending-shutdown' && st.pendingShutdown
              ? '🛑 取消关机（还有 ' + st.pendingShutdown.remainMinutes + ' 分钟就关）'
              : (st && st.phase === 'countdown'
                ? '取消这次关机（还剩 ' + (st.remainMinutes || 0) + ' 分钟）'
                : '取消这次关机')),
        ),
        // 关机流程说明（补充说明，不再重复上面那段）
        h('div', {
          style: {
            fontSize: 12, marginTop: 10, padding: '9px 12px', borderRadius: 10, lineHeight: 1.7,
            border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.28))',
            background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.06))',
          },
        },
          h('div', { style: { opacity: 0.8 } },
            '关机流程：到点前 10 分钟弹系统通知 → 到点才真关。通知只是提醒，'
            + '真正的反悔窗口是这个面板上的「取消这次关机」——通知被静音了也能取消。'),
        ),
      );
    }

    /**
     * 通用浮层（弹窗）。
     *
     * ⚠️ 做法是**照 DSH 原生浮层那套**（app.asar 里扒出来的，10-21 10:3x 踩过坑总结的）：
     *   · 遮罩：background 用 `--dsw-alias-bg-mask-1`（实色遮罩）
     *            + backdrop-filter 用 `--dsw-mask-blur`（**毛玻璃**）
     *   · 面板：background 用 `--dsw-alias-bg-layer-2`（**实色**）
     *   这样**遮罩那层是毛玻璃、面板那层是实底**，字一定清楚。
     *
     *   ❌ 之前踩的坑：遮罩用半透明黑 + 面板用 cardStyle（半透明）
     *      → 背后的任务列表直接透上来，字全糊了。
     *      而且**必须自己引用这些 token**——用不用跟换肤插件无关。
     *
     * 关闭方式（boss 2026-10-21 22:45 强调「不能点开之后就无法取消」）：
     *   ① 点遮罩空白处关
     *   ② ESC 关
     *   ③ 面板上有关闭按钮
     *   ④ 面板上有「取消这次关机」这种实质动作（不是只有关闭）
     */
     /**
      * 表单里每一段的容器（小标题 + 提示 + 内容）。
      *
      * ⚠️ 2026-11-04 修复「输入时光标跳出」bug：
      *   原来 `Section` 定义在 TaskForm 函数体**内部** → 每次 TaskForm 重渲染，
      *   `Section` 都是**新的函数引用** → React 把它当成一个全新的组件类型
      *   → 卸载旧的 Section 子树、挂载新的 → 里面的 input 被销毁重建 → 失焦、光标跳。
      *   把它提到模块顶层（跟 Overlay 同级），引用稳定，不再每次重挂。
      *   （小标题样式是纯静态的，不依赖运行时变量，可以直接内联。）
      */
     const TASK_FORM_STEPS = [
        { id: 'content', name: '做什么', hint: '任务名称与每次执行的内容' },
        { id: 'schedule', name: '什么时候跑', hint: '触发时刻与日期范围' },
        { id: 'environment', name: '在哪里跑', hint: '工作区与模型' },
        { id: 'confirm', name: '核对保存', hint: '确认运行安排后保存' },
      ];
      const FORM_SECTION_TITLE = {
       fontSize: 12, fontWeight: 700, letterSpacing: '.5px',
       opacity: 0.62, marginBottom: 8,
       display: 'flex', alignItems: 'center', gap: 8,
     };
     function FormSection({ title, hint, children }) { // 2026-11-21 统一分步表单卡片
       return h('div', {
         style: {
           position: 'relative',
           padding: '12px 14px 14px 16px',
           marginBottom: 14,
           borderRadius: 10,
           border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.16))',
           background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.045))',
         },
       },
         h('span', {
           style: {
             position: 'absolute', left: 0, top: 10, bottom: 10, width: 3,
             borderRadius: '0 3px 3px 0',
             background: 'var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.55))',
           },
         }),
         h('div', { style: { ...FORM_SECTION_TITLE, fontSize: 14, opacity: 0.92, marginBottom: hint ? 5 : 12 } }, title),
         hint && h('div', { style: { fontSize: 13, opacity: 0.6, marginBottom: 9, lineHeight: 1.7 } }, hint),
         children,
       );
     }

    function Overlay({ children, onClose, maxWidth, title }) {
      useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [onClose]);
      return h('div', {
        className: 'sentinel-overlay',
        role: 'presentation',
        style: {
          position: 'fixed', inset: 0, zIndex: 1000,
          // 遮罩：**实色打底 + 毛玻璃**（boss 2026-10-22 20:26 提的
          //   「注意背后的透明度，不要出现过于透明的情况，可以用毛玻璃效果来做背景」）
          // → 底下先铺一层**不透明**的深色（保证背后内容不会「透」得看不清），
          //   再叠毛玻璃（透出光感和层次）。
          background: 'var(--dsw-alias-bg-mask-1, rgba(24,26,32,.62))',
          backdropFilter: 'var(--dsw-mask-blur, blur(30px) saturate(1.6))',
          WebkitBackdropFilter: 'var(--dsw-mask-blur, blur(30px) saturate(1.6))',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          padding: '24px', boxSizing: 'border-box',
        },
        onClick: (e) => { if (e.target === e.currentTarget) onClose(); },
      },
        h('div', {
          className: 'sentinel-dialog',
          role: 'dialog', 'aria-modal': 'true', 'aria-label': title || '哨兵操作窗口',
          style: {
            width: '100%', maxWidth: maxWidth || '720px', maxHeight: '90vh', overflowY: 'auto',
            boxSizing: 'border-box',
            // 面板：**实色底**（字一定清楚）＋ 毛玻璃（透出底下一层，视觉上不呆板）
            background: 'var(--dsw-alias-bg-layer-2, #ffffff)',
            backdropFilter: 'var(--dsw-menu-backdrop-filter, blur(40px) saturate(150%))',
            WebkitBackdropFilter: 'var(--dsw-menu-backdrop-filter, blur(40px) saturate(150%))',
            border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.16))',
            borderRadius: 16,
            padding: '20px 22px',
            display: 'flex', flexDirection: 'column',
            '--dsh-scrollbar-thumb': 'var(--dsw-alias-scrollbar-bg-l2)',
            '--dsh-scrollbar-thumb-hover': 'var(--dsw-alias-scrollbar-hover-l2)',
            boxShadow: 'var(--dsw-elevation-prominent, 0 18px 60px rgba(0,0,0,.35))',
          },
          onClick: (e) => e.stopPropagation(),
        },
          children,
        ),
      );
    }

    /**
     * 推送通道面板（boss 2026-11-21 21:5x 提的）。
     *
     * 干什么：
     *   · 维护 P0、P1…PN 各自的 webhook 地址（地址自己填，可加到任意档）。
     *   · 每档能单独发一条测试消息，验通道通不通。
     *
     * ⚠️ 为什么地址存在研究那边、这里只做编辑：
     *   地址的**真源**是研究侧 push_channels.json，手机远程插件、研究推送脚本、
     *   哨兵巡检**都从它取**（那边明确写了「通道地址只有一个真源」）。
     *   ⇒ 这里改它 = 所有用它的都跟着变；另存一份 = 改了一处机器不认（boss这次要避免的病）。
     */
    function PushChannelsPanel({ onChanged, onClose, reloadChannels }) {
      const btn = SHARED.btn;
      const [data, setData] = useState(null);
      const [err, setErr] = useState('');
      const [msg, setMsg] = useState(null);
      const [busy, setBusy] = useState('');
      const [draft, setDraft] = useState({});   // { p0: '打码后的地址' } —— 编辑中的地址
      const [notes, setNotes] = useState({});   // { p0: '备注（哪个渠道）' }
      const [revealed, setRevealed] = useState({});  // { p0: '完整地址' } —— boss点「显示完整地址」才填
      const [defaultUrl, setDefaultUrl] = useState('');   // 默认通道（保留项，不参与档位校验）
      const [newName, setNewName] = useState('');
      // ⚠️ 2026-11-22 复验修（阻断级 A）：**列表没拿到之前不许保存**。
      //   原来保存按钮只按 busy 禁用 ⇒ 面板刚打开、GET 还没回来时点一下
      //   ⇒ 提交空草稿 ⇒ 整张通道表被清空。
      const [loaded, setLoaded] = useState(false);

      const load = async () => {
        try {
          const res = await fetch(API + '/push-channels', { cache: 'no-store' });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '读取失败');
          setData(body);
          setErr('');
          const d = {};
          const nt = {};
          // ⚠️ 2026-11-21 复核修（高危 5）：**default 不是档位**，不能进 draft。
          //   原来把 default 也放进 draft ⇒ 后端校验时 normalizeChannelName('default') 返回空
          //   ⇒ 报「通道名不对：default」⇒ **boss点一下「保存并生效」必定失败**。
          for (const it of (body.items || [])) {
            if (it.name === 'default') continue;
            d[it.name] = it.url || '';       // ← 已经是**打码**后的地址
            if (it.note) nt[it.name] = it.note;
          }
          setDefaultUrl(body.defaultUrl || '');   // ← 也是打码后的
          setNotes(nt);
          setRevealed({});
          setDraft(d);
          setLoaded(true);
        } catch (cause) {
          setErr(String(cause && cause.message ? cause.message : cause));
          // ⚠️ 读失败 ⇒ **loaded 保持 false** ⇒ 保存按钮不可点（不许拿空草稿去覆盖）
        }
      };
      useEffect(() => { load(); }, []);

      const items = (data && data.ok) ? (data.items || []) : [];
      // 界面上按档位排：p0、p1、p2…
      const sorted = items.slice().sort((a, b) => {
        const na = Number(String(a.name).replace(/^p/, ''));
        const nb = Number(String(b.name).replace(/^p/, ''));
        return na - nb;
      });
      // 编辑中的档位也要显示（新建的还没存，列表里没有）
      const shown = sorted.slice();
      for (const k of Object.keys(draft)) {
        if (!shown.some((x) => x.name === k)) shown.push({ name: k, label: k.toUpperCase(), url: draft[k], has: !!draft[k] });
      }
      shown.sort((a, b) => Number(String(a.name).replace(/^p/, '')) - Number(String(b.name).replace(/^p/, '')));
      // ⚠️ 2026-11-21 复核修（高危 5）：default 是**保留项**（兜底通道），不是可编辑档位
      //   ⇒ 从档位清单里剔除，另开一块只读显示（boss要看得见它在、但不能误改）。
      const shownTiers = shown.filter((x) => x.name !== 'default');

      const save = async () => {
        setBusy('save'); setMsg(null); setErr('');
        try {
          const res = await fetch(API + '/push-channels', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ op: 'save', channels: draft, defaultUrl, notes }),
          });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '保存失败');
          setMsg({ kind: 'ok', text: '已保存，机器立刻生效（地址与备注都写好了）。' });
          await load();
          // ⚠️ 2026-11-22：备注/地址变了 ⇒ **任务列表那一列的下拉也要跟着更新**
          //   （不然任务列还显示旧的「P1」，不显示新备注「研究群」）。
          if (reloadChannels) reloadChannels();
          try { window.dispatchEvent(new CustomEvent(CHANNELS_CHANGED_EVENT)) } catch { /* 老浏览器没有就跳过 */ }
          if (onChanged) onChanged();
        } catch (cause) {
          setErr(String(cause && cause.message ? cause.message : cause));
        } finally { setBusy(''); }
      };

      /** ⚠️ 2026-11-22：临时显示某一档的**完整地址**（boss要核对填对没有）。
       *   平时界面只给打码后的地址；boss主动点一下才问后端要明文。 */
      const revealOne = async (name) => {
        if (revealed[name]) { setRevealed((r) => { const n = { ...r }; delete n[name]; return n; }); return; }
        setBusy('reveal:' + name); setMsg(null); setErr('');
        try {
          const res = await fetch(API + '/push-channels', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ op: 'reveal', channel: name }),
          });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '取不到完整地址');
          setRevealed((r) => ({ ...r, [name]: body.url }));
          if (name === 'default') setDefaultUrl(body.url);
          else setDraft((d) => ({ ...d, [name]: body.url }));
        } catch (cause) {
          setErr(String(cause && cause.message ? cause.message : cause));
        } finally { setBusy(''); }
      };

      const test = async (name) => {
        setBusy('test:' + name); setMsg(null); setErr('');
        try {
          const res = await fetch(API + '/push-channels', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ op: 'test', channel: name }),
          });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '测试推送失败');
          setMsg({ kind: 'ok', text: '测试消息已发到 ' + name.toUpperCase() + '（去群里看看）。' });
        } catch (cause) {
          setErr(String(cause && cause.message ? cause.message : cause));
        } finally { setBusy(''); }
      };

      const addNew = () => {
        const n = String(newName || '').trim().toLowerCase();
        if (!/^p\d{1,2}$/.test(n)) { setErr('档位名要像 P4、P5 这样（字母 p 加数字）'); return; }
        setDraft((d) => ({ ...d, [n]: d[n] || '' }));
        setNewName('');
        setErr('');
      };

      return h('div', { style: { width: '100%' } },
        h('div', {
          style: {
            display: 'flex', alignItems: 'flex-start', gap: 12,
            marginBottom: 16, paddingBottom: 14,
            borderBottom: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.14))',
          },
        },
          h('div', { style: { minWidth: 0, flex: 1 } },
            h('div', { style: { fontSize: 15, fontWeight: 700, letterSpacing: '.2px' } }, '推送通道'),
            h('div', { style: { fontSize: 12, opacity: 0.65, marginTop: 3, lineHeight: 1.7 } },
              '每档通道一个群机器人地址。给任务选一档，它跑完/失败的结果就推到那个群。'),
          ),
          h('button', { onClick: onClose, style: { ...btn, whiteSpace: 'nowrap' } }, '关闭'),
        ),

        err && h('div', { role: 'alert', style: { marginBottom: 12, padding: '9px 12px', borderRadius: 8,
          color: UI.color.bad.fg, background: UI.color.bad.bg, border: '1px solid ' + UI.color.bad.bd,
          fontSize: 13, lineHeight: 1.7 } }, err),
        msg && h('div', { role: 'status', style: { marginBottom: 12, padding: '9px 12px', borderRadius: 8,
          color: UI.color.ok.fg, background: UI.color.ok.bg, border: '1px solid ' + UI.color.ok.bd,
          fontSize: 13, lineHeight: 1.7 } }, msg.text),

        // 新增一档
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginBottom: 14, flexWrap: 'wrap' } },
          h('input', {
            value: newName, placeholder: 'P4',
            onChange: (e) => setNewName(e.target.value),
            style: { ...SHARED.field, width: 96, cursor: 'text' },
          }),
          h('button', { onClick: addNew, style: { ...btn } }, '＋ 加一档'),
          h('span', { style: { fontSize: 12, opacity: 0.65, lineHeight: 1.7 } },
            '档位从 P0 往后排（P4、P5…）；同一档可以放不同群的机器人地址。'),
        ),

        // 默认通道（保留项）：只读显示，说明它是干什么的
        h('div', {
          style: {
            padding: '12px 14px', borderRadius: 10, marginBottom: 10,
            border: '1px dashed var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.28))',
            background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.05))',
          },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 13, fontWeight: 700 } }, '默认通道'),
            h('span', { style: { fontSize: 12, opacity: 0.68, lineHeight: 1.7, flex: 1 } },
              '这是「不指定档位时走哪一档」的兜底，研究那边的常规推送用它。保留项，不在 P0/P1 那一类里。'),
          ),
          h('input', {
            value: defaultUrl || '',
            placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…',
            onChange: (e) => setDefaultUrl(e.target.value),
            style: { ...SHARED.field, width: '100%', boxSizing: 'border-box', fontSize: 12, marginTop: 8 },
          }),
          h('div', { style: { display: 'flex', gap: 8, marginTop: 6, alignItems: 'center' } },
            h('button', {
              type: 'button', disabled: busy !== '' || !defaultUrl,
              onClick: () => revealOne('default'),
              title: '临时显示完整地址（核对用）',
              style: { ...btn, fontSize: 12, padding: '3px 10px' },
            }, revealed.default ? '隐藏完整地址' : '显示完整地址'),
            h('span', { style: { fontSize: 11, opacity: 0.6 } },
              '平时只显示打码后的地址；点一下才显示完整地址，方便你核对填对没有。'),
          ),
        ),

        // 各档地址
        shownTiers.map((c) => h('div', {
          key: c.name,
          style: {
            padding: '12px 14px', borderRadius: 10, marginBottom: 10,
            border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.18))',
            background: 'var(--dsw-alias-interface-primary-background-color, transparent)',
          },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 13, fontWeight: 700 } }, String(c.name).toUpperCase()),
            !draft[c.name] ? h('span', { style: { fontSize: 11, color: UI.color.warn.fg } }, '还没填地址') : null,
            h('span', { style: { flex: 1 } }),
            h('button', {
              disabled: busy !== '' || !draft[c.name],
              onClick: () => test(c.name),
              title: '发一条测试消息到这一档，验通道通不通',
              style: { ...btn, fontSize: 12, padding: '3px 10px' },
            }, busy === 'test:' + c.name ? '发着…' : '测试'),
            h('button', {
              disabled: busy !== '',
              // ⚠️ 2026-11-21 复核修（高危 6）：原来是 `delete n[c.name]`
              //   ⇒ 后端是「只处理 incoming 里有的键」⇒ 删的这档**根本没告诉后端**
              //   ⇒ 磁盘上原样保留（界面看着没了、机器还在用）。
              //   ⇒ 现在改成**置空**（后端按 draft 全量覆盖，空＝删掉这一档）。
              onClick: () => setDraft((d) => ({ ...d, [c.name]: '' })),
              title: '删掉这一档（清空地址）',
              style: { ...btn, fontSize: 12, padding: '3px 10px',
                borderColor: 'var(--dsw-alias-warning-color, #e8862c)', color: 'var(--dsw-alias-warning-color, #e8862c)' },
            }, '删掉'),
          ),
          h('input', {
            value: draft[c.name] || '',
            placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…',
            onChange: (e) => setDraft((d) => ({ ...d, [c.name]: e.target.value })),
            style: { ...SHARED.field, width: '100%', boxSizing: 'border-box', fontSize: 12 },
          }),
          // ⚠️ 2026-11-22 boss：「地址要加密显示」⇒ 平时打码，
          //   但**boss要能核对** ⇒ 点一下才显示完整地址。
          h('div', { style: { display: 'flex', gap: 8, marginTop: 6, alignItems: 'center', flexWrap: 'wrap' } },
            h('button', {
              type: 'button', disabled: busy !== '' || !draft[c.name],
              onClick: () => revealOne(c.name),
              title: '临时显示这一档的完整地址（核对用）',
              style: { ...btn, fontSize: 12, padding: '3px 10px' },
            }, revealed[c.name] ? '隐藏完整地址' : '显示完整地址'),
            h('span', { style: { fontSize: 11, opacity: 0.6 } },
              revealed[c.name] ? '完整地址如下（改完记得保存）' : '平时只显示打码后的地址。'),
          ),
          // ⚠️ 2026-11-22 boss：「针对当前 P1、P2 写明是哪个渠道」（可留空）。
          //   填了 ⇒ 任务列表的「推送通道」列显示这个备注名，方便一眼认出通道。
          h('div', { style: { marginTop: 10 } },
            h('div', { style: { fontSize: 12, opacity: 0.75, marginBottom: 4 } },
              '备注 · 写明这是哪个渠道（可留空）'),
            h('input', {
              value: notes[c.name] || '',
              placeholder: '比如：研究群 / 系统告警群 / 期权值班群',
              onChange: (e) => setNotes((n) => ({ ...n, [c.name]: e.target.value })),
              style: { ...SHARED.field, width: '100%', boxSizing: 'border-box', fontSize: 12 },
            }),
          ),
          // ⚠️ 2026-11-21 复核修（高危 6）：点了「删掉」后要**看得见**这一档被标成待删，
          //   否则地址框里还留着旧文字，boss以为没删掉。
          draft[c.name] === '' && (data && (data.items || []).some((x) => x.name === c.name))
            ? h('div', { style: { fontSize: 12, marginTop: 6, color: UI.color.warn.fg } },
              '这一档已清空 —— 点「保存并生效」后就会从表里去掉。')
            : null,
        )),

        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10,
          marginTop: 6, paddingTop: 14, borderTop: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.18))' } },
          h('span', { style: { fontSize: 12, opacity: 0.62, flex: 1, lineHeight: 1.7 } },
            '地址写在研究那份通道表里，手机远程和推送脚本都从它取 ⇒ 改一处全局生效，不用改配置。'),
          h('button', {
            disabled: busy !== '' || !loaded,
            onClick: save,
            title: !loaded ? '通道清单还没读到（或读失败了），先别保存 —— 防止把表覆盖成空的'
              : '把上面的改动写回通道表真身，机器立刻生效',
            style: { ...btn, ...UI.btnPrimary, whiteSpace: 'nowrap' },
          }, busy === 'save' ? '保存中…' : '保存并生效'),
        ),
      );
    }

    function AutoBackupPanel({ onChanged }) {
      const [st, setSt] = useState(null);
      const [err, setErr] = useState('');
      const [busy, setBusy] = useState(false);
      const [tick, setTick] = useState(0);

      const load = async () => {
        try {
          const res = await fetch(API + '/auto-backup', { cache: 'no-store' });
          const body = await res.json();
          if (body && body.ok) { setSt(body); setErr(''); }
          else setErr(String((body && body.error) || '读状态失败'));
        } catch (e) {
          setErr(String(e && e.message ? e.message : e));
        }
      };

      useEffect(() => {
        load();
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [tick]);

      const act = async (op, extra) => {
        setBusy(true);
        setErr('');
        try {
          const res = await fetch(API + '/auto-backup', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(Object.assign({ op }, extra || {})),
          });
          const body = await res.json();
          if (body && body.ok) {
            if (body.status) setSt(body.status);
            else await load();
            if (onChanged) onChanged();
          } else {
            setErr(String((body && body.error) || '操作失败'));
            await load();
          }
        } catch (e) {
          setErr(String(e && e.message ? e.message : e));
        } finally {
          setBusy(false);
        }
      };

      const on = !!(st && st.enabled);
      const taskOk = !!(st && st.taskExists);
      const problems = (st && st.problems) || [];
      const lastText = (st && st.lastBackup) || '还没有备份过';
      const line = { fontSize: 13, lineHeight: 1.9 };

      return h('div', { style: { marginBottom: 18 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 15, fontWeight: 600 } }, '自动备份'),
          h('span', { style: { fontSize: 13, opacity: 0.65 } },
            '每天 23:00 自动备份一次全部自动化任务。插件崩了、磁盘坏了，任务能照原件找回来。'),
        ),

        // 状态一览：一眼看出防线在不在
        h('div', {
          style: Object.assign({ fontSize: 13, lineHeight: 1.9, padding: '10px 13px', borderRadius: 10, marginBottom: 12 },
            cardStyle({})),
        },
          h('div', { style: line },
            h('span', { style: { opacity: 0.6, display: 'inline-block', width: 110 } }, '备份开关'),
            h('b', null, on ? '已打开' : '已关闭'),
            h('span', { style: { opacity: 0.6, marginLeft: 14 } }, '23:00 定时任务'),
            h('b', {
              style: { color: taskOk
                ? 'var(--dsw-alias-success-color, #0d9458)'
                : 'var(--dsw-alias-state-error-primary, #f43146)' },
            }, taskOk ? '在跑' : '没建'),
          ),
          h('div', { style: line },
            h('span', { style: { opacity: 0.6, display: 'inline-block', width: 110 } }, '最近一份备份'),
            h('b', null, lastText),
            st && st.lastBackupFiles
              ? h('span', { style: { opacity: 0.6, marginLeft: 10 } },
                  '共 ' + st.lastBackupFiles + ' 个文件')
              : null,
          ),
          st && st.lastTaskRun
            ? h('div', { style: line },
                h('span', { style: { opacity: 0.6, display: 'inline-block', width: 110 } }, '定时任务上次跑'),
                h('span', null, st.lastTaskRun),
                h('span', { style: { opacity: 0.6, marginLeft: 10 } },
                  '返回码 ' + String(st.lastTaskResult === undefined ? '—' : st.lastTaskResult)),
              )
            : null,
          h('div', { style: line },
            h('span', { style: { opacity: 0.6, display: 'inline-block', width: 110 } }, '已存备份'),
            h('span', null, (st && st.backupCount ? st.backupCount : 0) + ' 份（保留最近 ' + ((st && st.keep) || 2) + ' 份）'),
          ),
        ),

        // 有问题就直说，不藏着
        problems.length
          ? h('div', {
              style: Object.assign({ fontSize: 13, marginBottom: 12, padding: '8px 12px', borderRadius: 10, lineHeight: 1.7 },
                cardStyle({
                  color: 'var(--dsw-alias-state-error-primary, #f43146)',
                  borderColor: 'var(--dsw-alias-state-error-primary, #f43146)',
                })),
            },
              h('div', { style: { fontWeight: 600, marginBottom: 4 } }, '⚠️ 有 ' + problems.length + ' 处要注意'),
              problems.map((p, i) => h('div', { key: i }, '· ' + p)),
            )
          : null,

        err
          ? h('div', {
              style: Object.assign({ fontSize: 13, marginBottom: 12, padding: '8px 12px', borderRadius: 10 },
                cardStyle({
                  color: 'var(--dsw-alias-error-color, #f43146)',
                  borderColor: 'var(--dsw-alias-error-color, #f43146)',
                })),
            }, err)
          : null,

        // 操作
        h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
          h('button', {
            onClick: () => act('toggle', { enabled: !on }),
            disabled: busy,
            style: {
              fontSize: 13, padding: '6px 13px', borderRadius: 8, cursor: busy ? 'default' : 'pointer',
              border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
              background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
            },
          }, busy ? '处理中…' : (on ? '关闭自动备份' : '打开自动备份')),
          h('button', {
            onClick: () => act('backupNow'),
            disabled: busy,
            style: {
              fontSize: 13, padding: '6px 13px', borderRadius: 8, cursor: busy ? 'default' : 'pointer',
              border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
              background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
            },
          }, '立即备份一次'),
          h('button', {
            onClick: () => setTick(Date.now()),
            disabled: busy,
            style: {
              fontSize: 13, padding: '6px 13px', borderRadius: 8, cursor: busy ? 'default' : 'pointer',
              border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
              background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
            },
          }, '刷新状态'),
        ),
        h('div', { style: { fontSize: 13, opacity: 0.6, marginTop: 10, lineHeight: 1.7 } },
          '备份 4 类内容：哨兵任务清单（29 条会话型任务的全部定义）、全局配置（5 个备用模型）、',
          '每条任务的主模型、Windows 计划任务原件（被删了照原件重建）。',
          '落点：哨兵系统\\备份\\自动备份\\，只留最近 2 份，超出的全部删掉'
          + '（刚生成的那份永远不删——那是刚做的备份，是退路）。'),
      );
    }

    function EditPage() {
      // 页签：哨兵任务（默认第 1 个）/ 现行脚本 / 历史完成 / 任务回收站。
      // 「新建」不是页签，是「哨兵任务」页里的一个按钮，点开才出表单。
      //
      // ⚠️ 2026-10-24：默认页**不再写死**。侧边栏点图标时会先决定落哪一页
      //   （黄灯 → 历史完成；其它 → 哨兵任务），结果放在 pendingTabFromIcon 里。
      const [tab, setTab] = useState(() => {
        const want = pendingTabFromIcon || 'own';
        pendingTabFromIcon = '';   // 用掉就清，下次点再重新决定
        return want;
      });
      const [showFb, setShowFb] = useState(false);   // 备用模型（全局统一）面板
      // ⚠️ 2026-11-24 boss拍板：「AI自动化任务」弹窗（默认关闭，胶囊开启即生效）
      const [showAiAuto, setShowAiAuto] = useState(false);
      const [showBackup, setShowBackup] = useState(false);  // 自动备份面板
      const [showShutdown, setShowShutdown] = useState(false);  // 定时关机面板
      const [showChannels, setShowChannels] = useState(false);  // 推送通道面板（boss 2026-11-21）
      // 自动备份状态：说明已收进「自动备份」按钮的悬浮提示（2026-10-27 boss拍板），
      //   不再「打开界面就铺一条」。
      const [backupSt, setBackupSt] = useState(null);
      // 定时关机状态：按钮上要显示「几点几分 + 频率」
      //   （boss 2026-10-21 22:45 定：「设置成功之后，需要在『定时关机』前面显示
      //     几点几分将会自动关机，后面要写上频率（是一次还是每天等）」）
      const [shutdownSt, setShutdownSt] = useState(null);
      // 弹窗的关闭请求（ESC / 点遮罩 / 点「关闭」都会 +1）
      //   面板内部收到这个变化 → 走 closePanel（顺带取消这次关机）
      const [shutdownCloseReq, setShutdownCloseReq] = useState(0);
      const [openTask, setOpenTask] = useState('');
      // 待办条数（boss 2026-10-24 09:43 拍板：顶部按钮上要带条数，
      //   「不用点开就知道有没有欠账」—— 照「定时关机」前面带状态文字的现成做法）。
      const [todoCount, setTodoCount] = useState(0);
      // 「历史完成」点任务名跳过来时要打开的那条任务（boss 2026-10-21：
      //   「点击之后，它又会回归到正常的任务里面去」）
      const [ownOpenTaskId, setOwnOpenTaskId] = useState('');
      const [tasks, setTasks] = useState(null);     // 任务清单（含详情字段）
      const [tasksErr, setTasksErr] = useState(null);
      const [refreshAt, setRefreshAt] = useState(0);
      // ⚡ A1：改用共享状态灯（三处合一，只跑一路轮询）。bump 触发的当场重取
      //   已收进单例（模块级订阅一次），这里不再自己挂 bump→reload。
      const status = useSentinelStatus();
      // ⚡ A2：删掉这里轮询 /calendar 的 useFetch。交易日历**一年才变一次**却跟着 10 秒轮询，
      //   而且这份 cal 是没人用的死变量（唯一消费者用的是表单自己的按需 cal）⇒ 直接去掉。
      // 首次使用确认（boss 2026-10-20 定）：每个用户第一次打开插件要自己点一下。
      //   ack = null（还在查）/ { acked: false }（没确认，要弹）/ { acked: true }（已确认）
      const [ack, setAck] = useState(null);
      const [ackBusy, setAckBusy] = useState(false);

      useEffect(() => {
        let alive = true;
        (async () => {
          try {
            const res = await fetch(API + '/ack', { cache: 'no-store' });
            const body = await res.json();
            if (alive) setAck(body && body.ok ? body : { ok: true, acked: true });
          } catch {
            // 查不到就当成「已确认」——不能因为查不到就把人锁在外面
            if (alive) setAck({ ok: true, acked: true });
          }
        })();
        return () => { alive = false; };
      }, []);

      // 打开界面就查一次自动备份状态，用来显示那句提醒。
      // 查不到不许挡住界面（提醒读不到就当没提醒，功能本身照常用）。
      useEffect(() => {
        let alive = true;
        (async () => {
          try {
            const res = await fetch(API + '/auto-backup', { cache: 'no-store' });
            const body = await res.json();
            if (alive && body && body.ok) {
              setBackupSt(body);
            }
          } catch { /* 读不到就不提醒，不挡界面 */ }
        })();
        return () => { alive = false; };
      }, []);

      // 定时关机状态（按钮上显示「几点几分 + 频率」用）。
      // 读不到就当没设置，不挡界面。
      useEffect(() => {
        let alive = true;
        (async () => {
          try {
            const res = await fetch(API + '/shutdown', { cache: 'no-store' });
            const body = await res.json();
            if (alive && body && body.ok) setShutdownSt(body);
          } catch { /* 读不到就空着 */ }
        })();
        return () => { alive = false; };
      }, [refreshAt]);

      /**
       * 打开哨兵面板时，顺手把 DSH 的**会话清单**刷一次（2026-10-24 加）。
       *
       * 为什么（boss 10-24 报「点再看看打不开、harness 上看不到新会话」）：
       *   页面里那份会话清单是「打开页面时拉一份 + 之后收增量」——
       *   页面开久了、或中途断过连接，清单就会比主机少几条（尤其是后台定时任务开出来的会话）。
       *   清单里没有 ⇒ 侧边栏看不到它，点「打开」也会被 DSH 判成「unknown session」。
       *   ⇒ 每次打开面板先刷一遍，让新会话先出现在清单里。
       *   ⚠️ 刷失败不报错、不挡界面（大不了还是旧清单）。
       */
      useEffect(() => {
        try {
          const s = ctxRef && (ctxRef.sessions || (typeof ctxRef.get === 'function' ? ctxRef.get('sessions') : null));
          // ⚠️️ 2026-10-26 14:1x 修：原来这里也是 `s.refresh` —— SessionManager 上**没有这个方法**
          //   （refresh() 属于另一个类 SessionEventStream），外面又套了 typeof 守卫
          //   ⇒ **挂载时这次刷清单从 10-24 起一次都没执行过**，跟 openSessionByTarget
          //     那个是同一个错、同一个来源（当时只写了个像的名字，没核方法是否真存在）。
          const pull = typeof s?.refreshList === 'function' ? s.refreshList
            : (typeof s?.refresh === 'function' ? s.refresh : null)
          if (pull) {
            Promise.resolve(pull.call(s)).catch(() => { /* 刷不到就算了 */ });
          }
        } catch { /* 拿不到会话服务就算了 */ }
      }, []);

      /**
       * 面板已经开着时，再点侧边栏图标也要能跳页（boss 2026-10-24）。
       *   · 黄灯 → 跳「历史完成」（跑完的都在那页）
       *   · 其它 → 跳回「哨兵任务」
       * 为什么用事件：面板开着时组件不会重新挂载，光靠初始 state 跳不动。
       */
      useEffect(() => {
        const onOpen = (e) => {
          const want = e && e.detail && e.detail.tab;
          // ⚠️ 2026-10-24 22:5x 加 'todo'：
          //   侧边栏图标**双击/右击**要能跳「待办事项」页 ⇒ 这里必须认它。
          //   （原来只认 history/own ⇒ 跳待办会被静默吃掉 ⇒ 点双击没反应。）
          if (want === 'history' || want === 'own' || want === 'todo') setTab(want);
        };
        try { window.addEventListener(OPEN_TAB_EVENT, onOpen); } catch { /* 没有 window 就算了 */ }
        return () => {
          try { window.removeEventListener(OPEN_TAB_EVENT, onOpen); } catch { /* ignore */ }
        };
      }, []);

      // 一进页面就把任务清单拉回来（含详情字段），点开某条时直接读这份，
      // 不再现查系统——现查一次要 2-3 秒，点一条等一次很难受。
      //
      // 「看过了」的记账在后端做（读到清单 = boss看到了），
      // 所以这里不用再发一次记账请求。
      const loadTasks = async () => {
        if (refreshAt) status.reload();
        try {
          const res = await fetch(API + '/tasks', { cache: 'no-store' });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '读取失败');
          setTasks(body.items || []);
          setTasksErr(null);
        } catch (cause) {
          setTasks([]);
          setTasksErr(String(cause && cause.message ? cause.message : cause));
        }
      };

      useEffect(() => { loadTasks(); }, [refreshAt]);

      /**
       * 待办条数（顶部按钮上显示用）。
       * ⚠️ 单独拉一次 `/todo`，**只为拿个数** —— 列表本体在「待办事项」页签里自己拉。
       *   拉失败**不报错、不打断**（按钮上就显示 0 条），别让这个装饰性数字把界面搞崩。
       */
      useEffect(() => {
        let dead = false;
        fetch(API + '/todo', { cache: 'no-store' })
          .then((r) => r.json())
          .then((b) => { if (!dead && b && b.ok) setTodoCount(Number(b.total) || 0); })
          .catch(() => { /* 拿不到就当 0 条，不打扰boss */ });
        return () => { dead = true; };
      }, [refreshAt]);

      const TABS = [
        // boss 2026-10-20 原话：「默认的 tab 第 1 个应该是哨兵任务，第 2 个才是现行脚本」。
        //   第 1 个：哨兵任务 —— 建任务、跑任务都在这一页（**唯一的建任务入口**）。
        //   第 2 个：现行脚本 —— 监控位，只看当下跑着什么 Windows 脚本。
        //   第 3 个：历史完成 —— 跑完的任务，紧跟在建任务那页后面。
        // ⚠️ 2026-10-24：每个页签带一句 `tip`，**悬浮在按钮上才显示**（boss要求把详细介绍藏起来）。
        { id: 'own', name: '哨兵任务', tip: '建任务、跑任务的地方：到点开一个新会话，把一段固定提示词重跑一遍（唯一的建任务入口）。' },
        // ⚠️ 2026-10-27 boss拍板：删掉「原生任务」页签（不需要）。漏网的原生任务仍由
        //   哨兵巡检在报告里报出来（active 的报故障、失效残留只提醒），只是界面上不再单列一页。
        { id: 'current', name: '现行脚本', tip: '监控位：只看当下跑着什么 Windows 脚本、状态对不对、下次几点跑（不能在这一页新建任务）。' },
        { id: 'history', name: '历史完成', tip: '每次跑完记一条：跑通/失败、完成时间、开了哪个会话，点任务名能直接打开那次的对话。' },
        // ⚠️ 2026-10-24 boss：「将『回收站』名字改成『任务回收站』」
        { id: 'recycle', name: '任务回收站', tip: '删掉的任务先来这里（保留 30 天）：可以一键恢复，也可以永久删除（原件一起删、以后恢复不了）。' },
        // ⚠️ 2026-10-24 09:43 boss拍板：新增「待办事项」页签（**第 5 个**）。
        //   列表只写重点，点某条才弹浮层看详情；**按四象限分组排序**。
        { id: 'todo', name: '待办事项', tip: '要做的事，按四象限排好（紧急且重要排最上）。列表只写重点，点「详情」看全文，在详情里可以改状态；标完成就从待办里消失（台账留档，界面上不再出现）。' },
        // ⚠️ 2026-10-29 boss拍板：「在哨兵系统的 tab 页里面，待办事项后面加一个流程监控」。
        //   boss原话补充：「二级栏目里面可以考虑到后面还会有监控其他流程的项目，
        //   目前因为晨报是我们最重的一个项目。但是后面还会有其他的」
        //   ⇒ 页内按「流程」做二级栏目（一行一个流程），现在只有「晨报系统」一组；
        //     以后加研报/公告等流程，只往后端 PIPELINE_DIRS 登记一行，本页不用改。
        { id: 'pipeline', name: '流程监控', tip: '各条流程今天跑到哪、哪个环节卡住了。现在有晨报链（10 环节），以后还加研报、公告等。数据只读体检产物，判据在巡检脚本里（单一真源，不在这页重算）。' },
        // ⚠️ 2026-11-18 boss拍板：加「执行路由」页（他 08:57 提的那件事）。
        //   ⚠️ 这一版**只读**：看得见「谁在跑、换了几次模型、为什么换」，
        //   但换模型的动作发生在后端（报错当场换），这一页**不能手动操作**。
        { id: 'router', name: '执行路由', tip: '任务跑起来之后的调度台：报错当场换模型（哨兵那 5 个备份轮流上，全失败才叫人接管），以及每次换的来龙去脉。这一页只读，动作都在后端自动做。' },
      ];
      const tabStyle = (on, tone) => ({
        ...UI.tab,
        border: '1px solid ' + (on
          ? (tone ? tone.fg : 'var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.55))')
          : 'transparent'),
        background: on
          ? (tone ? tone.bg : 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.1))')
          : 'transparent',
        // ⚠️ 2026-10-28 22:30：选中时**用本页自己的主色**（boss：在哪个页面一眼看得出来）。
        //   没选中的保持中性，不抢眼。
        color: on ? '#ffffff' : 'var(--dsw-alias-body-text-color, inherit)',
        background: on && tone ? tone.fg : (on ? UI.selection.bg : 'transparent'),
        boxShadow: on ? '0 2px 7px rgba(0,0,0,.14)' : 'none',
        fontWeight: on ? 700 : 400,
      });
      const topBtn = {
        fontSize: UI.fs.body, padding: '6px 13px', borderRadius: UI.r.md, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
        background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
      };
      const topBtnOn = {
        fontWeight: 700, borderColor: UI.selection.border,
        background: UI.selection.bg, color: UI.selection.fg,
        boxShadow: UI.selection.shadow,
      };

      // ── 首次使用确认（boss 2026-10-20 定）─────────────────────
      // 每个用户第一次打开插件必须自己点一下「我知道了」才放行。
      // boss原话：「第一次使用的时候会有一个确认，需要让他自己点」。
      // ⚠️ 不许自动确认、不许默认通过——没点就一直挡着。
      const ackNeeded = ack && ack.ok && ack.acked === false;
      if (ackNeeded) {
        return h('div', {
          style: {
            width: '100%', display: 'flex', justifyContent: 'center',
            padding: '40px 16px', boxSizing: 'border-box',
          },
        },
          h('div', {
            style: Object.assign({
              maxWidth: 620, width: '100%', padding: '26px 28px', borderRadius: 10,
              fontSize: 13, lineHeight: 1.7,
            }, cardStyle({})),
          },
            h('div', { style: { fontSize: 17, fontWeight: 700, marginBottom: 14 } },
              '先看一句话，再开始用'),

            h('div', { style: { fontSize: 14, marginBottom: 14 } },
              '以后的',
              h('b', { style: { fontWeight: 700 } }, '自动化任务，默认都在哨兵系统里建和管理'),
              '。'),

            h('div', {
              style: {
                padding: '12px 14px', borderRadius: 10, marginBottom: 16,
                background: 'rgba(127,127,127,.08)',
                border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.28))',
              },
            },
              h('div', { style: { fontWeight: 600, marginBottom: 8 } },
                '意思很直接：'),
              h('div', null, '· 要建定时任务 → 在',
                h('b', { style: { fontWeight: 600 } }, '「哨兵任务」'),
                '里建，不要再去 Harness 自带的「自动化」页建了'),
              h('div', null, '· 要看脚本活没活 → 看',
                h('b', { style: { fontWeight: 600 } }, '「现行脚本」'),
                '这一页'),
              h('div', null, '· Harness 自带那套自动化，' ,
                h('b', { style: { fontWeight: 600 } }, '这边不再用'),
                '（建在那儿的不归哨兵管，也没人盯着跑没跑）'),
            ),

            h('div', { style: { fontSize: 13, opacity: 0.7, marginBottom: 20 } },
              '为什么提醒这一句：以前的任务建在 Harness 自带那套里，',
              '现在改由哨兵系统管。不先说清楚，容易两边都建一份，',
              '结果谁也没盯着——这种事已经出过一次了。'),

            h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' } },
              h('button', {
                disabled: ackBusy,
                onClick: async () => {
                  setAckBusy(true);
                  try {
                    const res = await fetch(API + '/ack', {
                      method: 'POST',
                      headers: { 'content-type': 'application/json' },
                      body: '{}',
                    });
                    const body = await res.json();
                    if (body && body.ok) setAck(body);
                    else setAck({ ok: true, acked: true });
                  } catch {
                    // 写不进去也别把人锁死——先放行，下次打开再问一次
                    setAck({ ok: true, acked: true });
                  } finally {
                    setAckBusy(false);
                  }
                },
                style: {
                  fontSize: 13, fontWeight: 600, padding: '9px 26px', borderRadius: 10,
                  cursor: ackBusy ? 'wait' : 'pointer',
                  border: '1px solid var(--dsw-alias-success-color, #0d9458)',
                  background: 'transparent',
                  color: 'var(--dsw-alias-success-color, #0d9458)',
                },
              }, ackBusy ? '记下中…' : '我知道了，开始用'),
              h('span', { style: { fontSize: 12, opacity: 0.55 } },
                ack && ack.user ? ('当前用户：' + ack.user + '（只问你这一次）') : '只问你这一次'),
            ),
          ),
        );
      }

      /**
       * 「自动备份」按钮的悬浮说明（2026-10-27 起收进按钮 title，不再单独铺一条）。
       *   内容（boss 2026-10-21 21:31 定的口径）：
       *   最近一份备份的时间 + 备份了多少条 + 防线在不在。
       * 为什么要这样写：
       *   提醒的价值 = **一眼看出备份到底在不在、是不是新的**。
       *   只写「已开启自动备份」这种等于没提醒——开着不等于真的跑过。
       */
      const backupTipText = (() => {
        const s = backupSt;
        if (!s) return '每天 23:00 自动备份一次全部自动化任务。';
        if (!s.enabled) {
          return '自动备份当前是「关闭」状态——每天 23:00 不会备份。'
            + '打开它，插件崩溃或磁盘出问题时任务能照原件找回来。';
        }
        if (!s.taskExists) {
          return '自动备份开关是开的，但「23:00 的定时任务还没建」，等于一次都没跑过。点「自动备份」按钮处理。';
        }
        const problems = s.problems || [];
        if (problems.length) {
          return '自动备份已打开，但有 ' + problems.length + ' 处要注意：'
            + problems[0] + '（点「自动备份」按钮看全部）';
        }
        const last = s.lastBackup || '还没有备份过';
        const n = s.lastBackupFiles ? '，共 ' + s.lastBackupFiles + ' 个文件' : '';
        return '每天 23:00 自动备份一次全部自动化任务。最近一份：'
          + last + n + '。防线在。';
      })();

      /**
       * 按钮前面那行字：「几点几分 + 频率」。
       *
       * boss 2026-10-21 22:45 定的：
       *   「设置成功之后，需要在『定时关机』前面显示几点几分将会自动关机，
       *     后面要写上频率（是一次还是每天等），必须把频率写上去」
       *
       * 例：`23:00 每天自动关机` ／ `22:30 一次自动关机` ／
       *     `23:00 周一、周三、周五自动关机` ／
       *     `「数据库每日备份」跑完后 10 分钟关机（法定工作日）`
       */
      const shutdownNextText = (() => {
        const s = shutdownSt;
        if (!s) return '';
        if (!s.enabled) return '';
        if (s.nextLabel) return s.nextLabel;
        // 后端没给标签时的兜底（不该走到）
        if (s.mode === 'time' && s.at) return s.at + ' 自动关机';
        return '';
      })();

      return h('div',
        { className: 'sentinel-root', 'data-sentinel-version': CLIENT_VERSION,
          style: { width: '100%', boxSizing: 'border-box',
                   padding: '4px 8px 24px',
                   fontFamily: 'var(--dsh-font-family-ui, inherit)' } },

        h('style', null, `
          .sentinel-root button, .sentinel-overlay button {
            min-height: 30px; font-family: inherit; line-height: 1.35;
            transition: background-color .15s ease, border-color .15s ease, box-shadow .15s ease, transform .1s ease;
            -webkit-tap-highlight-color: transparent;
          }
          .sentinel-root button:not(:disabled):hover, .sentinel-overlay button:not(:disabled):hover {
            background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.10));
            border-color: var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.60));
          }
          .sentinel-root button:not(:disabled):active, .sentinel-overlay button:not(:disabled):active { transform: translateY(1px); }
          .sentinel-root button[aria-pressed="true"]:not([aria-current="page"]):not(.sentinel-task-switch), .sentinel-overlay button[aria-pressed="true"]:not([aria-current="page"]):not(.sentinel-task-switch),
          .sentinel-root button[aria-current="step"], .sentinel-overlay button[aria-current="step"] {
            background: var(--dsw-alias-brand-primary, #2563eb); color: #ffffff;
            border-color: var(--dsw-alias-brand-primary, #2563eb);
          }
          .sentinel-root button[aria-pressed="true"]:not([aria-current="page"]):not(.sentinel-task-switch):hover, .sentinel-overlay button[aria-pressed="true"]:not([aria-current="page"]):not(.sentinel-task-switch):hover,
          .sentinel-root button[aria-current="step"]:hover, .sentinel-overlay button[aria-current="step"]:hover {
            background: var(--dsw-alias-brand-primary, #2563eb); color: #ffffff;
            box-shadow: 0 0 0 3px rgba(37,99,235,.18);
          }
          .sentinel-root button:focus-visible, .sentinel-overlay button:focus-visible,
          .sentinel-root input:focus-visible, .sentinel-root select:focus-visible, .sentinel-root textarea:focus-visible,
          .sentinel-overlay input:focus-visible, .sentinel-overlay select:focus-visible, .sentinel-overlay textarea:focus-visible {
            outline: 2px solid var(--dsw-alias-brand-primary, #2563eb); outline-offset: 2px;
          }
          .sentinel-root button:disabled, .sentinel-overlay button:disabled { cursor: not-allowed; opacity: .46; }
          .sentinel-root input::placeholder, .sentinel-root textarea::placeholder { opacity: .55; }
          .sentinel-tabs > button { flex: 0 0 auto; }
          .sentinel-dialog { overscroll-behavior: contain; }
          @media (max-width: 760px) {
            .sentinel-root { padding-left: 2px !important; padding-right: 2px !important; }
            .sentinel-overlay { padding: 10px !important; }
            .sentinel-dialog { max-height: calc(100vh - 20px) !important; padding: 16px !important; }
            .sentinel-months { grid-template-columns: repeat(4, minmax(0, 1fr)) !important; }
            .sentinel-task-steps { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
            .sentinel-task-form-body { min-height: 200px !important; max-height: calc(100vh - 265px) !important; }
            .sentinel-task-form-body [style*="grid-template-columns"] { grid-template-columns: minmax(0, 1fr) !important; }
            .sentinel-root button, .sentinel-overlay button { min-height: 38px; }
            .sentinel-root button[aria-label*="点一下"], .sentinel-overlay button[aria-label*="点一下"] { min-height: 18px; }
            .sentinel-root .sentinel-info-tip, .sentinel-overlay .sentinel-info-tip { min-height: 17px; max-height: 17px; }
            .sentinel-root .sentinel-day-calendar button, .sentinel-overlay .sentinel-day-calendar button { min-height: 30px; max-height: 30px; }
          }
          @media (prefers-reduced-motion: reduce) {
            .sentinel-root *, .sentinel-overlay * { transition: none !important; }
          }
        `),

        h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, margin: '4px 0 16px',
                            flexWrap: 'wrap' } },
          // 警报灯 + 状态一句话，就够了；不单独做「状态」页
          // 灯=任务系统状态；scriptBad=脚本监控层（红点）；modelBad=模型层（紫点）
          // ⚠️ 2026-10-23 20:25：模型层用**紫色**（boss 20:2x 拍板），不跟脚本红点混。
          h(Beacon, {
            state: lampState(status.data, status.error),
            scriptBad: status.data ? status.data.scriptBad : 0,
            // ⚠️ 2026-10-24：传**紫点决策**（modelDot），不是「坏模型条数」。
            //   boss定：5 个备用全坏才闪；坏一两个不算事（主模型还顶着、还有别的备用）。
            modelBad: status.data ? (status.data.modelDot || 0) : 0,
            size: 30,
            // ⚠️ 2026-10-29 boss定的「红灯悬浮显示具体情况」：
            //   这盏灯以前悬浮什么都没有，现在跟侧边栏那盏同款明细。
            title: sentinelHoverTitle(status.data, status.error),
          }),
          h('h2', { style: { fontSize: 19, fontWeight: 600, margin: 0 } }, '哨兵系统'),
          h('span', { style: { fontSize: 13, opacity: 0.6, flex: 1 } },
            status.data && status.data.reason ? status.data.reason : ''),
          // 界面版本号（2026-10-24 加）：看不到这行、或号不对 ⇒ 页面是旧的，刷新即可
          h('span', {
            title: '界面版本：看不到这个号、或号不是这个，说明跑的还是旧脚本 —— 把「哨兵」插件停用再启用一次（桌面客户端没有刷新页面这一说）',
            style: { fontSize: 11, opacity: 0.4, whiteSpace: 'nowrap' },
          }, '界面 ' + CLIENT_VERSION),
          // ⚠️ 这里原来有个「＋ 新建」按钮，**2026-10-20 拆掉了**（boss定）。
          //    它建的是 Windows 计划任务，而boss定了：
          //    「所有的自动化任务，走哨兵的自动化任务创建」。
          //    两个入口并存会让人建错地方——建在 Windows 里的不归哨兵管、
          //    也没人盯着跑没跑。所以现在建任务**只有一个入口**：
          //    「哨兵任务」页签里的「＋ 新建哨兵任务」。
          //
          // 定时关机按钮（boss 2026-10-21 22:03 定）：
          //   位置——**在「自动备份」前面**（boss原话：「在『自动备份』前面再加一个『定时关机』的按钮」）。
          //   开关——**默认关闭**，且默认是演练模式（只发通知不真关机）。
          //          boss 22:10 定：「该功能默认关闭，等你把功能造全之后，我们会先演练一次。」
          //
          // ⚠️ 待办事项按钮（boss 2026-10-24 09:43 拍板）：
          //   位置——**在「定时关机」前面那个位置**（boss 09:15 原话：
          //     「待办事项按钮应该是在定时关机前面那个位置」）。
          //   行为——**进入/切换到那一页**（boss 09:43 原话：
          //     「顶部按钮是进入切换页，点详情的时候才进弹窗」）。
          //     ⇒ 按钮**不弹窗**，只是切页签 ⇒ 全页只有详情那一层浮层，
          //       没有「浮层套浮层」的问题。
          //   按钮上**带条数** —— boss不用点开就知道有没有欠账。
          h('button', {
            onClick: () => { setTab('todo'); },
            title: '待办事项：要做的事，按四象限排好（紧急且重要排最上）。点开是「待办事项」那一页，'
              + '点某一条的「详情」才弹浮窗看全文。',
            style: { ...topBtn, ...(tab === 'todo' ? topBtnOn : {}) },
            'aria-pressed': tab === 'todo',
          },
            '待办事项',
            todoCount > 0 && h('span', {
              style: { fontSize: 11, opacity: 0.75, marginLeft: 6,
                       color: 'var(--dsw-alias-error-color, #f43146)', fontWeight: 600 },
            }, String(todoCount)),
          ),
          // ⚠️ 按钮**前面**要显示「几点几分 + 频率」（boss 2026-10-21 22:45 定）：
          //   「设置成功之后，需要在『定时关机』前面显示几点分将会自动关机，
          //     后面要写上频率（是一次还是每天等），必须把频率写上去」
          //   ⇒ 只写「23:00」不够 —— boss看不出是每天关还是只关一次。
          h('span', {
            style: {
              fontSize: 13, opacity: 0.72, whiteSpace: 'nowrap',
              display: 'inline-flex', alignItems: 'center', gap: 6,
            },
          },
            shutdownNextText
              ? h('span', { style: { fontWeight: 600, opacity: 0.95 } }, shutdownNextText)
              : h('span', null, '定时关机未设置'),
          ),
          h('button', {
            onClick: () => { setShowChannels((v) => !v); },
            title: '推送通道：P0、P1…PN 各自的群机器人地址。给任务选一档，它跑完的结果就推到那个群。',
            style: { ...topBtn, ...(showChannels ? topBtnOn : {}) },
            'aria-pressed': showChannels,
          }, '推送通道'),
          h('button', {
            onClick: () => { setShowShutdown((v) => !v); },
            title: '定时关机：到点自动关机（默认关闭、默认演练模式——只发通知不真关）',
            style: { ...topBtn, ...(showShutdown ? topBtnOn : {}) },
            'aria-pressed': showShutdown,
          }, '定时关机'),
          // 自动备份按钮（boss 2026-10-21 21:31 定）：
          //   位置——**在「备用模型（全局）」前面**（boss原话：「在备用模型前面加一个」）。
          //   开关——默认开。
          // ⚠️ 2026-10-27 boss拍板：说明不再单独铺一条在页面上，收进按钮的悬浮提示（title）里。
          h('button', {
            onClick: () => { setShowBackup((v) => !v); },
            title: '自动备份：每天自动把任务清单、模型链、Windows 任务原件备份一份（只留最近 2 份）。\n'
              + backupTipText,
            style: { ...topBtn, ...(showBackup ? topBtnOn : {}) },
            'aria-pressed': showBackup,
          }, '自动备份'),
          // ⚠️ 2026-11-22 20:5x boss拍板：点「模型链（全局）」**直接弹出编辑窗**，不展开内嵌面板
          h('button', {
            onClick: () => { setShowFb(true); },
            title: '模型链（全局）：一个主模型 + 5 个备用模型，所有任务共用；主模型限流时按链自动换下一个',
            style: { ...topBtn, ...(showFb ? topBtnOn : {}) },
            'aria-pressed': showFb,
          }, '模型链（全局）'),
          h('button', {
            onClick: () => { setShowAiAuto((v) => !v); },
            title: 'AI自动化任务：默认关闭。第0阶段只观察（模型链 + 待办对账 + 白名单）；第1阶段可按工作区开只读规划会话。\n'
              + '不自动销账、不自动续跑、不自动写入；删除/数据库/生产配置/模型链/技能流程/上传推送/重启等重要事项永不自动执行。',
            style: { ...topBtn, ...(showAiAuto ? topBtnOn : {}) },
            'aria-pressed': showAiAuto,
          }, 'AI自动化任务'),
          h('button', {
            onClick: () => { setRefreshAt(Date.now()); },
            title: '刷新：重新读一遍任务清单、状态和运行记录',
            style: topBtn,
          }, '刷新'),
        ),

        // ⚠️ 2026-10-27 boss拍板：「所有的说明都收起来，鼠标放在相关按键上的时候，自动显示相关的按键功能」。
        //   原来「每次打开会提醒」的备份说明条已**收进「自动备份」按钮的悬浮提示里**，不再单独铺在页面上。

        // 自动备份面板
        showBackup && h('div', { style: { marginBottom: 18 } },
          h(AutoBackupPanel, { onChanged: () => { setRefreshAt(Date.now()); } }),
        ),

        // 推送通道：**弹窗**（boss 2026-11-21 21:5x 提的）
        //   维护 P0/P1…PN 各自的 webhook 地址；改完写回真源表，**机器立刻生效**。
        showChannels && h(Overlay, {
          title: '推送通道',
          maxWidth: '760px',
          onClose: () => setShowChannels(false),
        },
          h(PushChannelsPanel, {
            onChanged: () => { setRefreshAt(Date.now()); },
            onClose: () => setShowChannels(false),
          }),        ),

        // 定时关机：**弹窗**（boss 2026-10-21 22:45 定的：
        // 「点击后必须以弹窗的形式展示操作界面，不要在当前界面下拉，那样不好看」）
        // ⚠️ 关闭**统一**走面板内部的 closePanel（它会顺带取消这次关机）。
        //    Overlay 的 ESC / 点遮罩也要走同一条路 ⇒ 用 closeReq 状态把请求递进去。
        showShutdown && h(Overlay, {
          title: '定时关机',
          onClose: () => { setShutdownCloseReq((n) => n + 1); },
        },
          h(ShutdownPanel, {
            onChanged: () => { setRefreshAt(Date.now()); },
            onClose: () => setShowShutdown(false),
            closeReq: shutdownCloseReq,
          }),
        ),

        // 模型链（全局统一）：**弹窗**（boss 2026-11-22 20:5x 定：点按钮直接弹编辑窗）
        showFb && h(Overlay, {
          title: '模型链（主模型 + 5 个备用，位置固定）',
          maxWidth: '600px',
          onClose: () => setShowFb(false),
        },
          h(GlobalFallbacks, {
            onSaved: () => { setRefreshAt(Date.now()); },
            onClose: () => setShowFb(false),
          }),
        ),

        // AI自动化任务：**弹窗**（boss 2026-11-24 拍板：默认关闭，设置全收在弹窗里）
        showAiAuto && h(Overlay, {
          title: 'AI自动化任务（默认关闭）',
          maxWidth: '860px',
          onClose: () => setShowAiAuto(false),
        },
          h(AiAutoPanel, {
            onChanged: () => { setRefreshAt(Date.now()); },
            onClose: () => setShowAiAuto(false),
          }),
        ),

        h('div', { className: 'sentinel-tabs', style: { display: 'flex', gap: 6, marginBottom: 14,
                            borderBottom: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.16))',
                            paddingBottom: 8, overflowX: 'auto', scrollbarWidth: 'thin' } },
          TABS.map((t) => h('button', {
            // ⚠️ 2026-10-28 22:30：每页一个主色，选中时用它（boss：在哪个页面一眼看得出来）。
            key: t.id, style: tabStyle(tab === t.id, UI.pageTone[t.id]), onClick: () => setTab(t.id),
            'aria-current': tab === t.id ? 'page' : undefined,
            'aria-pressed': tab === t.id,
            // 悬浮才说明这一页是干嘛的（boss 2026-10-24：详细介绍藏起来、悬浮才出）
            title: t.tip || t.name,
          }, t.name)),
        ),

        tab === 'current' && h(CurrentTab, {
          tasks, tasksErr, openTask, setOpenTask,
          onChanged: () => setRefreshAt(Date.now()),
        }),
        tab === 'own' && h(OwnTasksTab, {
          onChanged: () => setRefreshAt(Date.now()),
          // 「历史完成」那边点任务名跳过来时，直接把那条任务打开（boss 2026-10-21：
          // 「点击之后，它又会回归到正常的任务里面去」）
          openTaskId: ownOpenTaskId,
        }),
        tab === 'history' && h(HistoryTab, {
          refreshAt,
          // 点任务名 → 跳到「哨兵任务」那一页（哨兵任务现在是第 1 个页签）
          //   并把那条任务打开 —— boss 2026-10-21：「回归到正常的任务里面去」
          onOpenTask: (id) => { setOwnOpenTaskId(String(id || '')); setTab('own'); },
        }),
        tab === 'recycle' && h(RecycleTab, {
          onRestored: () => setRefreshAt(Date.now()),
        }),
        // ⚠️ 2026-10-24 09:43 boss拍板：「待办事项」页签。
        tab === 'todo' && h(TodoTab, {
          onChanged: () => setRefreshAt(Date.now()),
        }),
        // ⚠️ 2026-10-29 boss拍板：「待办事项」后面加「流程监控」。
        tab === 'pipeline' && h(PipelineTab, {
          onChanged: () => setRefreshAt(Date.now()),
        }),
        // ⚠️ 2026-11-18：执行路由（只读观测：谁在跑、换了几次、为什么换）
        tab === 'router' && h(RouterTab, {
          onChanged: () => setRefreshAt(Date.now()),
        }),
      );
    }

    /**
     * 哨兵任务（boss 2026-10-20 定）：
     *   **任务 = 一段固定提示词，到点开一个新会话重跑一遍。**
     *
     * 为什么单独立一个页签（跟「现行脚本」分开）：
     *   「现行脚本」管的是 Windows 计划任务（跑脚本、跑命令，不开会话）；
     *   「哨兵任务」管的是「到点开新会话跑一段提示词」——机制完全不同，
     *   混在一起会看糊涂。
     *
     * 关键：这页的任务**只存在于哨兵系统里**，不会出现在 DSH 的「自动化任务」页。
     * （DSH 那个定时器必须绑会话、且没有隐藏开关，建了就一定露出来；
     *   所以我们自己存、自己调度，压根不往它的 schedule.json 里写。）
     */
    /**
     * 哨兵任务的表单（**新建和编辑共用一个**，boss 2026-10-20：
     * 「所有的任务，现在都不能打开看到详细内容，也不能够做编辑」）。
     *
     * 为什么共用：
     *   任务的字段就那些（时刻、区间、日型、提示词、目录、模型），
     *   写两遍必然走样——一处加了另一处忘了，就是"能建不能改"。
     *
     * @param mode  'create'（新建）| 'edit'（编辑已有）
     */
    function TaskForm({ mode, initial, scriptList, modelList, modeList, workspaceList, channelOptions, onSubmit, onCancel, busy }) {
      const field = SHARED.field;
      const btn = SHARED.btn;

      // ── 表单外观（boss 2026-10-22 20:26：「对当前『新建哨兵任务』的界面进行美化，
      //    但不要改动里面的功能」）──
      // **只改外观**：字段、选项、行为一个字没动。
      const F = {
        // 每一段（触发方式 / 日期模式 / 提示词 …）的**小标题**
        section: {
          fontSize: 12, fontWeight: 700, letterSpacing: '.5px',
          opacity: 0.62, marginBottom: 8,
          display: 'flex', alignItems: 'center', gap: 8,
        },
        // 每一段的**卡片容器**：淡底 + 淡边 + 圆角，跟表单区分开
        card: {
          padding: '12px 14px', borderRadius: 10, marginBottom: 14,
          border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.14))',
          background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.05))',
        },
        // 单选卡片（每天 / 只做1次 / A股交易日 …）：选中时描边加重、底色加深
        option: {
          display: 'flex', alignItems: 'flex-start', gap: 10,
          padding: '9px 12px', marginBottom: 7, borderRadius: 8,
          cursor: 'pointer', lineHeight: 1.55,
          border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.18))',
          background: 'var(--dsw-alias-interface-primary-background-color, transparent)',
          transition: 'border-color .12s ease, background .12s ease',
        },
        optionOn: {
          border: '1px solid ' + UI.selection.border,
          background: UI.selection.bg,
          color: UI.selection.fg,
          boxShadow: UI.selection.shadow,
        },
        // 触发方式那几个小按钮（每天几点 / 时间段 / 间隔重复）
        chip: {
          fontSize: 13, padding: '6px 15px', borderRadius: 999, cursor: 'pointer',
          border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.22))',
          background: 'transparent',
          color: 'var(--dsw-alias-body-text-color, inherit)',
          transition: 'border-color .12s ease, background .12s ease',
        },
        chipOn: {
          fontWeight: 700,
          border: '1px solid ' + UI.selection.border,
          background: UI.selection.bg,
          color: UI.selection.fg,
          boxShadow: UI.selection.shadow,
        },
        // 输入框：留白多一点、聚焦有边框
        input: {
          ...field,
          padding: '9px 11px', borderRadius: 8, lineHeight: 1.5,
        },
      };

      // 「日型判定」提示框：交易日、法定节假日各一个
      // boss 2026-10-20 定的：都要用方框标出来、**红字**，醒目
      const dayRed = 'var(--dsw-alias-state-error-primary, #f43146)';
      const dayBox = {
        fontSize: 13, marginBottom: 12, lineHeight: 1.7,
        padding: '9px 12px', borderRadius: 8,
        border: '1px solid ' + dayRed,
        color: dayRed,
      };
      const dayBoxSub = { marginTop: 4, fontSize: 13, opacity: 0.85 };

      // ⚠️ 2026-11-04：`Section` 组件已提到模块顶层（改名 FormSection）。
      //   原来定义在这里（函数体内部）→ 每次渲染都是新函数引用 → React 当成新组件类型
      //   → 整个表单卸载重建 → 输入框失焦、光标跳出。详见 FormSection 定义处的注释。

      const [form, setForm] = useState(() => ({
        title: '', prompt: '', at: '09:00', cwd: '', model: '', fromScript: '',
        runKind: 'daily', timeTo: '15:00', intervalMinutes: 60, skipLunch: false, mode: '',
        // 日期模式各自要的字段（2026-10-21 23:10 加）
        weekdays: [], lunarMonth: 1, lunarDay: 1, onceDate: '',
        // 「按月选日」两个维度（2026-10-22 加）：几月 + 几号
        months: [], monthDays: [],
        // ⚠️ 2026-11-06 加：年份（选填）—— 填了 = 只跑那一年（一次性），不填 = 每年都跑
        year: '',
        // ⚠️ 2026-12-02 加：「每隔 N 天」的两个字段
        //   everyDays = N；anchorDate = 算起那天（默认今天，界面上看得见、能改）
        everyDays: 3,
        anchorDate: (() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) })(),
        // ⚠️ 2026-10-24 加：「指定某一天」要填的日子
        onDate: '',
        // ⚠️ 2026-11-20 新增：工作区（初始为空，create 模式下会自动回填当前会话所属工作区）
        workspace: '',
        // ⚠️ 2026-11-21 加：推送通道（p0/p1/p2…，空＝不推）
        // ⚠️ 2026-11-30 改：支持多选（pushChannels 数组），兼容旧的 pushChannel
        pushChannel: '',
        pushChannels: [],
        // ⚠️ 2026-11-30 加：推送内容类型（摘要 / MD 详细文档）
        pushSummary: false,  // 默认 false（不选＝只推「任务名，任务已完成」）
        pushDetail: false,
        // ⚠️ 2026-11-23 加：自定义时点输入框的受控值（之前漏了初始化，
        //   导致 input 非受控、onChange 写进 form 但不回显，boss看着像添加不起作用）
        customTime: '',
        ...(initial || {}),
      }));

      // 2026-11-21：不再猜「第一个有会话的工作区就是当前工作区」。
      // 工作区接口不返回当前会话标记，拿第一条会选错项目；留空由后端按既有默认目录处理。
      const [step, setStep] = useState('content');
      const [cal, setCal] = useState(null);
      const [calMsg, setCalMsg] = useState(null);
      const [calBusy, setCalBusy] = useState(false);
      const [holiday, setHoliday] = useState(null);
      const [holidayBusy, setHolidayBusy] = useState(false);
      // ⚠️ 2026-10-28 14:25 加：「按月选日」的几号改成日历式（boss：别列 31 个按钮，像正常日历一样自己选）
      const [dayPick, setDayPick] = useState(() => { const n = new Date(); return { y: n.getFullYear(), m: n.getMonth() } });

      // ⚠️ 2026-11-04 加：点「选择文件夹」弹 Windows 原生目录选择器（boss要的）。
      //   Harness 是 Electron 桌面端，DSH 已通过 contextBridge 把选目录能力
      //   暴露成 window.__DSH_DIRECTORY_PICKER__.pick()（走 IPC 调主进程
      //   的 dialog.showOpenDialog），选完返回路径字符串，取消返回 null。
      //   拿不到这个全局（非桌面端/老版本）→ 按钮禁用，不报错。
      const pickDirectory = async () => {
        try {
          const picker = (typeof window !== 'undefined') ? window.__DSH_DIRECTORY_PICKER__ : null;
          if (!picker || typeof picker.pick !== 'function') return;
          const p = await picker.pick();
          if (p) setForm((f) => ({ ...f, cwd: String(p) }));
        } catch { /* 取消或失败都不报错 */ }
      };
      const hasDirPicker = (typeof window !== 'undefined') && window.__DSH_DIRECTORY_PICKER__
        && typeof window.__DSH_DIRECTORY_PICKER__.pick === 'function';

      /** 法定节假日清单：读本地那份（一年算一次，不重算）。 */
      const loadHoliday = (refresh) => {
        if (holidayBusy) return;
        setHolidayBusy(true);
        fetch(API + '/holiday?year=' + new Date().getFullYear() + (refresh ? '&refresh=1' : ''),
          { cache: 'no-store' })
          .then((r) => r.json())
          .then((b) => setHoliday(b))
          .catch((e) => setHoliday({ ok: false, reason: String(e && e.message ? e.message : e) }))
          .finally(() => setHolidayBusy(false));
      };
      useEffect(() => {
        if (form.mode !== 'holiday') return;
        if (holiday || holidayBusy) return;
        loadHoliday(false);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [form.mode]);

      /** 交易日历重算：op='due' 逾期才重算；op='now' 直接重算。 */
      const runCalendar = async (op) => {
        if (calBusy) return;
        setCalBusy(true);
        setCalMsg(null);
        try {
          const res = await fetch(API + '/calendar/refresh', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ op }),
          });
          const b = await res.json();
          if (!b.ok) throw new Error(b.error || b.reason || '重算失败');
          if (b.skipped) {
            setCalMsg({ kind: 'ok', text: b.reason });
          } else {
            setCalMsg({
              kind: 'ok',
              text: '重算完成：覆盖 ' + ((b.range || []).join(' ~ ')) + '，共 ' + b.count + ' 个交易日',
            });
          }
          setCal(b);
        } catch (cause) {
          setCalMsg({ kind: 'bad', text: String(cause && cause.message ? cause.message : cause) });
        } finally {
          setCalBusy(false);
        }
      };
      // 打开表单时先读一次交易日历（选「交易日」时要用）
      useEffect(() => {
        fetch(API + '/calendar', { cache: 'no-store' })
          .then((r) => r.json())
          .then(setCal)
          .catch(() => { /* 读不到就不显示那个框，不拦着人 */ });
      }, []);

      const submit = () => {
        onSubmit({
          title: form.title.trim(),
          enabled: form.enabled !== false,
          prompt: form.prompt.trim(),
          at: form.at,
          cwd: form.cwd.trim(),
          model: form.model,
          fromScript: form.fromScript,
          runKind: form.runKind,
          mode: form.mode,
          timeFrom: form.runKind === 'range' ? form.at : '',
          timeTo: form.runKind === 'range' ? form.timeTo : '',
          intervalMinutes: form.runKind === 'daily' ? '' : form.intervalMinutes,
          skipLunch: form.runKind === 'range' ? form.skipLunch : false,
          // 日期模式各自要的字段（2026-10-21 23:10 加）
          weekdays: form.weekdays || [],
          // 「按月选日」两个维度（2026-10-22 加）
          months: form.months || [],
          monthDays: form.monthDays || [],
          // ⚠️ 2026-11-06 加：年份（选填）—— 填了 = 只跑那一年（一次性）
          year: form.year || '',
          // ⚠️ 2026-12-02 加：「每隔 N 天」
          everyDays: form.everyDays,
          anchorDate: form.anchorDate || '',
          lunarMonth: form.lunarMonth || 1,
          lunarDay: form.lunarDay || 1,
          // ⚠️ 2026-10-24 加：「指定某一天」要填的日子
          onDate: form.onDate || '',
          kind: form.kind || '',
          // ⚠️ 2026-11-21 加：这条任务的结果推到哪一档通道（空＝不推）
          // ⚠️ 2026-11-30 改：发送多选通道数组
          pushChannels: form.pushChannels || [],
          // ⚠️ 2026-11-30 加：推送内容类型
          pushSummary: !!form.pushSummary,
          pushDetail: !!form.pushDetail,
          // ⚠️ 2026-11-19 新增：times 自定义多时点（数组）
          times: form.runKind === 'times'
            ? [...new Set((Array.isArray(form.times) ? form.times : [])
              .map((t) => String(t || '').trim().slice(0, 5))
              .filter((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)))].sort()
            : [],
        });
      };

      const submitReason = !String(form.title || '').trim() ? '请先填写任务名'
        : !String(form.prompt || '').trim() ? '请先填写要执行的提示词'
        : !String(form.mode || '').trim() ? '必须选清楚频次（哪些日子跑），不选不让建'
        : form.mode === 'weekly' && !(form.weekdays || []).length ? '请至少选择一个星期几'
        : form.mode === 'ondate' && !form.onDate ? '请选择指定执行的日期'
        : form.mode === 'everyndays' && !(Number(form.everyDays) >= 1 && Number(form.everyDays) <= 365) ? '请填写「每隔几天」（1-365）'
        : form.mode === 'everyndays' && !form.anchorDate ? '请选「算起那天」（每 N 天从这天开始算）'
        : form.mode === 'once' && !form.kind ? '请选择这次任务的分类'
        : form.runKind === 'times' && !(form.times || []).length ? '请至少选择一个触发时点'
        : form.runKind === 'times' && form.times?.some((t) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(t))) ? '自定义时点里有格式不对的时间'
        : form.runKind !== 'times' && !form.at ? '请选择运行时刻' : '';
      const canSubmit = !submitReason;
      // ⚠️ 2026-11-30 23:4x：通道名 → 显示名（表单高亮条用；channelOptions 是传入的通道清单）
      const channelLabel = (name) => {
        const c = (channelOptions || []).find((x) => String(x.name) === String(name));
        return c ? (c.label || name) : String(name || '');
      };

      // ── 表单的头部（标题 + 右上角的按钮）──
      // ⚠️ boss 2026-10-22 20:26 提的：
      //   「把『保存』、『取消』改任务名，应该是放在右上角的，不是放在左下」
      // → **保存 / 取消 / 改任务名 挪到右上角**，跟标题同一行。
      //   （原来放在表单最下面 → boss得滚到最底才找得到。）
      const header = h('div', {
        style: {
          display: 'flex', alignItems: 'flex-start', gap: 12,
          marginBottom: 16, paddingBottom: 14,
          borderBottom: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.14))',
        },
      },
        // 左边：标题 + 一句说明
        h('div', { style: { minWidth: 0, flex: 1 } },
          h('div', { style: { fontSize: 15, fontWeight: 700, letterSpacing: '.2px' } },
            mode === 'create' ? '新建哨兵任务' : '编辑哨兵任务：' + (initial.title || '')),
          h('div', { style: { fontSize: 12, opacity: 0.65, marginTop: 3, lineHeight: 1.7 } },
            mode === 'create'
              ? '填好下面几项，这条活就会按你定的节奏自动跑。'
              : '改了名字、时刻、提示词、模型、目录都能改。'),
        ),
        // 右边：**按钮组**（保存 / 取消）
        h('div', { style: { display: 'flex', gap: 8, flexShrink: 0, alignItems: 'center' } },
          h('button', {
            onClick: onCancel, style: { ...btn, whiteSpace: 'nowrap' },
          }, '取消'),
          h('button', {
            disabled: !!busy || !canSubmit,
            onClick: () => setStep('confirm'),
            style: { ...btn, ...UI.btnPrimary, whiteSpace: 'nowrap' },
            title: submitReason || '保存这条任务',
          }, '去核对'),
        ),
      );

      return h('div',
        { style: { width: '100%' } },

        header,
        h('nav', { className: 'sentinel-task-steps', 'aria-label': '任务设置步骤', style: { display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8, marginBottom: 16 } },
          TASK_FORM_STEPS.map((s, i) => h('button', {
            key: s.id, type: 'button', onClick: () => setStep(s.id),
            'aria-current': step === s.id ? 'step' : undefined,
            style: {
              textAlign: 'left', padding: '10px 12px', borderRadius: 10, cursor: 'pointer',
              border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.22))',
              borderBottom: '3px solid ' + (step === s.id ? UI.pageTone.own : 'transparent'),
              background: step === s.id ? UI.selection.bg : 'transparent',
              color: step === s.id ? UI.selection.fg : 'var(--dsw-alias-body-text-color, inherit)',
              boxShadow: step === s.id ? UI.selection.shadow : 'none',
            },
          },
            h('div', { style: { fontSize: 12, fontWeight: 700, opacity: step === s.id ? 1 : 0.72 } }, (i + 1) + ' · ' + s.name),
            h('div', { style: { fontSize: 11, opacity: step === s.id ? 0.9 : 0.6, marginTop: 3, lineHeight: 1.5 } }, (step === s.id ? '✓ 当前 · ' : '') + s.hint),
          ))),
        h('div', { className: 'sentinel-task-form-body', style: { maxHeight: 'calc(90vh - 235px)', minHeight: 0, overflowY: 'auto', paddingRight: 5, display: 'flex', flexDirection: 'column', justifyContent: 'flex-start' } },
        submitReason && step === 'confirm' && h('div', { role: 'note', style: { marginBottom: 12, fontSize: 13,
          color: UI.color.warn.fg, lineHeight: 1.7 } }, submitReason + '，填写完整后才能保存。'),

        // 来源脚本（boss 2026-10-20 定的映射关系）：
        //   哨兵任务跟脚本是「这个任务是哪个脚本的活」的关系。
        //   选了自动带出**时刻**和**职责**，不用手填两遍。
        step === 'content' && mode === 'create' && h('label', { style: { display: 'block', fontSize: 13, opacity: 0.75, marginBottom: 10 } },
          h('div', { style: { marginBottom: 4 } }, '这是哪个脚本的活 · 留空 = 全新任务'),
          h('select', {
            value: form.fromScript,
            onChange: (e) => {
              const v = e.target.value;
              const hit = scriptList.find((s) => s.name === v);
              setForm((f) => ({
                ...f,
                fromScript: v,
                ...(hit && hit.refAt ? { at: hit.refAt.slice(11, 16) } : {}),
                ...(hit && !f.title.trim() ? { title: hit.name } : {}),
              }));
            },
            style: { ...field, cursor: 'pointer' },
          },
            h('option', { value: '' }, '— 全新任务（不挂脚本）—'),
            scriptList.map((s) => h('option', { key: s.name, value: s.name },
              s.name + (s.refAt ? '（原 ' + s.refAt.slice(11, 16) + '）' : ''))),
          ),
          form.fromScript && (() => {
            const hit = scriptList.find((s) => s.name === form.fromScript);
            return hit && hit.role
              ? h('div', { style: { fontSize: 13, opacity: 0.65, marginTop: 4, lineHeight: 1.7 } },
                  '这个脚本原来干什么：' + hit.role)
              : null;
          })(),
        ),

        // ── 这条活叫什么 ────────────────────────────────────────
        // ⚠️ 2026-10-22 20:45 boss：「一些重点没有体现出来…要一目了然」
        //   → 「任务名」**单独一段**（原来跟「几点跑」挤在一行，
        //     名字是这条活最重要的信息，得自己占一块）。
        step === 'content' && h(FormSection,{ title: '这条活叫什么', hint: '必填。列表和每次自动开的会话都用这个名字。' },
          h('input', {
            value: form.title, placeholder: '比如：晨报判读',
            onChange: (e) => setForm((f) => ({ ...f, title: e.target.value })),
            style: { ...F.input, width: '100%', boxSizing: 'border-box' },
          }),
        ),

        // ── 什么时候跑：触发方式 ───────────────────────────────
        // ⚠️ 2026-10-21 23:10 boss指出：「只做 1 次」放在这里是**维度错位**——
        //   「每天几点」（触发方式）跟「每天」（日期模式）本来就是同一件事说了两遍。
        //   「只做 1 次」是**哪天跑**的事，属于下面的「哪些日子跑」。
        //   所以上半只留三档：每天几点 / 时间段（区间）/ 间隔重复。
        step === 'schedule' && h(FormSection,{ title: '什么时候跑（触发方式）', hint: '这条活一天里什么时候被叫醒。' },
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 } },
            [
              { id: 'daily', name: '每天几点' },
              { id: 'range', name: 'A股交易时间' },
              { id: 'interval', name: '间隔重复' },
              { id: 'times', name: '自定义多时点' },
            ].map((k) => h('button', {
              key: k.id,
              onClick: () => setForm((f) => ({ ...f, runKind: k.id,
                ...(k.id === 'range' ? { at: '09:30', timeTo: '15:00', skipLunch: true } : {}) })),
              // 外观美化：选中态描边加重、底色加深（**行为一个字没动**）
              style: {
                ...F.chip,
                ...(form.runKind === k.id ? F.chipOn : {}),
              },
              'aria-pressed': form.runKind === k.id,
            }, (form.runKind === k.id ? '✓ ' : '') + k.name)),
          ),
          h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 140px' + (form.runKind === 'range' ? ' 140px' : ''), gap: '10px 14px', marginBottom: 8 } },
            // ⚠️ 2026-11-24：自定义多时点只保留下方一个时间输入框。
            //   原来这里还显示一个「默认时点」，上方输入 + 下方自定义输入 ⇒ 两个窗口。
            form.runKind !== 'times' && h('label', { style: { fontSize: 13, opacity: 0.75 } },
              h('div', { style: { marginBottom: 4 } },
                form.runKind === 'interval' ? '从几点开始'
                  : form.runKind === 'range' ? '交易时间从几点开始'
                  : '每天几点跑'),
              h('input', {
                type: 'time', value: form.at,
                onChange: (e) => setForm((f) => ({ ...f, at: e.target.value })),
                style: F.input,
              })),
            form.runKind === 'range' && h('label', { style: { fontSize: 13, opacity: 0.75 } },
              h('div', { style: { marginBottom: 4 } }, '到几点收盘'),
              h('input', {
                type: 'time', value: form.timeTo,
                onChange: (e) => setForm((f) => ({ ...f, timeTo: e.target.value })),
                style: F.input,
              })),
          ),
          (form.runKind === 'range' || form.runKind === 'interval') && h('div', {
            style: { fontSize: 12, opacity: 0.75, marginBottom: 8, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
          },
            h('span', {}, form.runKind === 'range' ? '交易时间里每隔' : '每隔'),
            h('input', {
              type: 'number', min: 5, max: 1440, value: form.intervalMinutes,
              onChange: (e) => setForm((f) => ({ ...f, intervalMinutes: e.target.value })),
              style: { ...field, width: 90 },
            }),
            h('span', {}, '分钟跑一次（最少 5 分钟：每跑一次就是开一个新会话，太密会自己踩自己）'),
          ),
          // 交易时段快捷：A股一天两段，中间是午休（交易时间里的那段间隔）
          form.runKind === 'range' && h('div', { style: { fontSize: 12, opacity: 0.75, marginBottom: 6, lineHeight: 1.9 } },
            '交易时段快捷：',
            [
              { name: '上午 09:30-11:30', from: '09:30', to: '11:30', skip: false },
              { name: '下午 13:00-15:00', from: '13:00', to: '15:00', skip: false },
              { name: '全天 09:30-15:00（避开午休）', from: '09:30', to: '15:00', skip: true },
            ].map((p) => h('button', {
              key: p.name,
              onClick: () => setForm((f) => ({ ...f, at: p.from, timeTo: p.to, skipLunch: p.skip })),
              style: {
                fontSize: UI.fs.small, padding: '3px 9px', borderRadius: UI.r.sm, cursor: 'pointer', marginRight: 6,
                border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
              },
            }, p.name)),
          ),
          form.runKind === 'range' && h('div', { style: { fontSize: 13, opacity: 0.72, marginBottom: 4, lineHeight: 1.7 } },
            form.skipLunch
              ? '已选「避开午休」：11:30-13:00 这段（交易时间里的间隔）不跑'
              : '午休 11:30-13:00 照跑；要避开就用上面的「全天 09:30-15:00」快捷键'),
        ),

        // ── 自定义多时点（times 触发方式）────────────────────────────
        step === 'schedule' && form.runKind === 'times' && h(FormSection,{ title: '自定义触发时点（可填多个）', hint: '自己添加几个时间点，每个到点都会触发一次；没有预设时间，清单里的每一个都能删除。' },
          // ⚠️ 2026-11-24 boss：不要四个预设时点，只保留可自定义调整的清单。
          //   预设的 10:00/11:00/13:30/15:00 整排移除，不自动补回；
          //   任务里已经保存的时点原样保留，仍可在下方逐个删除。
          h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 } },
              h('label', { htmlFor: 'sentinel-custom-time', style: { fontSize: 12, opacity: 0.8 } }, '自定义时间点：'),
              h('input', {
                id: 'sentinel-custom-time',
                type: 'time',
                value: form.customTime || '',
                onChange: (e) => setForm((f) => ({ ...f, customTime: e.target.value })),
                style: { ...F.input, width: '120px' },
              }),
              h('button', {
                type: 'button',
                onClick: (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const t = String(form.customTime || '').trim();
                  // 兼容 HH:mm:ss；保存时统一成 HH:mm。重复添加也不清空已选清单。
                  const hhmm = t.length >= 5 ? t.slice(0, 5) : '';
                  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) return;
                  setForm((f) => ({
                    ...f,
                    times: [...new Set([...(f.times || []), hhmm])].sort(),
                    customTime: '',
                  }));
                },
                style: { ...btn, fontSize: 12, padding: '5px 12px' },
              }, '添加'),
            ),
            // ⚠️ 2026-11-24：新增时点必须当场可见，并能逐个删除。
            //   原来添加后只藏在 form.times 里，界面没有清单，看起来像没加成功。
            h('div', { style: { marginTop: 12 } },
              h('div', { style: { fontSize: 12, opacity: 0.75, marginBottom: 6 } },
                '已添加的触发时点（' + ((form.times || []).length) + ' 个）：'),
              (form.times || []).length
                ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 7 } },
                  (form.times || []).map((t) => h('span', {
                    key: t,
                    style: { display: 'inline-flex', alignItems: 'center', gap: 7, padding: '5px 8px 5px 10px', borderRadius: 7, border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.35))', fontSize: 13, fontWeight: 600 },
                  },
                    h('span', {}, t),
                    h('button', {
                      type: 'button',
                      title: '删除 ' + t,
                      'aria-label': '删除 ' + t,
                      onClick: (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setForm((f) => ({ ...f, times: (f.times || []).filter((x) => x !== t) }));
                      },
                      style: { border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', padding: '0 2px', fontSize: 16, lineHeight: 1 },
                    }, '×'))))
                : h('div', { style: { fontSize: 12, opacity: 0.6 } }, '还没有添加。在上方输入时间后点「添加」，保存前至少要留一个时点。'),
            ),
          ),
        ),

        // ── 哪些日子跑：日期模式 ───────────────────────────────
        // ⚠️ 2026-10-21 23:10 boss 22:45 定的：
        //   这一栏就是「日期模式」，管的是**哪些日子跑**。
        //   「只做 1 次」从上面的「触发方式」下沉到这儿（boss 22:40 提的）——
        //   因为它是「哪天跑」的事，不是「几点跑」的事。
        //   每档下面都要有说明（boss原话：「这些都需要在下方点击时出现说明」）。
        step === 'schedule' && h(FormSection,{ title: '哪些日子跑（日期模式）', hint: '这条活在哪些日子里会被叫醒。' },
          h('div', {
            style: {
              marginBottom: 8, display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6,
            },
          },
            (modeList.length ? modeList : [
              { id: 'daily', name: '每天', hint: '每天都跑', ready: true },
              { id: 'once', name: '只做 1 次', hint: '只跑一次', ready: true },
              { id: 'trade', name: 'A 股交易日', hint: '只在交易日跑', ready: true },
              { id: 'holiday', name: '法定节假日', hint: '只在法定工作日跑', ready: true },
              { id: 'weekly', name: '自定义（星期几）', hint: '按勾选的星期几跑', ready: true },
              { id: 'monthly', name: '按月选日（几月几号）', hint: '每月 1 号 / 每季 1 号 / 每年 1 月 1 日。填年份=只跑那一年', ready: true },
              { id: 'lunar', name: '农历（生日）', hint: '按农历几月几号跑', ready: true },
              // ⚠️ 2026-10-24 新增：指定某一天
              { id: 'ondate', name: '指定某一天', hint: '就那一天跑一次（如「10 月 30 日回看验证」）', ready: true },
              // ⚠️ 2026-12-02 加：「每隔 N 天」
              { id: 'everyndays', name: '每隔 N 天', hint: '从算起那天起每 N 天跑一次（每 3 天 / 每 10 天…）', ready: true },
            ]).map((m) => h('label', {
              key: m.id,
              // 外观美化（2026-10-28 21:45 boss：按钮太长太啰嗦）：
              //   ① 行内那一长串说明**收进鼠标悬停提示**（title）——
              //      完整说明下面那个说明框里一直都在，信息一点没少；
              //   ② 改成两列排布，一屏能看完 8 档；
              //   ③ 选中项左边加一条竖条，一眼看出选了哪档。
              //   （**行为一个字没动**：radio 的 name/value/checked/onChange 原样）
              style: {
                ...F.option,
                ...(form.mode === m.id ? F.optionOn : {}),
                opacity: m.ready ? 1 : 0.45,
                cursor: m.ready ? 'pointer' : 'default',
                marginBottom: 0,
                padding: '7px 10px',
                alignItems: 'center',
                borderLeft: '3px solid ' + (form.mode === m.id ? UI.selection.border : 'transparent'),
              },
            },
              h('input', {
                type: 'radio', name: 'sentinel-mode-' + mode, value: m.id,
                checked: form.mode === m.id, disabled: !m.ready,
                onChange: () => setForm((f) => ({ ...f, mode: m.id })),
                title: m.id === 'holiday' ? '只在法定工作日跑（周末和放假日不跑，补班日照跑）' : m.hint,
                style: { marginTop: 0, flexShrink: 0, width: 16, height: 16, accentColor: UI.selection.bg },
              }),
              h('span', { style: { fontSize: 13, fontWeight: form.mode === m.id ? 700 : 400 } }, m.name),
              form.mode === m.id && h('span', { style: { marginLeft: 'auto', fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap' } }, '✓ 已选'),
            ))),
          // 每一档的说明（boss 22:45：「这些都需要在下方点击时出现说明」）
          h('div', {
            style: {
              fontSize: 12, opacity: 0.78, marginBottom: 10, lineHeight: 1.7,
              padding: '8px 11px', borderRadius: 8,
              border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.18))',
            },
          },
            // ⚠️ 2026-10-28 22:05：原来直接塞字符串 ⇒ 文字里的 `**加粗**` 标记
            //   **原样显示成星号**（boss 22:00 的截图里能看到「这类**数据不会天天变**的活」）。
            //   → 复用文件里已有的 renderInline（待办详情在用的那个），把标记真的渲染成加粗。
            renderInline(DAY_MODE_HINT[form.mode] || ''),
          ),
          // 交易日：方框 + 红字（boss 2026-10-20 定的，要醒目）
          form.mode === 'trade' && cal && cal.ok && h('div', { style: dayBox },
            '交易日判定用：' + cal.source + '　覆盖 ' + ((cal.range || []).join(' ~ '))
            + '　今天' + (cal.isTradingDay ? '是交易日' : '休市'),
            h('div', { style: dayBoxSub },
              '日历覆盖到 ' + ((cal.range || [])[1] || '?')
              + '，还剩 ' + cal.daysLeft + ' 天'
              + '（不足 ' + cal.warnDays + ' 天算逾期）'
              + (cal.overdue ? '　→ 已逾期，建议重算' : '　→ 还没到期')),
            h('div', { style: { marginTop: 6, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
              h('button', {
                onClick: () => runCalendar('due'), disabled: calBusy,
                style: {
                  fontSize: 12, padding: '3px 9px', borderRadius: 6,
                  cursor: calBusy ? 'default' : 'pointer', opacity: calBusy ? 0.6 : 1,
                  border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                  background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
                },
              }, '逾期重算'),
              h('button', {
                onClick: () => runCalendar('now'), disabled: calBusy,
                style: {
                  fontSize: 12, padding: '3px 9px', borderRadius: 6,
                  cursor: calBusy ? 'default' : 'pointer', opacity: calBusy ? 0.6 : 1,
                  border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                  background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
                },
              }, '现在重算'),
              calBusy && h('span', { style: { fontSize: 13, opacity: 0.7 } }, '重算中…'),
              calMsg && h('span', {
                style: {
                  fontSize: 13,
                  color: calMsg.kind === 'bad'
                    ? 'var(--dsw-alias-state-error-primary, #f43146)'
                    : 'var(--dsw-alias-state-success-primary, #0d9458)',
                },
              }, calMsg.text)),
          ),
          // 法定节假日：也是方框 + 红字，跟交易日的框一样，一眼能找到
          form.mode === 'holiday' && h('div', { style: dayBox },
            holiday && holiday.ok
              ? '法定节假日清单：' + holiday.year + ' 年　休息 ' + holiday.count
                + ' 天、补班 ' + ((holiday.workDays || []).length) + ' 天'
                + '（清单一年算一次，平时只读本地不联网）'
              : (holiday && holiday.reason ? holiday.reason : '正在取法定节假日清单…'),
            h('div', { style: dayBoxSub },
              '⚠️ 放假安排要联网拉（官方每年放一次安排，不联网拿不到明年的）。'
              + '过了 12 月 30 号会提示你更新——明年元旦前一定要更新一次。'),
            h('div', { style: { marginTop: 6, display: 'flex', gap: 8, alignItems: 'center' } },
              h('button', {
                onClick: () => loadHoliday(true), disabled: holidayBusy,
                style: {
                  fontSize: 12, padding: '3px 9px', borderRadius: 6,
                  cursor: holidayBusy ? 'default' : 'pointer', opacity: holidayBusy ? 0.6 : 1,
                  border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                  background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
                },
              }, holidayBusy ? '算着…' : '重新算一次（联网）')),
          ),
          // 「只做 1 次」：说明 + 跑没跑过
          form.mode === 'once' && h('div', {
            style: {
              fontSize: 12, opacity: 0.78, marginBottom: 10, lineHeight: 1.85,
              padding: '8px 11px', borderRadius: 8,
              border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.18))',
            },
          },
            renderInline('这条只会在上面的时刻跑**一次**。跑完之后它不会再排下一次，'
              + '但仍留在任务清单里（标成「已跑完」），不会消失。'),
            form.onceDate
              ? h('div', { style: { marginTop: 4, opacity: 0.85 } },
                '已经跑过了：' + form.onceDate + '（改上面的时刻会清掉这个记录，让它能再跑一次）')
              : null,
          ),
          form.mode === 'once' && h('label', { style: { display: 'block', fontSize: 13, marginBottom: 12 } },
            h('div', { style: { marginBottom: 5, fontWeight: 600 } }, '这次任务属于哪一类 · 必选'),
            h('select', {
              value: form.kind || '', onChange: (e) => setForm((f) => ({ ...f, kind: e.target.value })),
              style: { ...F.input, width: '100%', boxSizing: 'border-box', cursor: 'pointer' },
            },
              h('option', { value: '' }, '— 请选择分类 —'),
              [['invest', '研究执行'], ['research', '研究分析'], ['ops', '日常运维'], ['maintenance', '维护整理'], ['other', '其他']].map(([v, label]) => h('option', { key: v, value: v }, label)),
            ),
          ),
          // 「自定义（星期几）」：勾选周一到周日
          form.mode === 'weekly' && h('div', { style: { marginBottom: 10 } },
            h('div', { style: { fontSize: 13, opacity: 0.75, marginBottom: 6 } }, '哪几天跑 · 至少选一天'),
            h('div', {
              style: {
                display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 4, marginBottom: 8,
              },
            },
              [1, 2, 3, 4, 5, 6, 7].map((w) => {
                const on = Array.isArray(form.weekdays) && form.weekdays.indexOf(w) >= 0;
                return h('button', {
                  key: w,
                  title: '周' + ['一', '二', '三', '四', '五', '六', '日'][w - 1],
                  onClick: () => {
                    const cur = Array.isArray(form.weekdays) ? form.weekdays.slice() : [];
                    const i = cur.indexOf(w);
                    if (i >= 0) cur.splice(i, 1); else cur.push(w);
                    setForm((f) => ({ ...f, weekdays: cur.sort() }));
                  },
                  style: {
                    // ⚠️ 2026-10-28 22:05 美化：改成 7 个**等宽铺满一行**，
                    //   跟下面「几月」那 12 个按钮同一套视觉（一页里两种排法看着别扭）。
                    fontSize: 13, padding: '6px 0', borderRadius: 8,
                    cursor: 'pointer', fontWeight: on ? 600 : 400,
                    border: '1px solid ' + (on ? UI.selection.border : 'var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.28))'),
                    background: on ? UI.selection.bg : 'transparent',
                    color: on ? UI.selection.fg : 'var(--dsw-alias-body-text-color, inherit)',
                  },
                'aria-pressed': on,
                  }, (on ? '✓ ' : '') + '周' + ['一', '二', '三', '四', '五', '六', '日'][w - 1]);
              }),
            ),
            !(Array.isArray(form.weekdays) && form.weekdays.length)
              ? h('div', { style: { fontSize: 13, color: 'var(--dsw-alias-state-error-primary, #f43146)', marginTop: 6 } },
                  '⚠️ 一天都没选 = 存的时候会被拦下')
              : null,
          ),
          // 「按月选日」（2026-10-22 加）：几月 + 几号，两个条件同时满足才跑
          form.mode === 'monthly' && h('div', { style: { marginBottom: 10 } },
            h('div', { style: { fontSize: 13, opacity: 0.75, marginBottom: 6 } },
              '几月 · 不选 = 每个月都算'),
            h('div', {
              className: 'sentinel-months',
              style: {
                display: 'grid', gridTemplateColumns: 'repeat(12, minmax(0, 1fr))', gap: 4, marginBottom: 10,
              },
            },
              [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((m) => {
                const on = Array.isArray(form.months) && form.months.indexOf(m) >= 0;
                return h('button', {
                  key: m, type: 'button', 'aria-pressed': on,
                  title: m + ' 月',
                  onClick: () => {
                    const cur = Array.isArray(form.months) ? form.months.slice() : [];
                    const i = cur.indexOf(m);
                    if (i >= 0) cur.splice(i, 1); else cur.push(m);
                    setForm((f) => ({ ...f, months: cur.sort((a, b) => a - b) }));
                  },
                  style: {
                    fontSize: UI.fs.body, padding: '6px 0', borderRadius: UI.r.md, cursor: 'pointer',
                    fontWeight: on ? 600 : 400,
                    border: '1px solid ' + (on ? UI.selection.border : 'var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.28))'),
                    background: on ? UI.selection.bg : 'transparent',
                    color: on ? UI.selection.fg : 'var(--dsw-alias-body-text-color, inherit)',
                  },
                }, m + '月');
              }),
            ),
            h('div', { style: { fontSize: 13, opacity: 0.75, marginBottom: 6 } },
              '几号 · 不选 = 每天算（下面日历点哪天就选那个号）'),
            h('div', {
              className: 'sentinel-day-calendar',
              style: {
                width: 268, padding: '10px 10px 8px', borderRadius: 10,
                border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.22))',
                background: 'transparent',
              },
            },
              // 月份头 + 左右翻月（2026-10-28 14:25 boss：像正常日历一样自己选）
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 } },
                h('button', {
                  type: 'button',
                  onClick: () => setDayPick((p) => { const m = p.m - 1; return { y: m < 0 ? p.y - 1 : p.y, m: (m + 12) % 12 } }),
                  style: { cursor: 'pointer', background: 'transparent', border: 'none', fontSize: 16, color: 'inherit', padding: '0 6px', lineHeight: 1 },
                }, '‹'),
                h('div', { style: { fontSize: 13, fontWeight: 600 } }, dayPick.y + '年' + (dayPick.m + 1) + '月'),
                h('button', {
                  type: 'button',
                  onClick: () => setDayPick((p) => { const m = p.m + 1; return { y: m > 11 ? p.y + 1 : p.y, m: m % 12 } }),
                  style: { cursor: 'pointer', background: 'transparent', border: 'none', fontSize: 16, color: 'inherit', padding: '0 6px', lineHeight: 1 },
                }, '›'),
              ),
              // 星期表头 + 日期格子（1-31 号都在里面，跟真日历一样）
              h('div', {
                style: { display: 'grid', gridTemplateColumns: 'repeat(7, 36px)', gap: 4, justifyItems: 'center', alignItems: 'center' },
              },
                (() => {
                  const startDow = (new Date(dayPick.y, dayPick.m, 1).getDay() + 6) % 7;
                  const dim = new Date(dayPick.y, dayPick.m + 1, 0).getDate();
                  const out = ['一', '二', '三', '四', '五', '六', '日'].map((w, i) =>
                    h('div', { key: 'w' + i, style: { fontSize: 11, opacity: 0.5, textAlign: 'center' } }, w));
                  for (let i = 0; i < startDow; i++) out.push(h('div', { key: 's' + i }, ''));
                  for (let d = 1; d <= dim; d++) {
                    const on = Array.isArray(form.monthDays) && form.monthDays.indexOf(d) >= 0;
                    out.push(h('button', {
                      key: d, type: 'button', 'aria-pressed': on,
                      title: d + ' 号',
                      onClick: () => {
                        const cur = Array.isArray(form.monthDays) ? form.monthDays.slice() : [];
                        const i = cur.indexOf(d);
                        if (i >= 0) cur.splice(i, 1); else cur.push(d);
                        setForm((f) => ({ ...f, monthDays: cur.sort((a, b) => a - b) }));
                      },
                      style: {
                        // ⚠️ 2026-10-28 21:45 美化：格子里原来写「14 号」两个词，
                        //   30px 宽塞不下 → 每个格子折成两行，看着又挤又乱。
                        //   现在只留数字，「X 号」挪到悬停提示里（title），格子单行、方正。
                        width: 32, height: 30, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit', borderRadius: 7,
                        fontWeight: on ? 700 : 400,
                        border: '1px solid ' + (on ? UI.selection.border : 'transparent'),
                        background: on ? UI.selection.bg : 'transparent',
                        color: on ? UI.selection.fg : 'var(--dsw-alias-body-text-color, inherit)',
                      },
                    }, String(d)));
                  }
                  return out;
                })(),
              ),
            ),
            h('div', { style: { fontSize: 13, opacity: 0.65, marginTop: 6, lineHeight: 1.7 } },
              '常用：每月 1 号 → 只点号　·　每季 1 号 → 点 1/4/7/10 月 + 号　·　每年 1 月 1 日 → 点 1 月 + 号。'),
            // ⚠️⚠️ 2026-12-02 加（boss报「只能选一天，不能选多天」）：
            //   ① 日历本来就是**点一下选中、再点一下取消**的多选（可以选好几个号）。
            //      但界面上**从来没把"已选了哪几天"列出来** ⇒ boss点第二个号时看不出
            //      第一个号还在，容易当成"只能选一个"。
            //   ② 顺手补几个**一键多选**的常用组合（每月 1+15、每月 1 号、季初），
            //      比在日历里一个一个点快得多。
            h('div', { style: { marginTop: 10, paddingTop: 8, borderTop: '1px dashed var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.22))' } },
              h('div', { style: { fontSize: 12, opacity: 0.75, marginBottom: 6 } },
                '已选的日子（可多选 · 点日历上的数字切换选中）：'),
              (Array.isArray(form.monthDays) && form.monthDays.length)
                ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 } },
                    form.monthDays.slice().sort((a, b) => a - b).map((d) => h('span', {
                      key: 'd' + d,
                      style: {
                        display: 'inline-flex', alignItems: 'center', gap: 6,
                        padding: '3px 7px 3px 9px', borderRadius: 7, fontSize: 13, fontWeight: 600,
                        border: '1px solid ' + UI.selection.border, background: UI.selection.bg, color: UI.selection.fg,
                      },
                    },
                      h('span', {}, d + ' 号'),
                      h('button', {
                        type: 'button', title: '取消 ' + d + ' 号', 'aria-label': '取消 ' + d + ' 号',
                        onClick: (e) => {
                          e.preventDefault(); e.stopPropagation();
                          setForm((f) => ({ ...f, monthDays: (f.monthDays || []).filter((x) => x !== d) }));
                        },
                        style: { border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', padding: '0 2px', fontSize: 15, lineHeight: 1 },
                      }, '×'))))
                  : h('div', { style: { fontSize: 12, opacity: 0.6, marginBottom: 8 } },
                      '一天都没选 = 每天都算（等于「每天」那档）。要选多天，就在上面日历里**多点几个数字**。'),
              h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' } },
                h('span', { style: { fontSize: 12, opacity: 0.7 } }, '一键选：'),
                [
                  { name: '每月 1 号', months: [], days: [1] },
                  { name: '每月 1、15 号', months: [], days: [1, 15] },
                  { name: '每月 1、11、21 号', months: [], days: [1, 11, 21] },
                  { name: '季初（1/4/7/10 月 1 号）', months: [1, 4, 7, 10], days: [1] },
                  { name: '每月最后一天不算（1-28 全选）', months: [], days: Array.from({ length: 28 }, (_, i) => i + 1) },
                ].map((p) => h('button', {
                  key: p.name, type: 'button',
                  onClick: () => setForm((f) => ({ ...f, months: p.months.slice(), monthDays: p.days.slice() })),
                  style: {
                    fontSize: UI.fs.small, padding: '3px 9px', borderRadius: UI.r.sm, cursor: 'pointer',
                    border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                    background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
                  },
                }, p.name))),
              h('button', {
                type: 'button',
                onClick: () => setForm((f) => ({ ...f, monthDays: [] })),
                style: {
                  marginTop: 8, fontSize: UI.fs.small, padding: '3px 9px', borderRadius: UI.r.sm, cursor: 'pointer',
                  border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                  background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
                },
              }, '清空已选的日子'),
            ),
            // ⚠️ 2026-11-06 加：年份（选填）—— 填了 = 一次性，不填 = 每年
            //   boss原话：「如果填写了年月日，测试一次性的；如果只是填写月日，则是每年的这个时候。」
            h('div', { style: { marginTop: 12, display: 'flex', alignItems: 'flex-end', gap: 10, flexWrap: 'wrap' } },
              h('label', { style: { fontSize: 12, opacity: 0.75 } },
                h('div', { style: { marginBottom: 4 } }, '年份（选填）'),
                h('input', {
                  type: 'text',
                  inputMode: 'numeric',
                  placeholder: '不填 = 每年都跑',
                  value: String(form.year || ''),
                  onChange: (e) => setForm((f) => ({ ...f, year: String(e.target.value || '').replace(/[^\d]/g, '') })),
                  style: { ...field, width: 168 },
                }),
              ),
              h('div', { style: { fontSize: 12, opacity: 0.7, lineHeight: 1.7, flex: '1 1 220px', minWidth: 200 } },
                String(form.year || '').trim()
                  ? '填了 ⇒ 只在 ' + String(form.year).trim() + ' 年那一次跑，明年不会再跑。'
                  : '不填 ⇒ 每年这个月这个号都跑。填了年份就是一次性的。'),
            ),
            !(Array.isArray(form.months) && form.months.length)
              && !(Array.isArray(form.monthDays) && form.monthDays.length)
              ? h('div', { style: { fontSize: 13, opacity: 0.75, marginTop: 6, lineHeight: 1.7 } },
                'ℹ️ 两样都没选 = 每天都跑（跟「每天」那档一样）。')
              : null,
          ),
          // 「农历（生日）」：选农历几月几号
          form.mode === 'lunar' && h('div', { style: { marginBottom: 10 } },
            h('div', { style: { fontSize: 13, opacity: 0.75, marginBottom: 8 } },
              '农历几月几号（生日、纪念日）'),
            h('div', { style: { display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 8 } },
              h('label', { style: { fontSize: 12, opacity: 0.75 } },
                h('div', { style: { marginBottom: 4 } }, '农历月'),
                h('select', {
                  value: String(form.lunarMonth || 1),
                  onChange: (e) => setForm((f) => ({ ...f, lunarMonth: Number(e.target.value) })),
                  style: { ...field, width: 118, cursor: 'pointer' },
                },
                  LUNAR_MONTH_OPTIONS.map((m) => h('option', { key: m.v, value: m.v }, m.t)),
                ),
              ),
              h('label', { style: { fontSize: 12, opacity: 0.75 } },
                h('div', { style: { marginBottom: 4 } }, '农历日'),
                h('select', {
                  value: String(form.lunarDay || 1),
                  onChange: (e) => setForm((f) => ({ ...f, lunarDay: Number(e.target.value) })),
                  style: { ...field, width: 118, cursor: 'pointer' },
                },
                  LUNAR_DAY_OPTIONS.map((d) => h('option', { key: d.v, value: d.v }, d.t)),
                ),
              ),
              // 结果条：一眼看出「选完是几月几号」
              h('div', {
                style: {
                  fontSize: 13, fontWeight: 600, padding: '7px 12px', borderRadius: 8,
                  border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.28))',
                  background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.12))',
                },
              },
                '农历 ' + (LUNAR_MONTH_NAMES[form.lunarMonth || 1] || '正月')
                + (LUNAR_DAY_NAMES[form.lunarDay || 1] || '初一')
                + '　每年一次',
              ),
            ),
            h('div', {
              style: {
                fontSize: 12, opacity: 0.68, marginTop: 6, lineHeight: 1.85,
                padding: '8px 11px', borderRadius: 8,
                border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.18))',
              },
            },
              renderInline('农历换算是**本地算的，不用联网**（断网也能算，覆盖到 2100 年）。'
                + '所以这一档**没有「数据过期」的问题**——要联网更新的只有「法定节假日」。'),
            ),
          ),
          // ⚠️ 2026-10-24 新增：「指定某一天」——填一个日子，只那天跑
          form.mode === 'ondate' && h('div', { style: { marginBottom: 10 } },
            h('div', { style: { fontSize: 13, opacity: 0.75, marginBottom: 8 } },
              '哪一天跑 · 就那一天，不会重复'),
            h('div', { style: { display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 8 } },
              h('label', { style: { fontSize: 12, opacity: 0.75 } },
                h('div', { style: { marginBottom: 4 } }, '选哪一天'),
                h('input', {
                  type: 'date',
                  value: form.onDate || '',
                  onChange: (e) => setForm((f) => ({ ...f, onDate: e.target.value })),
                  style: { ...field, width: 170, cursor: 'pointer' },
                }),
              ),
              form.onDate
                ? h('div', {
                  style: {
                    fontSize: 13, fontWeight: 600, padding: '7px 12px', borderRadius: 8,
                    border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.28))',
                    background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.12))',
                  },
                }, form.onDate + '　那天跑一次')
                : h('div', { style: { fontSize: 12, opacity: 0.7, paddingBottom: 7 } },
                  '还没选日期（不选 = 永远不会跑，存的时候会被拦下）'),
            ),
            h('div', {
              style: {
                fontSize: 12, opacity: 0.68, marginTop: 6, lineHeight: 1.85,
                padding: '8px 11px', borderRadius: 8,
                border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.18))',
              },
            },
              renderInline('跟「只做 1 次」的区别：那个是「今天没跑过就跑」（今天建会**今天立刻补跑**），'
                + '这个是「**就那天跑**」（今天建，今天不跑，到那天才跑）；日期过了就过期。'),
            ),
          ),
          // ⚠️ 2026-12-02 新增：「每隔 N 天」（boss原话「没有间隔多少天执行一次」）
          form.mode === 'everyndays' && h('div', { style: { marginBottom: 10 } },
            h('div', { style: { display: 'flex', gap: 14, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 8 } },
              h('label', { style: { fontSize: 12, opacity: 0.75 } },
                h('div', { style: { marginBottom: 4 } }, '每隔几天（N）'),
                h('input', {
                  type: 'number', min: 1, max: 365,
                  value: String(form.everyDays == null ? '' : form.everyDays),
                  onChange: (e) => {
                    const v = String(e.target.value || '').replace(/[^\d]/g, '')
                    setForm((f) => ({ ...f, everyDays: v === '' ? '' : Number(v) }))
                  },
                  style: { ...field, width: 100 },
                }),
              ),
              h('label', { style: { fontSize: 12, opacity: 0.75 } },
                h('div', { style: { marginBottom: 4 } }, '算起那天（从这天开始数）'),
                h('input', {
                  type: 'date',
                  value: form.anchorDate || '',
                  onChange: (e) => setForm((f) => ({ ...f, anchorDate: e.target.value })),
                  style: { ...field, width: 170, cursor: 'pointer' },
                }),
              ),
              h('div', {
                style: {
                  fontSize: 13, fontWeight: 600, padding: '7px 12px', borderRadius: 8,
                  border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.28))',
                  background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.12))',
                },
              },
                (Number(form.everyDays) >= 1 && form.anchorDate)
                  ? ('从 ' + form.anchorDate + ' 起，每 ' + Number(form.everyDays) + ' 天一次')
                  : '还没填齐（N 和算起那天都要填）'),
            ),
            // 快捷 N
            h('div', { style: { fontSize: 12, opacity: 0.75, marginBottom: 6, lineHeight: 1.9 } },
              '常用：',
              [2, 3, 5, 7, 10, 14, 30].map((n) => h('button', {
                key: n, type: 'button',
                onClick: () => setForm((f) => ({ ...f, everyDays: n })),
                style: {
                  fontSize: UI.fs.small, padding: '3px 9px', borderRadius: UI.r.sm, cursor: 'pointer', marginRight: 6,
                  border: '1px solid ' + (Number(form.everyDays) === n ? UI.selection.border : 'var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))'),
                  background: Number(form.everyDays) === n ? UI.selection.bg : 'transparent',
                  color: 'var(--dsw-alias-text-primary, inherit)',
                },
              }, '每 ' + n + ' 天'))),
            h('div', {
              style: {
                fontSize: 12, opacity: 0.7, marginTop: 6, lineHeight: 1.85,
                padding: '8px 11px', borderRadius: 8,
                border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.18))',
              },
            },
              renderInline('判法：**从算起那天起数日子**，每满 N 天跑一次（算起那天本身算第 0 天）。'
                + '错过的节点**不补**（跟「按月选日」一个口径）——要保证每天不漏，请另配一条「每天」型任务兜底。'),
            ),
          ),
        ),

        // ── 固定提示词 ─────────────────────────────────────────
        step === 'content' && h(FormSection,{ title: '每次要做什么（固定提示词）', hint: '必填。写清要做什么、结果放在哪里；每次执行都用这一段。' },
          h('textarea', {
            rows: 7, value: form.prompt,
            placeholder: '写清楚每次要做什么。像给新员工的交接单。',
            onChange: (e) => setForm((f) => ({ ...f, prompt: e.target.value })),
            style: {
              ...F.input, resize: 'vertical', lineHeight: 1.75,
              width: '100%', boxSizing: 'border-box',
            },
          }),
        ),

        // ── 在哪跑 + 用哪个模型 ─────────────────────────────────
        step === 'environment' && h(FormSection,{ title: '在哪跑、用哪个模型', hint: '从已有工作区选，或打开文件夹；目录留空走系统默认。模型留空走全局备用链，限流了自动换。' },
          h('label', { style: { display: 'block', fontSize: 13, opacity: 0.75, marginBottom: 12 } },
            h('div', { style: { marginBottom: 4 } }, '在哪个目录执行 · 留空用默认'),
            // ⚠️ 2026-11-04：原来是一个手打文本框，boss要「能选已有工作区、也能打开文件夹选」。
            //   改成「下拉选已有工作区 + 选择文件夹按钮 + 文本框」三者同步写入 form.cwd：
            //   · 下拉：选项来自 /api/sentinel/workspaces（DSH 工作区注册表，活数据）
            //   · 按钮：调 window.__DSH_DIRECTORY_PICKER__.pick() 弹原生文件夹选择器
            //   · 文本框：兜底手打，下拉/按钮选了同步进来，手打也能覆盖
            h('div', { style: { display: 'flex', gap: 12, marginBottom: 10, alignItems: 'stretch' } },
              h('select', {
                value: (workspaceList || []).some((w) => String(w.path) === String(form.cwd)) ? String(form.cwd) : '',
                onChange: (e) => setForm((f) => ({ ...f, cwd: e.target.value, workspace: ((workspaceList || []).find((w) => String(w.path) === String(e.target.value)) || {}).title || '' })),
                style: { ...F.input, cursor: 'pointer', flex: '1 1 0', minWidth: 220, width: 0, minHeight: 46, padding: '11px 14px', fontSize: 14 },
              },
                h('option', { value: '' }, form.cwd ? '— 改选已有工作区 —' : '— 留空用默认目录，或选已有工作区 —'),
                (workspaceList || []).map((w) => h('option', { key: w.path, value: String(w.path) },
                  String(w.title || w.path))),
              ),
              hasDirPicker && h('button', {
                type: 'button',
                onClick: async () => { await pickDirectory(); setForm((f) => { const ws = (workspaceList || []).find((w) => String(w.path) === String(f.cwd)); return { ...f, workspace: ws ? ws.title : '' }; }); },
                style: {
                  ...F.input, cursor: 'pointer', whiteSpace: 'nowrap', width: 'auto',
                  minHeight: 46, padding: '11px 20px', flex: '0 0 auto', fontWeight: 700, fontSize: 14,
                  border: '2px solid var(--dsw-alias-brand-primary, #2563eb)',
                  background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.10))',
                },
              }, '📁 选择文件夹'),
            ),
            h('input', {
              value: form.cwd, placeholder: '<WORKSPACE_ROOT>\\管理',
              onChange: (e) => setForm((f) => ({ ...f, cwd: e.target.value, workspace: ((workspaceList || []).find((w) => String(w.path) === String(e.target.value)) || {}).title || '' })),
              style: { ...F.input, width: '100%', boxSizing: 'border-box' },
            }),
            // ⚠️ 2026-11-20 新增：工作区名显式显示（只读，由 cwd 自动反推），方便确认
            form.workspace && h('div', {
              style: { fontSize: 12, opacity: 0.7, marginTop: 4, color: 'var(--dsw-alias-brand-primary, #2563eb)' }
            }, '工作区：' + form.workspace),
          // 主模型（boss 2026-10-20 定：模型只在哨兵任务里配，脚本那边不管）
          //   备用链是全局统一的那一份，限流了自动换下一个，不用一条条配。
          h('label', { style: { display: 'block', fontSize: 13, opacity: 0.75, marginBottom: 12 } },
          h('div', { style: { marginBottom: 4 } }, '用哪个模型 · 留空就用全局备用链，限流了自动换'),
          h('select', {
            value: form.model,
            onChange: (e) => setForm((f) => ({ ...f, model: e.target.value })),
            style: { ...F.input, cursor: 'pointer', width: '100%', boxSizing: 'border-box' },
          },
            h('option', { value: '' }, '— 用全局备用链 —'),
            modelList.map((m) => h('option', { key: m.id, value: m.id },
              m.label + (m.isDefault ? '（默认）' : ''))),
          )),
          // ⚠️ 2026-11-21 加：推送通道（这条任务的结果推到哪一档）
          // ⚠️ 2026-11-30 改：两个独立下拉（通道1 + 通道2），地址不能重复
          h('label', { style: { display: 'block', fontSize: 13, opacity: 0.75, marginBottom: 12 } },
            h('div', { style: { marginBottom: 4 } }, '推送通道1 · 不选＝这条通道不推送'),
            h('select', {
              value: (form.pushChannels || [])[0] || '',
              onChange: (e) => {
                const v = e.target.value;
                const arr = (form.pushChannels || []).slice();
                arr[0] = v;
                if (v && arr[1] === v) return;  // 去重
                setForm((f) => ({ ...f, pushChannels: arr }));
              },
              style: { ...F.input, width: '100%', boxSizing: 'border-box', cursor: 'pointer' },
            },
              h('option', { value: '' }, '— 不推送 —'),
              (channelOptions || []).map((c) => h('option', { key: c.name, value: c.name },
                (c.note ? (c.label + ' · ' + c.note) : c.label) + (c.has ? '' : '（还没填地址）'))),
            ),
            h('div', { style: { marginBottom: 4, marginTop: 6 } }, '推送通道2 · 不选＝这条通道不推送'),
            h('select', {
              value: (form.pushChannels || [])[1] || '',
              onChange: (e) => {
                const v = e.target.value;
                const arr = (form.pushChannels || []).slice();
                arr[1] = v;
                if (v && arr[0] === v) return;  // 去重
                setForm((f) => ({ ...f, pushChannels: arr }));
              },
              style: { ...F.input, width: '100%', boxSizing: 'border-box', cursor: 'pointer' },
            },
              h('option', { value: '' }, '— 不推送 —'),
              (channelOptions || []).map((c) => h('option', { key: c.name, value: c.name },
                (c.note ? (c.label + ' · ' + c.note) : c.label) + (c.has ? '' : '（还没填地址）'))),
            ),
            // ⚠️ 2026-11-30 23:4x boss：选了通道要**高亮颜色**显示，没选就白色——一眼看出选没选
            (((form.pushChannels || []).filter(Boolean).length)
              ? h('div', {
                  style: {
                    fontSize: 13, fontWeight: 600, marginTop: 6, lineHeight: 1.7,
                    padding: '7px 12px', borderRadius: 8,
                    border: '1px solid var(--dsw-alias-success-color, #2da44e)',
                    background: 'rgba(45,164,78,.12)',
                    color: 'var(--dsw-alias-success-color, #2da44e)',
                  },
                }, '✓ 已选通道：' + (form.pushChannels || []).filter(Boolean).map((c) => channelLabel(c)).join(' · ') + '　跑完会推「任务名，任务已完成」')
              : h('div', { style: { fontSize: 12, opacity: 0.68, marginTop: 5, lineHeight: 1.7 } },
                  '还没选通道（不推送）。选了通道后，跑完会推「任务名，任务已完成」；点下面胶囊可推更多内容。')),
          ),
          // ⚠️ 2026-11-30 加：推送内容类型（摘要 / MD 详细文档）
          h('div', { style: { display: 'flex', gap: 8, marginBottom: 12 } },
            h('button', {
              type: 'button',
              style: {
                fontSize: 12, padding: '5px 14px', borderRadius: 999, cursor: 'pointer',
                border: '1px solid ' + (form.pushSummary
                  ? 'var(--dsw-alias-success-color, #2da44e)'
                  : 'rgba(127,127,127,.35)'),
                background: form.pushSummary
                  ? 'var(--dsw-alias-success-color, #2da44e)'
                  : 'transparent',
                color: form.pushSummary ? '#fff' : 'var(--dsw-alias-body-text-color, inherit)',
                fontWeight: 600, lineHeight: 1.5,
              },
              onClick: () => setForm((f) => ({ ...f, pushSummary: !f.pushSummary })),
            }, '摘要'),
            h('button', {
              type: 'button',
              style: {
                fontSize: 12, padding: '5px 14px', borderRadius: 999, cursor: 'pointer',
                border: '1px solid ' + (form.pushDetail
                  ? 'var(--dsw-alias-success-color, #2da44e)'
                  : 'rgba(127,127,127,.35)'),
                background: form.pushDetail
                  ? 'var(--dsw-alias-success-color, #2da44e)'
                  : 'transparent',
                color: form.pushDetail ? '#fff' : 'var(--dsw-alias-body-text-color, inherit)',
                fontWeight: 600, lineHeight: 1.5,
              },
              onClick: () => setForm((f) => ({ ...f, pushDetail: !f.pushDetail })),
            }, 'MD 详细文档'),
          ),
        ),
        step === 'confirm' && h(FormSection, { title: '核对后保存', hint: '以上内容都可以返回上一步修改。保存成功后，可在任务列表中手动运行、查看历史或继续编辑。' },
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12, fontSize: 13, lineHeight: 1.8 } },
            h('div', null, h('b', null, '任务名'), h('div', { style: { opacity: 0.75, marginTop: 4 } }, form.title || '还没填')),
            h('div', null, h('b', null, '启用状态'), h('div', { style: { opacity: 0.75, marginTop: 4 } }, form.enabled !== false ? '保存后启用' : '保存后暂停')),
            h('div', null, h('b', null, '运行时间'), h('div', { style: { opacity: 0.75, marginTop: 4 } }, form.runKind === 'times' ? (form.times || []).join('、') || '还没选时点' : form.at + (form.runKind === 'range' ? ' 到 ' + form.timeTo : '') + (form.runKind === 'interval' || form.runKind === 'range' ? '，每 ' + form.intervalMinutes + ' 分钟' : ''))),
            h('div', null, h('b', null, '哪些日子'), h('div', { style: { opacity: 0.75, marginTop: 4 } }, (modeList.find((m) => m.id === form.mode) || {}).name || form.mode)),
            h('div', { style: { gridColumn: '1 / -1' } }, h('b', null, '具体日期与执行内容'), h('div', { style: { opacity: 0.75, marginTop: 4, lineHeight: 1.7 } },
              form.mode === 'weekly' ? '星期：' + (form.weekdays || []).map((w) => '周' + ['一', '二', '三', '四', '五', '六', '日'][w - 1]).join('、')
                : form.mode === 'monthly' ? '月份：' + ((form.months || []).join('、') || '每月') + '；日期：' + ((form.monthDays || []).join('、') || '每天') + (form.year ? '；仅 ' + form.year + ' 年' : '')
                : form.mode === 'lunar' ? '农历：' + form.lunarMonth + ' 月 ' + form.lunarDay + ' 日'
                : form.mode === 'ondate' ? '指定日期：' + form.onDate : form.mode === 'everyndays' ? ('每隔 ' + form.everyDays + ' 天（从 ' + form.anchorDate + ' 算起）') : form.mode === 'once' ? '只跑一次；分类：' + (({ invest: '研究执行', research: '研究分析', ops: '日常运维', maintenance: '维护整理', other: '其他' })[form.kind] || '未选择') : '每天'),
              h('div', { style: { opacity: 0.75, marginTop: 5, whiteSpace: 'pre-wrap', maxHeight: 100, overflowY: 'auto' } }, String(form.prompt || '还没填').slice(0, 500))),
            h('div', { style: { gridColumn: '1 / -1' } }, h('b', null, '执行目录'), h('div', { style: { opacity: 0.75, marginTop: 4, wordBreak: 'break-all' } }, form.cwd || '使用默认目录')),
            h('div', { style: { gridColumn: '1 / -1' } }, h('b', null, '主模型'), h('div', { style: { opacity: 0.75, marginTop: 4 } }, form.model ? ((modelList.find((m) => m.id === form.model) || {}).label || form.model) : '使用全局备用链')),
            // ⚠️ 2026-11-30 23:4x 加：推送通道也进核对页（选了的高亮，没选的白色）
            h('div', { style: { gridColumn: '1 / -1' } }, h('b', null, '推送通道'),
              h('div', { style: { opacity: 0.75, marginTop: 4 } },
                ((form.pushChannels || []).filter(Boolean).length
                  ? h('span', { style: { fontSize: 13, fontWeight: 600, color: 'var(--dsw-alias-success-color, #2da44e)' } },
                      '✓ ' + (form.pushChannels || []).filter(Boolean).map((c) => channelLabel(c)).join(' · ')
                        + '（跑完推「任务名，任务已完成」' + (form.pushSummary ? '＋摘要' : '') + (form.pushDetail ? '＋MD 详细文档' : '') + '）')
                    : '还没选（不推送）'))),
            h('div', { style: { gridColumn: '1 / -1', padding: 12, borderRadius: 8, background: UI.color.warn.bg, color: UI.color.warn.fg } },
              form.enabled === false ? '这条任务保存后是暂停的，不会自动运行。'
                : form.runKind === 'daily' && form.at ? '如果今天的执行时刻已经过去，系统会按现有补跑规则检查是否补跑；不会重复投递已经跑成的任务。' : '到点会自动开新会话执行；结果和失败原因会留在哨兵的历史记录里。'),
          ),
          h('label', { style: { display: 'flex', alignItems: 'center', gap: 9, marginTop: 16, fontSize: 13, cursor: 'pointer' } },
            h('input', { type: 'checkbox', checked: form.enabled !== false, onChange: (e) => setForm((f) => ({ ...f, enabled: e.target.checked })) }),
            h('span', null, '保存后启用这条任务（取消勾选就是先存起来，暂不自动运行）'),
          ),
        ),
        ),
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.18))' } },
          h('button', { type: 'button', onClick: () => { const i = TASK_FORM_STEPS.findIndex((s) => s.id === step); setStep(TASK_FORM_STEPS[Math.max(0, i - 1)].id); }, disabled: step === 'content', style: { ...btn, opacity: step === 'content' ? 0.45 : 1 } }, '上一步'),
          h('span', { style: { fontSize: 12, opacity: 0.65, flex: 1 } }, submitReason || '已填完整，可以保存'),
          step !== 'confirm' ? h('button', { type: 'button', onClick: () => { const i = TASK_FORM_STEPS.findIndex((s) => s.id === step); setStep(TASK_FORM_STEPS[Math.min(TASK_FORM_STEPS.length - 1, i + 1)].id); }, style: { ...btn, ...UI.btnPrimary } }, '下一步 →')
            : h('button', { type: 'button', disabled: !!busy || !canSubmit, onClick: submit, style: { ...btn, ...UI.btnPrimary } }, busy ? '保存中…' : (mode === 'create' ? '建好任务' : '保存修改')),
        ),
        // ⚠️ 保存 / 取消 **挪到右上角**了（boss 2026-10-22 20:26 提的），
        //    这里原来有一排按钮在表单最下面，已经移走 → 不要再加回来。
      );
    }

    /**
     * 一条任务**今天**的运行状态（boss 2026-10-21 19:5x 要加的那一列）。
     *
     * boss原话：「在我们画蓝色框的位置，加一个任务的运行状态：
     *   (a) 状态显示：标明是『今天已完成』、『中断』还是『失败』。
     *       一共三种状态，但只用写其中一种，你在上面写清楚就好了。
     *   (b) 下次运营：只写时间，不要写『今天已跑』的状态」
     *
     * 三种状态的判据（**写死，别漂**）：
     *   · **失败**   —— 今天跑过、最后那次 `ok !== true`（或任务身上挂着 lastError）
     *   · **中断**   —— 今天跑过、但**没跑完**（`running` 真），
     *                  或者今天记了「要跑」却没落成账（`lastSlot` 有、`lastRunDate` 没有）
     *   · **今天已完成** —— 今天跑过且跑通了
     *   · 今天还没跑 → **「今天未跑」**（中性文案，**不标成失败** —— 没到点不等于出错）
     *
     * @returns {{text:string, color:string, why:string}} 文案 / 颜色 / 悬浮说明
     */
    function taskRunState(t) {
      // ⚠️ 2026-10-28 22:30：这四个是**表格那套**的状态色。
      //   原来自己写一遍（还跟别处的写法不一致）⇒ 改成直接引用配色总表，
      //   以后调一处颜色，全页跟着变。
      const okColor = UI.color.ok.fg
      const badColor = UI.color.bad.fg
      const warnColor = UI.color.warn.fg
      const dimColor = UI.color.mute.fg
      // 停用任务的灰色
      const disabledColor = 'var(--dsw-alias-interface-primary-text-color, #9ca3af)'

      // 如果任务是停用状态，直接返回停用状态
      if (t.enabled === false) {
        return { text: '已停用', color: disabledColor,
          why: '这条任务已被停用，不会自动运行。点开关可重新启用。' }
      }

      // ① 今天跑过没有（以后端给的 lastRunDate 为准）
      const todayStr = (() => {
        const d = new Date()
        const p = (n) => String(n).padStart(2, '0')
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
      })()
      const ranToday = String(t.lastRunDate || '') === todayStr
      const lastAt = t.lastRunAt ? String(t.lastRunAt).slice(5, 16) : ''

      // ② 失败：今天跑过但没跑通，或者任务身上挂着错
      if (t.lastError) {
        return { text: '失败', color: badColor,
          why: '今天这次没跑通：' + String(t.lastError).slice(0, 80) }
      }

      // ③ 中断：正在跑，或者「今天记了要跑但没落成账」
      if (t.running) {
        return { text: '中断', color: warnColor, why: '这次跑到一半还没结束' }
      }
      // ⚠️⚠️ 2026-10-22 08:45 修（boss报「很多任务显示中断」）：
      //
      //   原来这里是：`if (!ranToday && t.lastSlot)` —— **只问「有没有 lastSlot」，
      //   没问「lastSlot 是不是今天的」**。
      //
      //   而 `lastSlot` 是「最近一次尝试的时点」（格式 `2026-10-21 09:00`，带日期），
      //   **只要这个任务历史上跑过，lastSlot 就永远有值**
      //   ⇒ 今天还没到点的任务，全被判成「中断」。
      //
      //   实测（2026-10-22 08:41，31 条任务）：
      //     · 被判「中断」16 条，**全部**是这一条判据误伤
      //     · 因为真在跑（running）的：**0 条**
      //     · 17 条任务的 lastSlot 是昨天的陈年老账
      //   ⇒ 全是误报，任务本身没坏。
      //
      //   修法：加一道「lastSlot 必须是今天的」。
      //     昨天跑过、今天没到点 → 落到 ⑤「今天未跑」（中性，不报红）
      //     今天到点了却没跑成 → 仍然判「中断」（这才是真该提醒的）
      const slotDay = String(t.lastSlot || '').slice(0, 10)
      if (!ranToday && slotDay === todayStr) {
        return { text: '中断', color: warnColor,
          why: '今天到点了但没跑成（派发记了账、没落成运行记录）' }
      }

      // ④ 今天已完成
      if (ranToday) {
        return { text: '今天已完成', color: okColor,
          why: lastAt ? ('今天 ' + lastAt + ' 跑通了') : '今天跑通了' }
      }

      // ⑤ 今天还没跑（中性，不报错）
      //   ⚠️ 2026-10-22 08:46：把「上次什么时候跑的」也说清楚，
      //   免得boss看到「今天未跑」又是一头雾水（他刚才问的就是这个类的事）。
      const lastRanText = t.lastRunDate
        ? ('上次 ' + String(t.lastRunDate).slice(5) + (lastAt ? ' ' + lastAt : '') + ' 跑的')
        : '还没跑过'
      return { text: '今天未跑', color: dimColor,
        why: (t.nextRun ? ('下次 ' + t.nextRun) : '今天还没到点') + '　·　' + lastRanText }
    }

    function OwnTasksTab({ onChanged, openTaskId }) {
      const [items, setItems] = useState(null);
      const [err, setErr] = useState(null);
      const [msg, setMsg] = useState(null);
      const [busy, setBusy] = useState('');
      const [adding, setAdding] = useState(false);
      // 详情/编辑：点开某一条时展开（boss 2026-10-20：不能看详情、不能编辑）
      const [openId, setOpenId] = useState('');
      const [detail, setDetail] = useState(null);
      const [detailErr, setDetailErr] = useState('');
      const [editing, setEditing] = useState(false);
      // 「改会话名」：正在改吗 + 改成什么 + 编辑框里现在是什么
      // （boss 2026-10-22 20:45：「把『改任务名』的按钮放在上面，并且支持改变」）
      const [renaming, setRenaming] = useState(false);
      const [renameDraft, setRenameDraft] = useState('');
      // 列表里直接改时刻（boss 2026-10-21：「任务时间需支持编辑」）
      //   editingTimeId = 正在改哪一条；timeDraft = 改成了什么
      const [editingTimeId, setEditingTimeId] = useState('');
      const [timeDraft, setTimeDraft] = useState('');
      // ⚠️ 2026-10-24 22:5x：**任务搜索**（boss：「新建哨兵任务后面增加一个自定义搜索，
      //   支持精确跟模糊搜索」）。
      //   · kw = 搜索词；exact = true 走精确、false 走模糊（**默认模糊**，最常用）
      const [kw, setKw] = useState('');
      const [exact, setExact] = useState(false);
      // 搜索结果：**后端算**（判据只有一份，见 sentinel_search.js）⇒ 这里只拿 id 集合
      const [hitIds, setHitIds] = useState(null);   // null = 没在搜索（全显示）
      // ⚡ A4：把 id 集合转成 Set，命中判定从 indexOf 的 O(n) 降到 O(1)（见渲染前 shownItems）
      const hitIdsSet = useMemo(() => new Set(hitIds || []), [hitIds]);
      // ⚡ A4：筛选后的列表**只算一次**（Set 判命中 O(1)），两处渲染都读它，不再每行重跑 filter+indexOf。
      //   ⚠️⚠️ 2026-11-03 白屏根因（已修）：这里必须给 **(items || [])** 兜底！
      //     病根：首次渲染时 items 是 null（useState(null)），老写法 `items.filter` / `shownItems.length`
      //     若**无条件**在组件体跑 ⇒ null.filter / null.length ⇒ TypeError ⇒ 整页白。
      //     原代码这个 `.length` 是在 `items && items.length > 0 &&` 的**条件渲染块里**（items 非空才跑），
      //     提到组件体就绕过了那道保护。⇒ 用 (items || []) 兜底，null 也安全。
      const shownItems = hitIds ? (items || []).filter((t) => hitIdsSet.has(t.id)) : (items || []);
      const lastIdx = shownItems.length - 1;

      // ── ⚡ 合集折叠分组（boss 2026-11-03：相关任务放一起方便查询；可手动编辑/新建/改名/增删任务）──
      //   ⚠️ 这段是**组件体里的纯 JS**（不在 JSX 里）⇒ 不会犯"JSX 里放裸 const"的白屏错。
      //   合集从后端 /collections 读（持久化在 合集.json），不再写死 systemOfTask。
      //   · 任务在某合集的 taskIds 里 ⇒ 二级折叠组（默认折叠、可展开）
      //   · 任务不在任何合集 ⇒ 一级平铺（"没有合集的按现在这种方式放"）
      const [openSystems, setOpenSystems] = useState(() => new Set());
      const toggleSystem = (g) => setOpenSystems((prev) => {
        const next = new Set(prev);
        if (next.has(g)) next.delete(g); else next.add(g);
        return next;
      });
      // 读合集（近静态：进面板拉一次，编辑后手动 reload）
      const collectionsFetch = useFetchOnce(API + '/collections', null);
      const collections = (collectionsFetch.data && collectionsFetch.data.ok) ? (collectionsFetch.data.collections || []) : [];
      const reloadCollections = collectionsFetch.reload;
      // id → 任务（用 shownItems 建索引，搜索时 shownItems 已是筛选后的子集）
      const taskById = new Map();
      for (const t of shownItems) taskById.set(String(t.id), t);
      // 分组：按合集的 taskIds 归堆；没进任何合集的 ⇒ flatItems（一级平铺）
      const flatItems = [];
      const groups = [];
      const taken = new Set();
      for (const c of collections) {
        const list = [];
        for (const tid of (c.taskIds || [])) {
          const t = taskById.get(String(tid));
          if (!t) continue;              // 该任务不在当前清单（可能被删/搜索未命中）
          list.push(t); taken.add(String(tid));
        }
        groups.push({ name: c.name, list, id: c.id, color: c.color || '#2563eb' });
      }
      for (const t of shownItems) {
        if (!taken.has(String(t.id))) flatItems.push(t);
      }
      // 搜索时自动展开有命中的组（否则默认折叠会把搜索结果藏住 = 假空）
      const isSearchMode = hitIds != null;
      const groupOpen = (g) => isSearchMode ? true : openSystems.has(g);

      // ── 合集编辑（boss 2026-11-03：可新建/改名/删除合集，任务可加入/移出合集）──
      const [newCollOpen, setNewCollOpen] = useState(false);   // 是否在新建合集
      const [newCollName, setNewCollName] = useState('');      // 新建合集的名字草稿
      const [collRenamingId, setCollRenamingId] = useState('');    // 正在改名的合集 id
      const [collRenameDraft, setCollRenameDraft] = useState('');  // 合集改名草稿
      const [assignTaskId, setAssignTaskId] = useState('');    // 正在给哪条平铺任务选合集
      const [collBusy, setCollBusy] = useState(false);
      const [collMsg, setCollMsg] = useState(null);
      // 统一的 POST：改完自动重拉合集
      const postCollection = async (payload) => {
        setCollBusy(true);
        try {
          const res = await fetch(API + '/collections', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const b = await res.json();
          if (!b.ok) throw new Error(b.error || '操作失败');
          reloadCollections();
          setCollMsg(null);
          return true;
        } catch (cause) {
          setCollMsg({ kind: 'bad', text: String(cause && cause.message ? cause.message : cause) });
          return false;
        } finally { setCollBusy(false); }
      };
      // 某条任务当前在哪个合集（给平铺任务的「加入合集」下拉、组内任务的「移出」用）
      const collectionOfTask = (taskId) => {
        const id = String(taskId || '');
        return collections.find((c) => (c.taskIds || []).some((x) => String(x) === id)) || null;
      };
      const [hitWhere, setHitWhere] = useState({});
      const [searching, setSearching] = useState(false);
      // 模型清单（选主模型用）——跟「现行脚本」那边用的是同一个接口
      const models = useFetchOnce(API + '/models', null);
      const modelList = models.data && models.data.ok ? models.data.items : [];
      // 历史脚本清单（选来源用）——建任务时选了自动带出时刻和职责
      const catalog = useFetchOnce(API + '/script-catalog', null);
      const scriptList = catalog.data && catalog.data.ok ? catalog.data.items : [];
      // 日期模式有哪些（每天 / A股交易日 / 法定节假日；农历没数据源，标成不可选）
      const modes = useFetchOnce(API + '/modes', null);
      const modeList = modes.data && modes.data.ok ? modes.data.modes : [];
      // ⚠️ 2026-11-04 加：工作区清单（新建/编辑任务时「在哪跑」那格用下拉选）。
      //   读 DSH 自己的工作区注册表（活数据），后端已有 /api/sentinel/workspaces。
      const wsFetch = useFetchOnce(API + '/workspaces', null);
      const workspaceList = wsFetch.data && wsFetch.data.ok ? (wsFetch.data.items || []) : [];
      // ⚠️ 2026-11-21 加：推送通道清单（顶部「推送通道」弹窗与列表那一列共用这一份）。
      const chFetch = useFetchOnce(API + '/push-channels', null);
      // ⚠️ 2026-11-21 复核修（高危 5）：default 不是档位，**不能进下拉**
      //   （混进去会显示成一个「不推送」项，选它后端会报通道名不对）。
      const channelOptions = ((chFetch.data && chFetch.data.ok) ? (chFetch.data.items || []) : [])
        .filter((c) => c.name !== 'default')
        .sort((a, b) => (Number(String(a.name).replace(/^p/, '')) || 0) - (Number(String(b.name).replace(/^p/, '')) || 0));
      const reloadChannels = chFetch.reload;
      // ⚠️ 2026-11-22 boss：「写明是哪个渠道」⇒ 这一档的备注（可空）。
      const channelNote = (name) => {
        const c = (channelOptions || []).find((x) => x.name === name);
        return c && c.note ? String(c.note) : '';
      };
      // ⚠️ 2026-11-22：通道弹窗保存后（地址/备注变了）⇒ 重新读一次清单
      useEffect(() => {
        const onCh = () => { if (reloadChannels) reloadChannels(); };
        window.addEventListener(CHANNELS_CHANGED_EVENT, onCh);
        return () => window.removeEventListener(CHANNELS_CHANGED_EVENT, onCh);
      }, [reloadChannels]);

      const load = async () => {
        try {
          const res = await fetch(API + '/own-tasks', { cache: 'no-store' });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '读取失败');
          setItems(body.items || []);
          setErr(null);
        } catch (cause) {
          setItems([]);
          setErr(String(cause && cause.message ? cause.message : cause));
        }
      };
      useEffect(() => { load(); }, []);

      // ⚠️ 2026-10-24 22:5x：**搜索：输入变化时问后端**（判据只有一份，在 sentinel_search.js）。
      //   · 没输入词 ⇒ 不过滤（hitIds = null ⇒ 全显示）
      //   · 切「精确/模糊」⇒ 立刻重搜
      //   ⚠️ 加了 200 毫秒延迟：boss打字很快，不延迟会每个键都打一次请求（抖）。
      useEffect(() => {
        const q = String(kw || '').trim();
        if (!q) {
          setHitIds(null);
          setHitWhere({});
          setSearching(false);
          return undefined;
        }
        setSearching(true);
        const controller = new AbortController();
        const timer = setTimeout(() => {
          fetch(API + '/search?q=' + encodeURIComponent(q) + '&exact=' + (exact ? '1' : '0'),
            { cache: 'no-store', signal: controller.signal })
            .then((r) => r.json())
            .then((body) => {
              if (!body || !body.ok) throw new Error((body && body.error) || '搜索失败');
              setHitIds(body.ids || []);
              setHitWhere(body.where || {});
              setErr(null);
            })
            .catch((e) => {
              if (e && e.name !== 'AbortError') setErr('搜索没有完成：' + String(e.message || e));
            })
            .finally(() => { if (!controller.signal.aborted) setSearching(false); });
        }, 200);
        return () => { clearTimeout(timer); controller.abort(); };
      }, [kw, exact]);

      const send = async (payload, busyKey) => {
        if (busy) return false;
        setBusy(busyKey);
        setMsg(null);
        try {
          const res = await fetch(API + '/own-task', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '操作失败');
          await load();
          if (onChanged) onChanged();
          return true;
        } catch (cause) {
          setMsg({ kind: 'bad', text: String(cause && cause.message ? cause.message : cause) });
          return false;
        } finally {
          setBusy('');
        }
      };

      // 样式跟「现行脚本」共用同一套（boss 2026-10-20：合并模板）
      const field = SHARED.field;
      const btn = SHARED.btn;
      const th = SHARED.th;

      /**
       * 列表里直接改时刻（boss 2026-10-21：「任务时间需支持编辑」）。
       *
       * 为什么走「只改时刻」这条路而不必开详情面板：
       *   改时间是最常用的一次编辑，**不该每次都要开窗口**。
       *   详情面板（浮层）留给改提示词、改日型、改目录那些大改。
       *
       * ⚠️ 只对「每天型」直接生效；区间/间隔型有两个点，
       *    在列表里改会只改一半 —— 这两个类型在列表里点**不进入编辑**，
       *    而是提示去详情面板改（避免改出半拉子）。
       */
      const commitTime = async (t) => {
        const id = t.id;
        const val = String(timeDraft || '').trim();
        setEditingTimeId('');
        if (!val || val === String(t.at || '')) return;
        if (t.runKind && t.runKind !== 'daily') {
          setMsg({ kind: 'bad',
            text: '这条是「' + (t.runKind === 'range' ? '区间' : '间隔')
              + '」型，有两个时间点，得在详情里改（点任务名 → 编辑）。' });
          return;
        }
        const ok = await send({ op: 'update', id, at: val }, 'time:' + id);
        if (ok) setMsg({ kind: 'ok', text: '时刻改成 ' + val + ' 了。' });
      };

      /**
       * 把这条任务跑过的会话都改成任务名（boss 2026-10-21 第 3 点）。
       *
       * 为什么要有这个：
       *   会话标题原来是 DSH **从提示词开头自动截的**（所以是「**现在立刻执行下面这件事，」
       *   这种半句话），跟任务名、跟报告标题三处都不一样。
       *   新跑的任务会自动改名；**已经跑过的那几次**得手动补一次。
       */
      /**
       * 把这条任务跑出来的会话改名。
       * @param d        任务详情
       * @param newTitle 新名字（不给就用任务名）
       */
      const renameRunSessions = async (d, newTitle) => {
        const id = String((d && (d.id || d.title)) || '');
        if (!id) return;
        const wanted = String((newTitle != null ? newTitle : (d && d.title)) || '').trim();
        if (!wanted) { setMsg({ kind: 'bad', text: '新名字不能是空的' }); return; }
        setBusy('rename:' + id);
        setMsg(null);
        try {
          const res = await fetch(API + '/own-rename-sessions', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id, title: wanted }),
          });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '改名失败');
          const failed = (body.failed || []).length;
          setMsg({
            kind: failed ? 'bad' : 'ok',
            text: '会话改名：改好 ' + (body.renamed || 0) + ' 个'
              + (failed ? ('，失败 ' + failed + ' 个（' + body.failed[0].why + '）') : '')
              + (body.total ? ('（这条任务一共跑过 ' + body.total + ' 次）') : ''),
          });
          // 详情重新拉一遍，把新标题显示出来
          try {
            const r2 = await fetch(API + '/own-task-detail?id=' + encodeURIComponent(id), { cache: 'no-store' });
            const b2 = await r2.json();
            if (b2.ok) setDetail(b2.item);
          } catch { /* 拉不到就留着旧的 */ }
        } catch (cause) {
          setMsg({ kind: 'bad', text: String(cause && cause.message ? cause.message : cause) });
        } finally {
          setBusy('');
        }
      };

      /** 打开某一条的详情（点任务名时）。 */
      const openDetail = async (id) => {
        if (openId === id) { setOpenId(''); setDetail(null); return; }
        setOpenId(id);
        setDetail(null);
        setDetailErr('');
        setEditing(false);
        try {
          const res = await fetch(API + '/own-task-detail?id=' + encodeURIComponent(id), { cache: 'no-store' });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '读取失败');
          setDetail(body.item);
        } catch (cause) {
          setDetailErr(String(cause && cause.message ? cause.message : cause));
        }
      };

      /**
       * 从「历史完成」跳过来时，直接把那条任务打开。
       * （boss 2026-10-21：「点击之后，它又会回归到正常的任务里面去」——
       *   光跳页签不够，得看到那条任务本身。）
       */
      useEffect(() => {
        const id = String(openTaskId || '');
        if (!id) return;
        // 清单还没拉回来就先等一下，否则 openDetail 拉的是详情、还得等清单
        if (!items) return;
        openDetail(id);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [openTaskId, items]);

      /**
       * ESC 关闭详情浮层（boss 2026-10-21：浮层化之后要能随手关掉）。
       * 面板开着的时候才挂监听，关了就摘掉 —— 不留常驻监听。
       */
      useEffect(() => {
        if (!openId) return undefined;
        const onKey = (e) => {
          if (e.key === 'Escape') { setOpenId(''); setDetail(null); setEditing(false); }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [openId]);

      /** 看某次跑完的会话（同时记一笔「我看过了」，排序里的「未读」就消掉）。 */
      const openRunSession = async (sid) => {
        if (!sid) return;
        // ⚠️ 2026-10-24：统一走 openSessionByTarget —— 先刷页面里的会话清单再打开。
        //   原来这里只调 ws.openSession；页面开久了清单是旧的 ⇒ DSH 抛 unknown session
        //   ⇒ 点了没反应（boss报的「打不开会话窗口」就是这个）。
        const r = await openSessionByTarget(sid);
        if (!r.ok) {
          setMsg({ kind: 'bad', text: r.error || '打不开这个会话' });
          return;
        }
        try {
          await fetch(API + '/own-run-seen', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: sid }),
          });
          bumpStatusNow();   // 2026-10-26 方案 A：顶部灯／侧边栏 +N 当场跟着变
          await load();
          if (onChanged) onChanged();
        } catch { /* 记账失败不影响看会话 */ }
      };

      /** 编辑保存。 */
      const saveEdit = async (patch) => {
        const ok = await send({
          op: 'update', id: openId,
          title: patch.title, enabled: patch.enabled, prompt: patch.prompt, at: patch.at, cwd: patch.cwd,
          model: patch.model, fromScript: patch.fromScript,
          runKind: patch.runKind, mode: patch.mode,
          timeFrom: patch.timeFrom, timeTo: patch.timeTo,
          intervalMinutes: patch.intervalMinutes, skipLunch: patch.skipLunch,
          // ⚠️⚠️ 2026-10-28 14:46 补：日期模式字段**原来没传**——
          //   boss在编辑里把「每天」改成「自定义星期几」只点周五、保存 → 后端拿不到
          //   weekdays，用的是原任务的空值 → 报「至少要选一天」。
          //   （新建没这问题，新建走 `send({op:'create', ...patch})` 全带；只有编辑这条路漏。）
          weekdays: patch.weekdays,
          months: patch.months,
          monthDays: patch.monthDays,
          // ⚠️ 2026-11-06 加：年份（选填）—— 填了 = 只跑那一年（一次性）
          year: patch.year,
          lunarMonth: patch.lunarMonth,
          lunarDay: patch.lunarDay,
          onDate: patch.onDate, kind: patch.kind,
          // ⚠️ 2026-12-02 加：「每隔 N 天」两个字段（不带就会把 N / 算起日抹掉）
          everyDays: patch.everyDays, anchorDate: patch.anchorDate,
          // ⚠️ 2026-11-21 加：推送通道也要整条带回（否则编辑保存会抹掉通道）
          // ⚠️ 2026-11-30 改：发送多选通道数组
          pushChannels: patch.pushChannels,
          // ⚠️ 2026-11-30 加：推送内容类型也要整条带回
          pushSummary: patch.pushSummary,
          pushDetail: patch.pushDetail,
          // 2026-11-19：多时点必须整条带回，否则编辑保存会把原有时点抹掉。
          times: patch.times,
        }, 'edit');
        if (ok) {
          setEditing(false);
          // 详情重新拉一遍（字段变了）
          try {
            const res = await fetch(API + '/own-task-detail?id=' + encodeURIComponent(openId), { cache: 'no-store' });
            const body = await res.json();
            if (body.ok) setDetail(body.item);
          } catch { /* 拉不到就留着旧的，不报错 */ }
        }
      };

      return h('div',
        { style: { width: '100%' } },

        // ── 标题栏（boss 21:05：四个 tab 用同一套，一眼知道在哪一页）──
        // ⚠️ boss 2026-10-22 23:15：「新建哨兵任务应该是向左对齐」
        //   → 这一页的工具（条数 + 新建按钮）从**右上角**挪到标题**下面一行、靠左**。
        h(TabHeader, {
          // ⚠️ 2026-10-28 22:30：每页一条自己的主色竖条（boss：每个页面的配色也做一下）
          tone: UI.pageTone.own,
          // ⚠️ 2026-10-27 boss拍板：大标题与页签重复 → 去掉；本页说明放在「＋ 新建哨兵任务」后面的「?」里（见下方 leftTools）。
          leftTools: h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
            items && items.length > 0 && h('span', { style: { fontSize: 12, opacity: 0.65 } },
              '共 ' + items.length + ' 条'),
            h('button', {
              onClick: () => setAdding((v) => !v),
              style: { ...btn, ...UI.btnPrimary },
              // 现在是**弹窗**（不是行内展开），所以按钮文字固定就行
              title: '新建一条哨兵任务：到点开一个新会话，把一段固定提示词重跑一遍（弹出一个窗口填写）',
            }, '＋ 新建哨兵任务'),
            // ⚠️ 2026-10-27 boss拍板：「哨兵任务」的详细解释放在「＋ 新建哨兵任务」后面，
            //   放一个「?」——鼠标放上去出说明，**点击也能钉住**。
            h(InfoTip, { text: '「到点开一个新会话、把一段固定提示词重跑一遍」的任务。'
              + '跟「现行脚本」不一样：现行脚本跑的是脚本和命令，这里跑的是会话。\n'
              + '这些任务只存在于哨兵系统里，不会出现在 DSH 的自动化任务页；'
              + '可以定在每天几点，也可以定在某个时间段里反复跑；'
              + '也可以只让它在 A 股交易日 或 法定工作日 跑。' }),
            // ⚠️⚠️ 2026-10-24 22:5x：**自定义搜索**（boss：「新建哨兵任务后面增加一个自定义搜索，
            //   支持精确跟模糊搜索」）。
            //   位置：**紧跟在「＋ 新建哨兵任务」后面**（boss原话的位置）。
            //   两种模式：**模糊**（默认，词出现在任务名/提示词里就算命中）＋ **精确**（完全一致才算）。
            h('div', {
              style: { display: 'flex', alignItems: 'center', gap: 6,
                       border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.35))',
                       borderRadius: 8, padding: '2px 4px 2px 8px',
                       background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.06))' },
            },
              h('input', {
                value: kw,
                onChange: (e) => setKw(e.target.value),
                placeholder: '搜索任务…',
                title: '搜任务名、提示词、来源脚本。默认「模糊」（包含就算命中），切「精确」则要完全一致。',
                style: {
                  fontSize: 13, width: 150, border: 'none', outline: 'none',
                  background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
                  padding: '4px 0',
                },
              }),
              // 精确 / 模糊 切换
              h('button', {
                onClick: () => setExact((v) => !v),
                title: exact
                  ? '现在是「精确」：任务名或提示词要**完全一致**才命中。点一下切成「模糊」。'
                  : '现在是「模糊」：输入的词**出现在**任务名/提示词里就算命中。点一下切成「精确」。',
                style: {
                  fontSize: 11.5, padding: '2px 8px', borderRadius: 6, cursor: 'pointer',
                  fontWeight: 700,
                  border: '1px solid ' + UI.selection.border,
                  background: exact ? UI.selection.bg : 'transparent',
                  color: exact ? UI.selection.fg : UI.selection.bg,
                },
              }, exact ? '精确' : '模糊'),
              kw && h('button', {
                onClick: () => { setKw(''); },
                title: '清空搜索',
                style: {
                  fontSize: 12, lineHeight: 1, cursor: 'pointer', padding: '2px 6px',
                  border: 'none', background: 'transparent',
                  color: 'var(--dsw-alias-interface-primary-text-color, #6b7280)',
                },
              }, '×'),
            ),
            // 搜索结果条数（搜的时候告诉boss"找到几条"）
            hitIds && h('span', { style: { fontSize: 12, opacity: 0.75 } },
              searching ? '搜索中…' : ('找到 ' + hitIds.length + ' 条')),
          ),
        }),

        msg && h('div', {
          style: Object.assign({ fontSize: 13, margin: '12px 0', padding: '8px 12px', borderRadius: 10 },
            cardStyle({
              color: msg.kind === 'bad' ? 'var(--dsw-alias-error-color, #f43146)'
                                       : 'var(--dsw-alias-success-color, #0d9458)',
              borderColor: msg.kind === 'bad' ? 'var(--dsw-alias-error-color, #f43146)'
                                               : 'var(--dsw-alias-success-color, #0d9458)',
            })),
        }, msg.text),

        // ⚠️ 「＋ 新建哨兵任务」按钮和「共 N 条」**都挪到标题栏右上角**了
        //    （boss 21:05 要统一四个 tab 的样子），这里原来有一排按钮在左上，已经移走。
        // ⚠️ 2026-10-21 19:5x **撤掉「补挂旧会话」按钮**（boss：
        //   「这是历史过渡的一个版本方案，现在已经不需要了，把这个删掉」）。
        //
        //   它当初是干什么的（boss 2026-10-20 22:55 要的）：
        //     修好之前建的会话从没挂过工作区 → 左侧看不见，
        //     所以给个按钮，在 DSH 进程内把它们补挂上。
        //
        //   为什么现在不需要：
        //     ① 新会话建的时候 **cwd 已经对齐到一级工作区**（10-21 08:5x 改的），
        //        建完自动就挂上了，不用再"补"
        //     ② 剩下的老会话（cwd 是二级目录）**补挂也挂不上** ——
        //        DSH 要求「会话 cwd 精确等于工作区路径」，补挂只会报错
        //     ③ boss已经把那 7 条老会话删掉了
        //   → 留着是个**点了没用、还会报一堆错**的按钮，删掉。
        //

        // ── 「新建哨兵任务」：**弹出一个页面**（boss 2026-10-22 20:26 提的：
        //   「点击『新建哨兵任务』应该是弹出一个页面」）──
        //   原来是在列表里**行内展开**的（往下顶开一长条）→ 改成**浮层弹窗**：
        //     · 遮罩：实色打底 + 毛玻璃（背后不会透得看不清）
        //     · 面板：实色底 + 毛玻璃，字一定清楚
        //     · 表单自己的头部：标题 + 右上角的「建好 / 取消」
        adding && h(Overlay, {
          onClose: () => setAdding(false),
          maxWidth: '920px',
          title: '新建哨兵任务',
        },
          msg && msg.kind === 'bad' && h('div', {
            role: 'alert', style: { marginBottom: 12, padding: '9px 12px', borderRadius: 8,
              color: UI.color.bad.fg, background: UI.color.bad.bg,
              border: '1px solid ' + UI.color.bad.bd, fontSize: 13, lineHeight: 1.7 },
          }, '没有保存成功：' + msg.text),
          h(TaskForm, {
            mode: 'create',
            scriptList, modelList, modeList, workspaceList, channelOptions,
            busy: busy === 'create' ? 'busy' : '',
            onSubmit: async (patch) => {
              const ok = await send({ op: 'create', ...patch }, 'create');
              if (ok) {
                setAdding(false);
                setMsg({ kind: 'ok', text: patch.enabled === false ? '已建好，当前是暂停状态，不会自动运行。' : '已建好。到点会自动开新会话跑一遍。' });
              }
            },
            onCancel: () => setAdding(false),
          }),
        ),

        err && h('div', {
          style: Object.assign({ fontSize: 13, color: 'var(--dsw-alias-error-color, #f43146)',
                                 lineHeight: 1.7, marginBottom: 12 },
            cardStyle({ borderColor: 'var(--dsw-alias-error-color, #f43146)' })),
        }, '读取失败：' + err),

        !items && !err && h('div', { style: { fontSize: 13, opacity: 0.7 } }, '正在读取…'),

        items && items.length === 0 && !err && h('div', { style: { fontSize: 13, opacity: 0.7, lineHeight: 1.7 } },
          '还没有哨兵任务。点上面的「＋ 新建哨兵任务」建一条。'),

        // ⚠️ 2026-10-24 22:5x：**搜索没命中任何一条** ⇒ 给一句人话（别让boss对着空表发呆）
        hitIds && hitIds.length === 0 && !err && h('div', {
          style: { fontSize: 13, opacity: 0.75, lineHeight: 1.7, marginBottom: 12 },
        },
          '没有任务匹配「' + String(kw || '').trim() + '」'
          + (exact ? '（当前是「精确」：任务名或提示词要完全一致才命中）' : '（当前是「模糊」：词出现在任务名/提示词里就算命中）')
          + '。可以试试换个词，或把「精确」切回「模糊」。'),

        items && items.length > 0 && hitIds && hitIds.length === 0 && !err && null,

        items && items.length > 0 && h('div',
          { style: TABLE.shell },
          h('div', {
            style: { display: 'grid', gridTemplateColumns: UI.cols.task + ' ' + UI.cols.workspace + ' ' + UI.cols.state + ' ' + UI.cols.time + ' ' + UI.cols.next + ' ' + UI.cols.action + ' ' + UI.cols.channel + ' ' + UI.cols.model,
                     alignItems: 'center', gap: 10, padding: '0 16px 0 16px' },
          },
            h('span', { style: TABLE.head }, '任务'),
            // ⚠️ 2026-10-24 00:5x 加（boss：「每个 tab 页面里面，任务列后面加 1 个工作区列」）
            h('span', { style: TABLE.head }, '工作区'),
            // ⚠️ 2026-10-21 20:0x boss：「运行状态列放在任务列后面」
            h('span', { style: TABLE.head }, '运行状态'),
            // ⚠️ boss：「时刻那一列抬头叫『时间』，写的形式前面是时间/执行的频率/后面是修改按钮」
            h('span', { style: TABLE.head }, '时间'),
            h('span', { style: TABLE.head }, '下次运行'),
            // ⚠️ 2026-10-21 20:4x boss：「哨兵任务界面操作列放在主模型列前面」
            h('span', { style: TABLE.head }, '操作'),
            // ⚠️ 2026-11-21 加：推送通道列（boss：「每个任务推不同机器人通道」）
            h('span', { style: TABLE.head, title: '这条任务跑完/失败后，结果推到哪一档通道。点单元格里的下拉直接改，改完立刻生效。' }, '推送通道'),
            h('span', { style: TABLE.head }, '主模型'),
          ),
          h('div', { style: { maxHeight: 'calc(100vh - 360px)', minHeight: '200px',
                              overflowY: 'auto', overflowX: 'hidden' } },
            // ⚠️ 2026-10-24 22:5x：**渲染的是「筛选后」的列表**（hitIds 为 null = 没在搜 = 全显示）
            // ⚡ 按系统折叠分组（boss 2026-11-03：打了标签的二级折叠、默认折叠；没打的留一级平铺）。
            //   整段套一个 IIFE：renderTaskRow 定义 + 分组渲染都在里面，最后 return 分组数组。
            //   IIFE 函数体内放 const 是合法 JS（不是"JSX 里放裸 const"那种白屏错）。
            (() => {
              const renderTaskRow = (t, isLast, rowColor, isDisabled) => {
              const isTaskDisabled = isDisabled || t.enabled === false;
              const rowStyle = {
                display: 'grid',
                gridTemplateColumns: UI.cols.task + ' ' + UI.cols.workspace + ' ' + UI.cols.state + ' ' + UI.cols.time + ' ' + UI.cols.next + ' ' + UI.cols.action + ' ' + UI.cols.channel + ' ' + UI.cols.model,
                alignItems: 'center',
                gap: 10,
                fontSize: 13,
                ...TABLE.row,
                ...(isLast ? TABLE.rowLast : {}),
                ...(rowColor ? { borderLeft: '4px solid ' + rowColor } : {}),
                ...(isTaskDisabled ? { opacity: 0.5, background: 'rgba(127,127,127,.04)' } : {}),
                ':hover': isTaskDisabled ? {} : TABLE.hover,
              };
              const disabledTextStyle = isTaskDisabled ? { color: 'var(--dsw-alias-interface-primary-text-color, #9ca3af)' } : {};
              const disabledMutedStyle = isTaskDisabled ? { color: 'var(--dsw-alias-interface-primary-text-color, #9ca3af)', opacity: 0.6 } : {};
              return h('div', { key: t.id, style: rowStyle },
              h('span', { style: { ...TABLE.cell, overflow: 'hidden' } },
                // 任务名可点开：看详情 + 编辑（boss 2026-10-20：以前点不开）
                h('span', {
                  onClick: () => openDetail(t.id),
                  title: '点开看详情、改设置',
                  style: { fontSize: 13, display: 'block', fontWeight: 600, cursor: 'pointer',
                           overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                           ...disabledTextStyle },
                },
                  t.title || t.id,
                  // ⚠️ 2026-10-24 22:5x：**命中位置标签**（搜索时标出「为什么这条被搜出来」）。
                  //   没有它的话，boss会以为搜索"乱搜"（比如搜「体检」把「体检脚本巡检」也带出来）。
                  hitWhere && hitWhere[t.id] && h('span', {
                    style: { fontSize: 10.5, padding: '1px 6px', borderRadius: 999, marginLeft: 6,
                             fontWeight: 600, display: 'inline-block',
                             color: 'var(--dsw-alias-brand-primary, #2563eb)',
                             background: 'rgba(37,99,235,.1)',
                             border: '1px solid var(--dsw-alias-brand-primary, #2563eb)' },
                    title: '这一条是因为「' + hitWhere[t.id] + '」被搜出来的',
                  }, hitWhere[t.id]),
                  // 来源脚本（映射关系）：这个任务是哪个脚本的活
                  // ⚠️ boss 2026-10-22 21:05：「任务名称重复了，不需要写两遍。」
                  //   任务名**本来就是从脚本名带出来的**（建任务时选了脚本会自动带出），
                  //   所以很多任务的名字**跟脚本名一模一样** →
                  //   再写一个「← 脚本名」标签就成了一模一样的两遍。
                  // → **同名就不显示这个标签**；不同名才显示（这时候才有信息量）。
                  t.fromScript && t.fromScript !== (t.title || t.id) && h('span', {
                    style: { fontSize: 11, padding: '1px 6px', borderRadius: 999, marginLeft: 6,
                             fontWeight: 600, display: 'inline-block',
                             color: 'var(--dsw-alias-interface-primary-text-color, #6b7280)',
                             background: 'rgba(127,127,127,.12)' },
                    title: '对应的脚本：' + t.fromScript,
                  }, '← ' + t.fromScript),
                  // ⚠️⚠️ 2026-10-21 11:1x 撤掉这里的「未读」标签（boss：
                  //   「未读/已读不是应该在历史完成里面显示的吗？」）。
                  //   **未读/已看是「某一次运行」的状态**，属于「历史完成」那一页
                  //   （那边一行 = 一次运行，天然能标未读/已看）。
                  //   这一页一行 = **一条任务**（可以跑很多次），
                  //   在这儿挂「未读」既**含义不对**（到底是哪一次没看？），
                  //   又**误导**（26 条全标未读，看着像全都没看）。
                  //   → 撤掉。未读标记只在「历史完成」那一页显示。
                ),
                // ⚠️ 2026-10-21 19:5x **撤掉这里的「提示词摘要」**（boss：
                //   「任务的详细明细不用显示：应该是点击任务在里面可以看到，所以这里不需要了」）。
                //
                //   原来这里显示提示词前 60 个字 —— 但那一行**又长又密**，
                //   每条任务都糊一大段，把「这条任务叫什么、什么状态」的注意力抢走了。
                //   点任务名进去就能看全文（详情浮层里），列表页不该重复一遍。
                t.lastSkip && h('span', {
                  style: {
                    fontSize: 13, opacity: 0.75, display: 'block',
                    // 长文本**换行**，不撑破列宽（boss 2026-10-22 20:05 提的）
                    overflowWrap: 'anywhere', wordBreak: 'break-word', lineHeight: 1.5,
                  },
                  title: '上次跳过：' + t.lastSkip,
                }, '上次跳过：' + t.lastSkip),
                t.lastError && h('span', {
                  style: {
                    fontSize: 13, color: 'var(--dsw-alias-error-color, #f43146)',
                    overflowWrap: 'anywhere', wordBreak: 'break-word', lineHeight: 1.5,
                  },
                  title: '上次失败：' + t.lastError,
                }, '上次失败：' + t.lastError),
                 // ── ⚡ 合集选择器（boss 2026-11-03：任务可加入/移出合集）──
                 //   一条小下拉：显示这条当前在哪个合集（或「平铺」），改一下就移动。
                 (() => {
                   const cur = collectionOfTask(t.id);           // 当前所在合集（null=平铺）
                   const opts = [];
                   opts.push(h('option', { value: '' }, cur ? '↩ 移出（平铺）' : '— 平铺（没合集）'));
                   for (const c of collections) {
                     opts.push(h('option', { value: c.id }, (cur && cur.id === c.id ? '✓ ' : '') + c.name));
                   }
                   return h('select', {
                     value: cur ? cur.id : '',
                     disabled: collBusy,
                     title: '把这条任务放进哪个合集（选「移出」回到平铺清单）',
                     onChange: (e) => {
                       const v = e.target.value;
                       if (!v) {
                         if (cur) postCollection({ op: 'removeTask', id: cur.id, taskId: t.id });
                         return;
                       }
                       postCollection({ op: 'addTask', id: v, taskId: t.id });
                     },
                     style: { fontSize: 11.5, padding: '2px 6px', borderRadius: 6, marginTop: 4,
                              cursor: 'pointer', maxWidth: '100%',
                              border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                              background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)' },
                   }, opts);
                 })(),
              ),
              // ── 工作区（boss 2026-10-24：「任务列后面加 1 个工作区列」）──
              //   显示 <WORKSPACE_ROOT> 的一级目录名（研究/管理/生活事情），后端算好传过来。
              wsCell(t.workspace, t.workspacePath || t.cwd),
              // ── 运行状态（boss 2026-10-21 20:0x：「运行状态列放在任务列后面」）──
              //    → 现在紧跟「任务」列，一眼先看「这条活干成没有」
              //    → 原来它排在「下次运行」后面（boss看了说不对）
              //
              //   boss原话：「在我们画蓝色框的位置，加一个任务的运行状态：
              //     (a) 状态显示：标明是『今天已完成』、『中断』还是『失败』。
              //         一共三种状态，但只用写其中一种
              //     (b) 下次运营：只写时间，不要写『今天已跑』的状态」
              //
              //   三种状态怎么判（口径写死，别漂）：
              //     · **失败** —— 今天跑过、但最后那次是失败（`ok !== true`）
              //     · **中断** —— 今天跑过、但没跑完（`running` 为真，或今天有跑但没落账）
              //     · **今天已完成** —— 今天跑过且跑通了
              //     · 今天还没跑 → 显示「今天未跑」（**第四种，但boss要三种就够，**
              //        这里留一个中性文案，不标成失败 —— 没到点不等于出错）
              h('span', { style: { ...TABLE.cell } }, (() => {
                const st = taskRunState(t)
                return h('span', {
                  title: st.why,
                  style: {
                    display: 'inline-flex', alignItems: 'center', gap: 6,
                    fontSize: 11, fontWeight: 600, whiteSpace: 'nowrap',
                    color: st.color,
                  },
                },
                  // 小圆点：颜色一眼区分
                  h('span', {
                    style: { width: 6, height: 6, borderRadius: '50%',
                             background: st.color, flexShrink: 0 },
                  }),
                  st.text)
              })()),
              // 时刻：**有一个明确的「改」按钮**（boss 2026-10-21 11:1x：
              //   「哨兵任务里面时间给一个编辑按钮」——原来做成「点文字就能改」，
              //   boss**看不出来**能点，虚线下划线太隐晦 → 现在给真按钮）
              h('span', { style: { ...TABLE.cell } },
                editingTimeId === t.id
                  // ── 正在改时刻：直接一个输入框，回车/失焦就存 ──
                  ? h('span', { style: { display: 'flex', gap: 4, alignItems: 'center' } },
                    h('input', {
                      type: 'time',
                      value: timeDraft,
                      autoFocus: true,
                      onChange: (e) => setTimeDraft(e.target.value),
                      onKeyDown: (e) => {
                        if (e.key === 'Enter') { e.preventDefault(); commitTime(t); }
                        if (e.key === 'Escape') { e.preventDefault(); setEditingTimeId(''); }
                      },
                      onBlur: () => commitTime(t),
                      style: {
                        fontSize: 13, padding: '3px 6px', borderRadius: 6, width: '108px',
                        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.45))',
                        background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
                      },
                    }),
                    h('button', {
                      onClick: (e) => { e.stopPropagation(); commitTime(t); },
                      title: '存下这个时刻',
                      style: { fontSize: UI.fs.small, padding: '3px 9px', borderRadius: UI.r.sm, cursor: 'pointer',
                               border: '1px solid var(--dsw-alias-success-color, #0d9458)',
                               background: 'transparent', color: 'var(--dsw-alias-success-color, #0d9458)' },
                    }, '存'),
                    h('button', {
                      onClick: (e) => { e.stopPropagation(); setEditingTimeId(''); },
                      title: '不改了',
                      style: { fontSize: UI.fs.small, padding: '3px 9px', borderRadius: UI.r.sm, cursor: 'pointer',
                               border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                               background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)' },
                    }, '取消'),
                  )
                  // ── 没在改：**时间 / 频率 / 改按钮**（boss 2026-10-21 20:0x：
                  //   「时刻那一列抬头叫『时间』，写的形式前面是时间/执行的频率/后面是修改按钮」）
                  //
                  //   原来：时间 + 改按钮 挤在**第一行**，频率「每天」孤零零挂在**第二行**。
                  //   现在：三样**排成一行** —— 时间、频率、改按钮，从左到右，符合阅读顺序。
                  : h('span', { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flexWrap: 'wrap' } },
                    // ① 时间（区间/间隔型显示完整区间）
                    h('span', { style: { fontSize: 13, opacity: 0.85, whiteSpace: 'nowrap' } },
                      t.runKind === 'range'
                        ? ((t.timeFrom || t.at || '--:--') + '–' + (t.timeTo || '--:--'))
                        : (t.at || '—')),
                    // ② 频率（每天 / 交易日 / 每 N 分 …）
                    //    ⚠️ **不能 nowrap**（boss 2026-10-22 20:05 提的）：
                    //    「仅1月、4月、7月9-23月0-8月1号」这种按月选日的说明很长，
                    //    nowrap 会撑破列宽、**压到「下次运行」那一列上**（看着两列文字叠一起）。
                    //    → 允许换行 + 超出省略（完整内容在 title 里）。
                    h('span', {
                      style: {
                        fontSize: 11, opacity: 0.6, minWidth: 0,
                        overflowWrap: 'anywhere', wordBreak: 'break-word',
                        lineHeight: 1.5,
                      },
                      title: t.modeText || '',
                    },
                      t.runKind === 'range'
                        ? ('每 ' + (t.intervalMinutes || 0) + ' 分')
                        : t.runKind === 'interval'
                          ? ('每 ' + (t.intervalMinutes || 0) + ' 分')
                          : (t.modeText || '每天')),
                    // ③ 改按钮（放在最后）
                    h('button', {
                      onClick: (e) => {
                        e.stopPropagation();
                        setEditingTimeId(t.id);
                        setTimeDraft(t.at || '09:00');
                      },
                      title: t.runKind && t.runKind !== 'daily'
                        ? '这条是「' + (t.runKind === 'range' ? '区间' : '间隔')
                          + '」型，有两个时间点，得在详情里改（点任务名 → 编辑）'
                        : '改这条任务的运行时刻',
                      style: {
                        fontSize: 11, padding: '1px 7px', borderRadius: 6, cursor: 'pointer',
                        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                        background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
                        flexShrink: 0,
                      },
                    }, '改'),
                  ),
              ),
              // 下次运行：**只写时间**（boss 2026-10-21 19:5x：
              //   「下次运营：只写时间，不要写『今天已跑』的状态」）
              //   原来这里第二行挂「今天已跑 / 上次 xx:xx」，那是**运行状态**，
              //   属于新增的「运行状态」列，不该混在这一列里。
              h('span', { style: { ...TABLE.cell } },
                h('span', { style: { fontSize: 12, opacity: 0.8, whiteSpace: 'nowrap', display: 'block' } },
                  t.nextRun ? t.nextRun.slice(5) : '—'),
              ),

              // ── 操作列（boss 2026-10-21 20:4x：「哨兵任务界面操作列放在主模型列前面」）──
              //   ⚠️ 这一轮我第一次改的时候**把界面改成白屏了**（boss报「点击打不开，界面全白」）。
              //      病根：我用字符串切割搬这两块，锚点 `            )),` 在文件里出现 **4 次**，
              //      切在了中间 → 截断了 h(...) 调用 → React 渲染崩 → 白屏。
              //      **教训：搬整块代码不能用"找结尾锚点"的切法**，要用整段精确替换。
              h('span', { style: { display: 'flex', gap: 6 } },
                h('button', {
                  disabled: busy !== '',
                  onClick: async () => {
                    const ok = await send({ op: 'runNow', id: t.id }, 'run:' + t.id);
                    if (ok) setMsg({ kind: 'ok', text: '已启动一次执行；结果以「历史完成」的记录为准。' });
                  },
                  // 悬浮才说明这个按钮干嘛（boss 2026-10-24：详细介绍藏起来、悬浮才出）
                  title: '立刻跑一遍：现在开一个新会话把这条任务跑一次，不用等定时',
                  style: { ...btn, fontSize: 12, padding: '3px 9px', borderRadius: 6 },
                }, busy === 'run:' + t.id ? '跑着…' : '立刻跑'),
                // 开关（boss 2026-10-20 定：所有任务开关都改成绿白胶囊滑块）
                h(TaskSwitch, {
                  on: t.enabled !== false,
                  busy: busy === 'toggle:' + t.id,
                  title: t.enabled === false ? '现在是停用状态，点一下启用' : '现在是启用状态，点一下停用',
                  onToggle: () => send({ op: 'toggle', id: t.id, enabled: t.enabled === false }, 'toggle:' + t.id),
                }),
                h('button', {
                  disabled: busy !== '',
                  onClick: () => send({ op: 'delete', id: t.id }, 'del:' + t.id),
                  title: '删除这条任务：先送进任务回收站（30 天内可恢复），再删掉',
                  style: { ...btn, fontSize: 12, padding: '3px 9px', borderRadius: 6,
                           borderColor: 'var(--dsw-alias-warning-color, #e8862c)',
                           color: 'var(--dsw-alias-warning-color, #e8862c)' },
                }, '删除')),
              // ⚠️ 2026-11-21 加：**推送通道列**（boss：「每个任务推不同机器人通道」）
              // ⚠️ 2026-11-30 boss：「两个下拉窗：推送通道1 + 推送通道2，地址不能重复」
              //   ⇒ 两个独立下拉，选了通道就推送，没选就不推。
              //   ⇒ 两个胶囊（摘要 / MD 文档）：选了通道但没选胶囊 ⇒ 推「任务名，任务已完成」
              h('span', { style: { ...TABLE.cell, display: 'flex', flexDirection: 'column', gap: 3 } },
                // ── 推送通道1 ──
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 3 } },
                  h('span', { style: { fontSize: 10, opacity: 0.6, whiteSpace: 'nowrap' } }, '通道1'),
                  h('select', {
                    value: (t.pushChannels || [])[0] || '',
                    disabled: busy !== '',
                    title: '选一个通道推送；不选＝这条通道不推',
                    onChange: async (e) => {
                      const v = e.target.value;
                      const arr = (t.pushChannels || []).slice();
                      arr[0] = v;
                      // 去重：通道2不能跟通道1选同一个
                      if (v && arr[1] === v) { setMsg({ kind: 'bad', text: '两个通道不能选同一个' }); return; }
                      const ok = await send({ op: 'update', id: t.id, pushChannels: arr }, 'ch:' + t.id);
                      if (ok) setMsg({ kind: 'ok', text: v ? ('通道1 → ' + (channelNote(v) || v.toUpperCase())) : '通道1 不推送' });
                    },
                    style: {
                      ...UI.field, fontSize: 11, padding: '1px 4px', width: '100%',
                      cursor: 'pointer', minHeight: 22,
                      // ⚠️ 2026-11-30 23:4x boss：选了的通道要高亮，没选就白色——一眼看出选没选
                      border: '1px solid ' + (((t.pushChannels || [])[0])
                        ? 'var(--dsw-alias-success-color, #2da44e)'
                        : 'var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.35))'),
                      background: ((t.pushChannels || [])[0]) ? 'rgba(45,164,78,.12)' : 'transparent',
                      color: ((t.pushChannels || [])[0]) ? 'var(--dsw-alias-success-color, #2da44e)' : 'inherit',
                      fontWeight: ((t.pushChannels || [])[0]) ? 700 : 400,
                    },
                  },
                    h('option', { value: '' }, '不推'),
                    (channelOptions || []).map((c) => h('option', { key: c.name, value: c.name },
                      (c.note ? (c.label + ' · ' + c.note) : c.label) + (c.has ? '' : '（没填地址）'))),
                  ),
                ),
                // ── 推送通道2 ──
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 3 } },
                  h('span', { style: { fontSize: 10, opacity: 0.6, whiteSpace: 'nowrap' } }, '通道2'),
                  h('select', {
                    value: (t.pushChannels || [])[1] || '',
                    disabled: busy !== '',
                    title: '选一个通道推送；不选＝这条通道不推',
                    onChange: async (e) => {
                      const v = e.target.value;
                      const arr = (t.pushChannels || []).slice();
                      arr[1] = v;
                      // 去重：通道1不能跟通道2选同一个
                      if (v && arr[0] === v) { setMsg({ kind: 'bad', text: '两个通道不能选同一个' }); return; }
                      const ok = await send({ op: 'update', id: t.id, pushChannels: arr }, 'ch:' + t.id);
                      if (ok) setMsg({ kind: 'ok', text: v ? ('通道2 → ' + (channelNote(v) || v.toUpperCase())) : '通道2 不推送' });
                    },
                    style: {
                      ...UI.field, fontSize: 11, padding: '1px 4px', width: '100%',
                      cursor: 'pointer', minHeight: 22,
                      // ⚠️ 2026-11-30 23:4x boss：选了的通道要高亮，没选就白色——一眼看出选没选
                      border: '1px solid ' + (((t.pushChannels || [])[1])
                        ? 'var(--dsw-alias-success-color, #2da44e)'
                        : 'var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.35))'),
                      background: ((t.pushChannels || [])[1]) ? 'rgba(45,164,78,.12)' : 'transparent',
                      color: ((t.pushChannels || [])[1]) ? 'var(--dsw-alias-success-color, #2da44e)' : 'inherit',
                      fontWeight: ((t.pushChannels || [])[1]) ? 700 : 400,
                    },
                  },
                    h('option', { value: '' }, '不推'),
                    (channelOptions || []).map((c) => h('option', { key: c.name, value: c.name },
                      (c.note ? (c.label + ' · ' + c.note) : c.label) + (c.has ? '' : '（没填地址）'))),
                  ),
                ),
                // ── 两个胶囊：控制推送内容类型 ──
                h('div', { style: { display: 'flex', gap: 3 } },
                  // 胶囊：摘要
                  h('button', {
                    type: 'button',
                    disabled: busy !== '',
                    title: '点一下开/关：推不推摘要（结果/时间/会话/说明）。不选＝只推「任务名，任务已完成」',
                    onClick: async () => {
                      const cur = !!t.pushSummary;
                      const ok = await send({ op: 'update', id: t.id, pushSummary: !cur }, 'ps:' + t.id);
                      if (ok) setMsg({ kind: 'ok', text: !cur ? '已开启摘要推送' : '已关闭摘要推送' });
                    },
                    style: {
                      fontSize: 10, padding: '1px 6px', borderRadius: 999, cursor: busy ? 'wait' : 'pointer',
                      border: '1px solid ' + (t.pushSummary
                        ? 'var(--dsw-alias-success-color, #2da44e)'
                        : 'rgba(127,127,127,.35)'),
                      background: t.pushSummary
                        ? 'var(--dsw-alias-success-color, #2da44e)'
                        : 'transparent',
                      color: t.pushSummary ? '#fff' : 'var(--dsw-alias-body-text-color, inherit)',
                      fontWeight: 600, lineHeight: 1.4, whiteSpace: 'nowrap',
                    },
                  }, '摘要'),
                  // 胶囊：MD 详细文档
                  h('button', {
                    type: 'button',
                    disabled: busy !== '',
                    title: '点一下开/关：推不推 MD 详细文档（产出文件内容）',
                    onClick: async () => {
                      const cur = !!t.pushDetail;
                      const ok = await send({ op: 'update', id: t.id, pushDetail: !cur }, 'pd:' + t.id);
                      if (ok) setMsg({ kind: 'ok', text: !cur ? '已开启 MD 文档推送' : '已关闭 MD 文档推送' });
                    },
                    style: {
                      fontSize: 10, padding: '1px 6px', borderRadius: 999, cursor: busy ? 'wait' : 'pointer',
                      border: '1px solid ' + (t.pushDetail
                        ? 'var(--dsw-alias-success-color, #2da44e)'
                        : 'rgba(127,127,127,.35)'),
                      background: t.pushDetail
                        ? 'var(--dsw-alias-success-color, #2da44e)'
                        : 'transparent',
                      color: t.pushDetail ? '#fff' : 'var(--dsw-alias-body-text-color, inherit)',
                      fontWeight: 600, lineHeight: 1.4, whiteSpace: 'nowrap',
                    },
                  }, 'MD 文档'),
                ),
              ),
              // 主模型：留空 = 用全局备用链（限流了自动换下一个）
              // ⚠️ 2026-10-22 01:05 加（boss反馈「备用的模型没起作用」查出来的）：
              //   以前这里只显示「N 个备用」，**看不出这条任务实际会用哪个模型**。
              //   而实际上没配主模型时，跑的是 **DSH 默认模型**（不是备用链第一位）。
              //   ⇒ 现在把「实际会用哪个」显式写出来，并把「走默认模型」标出来（假绿防护）。
              h('span', null,
                h('select', {
                  value: t.modelId || '',
                  disabled: busy !== '',
                  title: t.model
                    ? ('当前主模型：' + t.model + '｜备用链：' + (t.fallbacks || []).join(' → '))
                    : '没单独指定主模型，实际会用 DSH 默认模型（限流了自动换备用）',
                  onChange: (e) => send({ op: 'update', id: t.id, model: e.target.value }, 'model:' + t.id),
                  style: { width: '100%', fontSize: 13, padding: '4px 6px', borderRadius: 6,
                           cursor: 'pointer',
                           border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                           background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)' },
                },
                  h('option', { value: '' }, '— 没指定主模型 —'),
                  modelList.map((m) => h('option', { key: m.id, value: m.id }, m.label)),
                ),
                h('span', { style: { fontSize: 11, opacity: 0.55, display: 'block', marginTop: 2 } },
                  (t.fallbacks || []).length + ' 个备用'),
                // ⚠️ 实际用哪个模型（这条最重要：以前完全看不见）
                h('span', {
                  style: {
                    fontSize: 11, display: 'block', marginTop: 3, lineHeight: 1.5,
                    color: t.usingDefaultModel
                      ? 'var(--dsw-alias-warning-color, #e8862c)'
                      : 'var(--dsw-alias-success-color, #0d9458)',
                  },
                  title: t.usingDefaultModel
                    ? ('这条没配主模型 → 实际用 DSH 默认模型：' + (t.defaultModelLabel || ''))
                    : ('实际用主模型：' + (t.primaryModelLabel || '')),
                },
                  t.usingDefaultModel
                    ? '实际：DSH 默认模型'
                    : (t.globalPrimaryLabel
                        ? '实际：全局主模型 ' + t.globalPrimaryLabel
                        : '实际：' + (t.primaryModelLabel || '主模型')),
                ),
                // 上次实际跑了哪个模型（跑完才知道）
                t.lastUsedModel
                  ? h('span', {
                      style: { fontSize: 11, opacity: 0.6, display: 'block', marginTop: 1 },
                      title: '上次这条任务实际用的模型'
                        + (t.modelTried && t.modelTried.length > 1
                          ? '（试过：' + t.modelTried.join(' → ') + '）' : ''),
                    }, '上次用的：' + t.lastUsedModel)
                  : null,
              ));
             };
              // ── 分组渲染：一级平铺（没打标签的 flatItems）在前，二级折叠组（打了标签的）在后 ──
              //   boss 2026-11-03 口径：「打了的在二级显示，没打的在一级显示。」默认折叠。
              // 合集配色板：7 色轮换，每个合集一色（彩条 + 名字同色）
              const COLLECTION_COLORS = ['#2563eb', '#0d9458', '#e8862c', '#8b5cf6', '#0891b2', '#f43146', '#a16207'];
              /**
       * 将任务分为启用和停用两组（boss 2026-11-22：暂停使用的任务在最下面灰色显示，不管有没有合集）
       * 启用的任务：按原逻辑显示（合集分组 + 平铺）
       * 停用的任务：全部汇总到最后，灰色显示
       */
      // 把 groups 和 flatItems 里的任务按 enabled 分组
      const enabledGroups = [];
      const disabledGroups = [];
      for (const grp of groups) {
        const enabledList = grp.list.filter((t) => t.enabled !== false);
        const disabledList = grp.list.filter((t) => t.enabled === false);
        if (enabledList.length) enabledGroups.push({ ...grp, list: enabledList });
        if (disabledList.length) disabledGroups.push({ ...grp, list: disabledList });
      }
      const enabledFlat = flatItems.filter((t) => t.enabled !== false);
      const disabledFlat = flatItems.filter((t) => t.enabled === false);
      // 汇总所有停用任务
      const allDisabledTasks = [...disabledFlat, ...disabledGroups.flatMap((g) => g.list)];
      // 汇总所有启用任务的 groups/flat
      const activeGroups = enabledGroups;
      const activeFlat = enabledFlat;

      return [
        // ⓪ ＋ 新建合集（放在清单最上面，一眼能看到；点了出内联输入框）
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8,
                            padding: '4px 16px 10px 16px', flexWrap: 'wrap' } },
          collMsg && h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-error-color, #f43146)' } },
            collMsg.text),
          collBusy && h('span', { style: { fontSize: 12, opacity: 0.6 } }, '处理中…'),
          newCollOpen
            ? [
                h('input', {
                  value: newCollName,
                  autoFocus: true,
                  placeholder: '合集名称，如：晨报系统',
                  onChange: (e) => setNewCollName(e.target.value),
                  onKeyDown: (e) => {
                    if (e.key === 'Enter') { e.preventDefault(); if (newCollName.trim()) postCollection({ op: 'create', name: newCollName.trim() }).then((ok) => { if (ok) { setNewCollOpen(false); setNewCollName(''); } }); }
                    if (e.key === 'Escape') { e.preventDefault(); setNewCollOpen(false); setNewCollName(''); }
                  },
                  style: { fontSize: 13, padding: '5px 9px', borderRadius: 6, width: '220px',
                           border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.45))',
                           background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)' },
                }),
                h('button', {
                  disabled: collBusy || !newCollName.trim(),
                  onClick: () => postCollection({ op: 'create', name: newCollName.trim() }).then((ok) => { if (ok) { setNewCollOpen(false); setNewCollName(''); } }),
                  style: { ...btn, fontSize: 12, padding: '4px 10px', borderRadius: 6,
                           borderColor: 'var(--dsw-alias-success-color, #0d9458)',
                           color: 'var(--dsw-alias-success-color, #0d9458)' },
                }, '确定'),
                h('button', {
                  onClick: () => { setNewCollOpen(false); setNewCollName(''); },
                  style: { ...btn, fontSize: 12, padding: '4px 10px', borderRadius: 6 },
                }, '取消'),
              ]
            : h('button', {
                onClick: () => { setNewCollOpen(true); setNewCollName(''); },
                title: '新建一个合集：把相关任务放在一起方便查询',
                style: { ...btn, fontSize: 12.5, padding: '5px 12px', borderRadius: 6,
                         fontWeight: 600,
                         borderColor: 'var(--dsw-alias-brand-primary, #2563eb)',
                         color: 'var(--dsw-alias-brand-primary, #2563eb)' },
              }, '＋ 新建合集'),
        ),
        // ① 启用中的任务：合集分组（二级折叠）
        ...activeGroups.map((grp, gi) => {
          const open = groupOpen(grp.id);   // ⚠️ 用 grp.id（跟下面 onClick 的 toggleSystem(grp.id) 对齐；用 name 会导致点了不展开）
          const n = grp.list.length;
          return h('div', { key: grp.id, marginBottom: 4 },
            // ── 组头：改名中 ⇒ 显示内联输入框；否则 ▶ + 名字 + 条数 + 改名/删除按钮 ──
            collRenamingId === grp.id
              ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 8,
                                    padding: '6px 16px', flexWrap: 'wrap',
                                    background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.08))',
                                    borderRadius: 8 } },
                  h('input', {
                    value: collRenameDraft,
                    autoFocus: true,
                    onChange: (e) => setCollRenameDraft(e.target.value),
                    onKeyDown: (e) => {
                      if (e.key === 'Enter') { e.preventDefault(); if (collRenameDraft.trim()) postCollection({ op: 'rename', id: grp.id, name: collRenameDraft.trim() }).then((ok) => { if (ok) setCollRenamingId(''); }); }
                      if (e.key === 'Escape') { e.preventDefault(); setCollRenamingId(''); }
                    },
                    style: { fontSize: 12.5, fontWeight: 700, padding: '4px 9px', borderRadius: 6, width: '200px',
                             border: '1px solid var(--dsw-alias-brand-primary, #2563eb)',
                             background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)' },
                  }),
                  h('button', {
                    disabled: collBusy || !collRenameDraft.trim(),
                    onClick: () => postCollection({ op: 'rename', id: grp.id, name: collRenameDraft.trim() }).then((ok) => { if (ok) setCollRenamingId(''); }),
                    style: { ...btn, fontSize: 12, padding: '4px 10px', borderRadius: 6,
                             borderColor: 'var(--dsw-alias-success-color, #0d9458)',
                             color: 'var(--dsw-alias-success-color, #0d9458)' },
                  }, '确定'),
                  h('button', {
                    onClick: () => setCollRenamingId(''),
                    style: { ...btn, fontSize: 12, padding: '4px 10px', borderRadius: 6 },
                  }, '取消'),
                )
              : h('div', {
                  // 组头：▶ 箭头 + 系统名 + 条数徽章 + 改名/删除 + 提示；点整行折叠/展开
                  onClick: () => toggleSystem(grp.id),
                  title: open
                    ? ('点一下折叠「' + grp.name + '」（当前展开 ' + n + ' 条）')
                    : ('点一下展开「' + grp.name + '」（共 ' + n + ' 条任务）'),
                  style: { display: 'flex', alignItems: 'center', gap: 8,
                           padding: '6px 12px 6px 14px', cursor: 'pointer', userSelect: 'none',
                           fontSize: 12.5, fontWeight: 700,
                           background: hexToRgba(grp.color, 0.14),
                           borderLeft: '5px solid ' + (grp.color || '#2563eb'),
                           borderRadius: 8 },
                },
                  h('span', { style: { fontSize: 10, opacity: 0.6, width: 12, display: 'inline-block',
                                       transform: open ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform .12s' } }, '▶'),
                  h('span', { style: { color: grp.color || '#2563eb', fontWeight: 800, letterSpacing: '.3px' } }, grp.name),
                  h('span', { style: { fontSize: 11, padding: '2px 9px', borderRadius: 999,
                                       fontWeight: 800,
                                       color: '#fff',
                                       background: grp.color || '#2563eb' } }, String(n)),
                  // ── 编辑按钮：改名 ✏️ / 删除 🗑（stopPropagation 防误触折叠）──
                  h('span', { style: { display: 'flex', gap: 5, marginLeft: '6px', alignItems: 'center' } },
                    h('button', {
                      disabled: collBusy,
                      onClick: (e) => { e.stopPropagation(); setCollRenamingId(grp.id); setCollRenameDraft(grp.name); },
                      title: '改这个合集的名字',
                      style: { ...btn, fontSize: 11, padding: '2px 8px', borderRadius: 6 },
                    }, '✏️ 改名'),
                    h('button', {
                      disabled: collBusy,
                      onClick: (e) => {
                        e.stopPropagation();
                        // 删合集：任务不删，只是回到一级平铺（给个确认防误删）
                        if (!window.confirm('删除合集「' + grp.name + '」？\n（里面的任务不会被删，会回到下面的平铺清单）')) return;
                        postCollection({ op: 'delete', id: grp.id });
                      },
                      title: '删除这个合集（任务保留，回到平铺清单）',
                      style: { ...btn, fontSize: 11, padding: '2px 8px', borderRadius: 6,
                               borderColor: 'var(--dsw-alias-warning-color, #e8862c)',
                               color: 'var(--dsw-alias-warning-color, #e8862c)' },
                    }, '🗑 删除'),
                    
                  ),
                ),
            // 组内任务行：展开才渲染（折叠时不画 ⇒ 轻）；搜索时 groupOpen 恒 true 不藏结果
            open && grp.list.map((t, i) => renderTaskRow(t, i === n - 1, grp.color)),
          );
        }),
        // ② 启用中的任务：一级平铺（没打标签的散任务）
        ...activeFlat.map((t, i) => renderTaskRow(t, i === activeFlat.length - 1)),
        // ③ ⚡ 停用的任务：统一放在最下面，灰色显示（不管有没有合集）
        allDisabledTasks.length > 0 && h('div', { style: { marginTop: 16, paddingTop: 12, borderTop: '1px dashed var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.35))' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '4px 16px 10px' } },
            h('span', { style: { fontSize: 12, fontWeight: 700, letterSpacing: '.3px', opacity: 0.75 } }, '已停用的任务（共 ' + allDisabledTasks.length + ' 条，点开关可重新启用）'),
          ),
          allDisabledTasks.map((t, i) => renderTaskRow(t, i === allDisabledTasks.length - 1, undefined, true)),
        ),
      ];
            })()  // ← 关 IIFE，滚动容器的 children 就是这里的平铺+分组结果
          ),
        ),

        // ── 详情：点开某一条时**浮在列表上面**（看内容 + 改设置）──────
        // boss 2026-10-21：「点击任务后，要能够显示详细内容并支持编辑相关内容。
        //   目前这些内容是看不到的，**可能是因为放在了最下面，已经到屏幕外面被挡住了**。」
        //
        // ⚠️ 原来这个面板是**排在任务列表下面**的（第 1511 行那个 h('div')），
        //    任务一多（现在 25 条）它就被顶到屏幕外 —— boss点了任务「什么反应都没有」，
        //    其实是**面板在下面，看不见**。
        //    修法：改成 fixed 浮层，盖在列表上面，打开就能看见；ESC 也能关。
        //
        // ⚠️⚠️ 2026-10-21 10:3x 再修：底色改**毛玻璃 + 实色面板**（boss：
        //    「弹出的窗口就不要再用透明度了，改用毛玻璃状态，否则里面的文字信息全部都看不清楚」）。
        //
        //   【根因：不是皮肤插件冲突，是浮层本身当时没按 DSH 的规矩做】
        //   我原来写的：遮罩 `rgba(0,0,0,.45)`（半透明黑）＋ 面板用 cardStyle 的
        //   **半透明**背景（`--dsw-alias-interface-secondary-background-color`，
        //   fallback 是 `rgba(127,127,127,.06)`）→ **背后的任务列表直接透上来，
        //   字全糊了**。10-19 换肤插件把 `--dsw-mask-blur` 开了 blur(28px)，
        //   但**那只作用于用这个 token 的元素**（设置页/菜单的遮罩），
        //   **我自己写的浮层压根没引用它** → 跟皮肤插件没关系。
        //
        //   【正解：照 DSH 原生浮层那套做】（app.asar 里扒出来的）
        //     · 遮罩：background 用 `--dsw-alias-bg-mask-1`（实色遮罩）
        //              + backdrop-filter 用 `--dsw-mask-blur`（**毛玻璃**）
        //     · 面板：background 用 `--dsw-alias-bg-layer-2`（**实色**）
        //   这样**遮罩那层是毛玻璃、面板那层是实底**，字一定清楚。
        //
        //   面板底色为什么不用 cardStyle：cardStyle 是给**列表里的卡片**用的
        //   （半透明 + 描边，浮在背景上好看），但浮层要的是「字能看清」——
        //   **实色底是硬保证，毛玻璃是加分项**。
        openId && h('div', {
          className: 'sentinel-overlay',
          style: {
            position: 'fixed', inset: 0, zIndex: 1000,
            // 遮罩：**实色打底 + 毛玻璃**（boss 2026-10-22 20:26 提的
            //   「注意背后的透明度，不要出现过于透明的情况，可以用毛玻璃效果来做背景」）
            background: 'var(--dsw-alias-bg-mask-1, rgba(24,26,32,.62))',
            backdropFilter: 'var(--dsw-mask-blur, blur(30px) saturate(1.6))',
            WebkitBackdropFilter: 'var(--dsw-mask-blur, blur(30px) saturate(1.6))',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            padding: '24px', boxSizing: 'border-box',
          },
          onClick: (e) => {
            // 点遮罩（不是点面板本身）才关
            if (e.target === e.currentTarget) { setOpenId(''); setDetail(null); }
          },
        },
          h('div', {
            className: 'sentinel-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': '哨兵任务详情',
            style: {
              width: '100%', maxWidth: '860px', maxHeight: '86vh', overflowY: 'auto',
              boxSizing: 'border-box',
              // 面板：**实色底**（字一定清楚）＋ 毛玻璃（透出底下一层，视觉上不呆板）
              background: 'var(--dsw-alias-bg-layer-2, #ffffff)',
              backdropFilter: 'var(--dsw-menu-backdrop-filter, blur(40px) saturate(150%))',
              WebkitBackdropFilter: 'var(--dsw-menu-backdrop-filter, blur(40px) saturate(150%))',
              border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.16))',
              borderRadius: 16,
              padding: '20px 22px',
              // 浮层上要能滚 → 滚动条用应用那套变量（换肤插件会染红，这里只定宽度）
              '--dsh-scrollbar-thumb': 'var(--dsw-alias-scrollbar-bg-l2)',
              '--dsh-scrollbar-thumb-hover': 'var(--dsw-alias-scrollbar-hover-l2)',
              boxShadow: 'var(--dsw-elevation-prominent, 0 18px 60px rgba(0,0,0,.35))',
            },
            onClick: (e) => e.stopPropagation(),
          },
            detailErr
              ? h('div', { style: { fontSize: 13, color: 'var(--dsw-alias-error-color, #f43146)' } },
                  '读不到详情：' + detailErr)
              : !detail
                ? h('div', { style: { fontSize: 13, opacity: 0.7 } }, '正在读取详情…')
                : editing
                // ── 编辑中：用同一个表单组件 ──
                ? h('div', null,
                  msg && msg.kind === 'bad' && h('div', {
                    role: 'alert', style: { marginBottom: 12, padding: '9px 12px', borderRadius: 8,
                      color: UI.color.bad.fg, background: UI.color.bad.bg,
                      border: '1px solid ' + UI.color.bad.bd, fontSize: 13, lineHeight: 1.7 },
                  }, '没有保存成功：' + msg.text),
                  // ⚠️ 原来这里有一行「改这条任务：xxx」的标题，
                  //    现在 TaskForm 自己有头部（标题 + 右上角按钮），
                  //    **重复了** → 这里去掉，标题交给表单的头部显示。
                  h(TaskForm, {
                    mode: 'edit',
                    initial: {
                      title: detail.title || detail.id,
                      enabled: detail.enabled !== false,
                      prompt: detail.prompt || '',
                      at: detail.at || '09:00',
                      cwd: detail.cwd || '',
                      model: detail.modelId || '',
                      fromScript: detail.fromScript || '',
                      runKind: detail.runKind || 'daily',
                      timeFrom: detail.timeFrom || detail.at || '09:00',
                      timeTo: detail.timeTo || '15:00',
                      intervalMinutes: detail.intervalMinutes || 60,
                      skipLunch: detail.skipLunch === true,
                      mode: detail.mode || 'once',  // ⚠️ 2026-11-30：老任务没存 mode 时，兜底一次性（与 modeOf 同口径）
                      // ⚠️ 2026-10-24 补：日期模式各自的字段**必须带进编辑表单**。
                      //   之前一个都没带 ⇒ 编辑一条「按月选日 / 自定义星期几」的任务时，
                      //   表单里那两档是空的 ⇒ boss改一下别的字段就会**把日期设置抹掉**。
                      weekdays: Array.isArray(detail.weekdays) ? detail.weekdays : [],
                      months: Array.isArray(detail.months) ? detail.months : [],
                      monthDays: Array.isArray(detail.monthDays) ? detail.monthDays : [],
                      // ⚠️ 2026-11-06 加：年份必须带进编辑表单，
                      //   不带的话boss改一下别的字段就会**把「只跑那一年」抹掉**（跟 10-24 那次 onDate 同一类坑）。
                      year: detail.year == null ? '' : String(detail.year),
                      lunarMonth: detail.lunarMonth || 1,
                      lunarDay: detail.lunarDay || 1,
                      onceDate: detail.onceDate || '',
                      onDate: detail.onDate || '',
                      // ⚠️ 2026-12-02 加：「每隔 N 天」两个字段必须带进编辑表单
                      //   （不带的话改别的字段一保存就把 N / 算起日抹掉——跟 10-24 那次 onDate 同一个坑）
                      everyDays: detail.everyDays ? Number(detail.everyDays) : 3,
                      anchorDate: detail.anchorDate || (() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) })(),
                      kind: detail.kind || '',
                      // ⚠️ 2026-11-21 加：编辑时要把推送通道带进表单
                      // ⚠️ 2026-11-30 改：带多选通道数组
                      pushChannels: Array.isArray(detail.pushChannels) ? detail.pushChannels : (detail.pushChannel ? [detail.pushChannel] : []),
                      // ⚠️ 2026-11-30 加：推送内容类型也要带进表单
                      pushSummary: !!detail.pushSummary,
                      pushDetail: !!detail.pushDetail,
                      times: Array.isArray(detail.times) ? detail.times.slice() : [],
                    },
                    scriptList, modelList, modeList, workspaceList, channelOptions,
                    busy: busy === 'edit' ? 'busy' : '',
                    onSubmit: saveEdit,
                    onCancel: () => setEditing(false),
                  }),
                  // ⚠️ 原来这里有一整块「会话名 + 改会话名按钮」（在**左下**）。
                  //    boss 2026-10-22 20:45 提的：
                  //      「把『改任务名』的按钮放在上面，并且支持改变」
                  //    → 这块**整个挪到详情面板的右上角**去了（下面 `renaming` 那块），
                  //      **这里不再重复一份**。
                )
                // ── 只看：详细清单 ──
                : h('div', null,
                  // 头部：标题 + 说明 + 右上角按钮（**编辑 / 关闭**）
                  // （boss 2026-10-22 20:26：按钮该在右上角，不在左下）
                  h('div', {
                    style: {
                      display: 'flex', alignItems: 'flex-start', gap: 12,
                      marginBottom: 16, paddingBottom: 14,
                      borderBottom: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.14))',
                    },
                  },
                    h('div', { style: { minWidth: 0, flex: 1 } },
                      h('div', { style: { fontSize: 15, fontWeight: 700, letterSpacing: '.2px' } },
                        detail.title || detail.id),
                      h('div', { style: { fontSize: 12, opacity: 0.65, marginTop: 3, lineHeight: 1.7 } },
                        [detail.scheduleText, detail.modeText].filter(Boolean).join('　·　') || '　'),
                    ),
                    h('div', { style: { display: 'flex', gap: 8, flexShrink: 0, alignItems: 'center' } },
                      // ⚠️ 2026-10-21 15:2x boss：「这里应该合并，为一个按钮是编辑。」
                      //   原来两个按钮：「会话改名」+「改这条」→ 并排看着挤、也不知道谁管谁。
                      //   现在**合并成一个「编辑」**：
                      //     · 点「编辑」→ 进编辑态（改任务设置：名字/时刻/提示词/模型/目录…）
                      //     · 编辑态里**同时**有「改会话名」这一项（会话名也是这条任务的一部分）
                      //   → 一件事一个入口，不用猜哪个按钮干什么。
                      //
                      // ⚠️ 2026-10-22 20:45 boss：「把『改任务名』的按钮放在上面，并且支持改变」
                      //   → 「改会话名」**从左下挪到右上角**（就在「编辑」左边），
                      //     而且**能自己填新名字**（原来只能一键改成任务名）。
                      h('button', {
                        onClick: () => {
                          setRenaming((v) => !v);
                          setRenameDraft(detail.title || detail.id || '');
                        },
                        title: '把这条任务跑过的会话改名（可以填新的名字）',
                        style: { ...btn, fontSize: 12, fontWeight: renaming ? 600 : 400, whiteSpace: 'nowrap' },
                      }, renaming ? '取消改名' : '改会话名'),
                      h('button', {
                        onClick: () => setEditing(true),
                        title: '改这条任务的设置（名字、时刻、提示词、模型、目录…）',
                        style: { ...btn, fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' },
                      }, '编辑'),
                      h('button', {
                        onClick: () => { setOpenId(''); setDetail(null); setEditing(false); setRenaming(false); },
                        title: '关掉这个窗口（按 ESC 也行）',
                        style: { ...btn, fontSize: 12, whiteSpace: 'nowrap' },
                      }, '关闭'),
                    ),
                  ),
                  // ── 「改会话名」的输入区（点右上角「改会话名」才出现）──
                  //   boss 20:45：要「**支持改变**」——原来只能一键改成任务名，
                  //   现在**能自己填**。
                  renaming && h('div', {
                    style: {
                      display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
                      marginBottom: 14, padding: '10px 12px', borderRadius: 10,
                      border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.24))',
                      background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.07))',
                    },
                  },
                    h('span', { style: { fontSize: 13, fontWeight: 600 } }, '会话名改成：'),
                    h('input', {
                      value: renameDraft,
                      placeholder: '新的会话名',
                      onChange: (e) => setRenameDraft(e.target.value),
                      onKeyDown: (e) => {
                        if (e.key === 'Enter') { renameRunSessions(detail, renameDraft); }
                        if (e.key === 'Escape') { setRenaming(false); }
                      },
                      style: {
                        flex: '1 1 220px', minWidth: 180,
                        fontSize: 13, padding: '7px 10px', borderRadius: 8,
                        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                        background: 'var(--dsw-alias-interface-primary-background-color, transparent)',
                        color: 'var(--dsw-alias-body-text-color, inherit)',
                      },
                    }),
                    h('button', {
                      onClick: () => renameRunSessions(detail, renameDraft),
                      disabled: busy === 'rename:' + (detail.id || '') || !String(renameDraft || '').trim(),
                      title: '把这条任务跑过的会话都改成上面这个名字',
                      style: { ...btn, fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' },
                    }, busy === 'rename:' + (detail.id || '') ? '改名中…' : '改成这个名字'),
                  ),
                  // ── 基本信息：**框起来**，跟下面分开 ──
                  // ⚠️ boss 2026-10-22 20:45：「一些重点没有体现出来，
                  //   比如表格里面的线条是否把它隔离出来…要一目了然」
                  h('div', {
                    style: {
                      padding: '12px 14px', borderRadius: 10, marginBottom: 14,
                      border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.16))',
                      background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.045))',
                    },
                  },
                    h('div', { style: { fontSize: 12, fontWeight: 700, letterSpacing: '.5px', opacity: 0.62, marginBottom: 9 } },
                      '基本信息'),
                    h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: '9px 18px', fontSize: 13 } },
                    h('div', null,
                      h('span', { style: { opacity: 0.65 } }, '下次运行：'),
                      h('span', { style: { marginLeft: 6 } }, detail.nextRun || '—')),
                    h('div', null,
                      h('span', { style: { opacity: 0.65 } }, '上次跑：'),
                      h('span', { style: { marginLeft: 6 } }, detail.lastRunAt || '还没跑过')),
                    h('div', null,
                      h('span', { style: { opacity: 0.65 } }, '跑过几次：'),
                      h('span', { style: { marginLeft: 6 } }, String(detail.runCount || 0))),
                    h('div', null,
                      h('span', { style: { opacity: 0.65 } }, '主模型：'),
                      h('span', { style: { marginLeft: 6 } },
                        detail.model || '（没指定）'),
                      // ⚠️ 2026-10-22 01:08：把「实际会用哪个」也说出来
                      //   （没配主模型时跑的是 DSH 默认模型，不是备用链第一位）
                      h('div', { style: { fontSize: 11, opacity: 0.7, marginTop: 2 } },
                        '实际会用：'
                        + (detail.primaryModelLabel || (detail.usingDefaultModel ? 'DSH 默认模型' : '（未知）'))
                        + ((detail.fallbacks || []).length
                          ? '　限流了自动换：' + detail.fallbacks.join(' → ')
                          : '')),
                      detail.lastUsedModel
                        ? h('div', { style: { fontSize: 11, opacity: 0.7, marginTop: 2 } },
                            '上次实际用的：' + detail.lastUsedModel
                            + (detail.modelTried && detail.modelTried.length > 1
                              ? '（试过：' + detail.modelTried.join(' → ') + '）' : ''))
                        : null,
                      // ⚠️ 2026-10-23 23:40：**中断写进任务里**（boss 22:46 原话：
                      //   「你应该在哨兵任务里面写中断吧」）
                      //   ⇒ 中断**不算失败**（活干成了就是成功），但要**看得见**，
                      //   免得下次再看到「reason 不是 completed」又得重新查一遍。
                      detail.lastInterrupt
                        ? h('div', {
                            style: { fontSize: 11, marginTop: 3, lineHeight: 1.5,
                                     color: 'var(--dsw-alias-state-warning-primary, #e8a33c)' },
                            title: detail.lastInterruptNote || '' },
                            '上次中断：' + detail.lastInterrupt
                            + (detail.lastInterruptAt ? '（' + detail.lastInterruptAt + '）' : '')
                            + (detail.lastInterruptNote ? '　' + detail.lastInterruptNote : ''))
                        : null),
                    // 会话名（boss 2026-10-21 第 3 点：会话名要跟任务名一致）
                    h('div', { style: { gridColumn: '1 / -1' } },
                      h('span', { style: { opacity: 0.65 } }, '会话名：'),
                      h('span', { style: { marginLeft: 6 } },
                        detail.sessionTitle
                          ? detail.sessionTitle
                          : '（还没改名 —— 会话名字是系统从提示词开头自动截的，点「编辑」里可以改）')),
                    h('div', { style: { gridColumn: '1 / -1' } },
                      h('span', { style: { opacity: 0.65 } }, '执行目录：'),
                      h('span', { style: { marginLeft: 6, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12 } },
                        detail.cwd || '（默认）')),
                    detail.fromScript && h('div', null,
                      h('span', { style: { opacity: 0.65 } }, '对应脚本：'),
                      h('span', { style: { marginLeft: 6 } }, detail.fromScript)),
                    detail.lastError && h('div', { style: { gridColumn: '1 / -1', color: 'var(--dsw-alias-error-color, #f43146)' } },
                      '上次失败：' + detail.lastError),
                    detail.lastSkip && h('div', { style: { gridColumn: '1 / -1', opacity: 0.75 } },
                      '上次跳过：' + detail.lastSkip),
                    ),
                  ),
                  // ── 固定提示词：**框起来**，跟基本信息分开 ──
                  h('div', { style: { fontSize: 12, fontWeight: 700, letterSpacing: '.5px', opacity: 0.62, marginBottom: 8 } },
                    '固定提示词（每次执行都跑这一段）'),
                  h('pre', {
                    style: {
                      fontSize: 12, lineHeight: 1.75, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
                      margin: '0 0 14px', padding: '12px 14px', borderRadius: 10, maxHeight: '260px', overflow: 'auto',
                      border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.16))',
                      background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.045))',
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    },
                  }, String(detail.prompt || '（空）')),
                  Array.isArray(detail.runs) && detail.runs.length > 0 && h('div', { style: { marginTop: 12 } },
                    h('div', { style: { fontSize: 13, opacity: 0.75, marginBottom: 6 } },
                      '跑过几次（点「看这次」打开那次的对话）'),
                    detail.runs.map((r, i) => h('div', {
                      key: (r.at || '') + '|' + i,
                      style: {
                        display: 'flex', alignItems: 'center', gap: 10, fontSize: 12,
                        padding: '5px 8px', borderRadius: 8,
                        borderTop: i === 0 ? 'none'
                          : '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.1))',
                      },
                    },
                      h('span', { style: { width: 12, opacity: 0.6 } }, r.ok ? '✓' : '✗'),
                      h('span', { style: { opacity: 0.75, whiteSpace: 'nowrap' } }, r.at || '—'),
                      !r.ok && r.error
                        ? h('span', { style: { color: 'var(--dsw-alias-error-color, #f43146)', opacity: 0.85,
                                             overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                            String(r.error).slice(0, 60))
                        : null,
                      h('span', { style: { flex: 1 } }),
                      r.sessionId && h('button', {
                        onClick: () => openRunSession(r.sessionId),
                        style: {
                          fontSize: UI.fs.small, padding: '3px 9px', borderRadius: UI.r.sm, cursor: 'pointer',
                          border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                          background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
                        },
                      }, '看这次'),
                    )),
                  ),
                ),
          ),   // ← 浮层面板（内层）
        ),     // ← 遮罩（外层）
      );
    }

    /**
     * 回收站（2026-10-19 boss定）：
     *   删掉的任务进这里，保留 30 天，期间可一键恢复；到期自动清。
     *   不需要「输入名字才能删」那套麻烦事，靠这个兜底更省心。
     */
    function RecycleTab({ onRestored }) {
      const [items, setItems] = useState(null);
      const [keepDays, setKeepDays] = useState(30);
      const [err, setErr] = useState(null);
      const [msg, setMsg] = useState(null);
      const [busy, setBusy] = useState('');
      // ── 永久删除（boss 2026-10-24 要的：「里面加一个『删除』功能。
      //    目前只有『一键恢复』，没有『删除』」）──
      //   ⚠️ 这一步**不可逆**：原件一起删掉，以后没法再恢复。
      //   ⇒ 两段式确认：点「删除」→ 变「确认删除」→ 再点一下才真删。
      const [confirmPurge, setConfirmPurge] = useState('');

      const load = async () => {
        try {
          const res = await fetch(API + '/recycle', { cache: 'no-store' });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '读取失败');
          setItems(body.items || []);
          setKeepDays(body.keepDays || 30);
          setErr(null);
        } catch (cause) {
          setItems([]);
          setErr(String(cause && cause.message ? cause.message : cause));
        }
      };

      useEffect(() => { load(); }, []);

      const restore = async (id) => {
        setBusy(id);
        setMsg(null);
        try {
          const res = await fetch(API + '/restore', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id }),
          });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '恢复失败');
          setMsg({ kind: 'ok', text: id + ' 已恢复' });
          await load();
          if (onRestored) onRestored();
        } catch (cause) {
          setMsg({ kind: 'bad', text: String(cause && cause.message ? cause.message : cause) });
        } finally {
          setBusy('');
        }
      };

      const left = (expiresAt) => {
        const t = Date.parse(expiresAt || '');
        if (!Number.isFinite(t)) return '—';
        const d = Math.ceil((t - Date.now()) / 86400000);
        return d > 0 ? d + ' 天后清' : '即将清理';
      };

      /**
       * 永久删除这一条（boss 2026-10-24 要的）。
       *
       * ⚠️ 跟「一键恢复」**互斥的两条路**：
       *   · 一键恢复 = 把任务注册回系统（原件还在，以后还能再删）
       *   · 删除     = 把原件也删掉（**以后再也恢复不了**）
       * 所以：二次确认 → 调接口 → 重新拉清单（以清单为准，不靠本地猜）。
       */
      const purge = async (id) => {
        setBusy(id);
        setMsg(null);
        try {
          const res = await fetch(API + '/recycle-purge', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id }),
          });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '删除失败');
          setMsg({ kind: 'ok', text: '已永久删除「' + id + '」（原件也删掉了，不能再恢复）' });
          setConfirmPurge('');
          await load();
          if (onRestored) onRestored();
        } catch (cause) {
          setMsg({ kind: 'bad', text: String(cause && cause.message ? cause.message : cause) });
        } finally {
          setBusy('');
        }
      };

      return h('div', { style: { width: '100%' } },
        // ── 标题栏（boss 21:05：四个 tab 用同一套，一眼知道在哪一页）──
        h(TabHeader, {
          // ⚠️ 2026-10-28 22:30：每页一条自己的主色竖条（boss：每个页面的配色也做一下）
          tone: UI.pageTone.recycle,
          // ⚠️ 2026-10-24 boss：「将『回收站』名字改成『任务回收站』」
          sub: '删掉的任务会先来这里，保留 ' + keepDays + ' 天，到期自动清掉。'
            + '这期间可以一键恢复；也可以直接「删除」—— 那个会把原件一起删掉，以后恢复不了。',
          right: items && items.length > 0
            ? h('span', { style: { fontSize: 12, opacity: 0.6 } }, '共 ' + items.length + ' 条')
            : null,
        }),

        msg && h('div', {
          style: Object.assign({ fontSize: 13, marginBottom: 12, padding: '8px 12px', borderRadius: 10 },
            cardStyle({
              color: msg.kind === 'bad' ? 'var(--dsw-alias-error-color, #f43146)'
                                       : 'var(--dsw-alias-success-color, #0d9458)',
              borderColor: msg.kind === 'bad' ? 'var(--dsw-alias-error-color, #f43146)'
                                               : 'var(--dsw-alias-success-color, #0d9458)',
            })),
        }, msg.text),

        err && h('div', {
          style: Object.assign({ fontSize: 13, color: 'var(--dsw-alias-error-color, #f43146)',
                                 lineHeight: 1.7, marginBottom: 12 },
            cardStyle({ borderColor: 'var(--dsw-alias-error-color, #f43146)' })),
        }, '读取失败：' + err),

        !items && !err && h('div', { style: { fontSize: 13, opacity: 0.7 } }, '正在读取任务回收站…'),

        items && items.length === 0 && !err && h('div', {
          style: Object.assign({ fontSize: 13, opacity: 0.75, lineHeight: 1.7 }, cardStyle()),
        }, '任务回收站是空的。删掉的任务会出现在这里。'),

        items && items.length > 0 && h('div', { style: TABLE.shell },
          h('div', {
            // ⚠️ 2026-10-24 00:5x：任务列后面加「工作区」，操作列放两个按钮（一键恢复 / 删除）
            style: { display: 'grid', gridTemplateColumns: UI.cols.task + ' ' + UI.cols.workspace + ' ' + UI.cols.delTime + ' ' + UI.cols.remain + ' ' + UI.cols.action,
                     alignItems: 'center', gap: 10, padding: '0 16px 0 16px' },
          },
            h('span', { style: TABLE.head }, '任务'),
            h('span', { style: TABLE.head }, '工作区'),
            h('span', { style: TABLE.head }, '删除时间'),
            h('span', { style: TABLE.head }, '还剩'),
            h('span', { style: TABLE.head }, '操作'),
          ),
          h('div', { style: { maxHeight: 'calc(100vh - 330px)', minHeight: '260px',
                              overflowY: 'auto', overflowX: 'hidden' } },
            items.map((it, i) => h('div', {
              key: it.file || it.id + i,
              style: { display: 'grid', gridTemplateColumns: UI.cols.task + ' ' + UI.cols.workspace + ' ' + UI.cols.delTime + ' ' + UI.cols.remain + ' ' + UI.cols.action,
                       alignItems: 'center', gap: 10, fontSize: 13,
                       ...TABLE.row,
                       ...(i === items.length - 1 ? TABLE.rowLast : {}),
                       ':hover': TABLE.hover },
            },
              h('span', { style: { ...TABLE.cell, overflow: 'hidden' } },
                h('span', { style: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                                     fontSize: 13, display: 'block',
                                     overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                  String(it.id)),
                CN[it.id] && h('span', { style: { opacity: 0.55, fontSize: 13 } }, CN[it.id])),
              // 工作区：后端从原件 XML 的 WorkingDirectory 里读出来（读不到就是「—」）
              wsCell(it.workspace, it.workspacePath),
              h('span', { style: { fontSize: 12, opacity: 0.75 } },
                String(it.deletedAt || '').replace('T', ' ').slice(0, 16)),
              h('span', { style: { fontSize: 12, opacity: 0.75 } }, left(it.expiresAt)),
              h('span', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                h('button', {
                  disabled: busy === it.id,
                  onClick: () => restore(it.id),
                  title: '一键恢复：把这条任务重新注册回 Windows（原件还在，恢复后照常跑）',
                  style: Object.assign({}, UI.btnSm, {
                           cursor: busy === it.id ? 'wait' : 'pointer',
                           opacity: busy === it.id ? 0.5 : 1,
                           border: '1px solid var(--dsw-alias-success-color, #0d9458)',
                           background: 'transparent',
                           color: 'var(--dsw-alias-success-color, #0d9458)', fontWeight: 600 }),
                }, busy === it.id ? '恢复中' : '一键恢复'),
                // ⚠️ 二次确认：第一次点只是变红字「确认删除」，再点才真删（不可逆动作，防误触）
                confirmPurge === it.id
                  ? h('button', {
                      disabled: busy === it.id,
                      onClick: () => purge(it.id),
                      title: '再点一下就真删了 —— 原件一起删掉，以后恢复不了',
                      style: Object.assign({}, UI.btnSm, {
                               cursor: busy === it.id ? 'wait' : 'pointer',
                               opacity: busy === it.id ? 0.5 : 1,
                               border: '1px solid var(--dsw-alias-error-color, #f43146)',
                               background: 'transparent',
                               color: 'var(--dsw-alias-error-color, #f43146)', fontWeight: 600 }),
                    }, busy === it.id ? '删除中…' : '确认删除')
                  : h('button', {
                      disabled: busy === it.id,
                      onClick: () => { setConfirmPurge(it.id); setMsg(null); },
                      title: '永久删除这一条（原件一起删掉，删了恢复不了）',
                      style: Object.assign({}, UI.btnSm, {
                               cursor: busy === it.id ? 'wait' : 'pointer',
                               opacity: busy === it.id ? 0.5 : 1,
                               border: '1px solid var(--dsw-alias-error-color, #f43146)',
                               background: 'transparent',
                               color: 'var(--dsw-alias-error-color, #f43146)' }),
                    }, '删除'),
              ),
            )),
          ),
        ),
      );
    }

    /**
     * 「新建待办」弹窗里的表单（2026-11-02 boss拍板）。
     *
     * 【boss原话】（18:0x）
     *   「这里不需要这么长，直接是一个新建的按钮，点击应该是一个弹窗填入内容。
     *     参考之前其他tab页的，并且需要对按键做美化和对功能做测试。」
     *
     * 【照抄哪一套】
     *   照抄「新建哨兵任务」那个表单的**视觉语言**（boss 2026-10-22 20:26 定的那套）：
     *   标题栏（标题 ＋ 一句说明 ＋ 右上角「取消／建好」）
     *   ＋ 分段卡片（左边一条竖线 ＋ 淡底 ＋ 圆角）
     *   ＋ 圆角药丸选项（选中的加粗、描边加重、底色加深）。
     *   ⇒ 同一个面板里两个弹窗长得一样 ⇒ 看着像**一个产品**（boss最在意的「统一」）。
     *
     * 【为什么用 textarea 而不是一行输入框】
     *   待办正文普遍很长（一句话说不完）⇒ 一行框会把内容压扁、还得横向拖。
     *   ⇒ 改成 3 行、可上下拉；`Ctrl+Enter` 直接建好（回车留给换行）。
     */
    function TodoNewForm({ title, onTitle, quadrant, onQuadrant, workspace, onWorkspace, onSubmit, onCancel, busy, error }) {
      const btn = SHARED.btn;

      // 药丸选项（跟「新建哨兵任务」里那排一模一样）
      const chip = {
        fontSize: 13, padding: '7px 14px', borderRadius: 999, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.22))',
        background: 'transparent',
        color: 'var(--dsw-alias-body-text-color, inherit)',
        transition: 'border-color .12s ease, background .12s ease',
        whiteSpace: 'nowrap',
      };
      const chipOn = {
        fontWeight: 700,
        border: '1px solid ' + UI.selection.border,
        background: UI.selection.bg,
        color: UI.selection.fg,
        boxShadow: UI.selection.shadow,
      };

      const canSubmit = String(title || '').trim().length > 0;

      // 标题栏：标题 ＋ 说明 ＋ 右上角「取消／建好」（跟「新建哨兵任务」一模一样）
      const header = h('div', {
        style: {
          display: 'flex', alignItems: 'flex-start', gap: 12,
          marginBottom: 16, paddingBottom: 14,
          borderBottom: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.14))',
        },
      },
        h('div', { style: { minWidth: 0, flex: 1 } },
          h('div', { style: { fontSize: 15, fontWeight: 700, letterSpacing: '.2px' } }, '新建待办'),
          h('div', { style: { fontSize: 12, opacity: 0.65, marginTop: 3, lineHeight: 1.7 } },
            '写清楚要做什么、放进哪个象限，它就会排进待办列表。'),
        ),
        h('div', { style: { display: 'flex', gap: 8, flexShrink: 0, alignItems: 'center' } },
          h('button', { onClick: onCancel, style: { ...btn, whiteSpace: 'nowrap' } }, '取消'),
          h('button', {
            disabled: !!busy || !canSubmit,
            onClick: onSubmit,
            style: { ...btn, ...UI.btnPrimary, fontWeight: 600, whiteSpace: 'nowrap' },
            title: canSubmit ? '' : '先把要做什么写上才能建',
          }, busy ? '建好中…' : '建好'),
        ),
      );

      return h('div', { style: { width: '100%' } },

        header,

        error && h('div', {
          role: 'alert',
          style: { marginBottom: 14, padding: '9px 12px', borderRadius: 8,
            color: 'var(--dsw-alias-error-color, #f43146)',
            background: 'var(--dsw-alias-error-bg-color, rgba(244,49,70,.09))',
            border: '1px solid var(--dsw-alias-error-color, rgba(244,49,70,.35))',
            fontSize: 12, lineHeight: 1.7 },
        }, '没有建好：' + error),

        // ── 要做什么 ──
        h('div', { style: { marginBottom: 14 } },
          h('div', { style: { fontSize: 12, fontWeight: 700, letterSpacing: '.5px', opacity: 0.62, marginBottom: 8 } },
            '要做什么'),
          h('textarea', {
            value: title,
            onChange: (e) => onTitle(e.target.value),
            onKeyDown: (e) => {
              // Ctrl+Enter = 建好（回车留给换行）
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onSubmit(); }
            },
            placeholder: '例：把上周那批回测缺口补上',
            rows: 3,
            style: {
              width: '100%', boxSizing: 'border-box', fontSize: 13, padding: '9px 11px',
              borderRadius: 8, lineHeight: 1.6, resize: 'vertical', fontFamily: 'inherit',
              border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
              background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
            },
          }),
          h('div', { style: { fontSize: 12, opacity: 0.6, marginTop: 6 } },
            'Ctrl+Enter 也能直接建好。'),
        ),

        // ── 归属工作区（2026-11-24：列表新增「归属工作区」列）──
        h('div', { style: { marginBottom: 14 } },
          h('div', { style: { fontSize: 12, fontWeight: 700, opacity: 0.65, marginBottom: 8 } }, '归属工作区'),
          h('select', {
            value: workspace || '管理',
            onChange: (e) => onWorkspace && onWorkspace(e.target.value),
            style: { ...SHARED.input, width: '100%', boxSizing: 'border-box', fontSize: 13, padding: '8px 10px' },
          },
            ['管理', '研究', '生活事情'].map((w) => h('option', { key: w, value: w }, w)),
          ),
        ),

        // ── 放进哪个象限（分段卡片：左边一条竖线 ＋ 淡底 ＋ 圆角）──
        h('div', {
          style: {
            position: 'relative',
            padding: '16px 18px 18px', borderRadius: 10,
            border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.16))',
            background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.045))',
          },
        },
          h('span', {
            style: {
              position: 'absolute', left: 0, top: 10, bottom: 10, width: 3,
              borderRadius: '0 3px 3px 0',
              background: 'var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.55))',
            },
          }),
          h('div', { style: { fontSize: 12, fontWeight: 700, letterSpacing: '.5px', opacity: 0.62, marginBottom: 9 } },
            '放进哪个象限'),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
            ['I', 'II', 'III', 'IV'].map((q) => h('button', {
              key: q,
              onClick: () => onQuadrant(q),
              title: QUADRANT_LABEL[q],
              'aria-pressed': quadrant === q,
              style: { ...chip, ...(quadrant === q ? chipOn : {}) },
            }, (quadrant === q ? '✓ ' : '') + QUADRANT_LABEL[q]))),
          h('div', { style: { fontSize: 12, opacity: 0.6, marginTop: 9, lineHeight: 1.7 } },
            '象限 I 紧急且重要排最上，然后是 II 紧急不重要、III 重要不紧急、IV 不重要不紧急。'),
        ),
      );
    }

    // ── Tab 五：待办事项 ────────────────────────────────────────
    /**
     * 待办事项（boss 2026-10-24 09:43 拍板）。
     *
     * 【这一页长什么样】
     *   · **列表只写重点**（boss 09:20 原话：「只写任务的重点就是你重点要做什么事情」）
     *     ⇒ 每条只显示标题，不展开说明；点「详情」才弹浮层看全文。
     *   · **按四象限分组排序**（boss 09:43 原话：「按照4象限来排序」）：
     *     象限 I 紧急且重要 → II 紧急不重要 → III 重要不紧急 → IV 不重要不紧急。
     *     组内三层（超期未处理 → 未看 → 已完成沉底，10-23 boss定的规矩）。
     *   · **标完成就从列表里消失**（boss 09:43：「如果一件事做完了，自动就把它消除掉」）
     *     —— 但台账里留档（status=done）。
     *
     * ⚠️⚠️ 2026-11-02 15:5x boss拍板（原话）：
     *   「**或者就是把已经完成按钮直接取消，不要了。把添加事项的按钮放在置顶**」）
     *   ⇒ ① 页脚那块「展开已完成（N 条）」**整块从界面上删掉**（含撤销/删除两个按钮）
     *     ⇒ 完成的事**只在台账里留档，界面上再也看不到**（要查历史走台账）
     *   ⇒ ② 「加一条」整行（输入框 ＋ 象限选择 ＋ 加上）**提到页面最上面**，
     *     紧跟标题栏下面 ⇒ 打开就能加，不用滚到最底下。
     *   ⚠️ 后端接口与台账**一个字没动**（`/todo`、`/todo-state` 原样），
     *     只是**界面不显示**已完成的那些。
     *
     * ⚠️ 为什么详情用**浮层**而不是就地展开：
     *   boss 09:43 原话：「点详情的时候才进弹窗」。
     *   浮层模式**照抄**「哨兵任务」页那套（点任务名 → 弹详情 → ESC/点遮罩关），
     *   样式天然一致，且**全页只有一层浮层** ⇒ 没有「浮层套浮层」的问题。
     */
    function TodoTab({ onChanged }) {
      const [data, setData] = useState(null);
      const [err, setErr] = useState('');
      const [msg, setMsg] = useState(null);
      const [busy, setBusy] = useState('');
      const [openTodo, setOpenTodo] = useState(null);   // 详情浮层里那条
      const [adding, setAdding] = useState(false);  // 「＋ 新建待办」弹窗开没开（2026-11-02 boss拍板）
      const [newTitle, setNewTitle] = useState('');
      const [newQuadrant, setNewQuadrant] = useState('I');
      const [newWorkspace, setNewWorkspace] = useState('管理');
      const [addErr, setAddErr] = useState('');

      const load = async () => {
        try {
          const res = await fetch(API + '/todo', { cache: 'no-store' });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '读取失败');
          setData(body);
          setErr(null);
        } catch (cause) {
          setData(null);
          setErr(String(cause && cause.message ? cause.message : cause));
        }
      };

      useEffect(() => { load(); }, []);

      // ⚠️ ESC 关闭**交给 `Overlay` 组件**（它自带 window keydown 监听）。
      //   这里**不再自己挂一个** —— 挂两个会有「关一次触发两次」的隐患，
      //   而且 10-24 首次实现时手写浮层导致 ESC/点遮罩都关不掉（browser 实测），
      //   换成 `Overlay` 后一并解决。

      /** 改状态（boss 09:43：悬浮窗里设置状态可以改）。 */
      const changeState = async (id, status) => {
        setBusy(id);
        setMsg(null);
        try {
          const res = await fetch(API + '/todo-state', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id, status }),
          });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '操作失败');
          setMsg({ kind: 'ok', text: status === 'done' ? '已标记完成，这条从待办里消失了' : '已更新' });
          setOpenTodo(null);
          await load();
          if (onChanged) onChanged();
        } catch (cause) {
          setMsg({ kind: 'bad', text: String(cause && cause.message ? cause.message : cause) });
        } finally {
          setBusy('');
        }
      };

      /** 改象限（两个轴）—— boss手动挪。
       *
       * ⚠️ 后端 `POST /todo-state` 的 `patch` 参数**已经支持改任意字段**
       *   （index.js 的 `setTodoStatus(id, status, extra)`）⇒ 后端不用动。
       */
      const changeAxes = async (id, urgent, important, reason) => {
        setBusy(id);
        setMsg(null);
        try {
          const res = await fetch(API + '/todo-state', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              id,
              status: 'pending',
              patch: { urgent: urgent === true, important: important === true, _axis_reason: reason || '' },
            }),
          });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '改不了');
          setMsg({ kind: 'ok', text: '已挪到新象限' });
          setOpenTodo(null);
          await load();
          if (onChanged) onChanged();
        } catch (cause) {
          setMsg({ kind: 'bad', text: String(cause && cause.message ? cause.message : cause) });
        } finally {
          setBusy('');
        }
      };

      /** 加一条新的待办。 */
      const addOne = async () => {
        const t = String(newTitle || '').trim();
        if (!t) return;
        setBusy('__add__');
        setMsg(null);
        setAddErr('');
        try {
          const q = newQuadrant;
          const res = await fetch(API + '/todo-add', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              title: t,
              kind: 'decide',
              workspace: newWorkspace,
              urgent: q === 'I' || q === 'II',
              important: q === 'I' || q === 'III',
            }),
          });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '加不进去');
          setNewTitle('');
          setMsg({ kind: 'ok', text: '已加上：' + t });
          setAdding(false);          // ⚠️ 2026-11-02：建好 ⇒ 弹窗收掉（跟「新建哨兵任务」一个动作）
          await load();
          if (onChanged) onChanged();
        } catch (cause) {
          setAddErr(String(cause && cause.message ? cause.message : cause));
        } finally {
          setBusy('');
        }
      };

      const groups = (data && data.groups) || [];
      const total = data ? (data.total || 0) : 0;

      return h('div', { style: { width: '100%' } },
        // ── 标题栏（跟另外四页同一套）──
        h(TabHeader, {
          // ⚠️ 2026-10-28 22:30：每页一条自己的主色竖条（boss：每个页面的配色也做一下）
          tone: UI.pageTone.todo,
          sub: '要做的事按四象限排好：象限 I 紧急且重要排最上，然后是 II 紧急不重要、'
            + 'III 重要不紧急、IV 不重要不紧急。列表只写重点，点「详情」看全文；'
            + '在详情里可以改状态，标完成就从待办里消失（台账里留档，界面上不再出现）。',
          // ⚠️ 2026-11-02 18:0x boss拍板：「直接是一个新建的按钮，点击应该是一个弹窗填入内容。
          //   参考之前其他tab页的」⇒ 照抄「哨兵任务」页的**工具行**：
          //   **条数 ＋ 新建按钮**放在标题下面一行、靠左（boss 10-22 23:15 定的摆法）。
          leftTools: h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
            total > 0 && h('span', { style: { fontSize: 12, opacity: 0.65 } }, '共 ' + total + ' 条待办'),
            h('button', {
              onClick: () => setAdding(true),
              // ⚠️ 美化：比普通按钮大一档（`UI.btnPrimary` 的内边距/圆角）＋ 字重 600
              //   ＋ 悬停有反馈 ⇒ 一眼看出这是本页的主操作。
              style: {
                ...SHARED.btn, ...UI.btnPrimary, fontWeight: 600,
                transition: 'background .12s ease, border-color .12s ease',
                ':hover': {
                  background: 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.05))',
                  borderColor: 'var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.7))',
                },
              },
              title: '新建一条待办：写清楚要做什么、放进哪个象限（弹出一个窗口填写）',
            }, '＋ 新建待办'),
          ),
        }),

        msg && h('div', {
          style: Object.assign({ fontSize: 13, marginBottom: 12, padding: '8px 12px', borderRadius: 10 },
            cardStyle({
              color: msg.kind === 'bad' ? 'var(--dsw-alias-error-color, #f43146)'
                                       : 'var(--dsw-alias-success-color, #0d9458)',
              borderColor: msg.kind === 'bad' ? 'var(--dsw-alias-error-color, #f43146)'
                                               : 'var(--dsw-alias-success-color, #0d9458)',
            })),
        }, msg.text),

        err && h('div', {
          style: Object.assign({ fontSize: 13, color: 'var(--dsw-alias-error-color, #f43146)',
                                 lineHeight: 1.7, marginBottom: 12 },
            cardStyle({ borderColor: 'var(--dsw-alias-error-color, #f43146)' })),
        }, '读取失败：' + err),

        !data && !err && h('div', { style: { fontSize: 13, opacity: 0.7 } }, '正在读取待办事项…'),

        data && total === 0 && !err && h('div', {
          style: Object.assign({ fontSize: 13, opacity: 0.75, lineHeight: 1.7 }, cardStyle()),
        }, '还没有待办。点上面的「＋ 新建待办」加一条。'),

        // ⚠️ 2026-11-02 18:0x boss拍板：「这里不需要这么长，直接是一个新建的按钮，
        //   点击应该是一个弹窗填入内容」⇒ **原来那条长行（输入框＋象限下拉＋加上）整条撤掉**，
        //   改成标题栏工具行里的一个「＋ 新建待办」按钮 ＋ 下面的弹窗（见本组件末尾）。
        //   ⇒ 页面顶上只剩一行工具，不再是那条横贯整屏的长输入框。

        // ── 四象限分组（2026-10-24 13:50 重做：跟另外四页同一套做法）──
        // ⚠️ 2026-10-24 14:0x 再修（boss 13:52 截图反馈：「待办页明显跟其他几个 tab
        //   的界面风格不一样，这个太紧凑了」）：
        //   实测（1366 宽，`tests\cdp_compare_density2.js`）：
        //     页签        表头左   页标题左   差
        //     哨兵任务      289      288     1px  ✔
        //     现行脚本      331      288    43px
        //     历史完成      310      288    22px
        //     任务回收站    289      288     1px  ✔
        //     **待办事项    530      288   242px** ✘
        //   ⇒ 病根：**待办页有两层标题**（象限标题在表格**外面**），
        //     两层不在同一个坐标系 ⇒ 表格居中飘到右边、象限标题还在最左 ⇒ 两块脱节。
        //   ⇒ 修法：**象限标题和表格绑在同一个居中容器里**（标题在表格正上方），
        //     左边缘自然对齐 ⇒ 不再脱节。
        //   ⇒ 顺带把**数据行高度**提上来（boss说"太紧凑"）：
        //     实测待办页行高 49px，比其它页（51-138px）最矮 ⇒ 加内边距。
        // ⚠️ 2026-10-24 21:30（boss 21:25：「你往下的时候 25 条展示不出来，
        //   你要加一个向下的滑动的那个滚动的条啊，能把其他东西看全呀」）：
        //   ⇒ **四个象限一起放进一个大滚动容器**（改前是每个象限各自一个滚动条、
        //   实测 4 个，各 440px 高 ⇒ 25 条要拉 4 次、滚动条细得看不见）。
        //   ⇒ 现在**一个滚动条**，从头拉到尾，25 条全看得见。
        h('div', {
          style: {
            // ⚠️ 2026-11-02（boss 15:5x 把「加一条」提到置顶、「已完成」整块删掉之后）：
            //   象限区回到**固定高度**（不再需要给「已完成」让位）。
            maxHeight: 'calc(100vh - 250px)', minHeight: '200px',
            overflowY: 'auto', overflowX: 'hidden',
            // 滚动条做得明显一点（boss 21:25 要的就是"看得见的滚动条"）
            '--dsh-scrollbar-thumb': 'var(--dsw-alias-scrollbar-bg-l2)',
            '--dsh-scrollbar-thumb-hover': 'var(--dsw-alias-scrollbar-hover-l2)',
          },
        },
        groups.map((g) => h('div', { key: g.quadrant, style: { marginBottom: 18 } },
          // ⚠️ 象限小标题 ＋ 表格**放进同一个容器**（壳＝内容宽，整块居中）
          //   ⇒ 标题左边缘 == 表格左边缘，且**整块在页面中间**，跟另外四页一个效果。
          //
          // ⚠️ 2026-10-24 14:28 **再修（boss 14:23）**：
          //   boss原话：「其他几个 tab 页面都是居中的，就唯独待办事项是靠左对齐的？
          //     你还是没有统一，对吧。」
          //   实测（1366 宽，`tests\cdp_measure_content_width.js`）——
          //     页签        壳宽   内容实占   填充率  壳内右侧空白
          //     哨兵任务     1072    1070      100%      1px   ✔
          //     现行脚本     1072     994       93%     35px   ✔
          //     历史完成     1013     974       96%     38px   ✔
          //     任务回收站   1072    1057       99%     15px   ✔
          //     **待办事项   1072     538       50%    533px** ✘
          //   ⇒ 病根：**壳撑满 1072px、内容只占 538px** ⇒ 右边 533px 是**空壳**
          //     ⇒ 看着就像"表格缩在左边、没居中"。
          //   ⇒ 修法：**壳按内容收紧**（`width: max-content`）＝ 跟另外四页**同一做法**
          //     （它们壳宽＝内容宽，实测填充率 93-100%）⇒ 待办页壳宽变 538px、
          //     整块居中 ⇒ 五页观感一致。
          // ⚠️ 2026-10-24 19:25 再改（boss 19:18：「你待办事项为什么还是表格这么窄，
          //   其他表格都很宽，你要放宽」）：
          //   病根：**其它四页的表格「按内容收紧」，但它们有 5-8 列 ⇒ 内容宽（填充率 93-100%）；
          //   待办页只有 2 列 ⇒ 内容只有 528px ⇒ 壳也窄 ⇒ 看着"就这一小块"。
          //   ⇒ 修法：**这一页的壳撑满容器**（`width: 100%`），
          //     **标题列吃剩余空间**（`1fr`）⇒ 跟其它页一样宽。
          //     「提出时间」列固定 108px、仍紧跟其后。
          //   ⚠️ 而"表格居中"这件事由**外层容器**负责（`margin: 0 auto`），
          //     壳撑满后容器宽度＝壳宽 ⇒ 看起来就是"占满、居中"。
          // ⚠️ 2026-10-24 20:55：外壳也**按内容收紧**（`max-content`）——
          //   列宽砍半后内容只有 875px，外壳再撑满 1072px 右边就是一大片空
          //   ⇒ boss 20:50：「那个表格的宽度，你就参考哨兵任务」⇒ 表跟内容一样宽、居中。
          h('div', {
            style: {
              width: 'max-content', maxWidth: '100%', margin: '0 auto', boxSizing: 'border-box',
            },
          },
            // 象限小标题：跟「哨兵任务」页那套（字重 600 的分组名 ＋ 括号里的条数）
            h('div', {
              style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 },
            },
              h('span', { style: { fontSize: UI.fs.body, fontWeight: 600 } }, g.name),
              h('span', { style: { fontSize: UI.fs.small, opacity: 0.55 } }, '（' + g.items.length + '）'),
            ),
            // ⚠️ 2026-10-24 13:50 重做要点（boss 13:30）：
            //   「关于我们上面说的待办事项的需求重新做一版，尤其是界面和弹跳出来的信息。
            //     关键是里面的一些文字按键符号，基本上字体什么东西都要调整成一致性的，
            //     不要每个界面风格都不一样，看起来太别扭了。」
            //   ⇒ 这一页**完全照另外四页的表格惯例**来写：
            //     · 外框＝`TABLE.shell`（按内容收紧 ＋ 居中 ＋ 圆角 10 ＋ 一圈淡边）
            //     · 表头＝`TABLE.head`（11px / 700 / 0.8px / 11px 16px ＋ 淡底 ＋ 下边线 ＋ 竖线）
            //     · 行内间距＝`TABLE.row`（跟另外四页一样的高度和内边距）
            //     · 按钮＝`UI.btnSm`（12px / 3px 9px / 圆角 6）——跟历史完成、回收站、现行脚本**完全一致**
            //     · 正文＝`UI.fs.body`（13px）｜时间戳＝`UI.fs.small`（12px，辅助信息）
            // ⚠️ 外框：**按内容收紧**（`TABLE.shell` 原样）—— boss 20:50：「表格的宽度参考哨兵任务」
            //   ⇒ 内容 875px、外壳就 875px、居中（跟哨兵任务页一个做法：表＝内容宽）。
            h('div', { style: TABLE.shell },
            h('div', {
              // ⚠️ 2026-10-24 20:15 定稿（boss 20:12：「**详情那一列是要对齐的**，
              //   你现在很丑，我不是说了吗？你可以参考哨兵任务那张 tab」）：
              //   实测（`tests\cdp_measure_detail_align.js`，1366 宽）：
              //     哨兵任务页「立刻跑」按钮 x = **962, 962, 962, 962…**（36 个**全对齐**）
              //       ⇒ 因为它是**独立一列**（`UI.cols.action` 190px），按钮在列里左对齐。
              //     待办页「详情」按钮 x = **940, 1181, 803, 796, 746, 823, 681, 657…**（8 种不同）
              //       ⇒ 因为它**跟着标题文字跑**（boss 12:3x 要求的"跟在事情后面"）
              //         ⇒ 标题长短不同 ⇒ 每行按钮位置都不同 ⇒ 竖着看是斜的 ⇒ 丑。
              //   ⇒ 修法（**照哨兵任务页**）：**「详情」拆成独立一列**（固定宽），
              //     文字列吃剩余空间，「提出时间」仍在最右。
              //     ⇒ boss 12:3x 的"详情跟在事情后面"**仍然成立**（同一行、紧跟文字右边），
              //       但**每一行的详情按钮 x 相同** ⇒ 竖着对齐。
              //   ⚠️ 不要加"留白列"（加了内容还是聚在左边 ⇒ 看着像左对齐）。
              //
              // ⚠️ 2026-10-24 20:55 定稿（boss 20:50：「那个表格的宽度，你就参考哨兵任务。
              //   你名字如果太长，一行放不下，你就放两行」＋「把『要做的事』那一列截一半，
              //   只保留剩下一半的宽度」）：
              //   实测：这一列现在 **720px** ⇒ **一半 = 360px**（boss指定的）。
              //   ⇒ 文字列**固定 360px**（不再是 1fr 吃满），操作列 190px、时间列 108px，
              //     表格总宽 = 360+190+108+间距 ⇒ **比哨兵任务页窄一截**（boss要的就是这个）。
              //   ⇒ **标题太长自动换行、最多两行**（boss 20:50 原话：「一行放不下，你就放两行」）
              //     ⇒ 靠 `-webkit-line-clamp: 2` 实现（超出两行才截断）。
              //   ⚠️ 参照量：**哨兵任务页的「任务」列只有 172px**（实测），
              //     它就是靠换行显示长任务名的 ⇒ 这一列 360px 已经是"宽一倍"的写法。
              style: { display: 'grid',
                       gridTemplateColumns: 'minmax(0, 360px) ' + UI.cols.action + ' 90px ' + UI.cols.todoTime,
                       alignItems: 'center', gap: 10, padding: '0 16px 0 16px' },
            },
              h('span', { style: TABLE.head }, '要做的事'),
              h('span', { style: TABLE.head }, '操作'),
              h('span', { style: TABLE.head }, '归属工作区'),
              h('span', { style: TABLE.head }, '提出时间'),
            ),
            h('div', {
              // ⚠️ 2026-10-24 21:30（boss 21:25：「你往下的时候 25 条展示不出来，
              //   你要加一个向下的滑动的那个滚动的条啊，能把其他东西看全呀」）：
              //   改前：**每个象限各有一个滚动容器**（实测 4 个，各 440px 高）
              //   ⇒ 25 条要拉 4 次、滚动条细得几乎看不见 ⇒ 看着像"拉不动"。
              //   ⇒ 改后：**这里不滚**（自然高度），四个象限一起放进**外层一个大滚动容器**
              //     ⇒ 一个滚动条，从头拉到尾，25 条全看得见。
              //   （表头也跟着一起滚 —— 跟另外四页一个做法，它们也是表头跟着滚的。）
              style: { overflow: 'visible' },
            }, g.items.map((it, i) => h('div', {
                key: it.id || i,
                // ⚠️ 列宽必须跟表头**完全一致**。
                // ⚠️ 2026-10-24 18:0x（boss 17:38：「待办页的表格会不会太紧密了？
                //   其他几个 type 里面的表格完全都没有这么紧密啊」）：
                //   实测病根（`tests\cdp_measure_density.js`）：
                //     别的页行高 51-138px，**每行带 1-6 行文字**（内容多 ⇒ 看着松）；
                //     待办页行高 53px、**只有 1 行标题** ⇒ 挤成一坨。
                //   ⇒ 两处一起改：
                //     ① **行高放开**：上下内边距 14px → **18px**（单行时行高 53 → 61px，
                //        与回收站/历史完成的单行水平看齐）；
                //     ② **有说明的加第二行**（`todoSummary()` 挑出真正的说明，出处型不放）
                //        ⇒ 有料的条目跟别的页一样"标题＋副信息"两行，看着就不挤了。
                style: Object.assign({
                  display: 'grid',
                  gridTemplateColumns: 'minmax(0, 360px) ' + UI.cols.action + ' 90px ' + UI.cols.todoTime,
                  alignItems: 'center', gap: 10,
                }, TABLE.row, { padding: '18px 16px' },
                   i === g.items.length - 1 ? TABLE.rowLast : {},
                   { ':hover': TABLE.hover }),
              },
                h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 } },
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
                    // 超期的打个标记（boss 10-23 定的三层排序里「异常最上」）
                    it.overdue && h('span', {
                      title: '已超期',
                      style: { fontSize: UI.fs.tiny, color: 'var(--dsw-alias-error-color, #f43146)', flexShrink: 0 },
                    }, '●'),
                    // ⭐ 列表写重点（标题一行 ＋ 有说明的再一行摘要）
                    // ⚠️ 2026-10-24 12:5x：标题**也走 Markdown 渲染**（boss 12:4x 反馈
                    //   「点进详情去，连里面的内容都看不到」的同一个毛病的另一半）——
                    //   列表里的标题是 `①**10-22 及更早的对话日志还没分流**` 这种原文，
                    //   `**` 符号裸露在屏幕上 ⇒ 一眼看去像乱码。
                    h('span', {
                      // ⚠️ 2026-10-24 20:55（boss 20:50：「你名字如果太长，一行放不下，你就放两行」）：
                      //   列宽只有 360px ⇒ 长标题**自动换行、最多两行**（超出才截断）。
                      //   ⇒ 跟「哨兵任务」页一个做法（那边任务列 172px，也是靠换行显示长名）。
                      style: {
                        fontSize: UI.fs.body,
                        lineHeight: 1.6,
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                        overflowWrap: 'anywhere',
                        minWidth: 0,
                      },
                      title: it.title,
                    }, renderInline(String(it.title || ''))),
                  ),
                  // 副行：只有**真正的说明**才显示（出处型不放，详见 `todoSummary` 的注释）
                  // ⚠️ 副行**可以比标题长**：它是补充说明，截短了就没信息了
                  //   ⇒ 上限 720px（完整内容在浮层里）。
                  todoSummary(it) && h('span', {
                    style: {
                      fontSize: UI.fs.small, opacity: 0.68, lineHeight: 1.6,
                      // 摘要也**最多两行**（跟标题一个做法），超出才截断
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                      overflowWrap: 'anywhere',
                      minWidth: 0,
                    },
                    title: it.desc,
                  }, renderInline(todoSummary(it))),
                ),
                // ⚠️ 详情按钮：**独立一列**（boss 20:12：「详情那一列是要对齐的」）
                //   ⇒ 每行的 x 相同（跟哨兵任务页的「操作」列一个做法）
                //   ⇒ 仍然**紧跟在事情文字右边**（boss 12:3x：「详情页应该跟在具体的事情后面」）
                h('span', { style: { display: 'flex', justifyContent: 'flex-start' } },
                  h('button', {
                    onClick: () => setOpenTodo(it),
                    title: '看这条的详情',
                    style: Object.assign({}, UI.btnSm, { flexShrink: 0 }),
                  }, '详情'),
                ),
                h('span', { style: { fontSize: UI.fs.small, opacity: 0.8 }, title: it.workspace ? ('归属工作区：' + it.workspace) : '这条老待办没有目录凭据，未标归属' },
                  it.workspace || '未标'),
                h('span', { style: { fontSize: UI.fs.small, opacity: 0.6 } },
                  String(it.createdAt || '').replace('T', ' ').slice(5, 16)),
              )),
            ),
          ),
          ),
        )),
        ),

        // ── 「＋ 新建待办」弹窗（2026-11-02 18:0x boss拍板）──
        // ⚠️ boss原话：「这里不需要这么长，直接是一个新建的按钮，点击应该是一个弹窗填入内容。
        //   参考之前其他tab页的」⇒ 弹窗用**现成的 `Overlay`**（跟「新建哨兵任务」同一个组件），
        //   表单用 `TodoNewForm`（照抄那个表单的视觉语言）⇒ 两个弹窗像一家人。
        adding && h(Overlay, {
          onClose: () => setAdding(false),
          maxWidth: '620px',
        },
          h(TodoNewForm, {
            title: newTitle,
            onTitle: setNewTitle,
            quadrant: newQuadrant,
            onQuadrant: setNewQuadrant,
            workspace: newWorkspace,
            onWorkspace: setNewWorkspace,
            onSubmit: addOne,
            onCancel: () => setAdding(false),
            busy: busy === '__add__',
            error: addErr,
          }),
        ),

        // ── 详情浮层（boss 09:43：点详情才进弹窗；里面能改状态）──
        // ⚠️ 2026-10-24 修正：**改用现成的 `Overlay` 组件**，不手写浮层。
        //   原因：手写那版实测 **ESC 和点遮罩都关不掉**（browser 实测），
        //   而 `Overlay` 是项目自己的实现（遮罩实色＋毛玻璃、ESC/点遮罩/关闭按钮三条路都验过）。
        //   ⇒ **少写一套浮层 = 少一处走样**（与「表格样式共用一份」同一个道理）。
        openTodo && h(Overlay, {
          onClose: () => setOpenTodo(null),
          // ⚠️ 2026-10-24 12:5x：详情正文有 900-1000 字的（实测最长 1039 字），
          //   760px 太窄 ⇒ 一行放不下几个字、满屏换行、看着像"没内容"。
          //   ⇒ 加宽到 860px（跟「哨兵任务」页详情浮层同一档）。
          maxWidth: '860px',
        },
          h('div', {
            style: {
              width: '100%', boxSizing: 'border-box',
            },
          },
            // 标题栏
            // ⚠️ 2026-10-24 13:50 重做（boss 13:30：「尤其是界面和弹跳出来的信息」）：
            //   标题＝`UI.fs.title`（15px）＋ 字重 600（**不靠 b 标签**，
            //   否则实测会变成 w900，跟界面上其它标题不是一个重量）；
            //   「提出于…」那行＝`UI.fs.small`（12px，辅助信息级，跟列表里的时间戳同一档）。
            h('div', {
              style: { display: 'flex', alignItems: 'flex-start', gap: 12, marginBottom: 14 },
            },
              h('div', { style: { flex: 1, minWidth: 0 } },
                // ⚠️ 标题也走 Markdown 渲染（标题里常有 `**加粗**`，boss 12:4x 反馈的毛病之一）
                h('div', { style: { fontSize: UI.fs.title, fontWeight: 600, lineHeight: 1.55 } },
                  renderInline(String(openTodo.title || ''))),
                h('div', { style: { fontSize: UI.fs.small, opacity: 0.6, marginTop: 4 } },
                  '提出于 ' + String(openTodo.createdAt || '').replace('T', ' ').slice(0, 19)
                  + ' ｜ 归属工作区：' + (openTodo.workspace || '未标')
                  + ' ｜ ' + (QUADRANT_LABEL[openTodo.quadrant] || '')),
              ),
              // 关闭按钮（boss 10-21 22:45 强调：「不能点开之后就无法取消」）
              // ⚠️ `Overlay` 自带 ESC + 点遮罩两条路，**但没有关闭按钮** ⇒ 这里补上。
              h('button', {
                onClick: () => setOpenTodo(null),
                title: '关闭这个弹窗（快捷键 ESC 也可以）',
                style: Object.assign({}, UI.btn, {
                  border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.35))',
                }),
              }, '关闭'),
            ),

            // ⚠️ 2026-10-24 12:5x boss反馈「点进详情去，连里面的内容都看不到」后的改版：
            //   改前：desc 和 detail **都当成一坨原文直接贴上去**，Markdown 没渲染，
            //         且没分层 ⇒ 看着像"没内容"（实测浮层里其实有 289 字，就是看不出来）。
            //   改后：**分三层**，每层有小标题，内容走 Markdown 渲染：
            //     ① 「事情」＝标题（已在上方加粗）
            //     ② 「说明」＝detail（真正的正文，有料的 3 条在这儿）
            //     ③ 「出处」＝desc（这条是从哪段对话里捞出来的）
            //   ⚠️ 22/25 条的 detail 是空的 ⇒ 那类只显示「出处」，
            //     不再显示一个空框（空框最像"内容丢了"）。
            openTodo.detail && h('div', { style: { marginBottom: 14 } },
              h('div', { style: UI.sectionLabel }, '说明'),
              h(MarkdownText, {
                text: openTodo.detail,
                fontSize: UI.fs.body,
                lineHeight: UI.lh.loose,
              }),
            ),

            openTodo.desc && h('div', { style: { marginBottom: 14 } },
              h('div', { style: UI.sectionLabel }, '出处'),
              h('div', {
                style: {
                  fontSize: UI.fs.body, lineHeight: UI.lh.loose, opacity: 0.85,
                  padding: '10px 12px', borderRadius: UI.r.lg,
                  border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.12))',
                },
              }, h(MarkdownText, { text: openTodo.desc, fontSize: UI.fs.body, lineHeight: UI.lh.loose, opacity: 0.85 })),
            ),

            // ⛔ 没有 detail、也没有 desc 时，明确说一声（别让boss以为是页面坏了）
            !openTodo.detail && !openTodo.desc && h('div', {
              style: { fontSize: UI.fs.body, opacity: 0.7, lineHeight: UI.lh.normal, marginBottom: 14 },
            }, '这条只有标题，没有补充说明。'),

            // 操作（boss 09:43：悬浮窗里设置状态可以改）
            // ⚠️ 2026-10-24 13:50：四个按钮**全部引用 `UI.btn`** ⇒
            //   与界面上其它普通按钮（保存/新建/关闭）**完全一致**（boss 13:30 的核心要求）。
            h('div', {
              style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
                       marginTop: 6, paddingTop: 14,
                       borderTop: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.14))' },
            },
              h('button', {
                onClick: () => changeState(openTodo.id, 'done'),
                disabled: busy === openTodo.id,
                style: UI.btn,
              }, '标记完成（从待办里消除）'),
              h('button', {
                onClick: () => changeState(openTodo.id, 'shelved'),
                disabled: busy === openTodo.id,
                style: UI.btn,
              }, '搁置'),
              h('button', {
                onClick: () => changeState(openTodo.id, 'pending'),
                disabled: busy === openTodo.id,
                style: UI.btn,
              }, '放回待办'),
              h('button', {
                onClick: () => changeState(openTodo.id, 'deleted'),
                disabled: busy === openTodo.id,
                style: UI.btnDanger,
              }, '删除这条'),
            ),

            // ── 挪象限（boss 10-24 10:35 拍板「等拍板的那个也可以加进去」之后加的）
            // ⚠️ 为什么给boss这个控件：**象限是boss的判断，不是我的**。
            //   扫描器只能给「自动初判 + 依据」（写进台账 `_axis_reason`），
            //   初判不准时**boss自己挪** ⇒ 我不替boss定优先级（决策权铁律）。
            h('div', {
              style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
                       marginTop: 12, paddingTop: 12,
                       borderTop: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.14))' },
            },
              h('span', { style: { fontSize: UI.fs.body, opacity: 0.7 } }, '挪到象限：'),
              h('select', {
                // ⚠️ **非受控**（defaultValue 而不是 value）——
                //   受控的话 value 绑的是「打开浮层那一刻的快照」，
                //   boss一选就**被弹回原值**（实测：选了 III，界面显示还是 I）。
                //   ⇒ 用 defaultValue：让 DOM 自己管当前值，选中就生效。
                defaultValue: openTodo.quadrant || 'IV',
                disabled: busy === openTodo.id,
                onChange: (e) => {
                  const q = e.target.value;
                  const urgent = (q === 'I' || q === 'II');
                  const important = (q === 'I' || q === 'III');
                  changeAxes(openTodo.id, urgent, important, 'boss手动挪象限');
                },
                style: Object.assign({}, UI.field, { width: 'auto', padding: '6px 9px' }),
              },
                h('option', { value: 'I' }, '象限 I · 紧急且重要'),
                h('option', { value: 'II' }, '象限 II · 紧急不重要'),
                h('option', { value: 'III' }, '象限 III · 重要不紧急'),
                h('option', { value: 'IV' }, '象限 IV · 不重要不紧急'),
              ),
              openTodo._axis_reason && h('span', {
                style: { fontSize: UI.fs.small, opacity: 0.55 },
              }, '（自动初判依据：' + openTodo._axis_reason + '）'),
            ),
          ),
        ),
      );
    }


    // ── Tab：流程监控（2026-10-29 boss拍板，待办事项后面）────────────
    /**
     * 流程监控。
     *
     * boss 2026-10-29 原话：
     *   「我现在要把整个晨报的流程纳入在监控里面，确保它能够正确运行……
     *    在哨兵系统的 tab 页里面，待办事项后面加一个流程监控，
     *    我需要你把整个流程放在流程监控里面，确保它能够正常运行。
     *    如果出现异常，可以报错。」
     *   补充：「二级栏目里面可以考虑到后面还会有监控其他流程的项目，
     *    目前因为晨报是我们最重的一个项目。但是后面还会有其他的」
     *
     * ## 页面结构（一屏三块）
     *   ① 顶部总灯：绿/黄/红 + 各组跑通数 + 数据时间
     *   ② 二级栏目：**一行一个流程**（现在只有「晨报系统」）。
     *      以后加研报/公告 ⇒ 后端 PIPELINE_DIRS 加一行，本页自动多一组，不用改这里。
     *   ③ 每组展开：环节 / 判据 / 结果 / 证据 四列表
     *
     * ## 重要口径
     *   本页**只显示，不判、不跑脚本**。判据在体检脚本里（单一真源）；
     *   异常告警走已有的四层兜底（企微），不从这里重复推。
     */
    function PipelineTab({ onChanged }) {
      const [data, setData] = useState(null);
      const [err, setErr] = useState('');
      // 哪几组是展开的（默认全展开：boss要「整个流程」一眼看全）
      const [openSet, setOpenSet] = useState(null);

      const load = async () => {
        try {
          const res = await fetch(API + '/pipeline', { cache: 'no-store' });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '读取失败');
          setData(body);
          setErr('');
          // 首次载入默认全展开
          setOpenSet((prev) => {
            if (prev) return prev;
            const s = {};
            for (const p of (body.pipelines || [])) s[p.id] = true;
            return s;
          });
        } catch (cause) {
          setData(null);
          setErr(String(cause && cause.message ? cause.message : cause));
        }
      };

      useEffect(() => { load(); }, []);

      const tone = UI.pageTone.pipeline;
      const stateOf = (ok) => (ok === true ? 'ok' : (ok === false ? 'bad' : 'mute'));
      const toneOf = (s) => UI.color[s] || UI.color.mute;

      /** 环节状态 → 中文 + 色 */
      const stageView = (st) => {
        if (st.state === 'ok') return { text: '跑通', tone: UI.color.ok };
        if (st.state === 'bad') return { text: '未跑通', tone: UI.color.bad };
        return { text: '待核验', tone: UI.color.warn || UI.color.mute };
      };

      const pipelines = (data && data.pipelines) || [];
      const totalAll = pipelines.reduce((a, p) => a + (p.total || 0), 0);
      const passedAll = pipelines.reduce((a, p) => a + (p.passed || 0), 0);
      const failedAll = pipelines.reduce((a, p) => a + (p.failed || 0), 0);
      const stateText = { ok: '全部正常', warn: '有提醒', bad: '有异常' };

      return h('div', { style: { padding: '0 0 24px' } },
        h(TabHeader, {
          title: '流程监控',
          sub: '每条流程今天跑到哪、哪个环节卡住。只读体检产物，判据在巡检脚本里。',
          tone,
          right: h('button', {
            style: { ...UI.btnSm, marginLeft: 8 },
            onClick: () => { load(); if (onChanged) onChanged(); },
          }, '刷新'),
        }),

        // ── ① 顶部总灯 ──
        err
          ? h('div', {
            style: {
              ...{ border: "1px solid rgba(127,127,127,.2)", borderRadius: UI.r.lg, background: "transparent" }, padding: '12px 16px', marginBottom: 12,
              border: '1px solid ' + UI.color.bad.bd, color: UI.color.bad.fg,
            },
          }, '读不到流程数据：' + err)
          : !data
            ? h('div', { style: { ...{ border: "1px solid rgba(127,127,127,.2)", borderRadius: UI.r.lg, background: "transparent" }, padding: 16, opacity: 0.6 } }, '读取中…')
            : h('div', {
              style: {
                ...{ border: "1px solid rgba(127,127,127,.2)", borderRadius: UI.r.lg, background: "transparent" }, padding: '12px 16px', marginBottom: 14,
                display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap',
                border: '1px solid ' + toneOf(data.state).bd,
                background: toneOf(data.state).bg,
              },
            },
              h('span', {
                style: {
                  ...{ display: "inline-block", padding: "2px 8px", borderRadius: UI.r.pill, fontSize: UI.fs.tiny, whiteSpace: "nowrap" }, background: toneOf(data.state).bg,
                  color: toneOf(data.state).fg, border: '1px solid ' + toneOf(data.state).bd,
                  fontWeight: 600,
                },
              }, stateText[data.state] || data.state),
              h('span', { style: { fontSize: UI.fs.body, fontWeight: 600 } },
                '跑通 ' + passedAll + ' / ' + totalAll + ' 环节'),
              failedAll > 0 && h('span', {
                style: { fontSize: UI.fs.body, color: UI.color.bad.fg, fontWeight: 600 },
              }, '未跑通 ' + failedAll),
              h('span', {
                style: { fontSize: UI.fs.small, opacity: 0.6, marginLeft: 'auto' },
              }, '数据时间：' + (data.generated_at || '未知')),
            ),

        // ── ② 二级栏目：一行一个流程 ──
        pipelines.map((p) => {
          const open = !openSet || openSet[p.id] !== false;
          const pt = toneOf(p.ok === true ? 'ok' : (p.ok === false ? 'bad' : 'mute'));
          return h('div', {
            key: p.id,
            style: {
              ...{ border: "1px solid rgba(127,127,127,.2)", borderRadius: UI.r.lg, background: "transparent" }, padding: 0, marginBottom: 14, overflow: 'hidden',
              border: '1px solid ' + (p.ok === false || p.missing ? UI.color.bad.bd : 'rgba(127,127,127,.25)'),
            },
          },
            // 栏目头（可点折叠）
            h('div', {
              style: {
                padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10,
                cursor: 'pointer', background: 'rgba(127,127,127,.04)',
                borderBottom: open ? '1px solid rgba(127,127,127,.18)' : 'none',
              },
              onClick: () => setOpenSet((prev) => ({ ...(prev || {}), [p.id]: !open })),
            },
              h('span', { style: { fontSize: 12, opacity: 0.5, width: 12 } }, open ? '▾' : '▸'),
              h('span', { style: { fontSize: UI.fs.body, fontWeight: 600 } }, p.name || p.id),
              h('span', {
                style: {
                  ...{ display: "inline-block", padding: "2px 8px", borderRadius: UI.r.pill, fontSize: UI.fs.tiny, whiteSpace: "nowrap" }, background: pt.bg, color: pt.fg,
                  border: '1px solid ' + pt.bd, fontSize: UI.fs.tiny,
                },
              }, p.missing ? '无数据' : (p.ok ? '正常' : '异常')),
              h('span', { style: { fontSize: UI.fs.small, opacity: 0.7 } },
                (p.passed || 0) + '/' + (p.total || 0) + ' 跑通'
                + ((p.failed || 0) > 0 ? '，' + p.failed + ' 未跑通' : '')
                + ((p.pending || 0) > 0 ? '，' + p.pending + ' 待核验' : '')),
              p.isToday === false && h('span', {
                style: { fontSize: UI.fs.tiny, color: UI.color.warn ? UI.color.warn.fg : '#e8a33c' },
              }, '⚠ 非今天数据'),
              h('span', {
                style: { fontSize: UI.fs.tiny, opacity: 0.5, marginLeft: 'auto' },
              }, p.desc || ''),
            ),
            // 栏目体（展开才显示）
            open && h('div', { style: { padding: '6px 14px 12px' } },
              p.missing
                ? h('div', {
                  style: { padding: '10px 0', fontSize: UI.fs.body, color: UI.color.bad.fg },
                }, '⚠ ' + (p.note || '没有体检产物') + '（' + (p.source || '路径未知') + '）')
                : h('table', { style: { width: '100%', borderCollapse: 'collapse', fontSize: UI.fs.small } },
                  h('thead', null,
                    h('tr', null,
                      ['环节', '判据', '结果', '证据'].map((t, i) =>
                        h('th', {
                          key: i,
                          style: {
                            textAlign: 'left', padding: '6px 8px', fontWeight: 600,
                            fontSize: UI.fs.tiny, opacity: 0.62,
                            borderBottom: '1px solid rgba(127,127,127,.2)',
                            width: i === 0 ? '15%' : (i === 2 ? '9%' : 'auto'),
                          },
                        }, t)),
                    )),
                  h('tbody', null,
                    (p.stages || []).map((st, i) => {
                      const sv = stageView(st);
                      return h('tr', {
                        key: i,
                        style: st.state === 'bad' ? { background: 'rgba(244,49,70,.06)' } : null,
                      },
                        h('td', { style: { padding: '7px 8px', fontWeight: 600 } }, st.name),
                        h('td', { style: { padding: '7px 8px', opacity: 0.75 } }, st.desc),
                        h('td', { style: { padding: '7px 8px' } },
                          h('span', {
                            style: {
                              ...{ display: "inline-block", padding: "2px 8px", borderRadius: UI.r.pill, fontSize: UI.fs.tiny, whiteSpace: "nowrap" }, background: sv.tone.bg, color: sv.tone.fg,
                              border: '1px solid ' + sv.tone.bd, fontSize: UI.fs.tiny,
                            },
                          }, sv.text)),
                        h('td', {
                          style: {
                            padding: '7px 8px', opacity: 0.62,
                            wordBreak: 'break-all',
                            fontSize: UI.fs.tiny, lineHeight: 1.5,
                          },
                        }, st.evidence),
                      );
                    }),
                  ),
                ),
            ),
          );
        }),

        // 没有流程时的兜底
        data && pipelines.length === 0 && h('div', {
          style: { ...{ border: "1px solid rgba(127,127,127,.2)", borderRadius: UI.r.lg, background: "transparent" }, padding: 16, opacity: 0.6 },
        }, '还没有登记任何流程（后端 PIPELINE_DIRS 为空）'),

        // 底部说明
        data && h('div', {
          style: { fontSize: UI.fs.tiny, opacity: 0.45, padding: '4px 2px' },
        }, data.hint || ''),
      );
    }

    /**
     * 执行路由（2026-11-18 boss要的）
     *
     * boss原话（08:57）：
     *   「在任务因为一些模型导致的意外情况下，可以实现自动路由其他模型，
     *    来保证任务继续进行下去。目的是在不降低任务流程的情况下在执行步骤中实现更短的时间。」
     * boss原话（09:15）：
     *   「模型路由切换按照哨兵系统里面的五个备选来，都失败则提醒人工接管，
     *    自动发起的会话也接管该流程」
     *
     * ⛔ 这一页**纯只读**：
     *   换模型是后端在「报错那一瞬间」自动做的（等不等、换谁、什么时候叫人，都有判据）。
     *   页面上**不提供任何手动按钮**——手动干预会跟后端自动判断打架，反而更乱。
     *   要出问题，去「待接管」那条告警里看，或者在会话里手动说话。
     */
    function RouterTab({ onChanged }) {
      const [data, setData] = useState(null);
      const [err, setErr] = useState('');
      const [tick, setTick] = useState(0);

      const load = () => {
        fetch(API + '/exec-router', { cache: 'no-store' })
          .then((r) => r.json())
          .then((body) => {
            if (!body.ok) throw new Error(body.error || '读取失败');
            setData(body);
            setErr('');
          })
          .catch((cause) => {
            setData(null);
            setErr(String(cause && cause.message ? cause.message : cause));
          });
      };

      useEffect(() => { load(); }, [tick]);

      const tone = UI.pageTone.router;
      const stats = (data && data.stats) || {};
      const items = (data && data.items) || [];
      const sessions = (data && data.sessions) || [];
      const rules = (data && data.rules) || {};

      // 会话来源分类的中文说法（boss要看得懂，不许甩英文 kind）
      const KIND_CN = { task: '任务会话', schedule: '定时任务会话', subagent: '子代理', manual: '人工会话' };
      const kindText = (k) => KIND_CN[k] || (k || '—');

      const card = {
        border: '1px solid rgba(127,127,127,.2)', borderRadius: UI.r.lg,
        padding: '12px 14px', marginBottom: 12, background: 'transparent',
      };
      const cell = { fontSize: UI.fs.body, padding: '6px 8px', verticalAlign: 'top' };
      const head = { fontSize: UI.fs.tiny, textAlign: 'left', padding: '6px 8px', opacity: 0.55, fontWeight: 500 };

      return h('div', { style: { padding: '0 0 24px' } },
        h(TabHeader, {
          title: '执行路由',
          sub: '任务跑起来之后的调度台：报错当场换模型（用哨兵那 5 个备份，全失败才叫人接管）。这一页只读，动作都在后端自动做。',
          tone,
          right: h('button', {
            style: { ...UI.btnSm, marginLeft: 8 },
            onClick: () => { setTick(Date.now()); if (onChanged) onChanged(); },
          }, '刷新'),
        }),

        // ── ① 总状态 ──
        err
          ? h('div', { style: { ...card, borderColor: 'var(--dsw-alias-error-color, #f43146)' } },
            '读取失败：' + err)
          : null,

        data && h('div', { style: card },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
            h('span', {
              style: {
                fontSize: UI.fs.tiny, padding: '2px 8px', borderRadius: 999,
                border: '1px solid ' + (data.dryRun ? UI.color.warn.fg || '#e8a33c' : UI.color.ok.fg || '#0d9458'),
                color: data.dryRun ? (UI.color.warn.fg || '#e8a33c') : (UI.color.ok.fg || '#0d9458'),
              },
            }, data.dryRun ? '演练（不动任何会话）' : '真跑'),
            h('span', { style: { fontSize: UI.fs.body } },
              '备用模型 ' + (rules.fallbackTotal || 0) + ' 个 ｜ 每次最多换 ' + (rules.maxAttemptsPerStep || 0) + ' 次 ｜ 换完补一句「' + (rules.continuePrompt || '继续进行下一步') + '」'),
          ),
          h('div', { style: { fontSize: UI.fs.tiny, opacity: 0.5, marginTop: 6 } },
            '版本 ' + (data.version || '—') + ' ｜ 启动于 ' + (stats.startedAt || '—')),
        ),

        // ── ② 干了多少活 ──
        data && h('div', { style: card },
          h('div', { style: { fontSize: UI.fs.tiny, opacity: 0.55, marginBottom: 8 } }, '这次启动以来'),
          h('div', { style: { display: 'flex', gap: 22, flexWrap: 'wrap' } },
            [
              ['看到模型报错', stats.errorsSeen, UI.color.mute],
              ['换了模型', stats.switchOk, UI.color.ok],
              ['换失败', stats.switchFailed, UI.color.bad],
              ['报人工接管', stats.needHuman, UI.color.bad],
              ['放过人工会话', stats.skippedManual, UI.color.mute],
              ['不是模型错（没换）', stats.skippedNotModel, UI.color.mute],
            ].map((row) => h('div', { key: row[0], style: { minWidth: 92 } },
              h('div', { style: { fontSize: 22, fontWeight: 600, color: (row[2] && row[2].fg) || 'inherit' } }, String(row[1] == null ? 0 : row[1])),
              h('div', { style: { fontSize: UI.fs.tiny, opacity: 0.6 } }, row[0]),
            )),
          ),
        ),

        // ── ③ 正在接力的会话 ──
        data && h('div', { style: card },
          h('div', { style: { fontSize: UI.fs.tiny, opacity: 0.55, marginBottom: 8 } },
            '正在或刚刚处理过的会话（' + items.length + ' 条）'),
          items.length === 0
            ? h('div', { style: { fontSize: UI.fs.body, opacity: 0.5, padding: '10px 2px' } },
              '这一轮还没换过模型 —— 说明到目前为止没有撞上模型报错。')
            : h('table', { style: { width: '100%', borderCollapse: 'collapse' } },
              h('thead', null, h('tr', null,
                ['会话', '来源', '换过几次', '换到谁', '最近动静'].map((t) => h('th', { key: t, style: head }, t)),
              )),
              h('tbody', null, items.map((it) => h('tr', {
                key: it.sessionId, style: { borderTop: '1px solid rgba(127,127,127,.12)' },
              },
                h('td', { style: cell }, it.title || ('（尾号 ' + String(it.sessionId || '').slice(-6) + '）')),
                h('td', { style: cell }, kindText(it.kind)),
                h('td', { style: cell }, String(it.attempts || 0)),
                h('td', { style: { ...cell, fontSize: UI.fs.tiny } }, (it.tried || []).length ? it.tried.join(' → ') : '—'),
                h('td', { style: { ...cell, fontSize: UI.fs.tiny, opacity: 0.7 } }, it.lastAt || '—'),
              ))),
            ),
        ),

        // ── ④ 谁允许被自动换模型 ──
        data && h('div', { style: card },
          h('div', { style: { fontSize: UI.fs.tiny, opacity: 0.55, marginBottom: 8 } },
            '当前会话归属（只自动管「自动发起」的：任务 / 定时 / 子代理；人工的一个不碰）'),
          sessions.length === 0
            ? h('div', { style: { fontSize: UI.fs.body, opacity: 0.5, padding: '10px 2px' } }, '现在没有活着的会话。')
            : h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
              sessions.map((s, i) => h('span', {
                key: s.sessionId + i,
                title: s.why || '',
                style: {
                  fontSize: UI.fs.tiny, padding: '3px 9px', borderRadius: 999,
                  border: '1px solid ' + (s.auto ? (UI.color.ok.fg || '#0d9458') : 'rgba(127,127,127,.3)'),
                  color: s.auto ? (UI.color.ok.fg || '#0d9458') : 'inherit',
                  opacity: s.auto ? 1 : 0.55,
                },
              }, (s.title || String(s.sessionId || '').slice(-6)) + ' · ' + kindText(s.kind))),
            ),
        ),

        // ── ⑤ 最近动作（给查账用）──
        data && (stats.recent || []).length > 0 && h('div', { style: card },
          h('div', { style: { fontSize: UI.fs.tiny, opacity: 0.55, marginBottom: 8 } }, '最近动作'),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            stats.recent.slice(-12).reverse().map((r, i) => h('div', {
              key: i, style: { fontSize: UI.fs.tiny, opacity: 0.72 },
            }, (r.at || '') + ' · ' + (r.act || '') + ' · ' + (r.title || r.sid || '')
              + (r.from ? (' ｜ ' + r.from + ' → ' + r.to) : '')
              + (r.why ? (' ｜ ' + r.why) : ''))),
          ),
        ),

        h('div', { style: { fontSize: UI.fs.tiny, opacity: 0.4, padding: '2px' } },
          '这一页只读。要停掉自动换模型：在 哨兵系统 目录建一个「执行路由_只读.json」写 {"dryRun": true}，刷新即生效。'),
      );
    }


    // ── Tab 二：历史完成 ────────────────────────────────────────
    /**
     * 历史完成列表。
     * 数据是 Windows 计划任务自己的运行日志（事件 102=开始、201=完成），
     * 按任务汇总：跑了多少次、最近一次什么时候、返回码多少。
     * 点任意一行跳到「现行脚本」并展开那一条的详情。
     */
    /**
     * 历史完成（boss 2026-10-20 定）：
     *   这一页**只显示哨兵任务的记录**，别的（Windows 脚本任务那些）都不显示。
     *   数据来自哨兵系统自己记的流水：每次「到点开一个新会话跑一遍」记一条，
     *   跑成功和跑失败都记（跑失败更要看，藏起来等于假绿）。
     */
    function HistoryTab({ onOpenTask, refreshAt }) {
      const [days, setDays] = useState('7');
      const [rows, setRows] = useState(null);
      const [err, setErr] = useState(null);
      const [loading, setLoading] = useState(true);
      const [tick, setTick] = useState(0);
      // ⚠️ 2026-10-26 15:0x：点「看这次」失败时立这个标记，让下面那次刷新**别清掉红字**
      //   （原来失败 → setTick → 刷新 effect 无条件 setErr(null) ⇒ 红字一闪就没，
      //     boss报「诊断的红字我拿不到，点击就一闪消失了」）
      const errStickyRef = useRef(false);
      // ── 删除相关（boss 2026-10-21 20:0x 要的）──
      //   picked  = 批量删：勾了哪几条（key = sessionId 或 at|task）
      //   confirmDel = 哪一行在等「再点一次确认」（防误删）
      //   deleting = 正在删（防重复点）
      const [picked, setPicked] = useState({});
      const [confirmDel, setConfirmDel] = useState('');
      const [deleting, setDeleting] = useState(false);
      const [confirmBatch, setConfirmBatch] = useState(false);
      // ⚠️ 2026-10-29 boss拍板：「历史完成改成一页 50 条，以翻页的形式存在」。
      //   page = 现在在第几页（1 起）；切页只改这一页显示哪 50 条。
      const [page, setPage] = useState(1);
      // ⚠️ 2026-10-21 20:0x boss：「将『历史完成』各列数据紧凑排序」
      //   列宽从 `1fr / 150 / 150 / 100` 收紧到 `1fr / 92 / 138 / 78 / 74`（最后 74 给删除按钮）
      //   —— 原来结果列给 150px 太空（药丸就俩字），会话列 100px 只写「有会话」也浪费。
      // ⚠️ 2026-10-24 00:5x：加了「工作区」列（boss要求四个 tab 任务列后面都有）
      // ⚠️ 2026-10-24 14:35（boss 14:25 拍板「列宽全统一、任务列 440px」）：
      //   列宽改引用 `UI.cols`（共用列宽表）⇒ 五页同名列宽度一致。
      const HGRID = UI.cols.task + ' ' + UI.cols.workspace + ' ' + UI.cols.result + ' ' + UI.cols.done + ' ' + UI.cols.session + ' ' + UI.cols.action;
      const hth = {
        fontSize: 13, fontWeight: 600, letterSpacing: '.4px', textAlign: 'left',
        padding: '9px 10px', whiteSpace: 'nowrap', opacity: 0.72,
      };

      /** 一行的稳定 key（没有 sessionId 的用「时间+任务」兜底） */
      const rowKey = (s) => String(s.sessionId || ((s.at || '') + '|' + (s.task || '')));

      useEffect(() => {
        let alive = true;
        setLoading(true);
        fetch(API + '/own-history?days=' + days, { cache: 'no-store' })
          .then((r) => r.json())
          .then((b) => {
            if (!alive) return;
            if (!b.ok) throw new Error(b.error || '读取失败');
            setRows(b.rows || []);
            // ⚠️️ 2026-10-26 15:0x 修「红字一闪就消失，boss拿不到诊断」：
            //   这里原来**无条件** setErr(null)。但点「看这次」失败时，代码是
            //     setErr(错误) → setTick(重拉列表) → 本 effect 跑 → setErr(null)
            //   ⇒ 刚写上的红字**被自己这次刷新冲掉了**，boss只看到一闪。
            //   改法：点击失败会立一个 sticky 标记，这一轮**不清**（下一次点击自己会清）。
            if (errStickyRef.current) errStickyRef.current = false
            else setErr(null);
          })
          .catch((e) => { if (alive) setErr(String(e && e.message ? e.message : e)); })
          .finally(() => { if (alive) setLoading(false); });
        return () => { alive = false; };
      }, [days, tick, refreshAt]);

      // 一条流水 = 一次运行（后端已按boss 2026-10-21 定的规则排好：异常最上 → 完成 → 未读 → 已看）
      const summary = rows || [];

      // ── 翻页（boss 2026-10-29 23:0x 拍板：「历史完成改成一页 50 条，以翻页的形式存在」）──
      //   为什么在前端切页（不在后端切）：
      //     · 后端 `/own-history` 返回的是**已经排好序**的完整列表（异常在前、未读其次）。
      //       在前端按这个顺序切片 ⇒ 第 1 页就是「最该看的那批」，boss定的排序口径一点没变。
      //     · 后端切页要加参数、要改接口、还要重启插件；前端切页改完刷新页面就生效。
      //   每页 50 条（boss原话「一页 50 条会话」）。
      const PAGE_SIZE = 50;
      const totalPages = Math.max(1, Math.ceil(summary.length / PAGE_SIZE));
      // 页码越界保护：删完记录后总页数变少、或者切了时间范围 ⇒ 回到最后一页/第一页
      const curPage = Math.min(Math.max(1, page), totalPages);
      const pageRows = summary.slice((curPage - 1) * PAGE_SIZE, curPage * PAGE_SIZE);
      // 切了时间范围（近 1/3/7 天）⇒ 回到第 1 页（不然可能停在一个空页上）
      useEffect(() => { setPage(1); }, [days]);
      // 删完记录导致总页数变少 ⇒ 把页码拉回有效范围
      useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);

      /**
       * 点「看这次 / 再看看」：打开那次会话 + 记一笔「我看过了」。
       *
       * ⚠️⚠️ 2026-10-24 09:00 修「点『再看看』打不开会话窗口」（boss报的 bug）。
       *   真根因（读 DSH 客户端源码读出来的）：
       *     DSH 打开会话前先在自己**这份页面的会话清单**里找这条，找不到就直接抛
       *     `unknown session` 并且**什么都不打开**。
       *     页面开久了 / 中途断过连接 / 会话是后台定时任务开出来的 ⇒ 清单可能比主机旧
       *     ⇒ 就出现「网页版（新页面）点得开、一直开着的窗口点不开」。
       *   ⇒ 打开逻辑统一收进 `openSessionByTarget()`（先刷清单、再打开、切面板、回读验证）。
       *   ⚠️ 归档判断改成用**这一行带来的 `archived` 字段**（准），
       *     不再自己另查一次 7 天流水（原来查 7 天，而界面可能开着 30/90 天 ⇒
       *     老会话查不到就当成"没归档"，点了照样没反应）。
       *
       * ⚠️⚠️⚠️ 2026-10-25 12:2x 改（boss 12:0x 原话）：
       *   「**你帮我把我说的这个问题修好就可以了，至于已经归档进去了，你就不用管了，
       *     让我能够在点击的时候正常打开就可以，我来手动处理。**」
       *
       *   boss要的是**点一下就打开**（不是点两下）。
       *   原来：归档的行点「看这次」⇒ 只弹一句提示、**不打开** ⇒ 要再点旁边的「还原并打开」
       *        ⇒ boss嫌烦（这就是 10-25 上午报「打不开会话」的直接原因）。
       *   现在：**点「看这次」时发现是归档的 ⇒ 自动先还原、再打开**（一次点击到位）。
       *        「还原并打开」那个按钮**保留**（boss说存量他自己手动处理，入口不能拆）。
       *
       *   为什么能这么改：后端 `own-unarchive` 这一步**已经把两件事都做了** ——
       *     ① 从归档清单拿掉（不归档了） ② 挂回一级工作区（10-21 实测：光还原不够，得挂回去）
       *   ⇒ 还原完直接走 `openSessionByTarget()` 就能真打开。
       *   实测（2026-10-25 12:1x，拿真数据试过）：`own-unarchive` 返回 `openable: true`、
       *   `attached: <WORKSPACE_ROOT>\管理` ⇒ 这条路是通的。
       *
       * @param {string} sid      会话 id
       * @param {boolean} archived 这一行是不是已归档
       */
      const openSessionById = async (sid, archived) => {
        if (!sid) return;
        setErr(null);
        // 已归档：**自动先还原再打开**（boss 12:0x 定的：点一下就要能打开）
        if (archived === true) {
          const r = await unarchiveAndOpen(sid, { silent: true });
          if (r === 'failed') {
            // 还原/打开没成功 ⇒ 如实说（不假装打开了）
            setTick((n) => n + 1);
            return;
          }
          // 还原+打开成功 ⇒ 记一笔「我看过了」
          try {
            await fetch(API + '/own-run-seen', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ sessionId: sid }),
            });
            bumpStatusNow();   // 2026-10-26 方案 A：顶部灯／侧边栏 +N 当场跟着变
          } catch { /* 记账失败不影响看会话 */ }
          setTick((n) => n + 1);
          return;
        }
        const r = await openSessionByTarget(sid);
        if (!r.ok) {
          // ⚠️ 2026-10-26 15:0x：立 sticky 标记，让下面 setTick 触发的那次刷新**别清掉红字**
          //   （否则「诊断」一闪就没，boss拿不到 —— 就是他报的那个问题）
          errStickyRef.current = true;
          setErr(r.error || '打不开这个会话');
          setTick((n) => n + 1);
          return;
        }
        // 记账：看过 = 点进了那次执行产生的会话（跟「哨兵任务」页同一条路）
        try {
          await fetch(API + '/own-run-seen', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: sid }),
          });
          bumpStatusNow();   // 2026-10-26 方案 A：顶部灯／侧边栏 +N 当场跟着变
        } catch { /* 记账失败不影响看会话 */ }
        // 重新拉 → 这条沉到下面
        setTick((n) => n + 1);
      };

      /**
       * 还原一个被归档的会话，然后打开它。
       *
       * ⚠️ 2026-10-21 17:1x boss问的：「这一条我打不开，是因为我们把会话归档了所以打不开吗？」
       *   → **是**。DSH 里**归档的会话打不开**（必须先取消归档）——
       *     这是 DSH 的规矩，资料库插件当初也是这么绕的（restoreSession → unarchiveSession）。
       *
       * ⚠️⚠️ 17:3x 实测又挖出一层：**光还原还不够**。
       *   `unarchiveSession` 只把会话从**归档清单**里拿掉，**不会挂回工作区**。
       *   而 DSH 打开会话的条件是「不在归档清单 **且** 在某个工作区下」→
   *   不挂回去 = **照样打不开**。
       *   → 后端已经补了「挂回一级工作区」这一步；这里看它回来说的 `openable`：
       *     **挂不回去就如实说**，不假装打开。
       *
       * ⚠️ 2026-10-25 12:2x：加 `silent` 模式 ——
       *   「看这次」按钮现在会**自动**走这条路（boss要「点一下就打开」），
       *   这时**成功就不弹提示**（boss点一下就该看到会话，不是看到一句说明）。
       *   `silent` 时只在**失败**时说话。
       *
       * @param {string} sid 会话 id
       * @param {{silent?: boolean}} opts silent=true 时成功不弹提示（只报失败）
       * @returns {Promise<'ok'|'failed'>} ok=还原且打开了；failed=没成功（提示已给出）
       */
      const unarchiveAndOpen = async (sid, opts) => {
        const silent = !!(opts && opts.silent);
        if (!sid) return 'failed';
        setErr(null);
        let body = null;
        try {
          const res = await fetch(API + '/own-unarchive', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: sid }),
          });
          body = await res.json();
          if (!body.ok) throw new Error(body.error || '还原失败');
        } catch (e) {
          errStickyRef.current = true;   // 2026-10-26：别让随后的刷新清掉红字
          setErr('还原失败：' + String(e && e.message ? e.message : e));
          return 'failed';
        }
        // 还原完了，但**挂不回工作区** → boss还是打不开 → 如实说
        if (body.openable === false) {
          errStickyRef.current = true;
          setErr('已经取消归档了，但这个会话挂不回工作区（它的工作目录跟现役工作区对不上），'
            + '所以还是打不开。' + (body.attachNote ? '（' + body.attachNote + '）' : ''));
          setTick((n) => n + 1);
          return 'failed';
        }
        // 还原完了 → 现在能打开了
        // ⚠️ 2026-10-24：统一走 openSessionByTarget（先刷会话清单再打开，
        //   否则取消归档之后页面清单里还是没有这条 ⇒ 照样打不开）。
        const r = await openSessionByTarget(sid);
        if (!r.ok) {
          errStickyRef.current = true;
          setErr(r.error || '还原成功了，但还是打不开这个会话');
          return 'failed';
        }
        setTick((n) => n + 1);
        return 'ok';
      };

      /**
       * 删掉运行记录（一条或一批）。boss 2026-10-21 20:0x：
       *   「在每个会话后面加一个『删除』按钮」「在里面增加一个『批量删除』的操作」
       *
       * 【删的是什么 —— 说清楚，别让boss以为删了任务】
       *   · 删的是**这次的运行记录**（历史里这一行）
       *   · 那次的会话文件 → 后端**送 Windows 回收站**（不硬删，能还原）
       *   · **任务本身不动**（它照常跑）
       *   · 产物文件不动（在研究/管理各目录，不归哨兵管）
       *
       * @param {string[]} sids 要删的会话 id 列表
       * @param {string[]} keys 「任务+时间」定位键（**没留下会话的记录**用它，
       *                          形如 "2026-10-22 14:41:39|任务名"）
       */
      const deleteRuns = async (sids, keys) => {
        const ids = (sids || []).filter(Boolean);
        const ks = (keys || []).filter(Boolean);
        if (!ids.length && !ks.length) return;
        setDeleting(true);
        setErr(null);
        try {
          const res = await fetch(API + '/own-run-delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ids, keys: ks }),
          });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '删除失败');
          const nRuns = body.removedRuns || 0;
          const nFiles = body.recycled || 0;
          const fails = (body.failed || []).length;
          if (fails) {
            setErr('删掉了 ' + nRuns + ' 条运行记录（会话文件进回收站 ' + nFiles + ' 个）；'
              + '有 ' + fails + ' 个没删成：'
              + (body.failed || []).map((f) => String(f.error || '')).join('；'));
          }
          // 勾选状态清空 + 重新拉
          setPicked({});
          setConfirmDel('');
          setConfirmBatch(false);
          setTick((n) => n + 1);
        } catch (e) {
          setErr('删除失败：' + String(e && e.message ? e.message : e));
        } finally {
          setDeleting(false);
        }
      };

      // 勾了哪几条（分成两类：会话 id 和「任务+时间」定位键）
      // ⚠️ 2026-10-22 补：原来只收 sessionId → **没留下会话的记录批量删不掉**
      //   （boss 17:0x 报「没有删除按钮」）→ 现在两类都收。
      const pickedIds = () => {
        const sids = []
        const keys = []
        for (const s of (rows || [])) {
          if (!picked[rowKey(s)]) continue;
          if (s.sessionId) sids.push(s.sessionId);
          else keys.push(rowKey(s));   // 形如 "2026-10-22 14:41:39|任务名"
        }
        return { sids, keys };
      };
      // 兼容旧调用点：只要会话 id 列表
      const pickedSids = () => pickedIds().sids;
      // 勾了几条（计数用，两类都算）
      const pickedCount = () => {
        let n = 0;
        for (const s of (rows || [])) if (picked[rowKey(s)]) n++;
        return n;
      };

      return h('div', { style: { width: '100%' } },
        // ── 标题栏（boss 21:05：四个 tab 用同一套，一眼知道在哪一页）──
        h(TabHeader, {
          // ⚠️ 2026-10-28 22:30：每页一条自己的主色竖条（boss：每个页面的配色也做一下）
          tone: UI.pageTone.history,
          sub: '只放哨兵任务跑完的记录：每次到点开一个新会话跑一遍就记一条，跑成功、跑失败都记。',
          right: h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
            h('span', { style: { fontSize: 13, opacity: 0.75 } }, '时间范围'),
            h('select', {
              value: days,
              style: { fontSize: 13, padding: '5px 10px', borderRadius: 8,
                       border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                       background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)' },
              onChange: (e) => setDays(e.target.value),
            },
              h('option', { value: '1' }, '近 1 天'),
              h('option', { value: '3' }, '近 3 天'),
              h('option', { value: '7' }, '近 7 天'),
            ),
            h('span', { style: { fontSize: 12, opacity: 0.6 } },
              loading ? '正在读取…'
                : (totalPages > 1
                  ? ('共 ' + summary.length + ' 条运行记录 · 第 ' + curPage + '/' + totalPages + ' 页')
                  : ('共 ' + summary.length + ' 条运行记录'))),
          ),
        }),

        h('p', { style: { fontSize: 13, opacity: 0.7, margin: '0 0 12px', lineHeight: 1.7 } },
          'Windows 脚本任务那边有自己的运行日志，不在这儿显示。'),

        err && h('div', {
          style: Object.assign({ fontSize: 13, color: 'var(--dsw-alias-error-color, #f43146)',
                                 lineHeight: 1.7 }, cardStyle({
            borderColor: 'var(--dsw-alias-error-color, #f43146)',
          })),
        }, '读取失败：' + err),

        !loading && !err && summary.length === 0 &&
          h('div', { style: { fontSize: 13, opacity: 0.7, lineHeight: 1.7 } },
            '这段时间没有哨兵任务的运行记录。',
            h('br'),
            '（哨兵任务每到点开一个新会话跑一遍就会记一条；跑成功、跑失败都记。）'),

        // ── 批量删除工具条（boss 2026-10-21 20:0x：「在里面增加一个『批量删除』的操作」）──
        //   ⚠️ 两段式确认：先「删除选中(N)」→ 再点「确认删除」才真删。
        //      理由：删是不可逆动作（虽然会话进回收站，但运行记录是直接没的），
        //      点一下手滑就删掉一片 —— 必须留一道确认。
        !loading && !err && summary.length > 0 &&
          h('div', {
            // 工具条**单独一块**（淡底 + 细边），跟下面的表格分开（boss 21:05：要分隔）
            style: {
              display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10, flexWrap: 'wrap',
              padding: '8px 12px', borderRadius: 10,
              border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.16))',
              background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.05))',
            },
          },
            (() => {
              // ⚠️ 2026-10-29 23:3x boss拍板：「**全选 只选当页**」。
              //   ⇒ 「全选」的作用域从「整个时间范围（跨页）」改成「**当前这一页的 50 条**」。
              //   （boss 10-21 的老口径是「全选 = 全选这段时间内的全部」；
              //     加了翻页以后boss明确改成只看当页 ⇒ 以boss最新口径为准。）
              //
              //   勾选**跨页累计**：在第 1 页勾几行 → 翻到第 2 页再勾几行 → 两页的勾都留着，
              //   「批量删除（N）」的 N 是**累计数**。取消勾选只取消**当前页**这几行。
              const pageKeys = pageRows.map(rowKey);
              const allOn = pageKeys.length > 0 && pageKeys.every((k) => picked[k]);
              return h('label', {
                title: pageKeys.length
                  ? ('勾上当前这一页的 ' + pageKeys.length + ' 条运行记录')
                  : '这一页没有记录',
                style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' },
              },
                h('input', {
                  type: 'checkbox',
                  checked: allOn,
                  disabled: deleting,
                  onChange: (e) => {
                    const on = e.target.checked;
                    setPicked((prev) => {
                      const next = { ...prev };
                      for (const k of pageKeys) {
                        if (on) next[k] = true; else delete next[k];
                      }
                      return next;
                    });
                    setConfirmBatch(false);
                  },
                }),
                // 页数多的时候写清楚「本页」，免得以为勾的是全部
                totalPages > 1 ? '全选本页' : '全选');
            })(),
            (() => {
              // ⚠️ 2026-10-22 改：计数和删除都要**含没留下会话的记录**
              //   （原来只数 sessionId → 勾了「没会话」的行，批量删按钮都不亮）
              const n = pickedCount();
              // ⚠️ 2026-10-29 23:3x：勾选**跨页累计**（在第 1 页勾的，翻到第 2 页还在）
              //   ⇒ 计数是累计数，提示里说清楚，免得以为翻页就把勾丢了。
              const tail = totalPages > 1 ? '（勾选跨页累计）' : '';
              if (!n) return h('span', { style: { fontSize: 12, opacity: 0.5 } },
                '勾几行可以批量删' + tail);
              return confirmBatch
                ? h('span', { style: { display: 'inline-flex', gap: 8, alignItems: 'center' } },
                  h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-error-color, #f43146)', fontWeight: 600 } },
                    '确认删掉这 ' + n + ' 条运行记录？'),
                  h('button', {
                    disabled: deleting,
                    onClick: () => { const p = pickedIds(); deleteRuns(p.sids, p.keys); },
                    style: { fontSize: UI.fs.small, padding: '3px 9px', borderRadius: UI.r.sm, cursor: 'pointer',
                             border: '1px solid var(--dsw-alias-error-color, #f43146)',
                             background: 'transparent', color: 'var(--dsw-alias-error-color, #f43146)', fontWeight: 600 },
                  }, deleting ? '删除中…' : '确认删除'),
                  h('button', {
                    disabled: deleting,
                    onClick: () => setConfirmBatch(false),
                    style: { fontSize: UI.fs.small, padding: '3px 9px', borderRadius: UI.r.sm, cursor: 'pointer',
                             border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                             background: 'transparent', color: 'inherit' },
                  }, '取消'))
                : h('button', {
                  disabled: deleting,
                  onClick: () => setConfirmBatch(true),
                  title: '批量删除：把勾选的这些运行记录删掉（会话文件进回收站，任务本身不动）',
                  style: { fontSize: UI.fs.small, padding: '3px 9px', borderRadius: UI.r.sm, cursor: 'pointer',
                           border: '1px solid var(--dsw-alias-error-color, #f43146)',
                           background: 'transparent', color: 'var(--dsw-alias-error-color, #f43146)' },
                }, '批量删除（' + n + '）');
            })()),

        summary.length > 0 && h('div', { style: TABLE.shell },
          h('div', {
            style: { display: 'grid', gridTemplateColumns: HGRID, alignItems: 'center', gap: 10,
                     padding: '0 16px 0 16px' },
          },
            h('span', { style: TABLE.head }, '任务'),
            h('span', { style: TABLE.head }, '工作区'),
            h('span', { style: TABLE.head }, '结果'),
            h('span', { style: TABLE.head }, '完成时间'),
            h('span', { style: TABLE.head }, '会话'),
            h('span', { style: TABLE.head }, '操作'),
          ),
          h('div', { style: { maxHeight: 'calc(100vh - 390px)', minHeight: '300px',
                              overflowY: 'auto', overflowX: 'hidden' } },
            // ⚠️ 2026-10-29：一页 50 条 ⇒ 这里渲染的是**当前页**那 50 条（pageRows），
            //   不是全部（summary）。翻页条在表格下方。
            pageRows.map((s, i) => h('div', {
              key: (s.at || '') + '|' + s.task + '|' + (s.sessionId || ''),
              style: { display: 'grid', gridTemplateColumns: HGRID, alignItems: 'center', gap: 10,
                       fontSize: 13,
                       ...TABLE.row,
                       ...(i === pageRows.length - 1 ? TABLE.rowLast : {}),
                       ':hover': TABLE.hover },
            },
              h('span', { style: { minWidth: 0, overflow: 'hidden', display: 'flex', alignItems: 'center', gap: 6 } },
                // ① 勾选框（批量删用，boss 2026-10-21 20:0x）
                //    放在任务名**前面**，不单独占一列（省地方，也符合"选这一行"的直觉）
                h('input', {
                  type: 'checkbox',
                  checked: !!picked[rowKey(s)],
                  disabled: deleting,
                  title: '勾上可以批量删',
                  onClick: (e) => e.stopPropagation(),
                  onChange: (e) => {
                    const k = rowKey(s);
                    const on = e.target.checked;
                    setPicked((prev) => {
                      const next = { ...prev };
                      if (on) next[k] = true; else delete next[k];
                      return next;
                    });
                    setConfirmBatch(false);
                  },
                  style: { flexShrink: 0, cursor: 'pointer' },
                }),
                h('span', {
                  onClick: () => {
                    // ⚠️⚠️ 2026-10-21 11:4x 改（boss）：
                    //   「默认点开前面的任务名称就应该是打开完成会话的窗口的，
                    //     但是现在是跳转哨兵任务里面，这里逻辑有冲突」
                    //
                    // ⚠️⚠️ 2026-10-21 18:4x 又改（boss截图报的同一个问题又出现了）：
                    //   「正常来讲，打开了应该跳到会话窗口里面，怎么变成了任务编辑里面」
                    //
                    //   这次的真根因有两条，都在下面处理：
                    //     ① **这条记录根本没有 sessionId**（早期数据 / 那次没留下会话）
                    //        → 原来会 `onOpenTask` 跳去任务编辑页 → **正是boss看到的那个现象**
                    //        → 现在**不跳了**，改成提示「这次没留下会话」（见下面 if 分支）
                    //     ② 有 sessionId 但**会话被归档了**（DSH 打不开）
                    //        → 归档判据 18:5x 已修正（原来漏判 61 条）
                    //        → 这里也兜一层：归档的直接走「还原并打开」
                    if (s.sessionId) {
                      if (s.archived) { unarchiveAndOpen(s.sessionId); return; }
                      openSessionById(s.sessionId, s.archived);
                      return;
                    }
                    // 没有会话 → **绝不跳任务编辑页**（boss明确说这是错的）
                    //   如实告诉他：这次没留下会话
                    setErr('这次跑完没留下会话记录（早期数据或那次没开会话），'
                      + '所以没有对话可以打开。要改这条任务，请去「哨兵任务」那一页点它。');
                  },
                  title: s.sessionId
                    ? (s.archived ? '这次跑的会话被归档了，点一下先还原再打开' : '打开这次的对话（这次跑出来的结果）')
                    : '这次没留下会话（打不开对话）',
                  style: { fontSize: 13, fontWeight: 600, cursor: 'pointer',
                           overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                },
                  s.title || s.task,
                  // 未读标记（boss 2026-10-21：完成的优先向上，没看过的看完就沉下去）
                  // ⚠️ 归档的**不算未读**（boss 17:1x 纠正：归档 = 我收起来了，不该再提醒）
                  // ⚠️⚠️ 2026-10-23 23:20 加：**没跑完的也不算未读**（boss 22:2x 的口径：
                  //   「未读」＝跑完了但还没看。没跑完的**不是"没看"，是"没干成"** ⇒ 不该亮黄标，
                  //   它该亮的是「未跑完」那个橙色药丸（在「结果」列）。
                  // ⚠️⚠️ 2026-11-06 00:4x 改：**「未读」由后端算好（`s.unread`）**，前端不再自己拼条件
                  //   （前端拼的那套没有「有会话可看」这一条 ⇒ 模型限流那次一批「没留下会话编号」的运行
                  //    会被永远判成未读、又没有「看这次」按钮 ⇒ boss看不了也消不掉）。
                  //   兜底：后端没给这个字段时，按老条件再补一条「必须有会话」。
                  (typeof s.unread === 'boolean'
                    ? s.unread
                    : (s.ok && s.finished !== false && !s.seen && !s.archived && !!s.sessionId))
                    && h('span', {
                    style: { fontSize: 11, padding: '1px 6px', borderRadius: 999, marginLeft: 6,
                             fontWeight: 600, display: 'inline-block',
                             color: 'var(--dsw-alias-state-warning-primary, #e8a33c)',
                             border: '1px solid var(--dsw-alias-state-warning-primary, #e8a33c)' },
                    title: '跑完了，你还没点开看',
                  }, '未读'),
                  // ⚠️⚠️ 2026-11-06 00:4x 加：**「没开会话」单独标灰**。
                  //   场景：模型限流 ⇒ 会话那步没成 ⇒ 这次跑完压根没留下对话。
                  //   这跟「跑成了但没看」是**两回事**：不是没看，是**没有可看的** ⇒ 不该占着未读的位置。
                  s.noSession && h('span', {
                    style: { fontSize: 11, padding: '1px 6px', borderRadius: 999, marginLeft: 6,
                             fontWeight: 600, display: 'inline-block',
                             color: 'var(--dsw-alias-interface-primary-text-color, #6b7280)',
                             background: 'rgba(127,127,127,.12)' },
                    title: '这次跑完没留下会话（模型没回话），所以没有对话可以看 —— 不算「未读」',
                  }, '没开会话'),
                  // 已归档标记（boss在 DSH 里收走了 → 会话打不开，得先还原）
                  s.archived && h('span', {
                    style: { fontSize: 11, padding: '1px 6px', borderRadius: 999, marginLeft: 6,
                             fontWeight: 600, display: 'inline-block',
                             color: 'var(--dsw-alias-interface-primary-text-color, #6b7280)',
                             background: 'rgba(127,127,127,.12)' },
                    title: '这次跑的会话被归档了（在 DSH 里收走了）→ 直接点打不开，要先还原',
                  }, '已归档')),
                // 「看这次」按钮**往前挪**（boss 11:4x：「查看会话的按钮要往前放」）
                //   —— 从最后一列挪到任务名**右边**，一眼就能点着。
                // ⚠️ 归档的会话在 DSH 里**打不开**（boss 17:1x 问的）→ 给「还原并打开」
                // ⚠️⚠️ 2026-10-23 23:15 加：**没跑完的（finished===false）不给这两个按钮**。
                //   boss 22:2x 的口径：「如果任务没跑完，是不应该进入『历史完成』的；
                //     如果进入了『历史完成』，那就应该是跑完的」
                //   ⇒ 「看这次／还原并打开」是**打开一次完成的对话**的入口，
                //     给一条没跑完的记录挂上它 = 暗示它跑成了 ⇒ 不给。
                //   ⇒ 记录**照样显示**（删掉＝丢记录），只是标成「未跑完」让人看见。
                //  ⇒ 记录**照样显示**（删掉＝丢记录），只是标成「未跑完」让人看见。
                //
                // ⚠️⚠️ 2026-10-25 12:2x 改（boss 12:0x 原话）：
                //   「**让我能够在点击的时候正常打开就可以**」
                //   ⇒ 归档的行**也显示「看这次 / 再看看」**（原来只显示「还原并打开」，
                //     boss要先认出哪个是「还原」那个、再点它 ⇒ 嫌烦、以为点不开）。
                //   ⇒ 两个按钮现在**都能点开**：
                //      · 「看这次 / 再看看」→ 自动先还原再打开（一次到位）
                //      · 「还原并打开」  → 保留原样（boss 12:0x 说存量他自己手动处理，入口不能拆）
                (s.sessionId && s.finished !== false) && h('button', {
                      onClick: () => openSessionById(s.sessionId, s.archived),
                      title: s.archived
                        ? '打开那次的对话（这条被归档了 ⇒ 点一下会自动先还原再打开）'
                        : (s.seen ? '打开那次的对话（已经看过了）' : '打开那次的对话（看完这条就沉下去）'),
                      style: {
                        fontSize: UI.fs.small, padding: '3px 9px', borderRadius: UI.r.sm, cursor: 'pointer',
                        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                        background: 'transparent',
                        color: s.archived
                          ? 'var(--dsw-alias-interface-primary-text-color, #6b7280)'
                          : (s.seen
                              ? 'var(--dsw-alias-body-text-color, inherit)'
                              : 'var(--dsw-alias-state-warning-primary, #e8a33c)'),
                        flexShrink: 0,
                      },
                    }, s.seen ? '再看看' : '看这次'),
                // 「还原并打开」按钮**保留**（boss 12:0x：存量他自己手动处理，但入口不许拆）
                (s.sessionId && s.finished !== false) && s.archived && h('button', {
                      onClick: (e) => { e.stopPropagation(); unarchiveAndOpen(s.sessionId); },
                      title: '这次跑的会话被归档了 —— 点这个先还原再打开（跟「看这次」效果一样）',
                      style: {
                        fontSize: UI.fs.small, padding: '3px 9px', borderRadius: UI.r.sm, cursor: 'pointer',
                        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                        background: 'transparent',
                        color: 'var(--dsw-alias-interface-primary-text-color, #6b7280)',
                        flexShrink: 0,
                      },
                    }, '还原并打开'),
                // 灰色小字 = 任务 id → 点它去「哨兵任务」那一页看这条任务的**定义**
                // ⚠️ 2026-10-23 21:32 修（boss 21:1x 报「名字会显示两遍」）：
                //   原来**无条件**显示 `s.task`（灰色小字），而左边已经有 `s.title || s.task`（任务名）
                //   ⇒ 两个都是同一个名字 ⇒ **每个任务名显示两遍**。
                //   实测：**84/84 条 `task` 与 `title` 完全一样** ⇒ 灰色小字是**纯重复、零信息量**。
                //   ⇒ 改成：**只有两者不一样时**才显示（那才有信息量：左边是显示名、右边是内部 id）。
                (String(s.title || '') !== String(s.task || '')) && h('span', {
                  onClick: () => { if (onOpenTask) onOpenTask(s.task); },
                  title: '点开去「哨兵任务」那一页看这条任务的设置（内部 id：' + s.task + '）',
                  style: { opacity: 0.55, fontSize: 13, cursor: 'pointer',
                           overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                }, s.task)),
              // ── 工作区（boss 2026-10-24：「任务列后面加 1 个工作区列」）──
              wsCell(s.workspace, s.workspacePath),
              // 结果：跑失败要一眼看见（藏起来等于假绿）
              //   v2（boss 11:5x 迭代）：药丸单独一行，错误信息**换行**显示
              //   （原来错误挤在药丸右边，把整行撑高、看着乱）
              // ⚠️ 2026-10-24 00:00：这一格加宽度上限 —— 说明文字太长会溢出到「完成时间」列。
              h('span', { style: { ...TABLE.cell, minWidth: 0, maxWidth: '100%', overflow: 'hidden' } },
                h('span', { style: { display: 'flex' } },
                  h('span', { style: TABLE.pill(
                    // ⚠️ 2026-10-28 22:30：改成引用配色总表（原来三档各写一遍）
                    !s.ok
                      ? UI.color.bad.fg
                      : (s.finished === false
                        ? UI.color.warn.fg
                        : UI.color.ok.fg),
                    !s.ok
                      ? UI.color.bad.bg
                      : (s.finished === false
                        ? UI.color.warn.bg
                        : UI.color.ok.bg)) },
                    !s.ok ? '失败' : (s.finished === false ? '未跑完' : '跑通'))),
                !s.ok && s.error
                  ? h('span', {
                      style: { opacity: 0.62, fontSize: 11, marginTop: 4, lineHeight: 1.5,
                               display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
                               overflow: 'hidden' },
                      title: s.error },
                      String(s.error).slice(0, 120))
                  : null,
                // 没跑完的，说清楚**到底缺什么**（boss 22:46 问「到底是什么问题导致失败」）
                s.finished === false && s.ok
                  ? h('span', {
                      style: { opacity: 0.62, fontSize: 11, marginTop: 4, lineHeight: 1.5,
                               display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
                               overflow: 'hidden',
                               // ⚠️ 2026-10-24 00:00：加宽度上限 —— 不加的话这段文字会**溢出到时间列**，
                               //   把「完成时间」那一格盖住（boss 23:54 截图里看到的就是这个）。
                               maxWidth: '100%', wordBreak: 'break-word' },
                      title: '这次没跑完：' + (s.endReason || '（读不到）')
                        + '　可能：工具调用没返回（被掐断）／模型没产出正文（撞上限）／被停用或顶掉。' },
                      '这次没跑完（' + (s.endReason || '未知') + '）')
                  : null),
              h('span', { style: { fontSize: 12, opacity: 0.75, whiteSpace: 'nowrap',
                                   fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' } },
                s.at || '—'),
              // ⚠️ 原来最后一列是「看这次」按钮 —— 2026-10-21 11:4x **挪到任务名右边**了
              //   （boss：「查看会话的按钮要往前放」）→ 这里改成「那次会话」的信息列。
              h('span', { style: { fontSize: 11, opacity: 0.6, whiteSpace: 'nowrap' } },
                s.sessionId ? '有会话' : '—'),
              // ── 操作列：删除按钮（boss 2026-10-21 20:0x：
              //    「在每个会话后面加一个『删除』按钮」）──
              //
              //    ⚠️ 两段式确认：先「删除」→ 变「确认」→ 再点才真删。
              //      删的是**这次的运行记录**（会话文件进回收站，任务本身不动）。
              h('span', { style: { display: 'flex', justifyContent: 'flex-end' } },
                // ⚠️ 2026-10-22 改：原来「没有 sessionId 的行不给删除按钮」，
                //   boss 17:0x 报「这两条没有删除按钮，不能删除」。
                //   那些行是**真实存在**的运行记录（早期回填的流水、失败那轮没开会话），
                //   它们在清单里就永远删不掉 —— 现在改成**照样给按钮**，
                //   走「任务+时间」定位键删掉那条记录（没有会话文件可回收，属正常）。
                confirmDel === rowKey(s)
                  ? h('button', {
                      disabled: deleting,
                      onClick: () => deleteRuns(
                        s.sessionId ? [s.sessionId] : [],
                        s.sessionId ? [] : [rowKey(s)]),
                      title: '再点一下就真删了',
                      style: { fontSize: UI.fs.small, padding: '3px 9px', borderRadius: UI.r.sm, cursor: 'pointer',
                               border: '1px solid var(--dsw-alias-error-color, #f43146)',
                               background: 'transparent', color: 'var(--dsw-alias-error-color, #f43146)',
                               fontWeight: 600, whiteSpace: 'nowrap' },
                    }, deleting ? '…' : '确认')
                  : h('button', {
                      disabled: deleting,
                      onClick: () => {
                        setConfirmDel(rowKey(s));
                        // 3 秒内不点就自动收回（防一直挂在"确认"状态）
                        setTimeout(() => setConfirmDel((cur) => (cur === rowKey(s) ? '' : cur)), 3000);
                      },
                      title: s.sessionId
                        ? '删掉这次的运行记录（会话文件进回收站，任务本身不动）'
                        : '删掉这条运行记录（这次没留下会话，只有运行记录可删；任务本身不动）',
                      style: { fontSize: UI.fs.small, padding: '3px 9px', borderRadius: UI.r.sm, cursor: 'pointer',
                               border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                               background: 'transparent', color: 'inherit', whiteSpace: 'nowrap' },
                    }, '删除')),
            )),
          ),
        ),

        // ── 翻页条（boss 2026-10-29 23:0x 拍板：「历史完成改成一页 50 条，以翻页的形式存在」）──
        //   放在表格**下面**（boss习惯：翻页控件在内容下方，像纸书）。
        //   页码按钮最多显示 7 个（1 … 4 5 6 … 12 这种），多了用省略号收着。
        summary.length > PAGE_SIZE && h('div', {
          style: {
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
            marginTop: 12, flexWrap: 'wrap',
          },
        },
          h('button', {
            disabled: curPage <= 1,
            onClick: () => setPage(curPage - 1),
            title: '上一页',
            style: { ...UI.btnSm, opacity: curPage <= 1 ? 0.45 : 1 },
          }, '上一页'),
          // 页码：最多 7 个（当前页居中，两边各留 3 个）
          (() => {
            const list = [];
            const push = (p) => { if (!list.includes(p)) list.push(p); };
            push(1);
            for (let p = curPage - 3; p <= curPage + 3; p++) if (p > 1 && p < totalPages) push(p);
            if (totalPages > 1) push(totalPages);
            list.sort((a, b) => a - b);
            const out = [];
            let prev = 0;
            for (const p of list) {
              if (prev && p - prev > 1) out.push(h('span', { key: 'gap' + p, style: { fontSize: 12, opacity: 0.5, padding: '0 2px' } }, '…'));
              out.push(h('button', {
                key: 'p' + p,
                'aria-current': p === curPage ? 'page' : undefined,
                onClick: () => setPage(p),
                title: '第 ' + p + ' 页',
                style: {
                  ...UI.btnSm,
                  minWidth: 30, textAlign: 'center',
                  fontWeight: p === curPage ? 700 : 400,
                  color: p === curPage ? '#ffffff' : UI.pageTone.history.fg,
                  background: p === curPage ? UI.pageTone.history.fg : 'transparent',
                  borderColor: p === curPage ? UI.pageTone.history.fg : undefined,
                  boxShadow: p === curPage ? '0 2px 6px rgba(13,148,88,.18)' : 'none',
                },
              }, String(p)));
              prev = p;
            }
            return out;
          })(),
          h('button', {
            disabled: curPage >= totalPages,
            onClick: () => setPage(curPage + 1),
            title: '下一页',
            style: { ...UI.btnSm, opacity: curPage >= totalPages ? 0.45 : 1 },
          }, '下一页'),
          h('span', { style: { fontSize: 12, opacity: 0.6, marginLeft: 8 } },
            '第 ' + curPage + ' / ' + totalPages + ' 页'),
        ),

        // 底部的说明：当前页显示哪几条（第几到第几条）
        summary.length > PAGE_SIZE && h('div', {
          style: { textAlign: 'center', fontSize: 12, opacity: 0.55, marginTop: 8 },
        }, '本页显示第 ' + ((curPage - 1) * PAGE_SIZE + 1) + ' – ' + (Math.min(curPage * PAGE_SIZE, summary.length))
          + ' 条，共 ' + summary.length + ' 条（每页 ' + PAGE_SIZE + ' 条）'),
      );
    }

    // ── 现行脚本 ────────────────────────────────────────────────
    function CurrentTab({ tasks, tasksErr, openTask, setOpenTask, onChanged }) {
      const [msg, setMsg] = useState(null);
      const [drafts, setDrafts] = useState({});
      const [busy, setBusy] = useState(null);
      const [confirmDel, setConfirmDel] = useState('');  // 哪一行在等「再点一次确认」
      const [picked, setPicked] = useState({});          // 批量：勾了哪些 {id:true}
      const [batching, setBatching] = useState(false);   // 批量操作进行中
      const [confirmBatchDel, setConfirmBatchDel] = useState(false);  // 批量删除待确认
      const models = useFetchOnce(API + '/models', null);
      const [batchModel, setBatchModel] = useState('');
      const modelList = models.data && models.data.ok ? models.data.items : [];
      const openId = openTask || '';
      const items = tasks;
      const loadErr = tasksErr;

      // 清单由父级统一拉取；这里只负责把「时刻草稿」初始化好
      useEffect(() => {
        if (!items) return;
        const d = {};
        for (const it of items) if (it.at) d[it.id] = it.at;
        setDrafts(d);
      }, [items]);

      // 详情直接用清单里已经带回来的那份，不再现查系统
      const detail = openId
        ? (items || []).find((x) => x.id === openId) || null
        : null;

      /**
       * 批量开 / 停。
       * 一次请求交给后端批量处理（后端只起一次 PowerShell，几秒完事），
       * 不是前端循环调单条——那样 33 条要等一分半。
       */
      const runBatch = async (enabled) => {
        const ids = Object.keys(picked).filter((k) => picked[k]);
        if (!ids.length) { setMsg({ kind: 'bad', text: '先勾选要操作的任务' }); return; }
        // ⚠️⚠️ 2026-10-28 13:4x 加二次确认（防误点·实测踩出来的）：
        //   病灶（10-28 13:09:41 实测）：**14 条 Windows 任务在同一秒被停用**
        //   （Windows 事件日志 142 逐条记录，同一秒、Administrator 身份）。
        //   代码来源定位到了：**就是这个按钮**（`batchToggle` → `Disable-ScheduledTask`）——
        //   全代码里只有界面按钮会调它，没有任何自动逻辑。
        //   ⇒ 点一下就批量关掉 14 条，其中**两条是备份**（向量库备份、哨兵任务账备份）
        //     ⇒ 备份线断、巡检变红。
        //   ⇒ 现在：**停用要再确认一次**，并把「要停哪几条、里面有没有备份类」说清楚。
        //   ⚠️ 启用不加确认（启用的后果轻，且停用才是危险方向）。
        if (!enabled) {
          const backupish = ids.filter((k) => /备份|backup/i.test(String(k)));
          const msg =
            '要停用 ' + ids.length + ' 条任务：\n' + ids.slice(0, 12).join('、') +
            (ids.length > 12 ? ' …等 ' + ids.length + ' 条' : '') +
            (backupish.length
              ? '\n\n⚠️ 里面有 **' + backupish.length + ' 条备份类**：' + backupish.join('、') +
                '\n　　备份停了 = 出事时没有回滚点。'
              : '') +
            '\n\n确定要停用吗？（停了要手动恢复才回得来）';
          // ⚠️ 用 confirm 而不是 alert：alert 会把「这是不是真停」的选择抹掉。
          //   （boss 10-21 定的：不许用弹窗组件做判断——这里只是确认，不是采集。）
          if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
            if (!window.confirm(msg)) {
              setMsg({ kind: 'bad', text: '已取消（一条都没停）' });
              return;
            }
          }
        }
        setBatching(true);
        setMsg(null);
        try {
          const res = await fetch(API + '/edit', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ op: 'batchToggle', ids, enabled }),
          });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '批量操作失败');
          const verb = enabled ? '启用' : '暂停';
          if (body.badCount > 0) {
            const why = (body.bad || []).map((b) => b.name + '：' + b.why).join('；');
            setMsg({ kind: 'bad',
              text: verb + '完成 ' + body.okCount + ' 条，失败 ' + body.badCount + ' 条。原因：' + why });
          } else {
            setMsg({ kind: 'ok', text: '已' + verb + ' ' + body.okCount + ' 条' });
          }
          setPicked({});
          if (onChanged) onChanged();
        } catch (cause) {
          setMsg({ kind: 'bad', text: String(cause && cause.message ? cause.message : cause) });
        } finally {
          setBatching(false);
        }
      };

      /**
       * 批量换模型（boss 2026-10-19：任务太多了，一个个换不好）。
       * 只改**主模型**；备选链是全局统一的那一份，不跟着变
       *（boss 2026-10-20 定的：备选只调一次，所有任务共用）。
       */
      const runBatchModel = async () => {
        const ids = Object.keys(picked).filter((k) => picked[k]);
        if (!ids.length) { setMsg({ kind: 'bad', text: '先勾选要改的任务' }); return; }
        if (!batchModel) { setMsg({ kind: 'bad', text: '先选一个主模型' }); return; }
        setBatching(true);
        setMsg(null);
        try {
          const res = await fetch(API + '/edit', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              op: 'setModel', ids,
              model: batchModel,
            }),
          });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '换模型失败');
          setMsg({
            kind: 'ok',
            text: '已给 ' + body.count + ' 条任务设定主模型'
              + (body.chain && body.chain.length > 1
                ? '，备选用全局统一的那份：' + body.chain.slice(1).join(' → ')
                : ''),
          });
          if (onChanged) onChanged();
        } catch (cause) {
          setMsg({ kind: 'bad', text: String(cause && cause.message ? cause.message : cause) });
        } finally {
          setBatching(false);
        }
      };

      /**
       * 批量删除。删完都进任务回收站，30 天内可一键恢复。
       * 后端一次 PowerShell 处理完，逐条回报成败。
       */
      const runBatchDelete = async () => {
        const ids = Object.keys(picked).filter((k) => picked[k]);
        if (!ids.length) { setMsg({ kind: 'bad', text: '先勾选要删除的任务' }); return; }
        setBatching(true);
        setMsg(null);
        try {
          const res = await fetch(API + '/edit', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ op: 'batchDelete', ids }),
          });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '批量删除失败');
          if (body.badCount > 0) {
            const why = (body.bad || []).map((b) => b.name + '：' + b.why).join('；');
            setMsg({ kind: 'bad',
              text: '已删除 ' + body.okCount + ' 条（都在任务回收站），失败 ' + body.badCount
                + ' 条：' + why });
          } else {
            setMsg({ kind: 'ok',
              text: '已删除 ' + body.okCount + ' 条，已进任务回收站，30 天内可一键恢复' });
          }
          setPicked({});
          setConfirmBatchDel(false);
          if (onChanged) onChanged();
        } catch (cause) {
          setMsg({ kind: 'bad', text: String(cause && cause.message ? cause.message : cause) });
        } finally {
          setBatching(false);
        }
      };

      const send = async (payload) => {
        setBusy(payload.id);
        setMsg(null);
        try {
          const res = await fetch(API + '/edit', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const body = await res.json();
          if (!body.ok) throw new Error(body.error || '操作失败');
          const what = payload.op === 'time' ? '时刻已改为 ' + payload.time
            : payload.op === 'delete' ? '已删除（原件已留底，可随时恢复）'
              : (payload.enabled ? '已启用' : '已停用');
          setMsg({ kind: 'ok', text: payload.id + ' ' + what });
          if (payload.op === 'delete') setOpenTask('');
          setConfirmDel('');
          if (onChanged) onChanged();
        } catch (cause) {
          setMsg({ kind: 'bad', text: String(cause && cause.message ? cause.message : cause) });
        } finally {
          setBusy(null);
        }
      };


      const inputStyle = SHARED.btnSm;
      const btnStyle = SHARED.btn;
      const cell = SHARED.cell;

      // ── 点开一条任务：展开详情（详情由上面的 useEffect 去拉）────
      const openDetail = (id) => {
        if (openId === id) { setOpenTask(''); return; }
        setOpenTask(id);
      };

      // 样式跟「哨兵任务」共用同一套（boss 2026-10-20：合并模板）
      const th = SHARED.th;
      const thPlain = SHARED.th;
      const td = SHARED.td;
      /**
       * 状态药丸。
       *
       * ⚠️ 2026-10-20 修：原来只有「启用了 / 停用了」两种，
       *    而且「启用了」直接写成「运行中」——那是错的：
       *    一条待着的任务（到点没跑）启用了也显示「运行中」。
       *    现在按真实情况分五种：
       *      运行中       = 此刻真的在跑
       *      已启用·等下个点 = 启用了、到点会跑、此刻没跑（**开关是绿的**）
       *      已停用       = 被人停了
       *      上次失败     = 上次跑挂了
       *      已停·仍在跑  = 停了但进程还活着（最该被看见的一种）
       */
      const PILL = {
        running: { text: '运行中', color: UI.color.ok.fg, bg: UI.color.ok.bg },
        // ⚠️ 2026-10-23 19:35：措辞改了。
        //   原来叫「待运行」——boss 19:3x 问「这是什么意思、还是说是个 bug」，
        //   因为它跟右边那个绿色开关（= 启用中）放在一起，**看着像矛盾**：
        //   「开关是开的，怎么叫『待运行』？是不是坏了？」
        //   ⇒ 改成「**已启用·等下个点**」：一眼能看出「开着」＋「等下个点」，不会误会。
        pending: { text: '已启用·等下个点', color: UI.color.mute.fg, bg: UI.color.mute.bg },
        // ⚠️ 2026-10-28 22:30：原来「已停用」用的是 #e8862c，
        //   而表单里的警告色是 #e8a33c —— **同一个"警告"两个黄**，
        //   同一页里看着就是颜色不统一。⇒ 统一走 UI.color.warn。
        stopped: { text: '已停用', color: UI.color.warn.fg, bg: UI.color.warn.bg },
        failed: { text: '上次失败', color: UI.color.bad.fg, bg: UI.color.bad.bg },
        // 停了任务但进程还在跑（2026-10-20 查出来的真状态）：
        //   DshWecomBot 就是这样——Enabled=false，但 supervisor 起的进程还活着。
        //   单列出来，因为这是**最容易出事**的一种：任务停了但活还在，
        //   看着像正常，实际上重启后就不会再起了。
        orphan: { text: '已停·仍在跑', color: UI.color.bad.fg, bg: UI.color.bad.bg },
      };
      /**
       * 每种状态的一句话说明（鼠标悬停显示）。
       *
       * ⚠️ 2026-10-23 19:35 加（boss 19:3x 问「待运行是开还是关」）：
       *   光看「待运行」三个字，看不出它是「开着的」还是「出了问题的」。
       *   ⇒ 每种状态都写清楚：**此刻在跑？排着队等下个点？还是出事了？**
       */
      const STATE_HELP = {
        running: '此刻真的在跑（进程活着）。',
        pending: '开关是**开着的**，任务排着队等下一次到点就跑。'
          + '（刚跑完、或还没到点，都是这个状态 —— 不是坏了。）',
        stopped: '被人停用了，不会再自己跑。',
        failed: '上次跑失败了，看「上次跑成没」那列的返回码。',
        orphan: '这条任务已经被停用，但进程还在跑（停用不会杀掉已起的进程）。'
          + '看着像正常，其实下次重启就不会再自动起了——要去把它启回来。',
      };
      const pill = (kind) => {
        const p = PILL[kind] || PILL.pending;
        return {
          display: 'inline-block', fontSize: 11, padding: '2px 9px', borderRadius: 999,
          fontWeight: 600, whiteSpace: 'nowrap',
          color: p.color, background: p.bg,
        };
      };
      /**
       * 状态判定（boss 2026-10-20 定的「现在的运行状态」）：
       *   ① 停了但进程还在跑 → 「已停·仍在跑」（最该被看见的一种）
       *   ② 此刻真的在跑     → 「运行中」
       *   ③ 上次跑失败了     → 「上次失败」
       *   ④ 被停了           → 「已停用」
       *   ⑤ 其余             → 「已启用·等下个点」
       * 失败判定用返回码：0 是成功，267011 是「还没跑过」、267009 是「正在跑」（都不是失败）。
       */
      const stateOf = (it) => {
        if (!it.enabled && it.running) return 'orphan';
        if (it.running) return 'running';
        if (!it.enabled) return 'stopped';
        const rc = Number(it.lastResult);
        if (it.ranToday && Number.isFinite(rc) && rc !== 0 && rc !== 267011 && rc !== 267009) {
          return 'failed';
        }
        return 'pending';
      };
      /**
       * 「下次运行」显示成「10月20日 07:50」（boss 2026-10-20 提的：精确到几月几日几分）。
       * 没有下次运行（触发型/已停用）就显示「—」。
       */
      const nextRunText = (it) => {
        const s = String(it.nextRunFull || '');
        const m = s.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}:\d{2})$/);
        if (!m) return '—';
        return Number(m[2]) + '月' + Number(m[3]) + '日 ' + m[4];
      };
      // 列：勾选 / 任务 / 职责 / 频率 / 时刻 / 状态 / 下次运行 / 关联会话 / 操作 / 展开
      // 职责列是boss 2026-10-20 明确要的：「要写清楚这个任务是做什么的」
      // 关联会话列也是boss要的：「如果有关联会话的话，也要显示出来」
      //
      // ⚠️ 两个 `1fr` 会把剩下的空间全吃掉（boss 2026-10-22 19:30 提的
      //   「左边顶头，右边顶尾，中间空这么多」）→ **都给上限**。
      // ⚠️ 2026-10-24 14:35（boss 14:25 拍板「列宽全统一、任务列同宽」）：
      //   任务列原来 300px ⇒ 跟哨兵任务页（440）差很多、任务名被截得短
      //   ⇒ boss原话：「哨兵任务跟脚本里面的文字也是不一样的」⇒ 改成同宽。
      //
      // ⚠️ 这一页有 **10 列**（别页最多 7 列）⇒ 在 1366 宽下容器只有 1070px，
      //   塞不下「任务列也跟别页一样宽」。⇒ 这里的「职责/频率/时刻/状态/关联会话」
      //   是**本页独有**的列（别的页没有 ⇒ 不涉及"跨页同名列统一"），
      //   按**内容实际需要**给窄一点（"常驻"/"09:20"/"运行中"/"无" 几个字而已）。
      //   跨页要统一的是：**任务**（320px）、**工作区**（92px）、**操作**（190px）——
      //   这三个五页同宽（`UI.cols` 里就是这三个值）。
      const GRID = '34px ' + UI.cols.task + ' 180px 70px 88px 84px 96px 78px ' + UI.cols.action + ' 26px';


      /**
       * 按会话 id 打开一个会话（关联会话列点进来走这条）。
       * ⚠️ 2026-10-24：统一走 openSessionByTarget（先刷会话清单再打开、切面板、回读验证）。
       */
      const openSessionById = (sid) => {
        if (!sid) return;
        openSessionByTarget(sid).then((r) => {
          if (!r.ok) setMsg({ kind: 'bad', text: r.error || '打不开这个会话' });
        });
      };


      return h(
        'div',
        { style: { width: '100%' } },

        // ── 标题栏（boss 21:05：四个 tab 用同一套，一眼知道在哪一页）──
        h(TabHeader, {
          // ⚠️ 2026-10-28 22:30：每页一条自己的主色竖条（boss：每个页面的配色也做一下）
          tone: UI.pageTone.current,
          // ⚠️ 2026-10-27 boss拍板：大标题与页签重复 → 去掉；说明仍在「?」里（悬浮出、点击钉住）
          sub: '只管 Windows 计划任务：看当下跑着什么脚本、状态对不对、上次跑成没成、下次几点跑。\n'
            + '这一页只能看和调，不能新建任务 → 去「哨兵任务」页签建。\n'
            + '点任意一行看详情。改时刻只动时间本身，命令、频率、身份一律不动；'
            + '每次改动前系统先自动存底，改动直接写进 Windows 计划任务本身，不是只改界面上的显示。\n'
            + '会话型任务不在这里，同样去「哨兵任务」看。',
        }),

        msg && h('div', {
          style: Object.assign({ fontSize: 13, margin: '12px 0', padding: '8px 12px', borderRadius: 10 },
            cardStyle({
              color: msg.kind === 'bad' ? 'var(--dsw-alias-error-color, #f43146)'
                                       : 'var(--dsw-alias-success-color, #0d9458)',
              borderColor: msg.kind === 'bad' ? 'var(--dsw-alias-error-color, #f43146)'
                                               : 'var(--dsw-alias-success-color, #0d9458)',
            })),
        }, msg.text),

        loadErr && h('div', {
          style: Object.assign({ fontSize: 13, color: 'var(--dsw-alias-error-color, #f43146)',
                                 lineHeight: 1.7, marginBottom: 12 },
            cardStyle({ borderColor: 'var(--dsw-alias-error-color, #f43146)' })),
        }, '读取任务清单失败：' + loadErr),

        !items && !loadErr && h('div', { style: { fontSize: 13, opacity: 0.7 } }, '正在读取任务清单…'),

        items && items.length === 0 && !loadErr && h('div', { style: { fontSize: 13, opacity: 0.75, lineHeight: 1.7 } },
          '现在没有挂着的脚本任务。',
          h('br'),
          '（哨兵原来管的那些 Windows 定时任务在 2026-10-20 上午被误删了，'
            + 'boss定的是不恢复、以后用「哨兵任务」那套新系统来跑。'
            + '要恢复的话，原件 XML 还在任务回收站里，30 天内可一键还原。）'),

        // 批量操作条：勾了任务才亮起来
        items && items.length > 0 && (() => {
          const pickedIds = Object.keys(picked).filter((k) => picked[k]);
          const n = pickedIds.length;
          const allOn = items.every((it) => picked[it.id]);
          const btn = (label, onClick, danger) => h('button', {
            onClick, disabled: batching || n === 0,
            style: { fontSize: 12, padding: '5px 12px', borderRadius: 8,
                     cursor: (batching || n === 0) ? 'default' : 'pointer',
                     opacity: (batching || n === 0) ? 0.4 : 1,
                     border: '1px solid ' + (danger
                       ? 'var(--dsw-alias-warning-color, #e8862c)'
                       : 'var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))'),
                     background: 'transparent',
                     color: danger ? 'var(--dsw-alias-warning-color, #e8862c)'
                                   : 'var(--dsw-alias-body-text-color, inherit)' },
          }, label);

          return h('div', {
            // 工具条**单独一块**（淡底 + 细边），跟下面的表格分开（boss 21:05：要分隔）
            style: {
              display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10,
              flexWrap: 'wrap', fontSize: 13,
              padding: '8px 12px', borderRadius: 10,
              border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.16))',
              background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.05))',
            },
          },
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' } },
              h('input', {
                type: 'checkbox', checked: allOn,
                onChange: (e) => {
                  const next = {};
                  if (e.target.checked) for (const it of items) next[it.id] = true;
                  setPicked(next);
                },
              }),
              h('span', null, allOn ? '取消全选' : '全选'),
            ),
            n > 0 && h('span', { style: { opacity: 0.75 } }, '已选 ' + n + ' 条'),
            btn('全部暂停', () => runBatch(false), true),
            btn('全部启动', () => runBatch(true), false),
            // 批量换模型：勾一片 → 选模型 → 换（boss 2026-10-19 提的）
            n > 0 && h('span', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
              h('select', {
                value: batchModel, onChange: (e) => setBatchModel(e.target.value),
                style: { fontSize: 12, padding: '5px 8px', borderRadius: 8,
                         border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                         background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)',
                         cursor: 'pointer' },
              },
                h('option', { value: '' }, '— 选主模型 —'),
                modelList.map((m) => h('option', { key: m.id, value: m.id },
                  m.label + (m.isDefault ? '（默认）' : ''))),
              ),
              btn('换模型', () => runBatchModel(), false),
            ),
            // 批量删除：点两次才执行（第一次展开确认文字，第二次才真删）。
            // 单条删除已经不要确认了，但「勾一片一起删」的后果大得多，
            // 这一步确认留着；兜底靠任务回收站，不是靠这个。
            btn(confirmBatchDel ? '确认删除 ' + n + ' 条' : '全部删除',
                () => {
                  if (!confirmBatchDel) { setConfirmBatchDel(true); return; }
                  runBatchDelete();
                }, true),
            batching && h('span', { style: { opacity: 0.7 } }, '正在处理…'),
            confirmBatchDel && h('span', { style: { fontSize: 13, opacity: 0.7 } },
              '（删除后进任务回收站，30 天内可一键恢复）'),
          );
        })(),

        items && items.length > 0 && h('div',
          { style: TABLE.shell },

          // 表头（固定，不随表体滚动）
          // ⚠️ 不要给表头填背景色（boss 2026-10-20：「表头不要用充填的背景色，不好看」）。
          //    原来这里铺了一层 secondary-background 深色，浅色主题下是一块死板的灰条。
          //    现在只留一条下边线 + 字重来区分表头，跟表体是同一块底。
          h('div', {
            style: { display: 'grid', gridTemplateColumns: GRID, alignItems: 'center', gap: 8,
                     padding: '0 16px 0 16px' },
          },
            h('span', { style: TABLE.head }, ''),
            h('span', { style: TABLE.head }, '任务'),
            h('span', { style: TABLE.head }, '职责'),
            h('span', { style: TABLE.head }, '频率'),
            h('span', { style: TABLE.head }, '时刻'),
            h('span', { style: TABLE.head }, '状态'),
            h('span', { style: TABLE.head }, '下次运行'),
            h('span', { style: TABLE.head }, '关联会话'),
            h('span', { style: TABLE.head }, '操作'),
            h('span', { style: TABLE.head }, ''),
          ),

          // 表体：可滚动
          h('div', { style: { maxHeight: 'calc(100vh - 260px)', minHeight: '320px', overflowY: 'auto', overflowX: 'hidden' } },
            items.map((it, i) => {
              const edited = drafts[it.id] !== it.at;
              const on = it.enabled !== false;
              const isOpen = openId === it.id;
              return h('div', { key: it.id },
                h('div', {
                  onClick: () => openDetail(it.id),
                  title: '点开看详情',
                  style: {
                    display: 'grid', gridTemplateColumns: GRID, alignItems: 'center', gap: 8,
                    cursor: 'pointer', fontSize: 13,
                    ...TABLE.row,
                    ...(i === items.length - 1 ? TABLE.rowLast : {}),
                    background: isOpen
                      ? 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.1))'
                      : 'transparent',
                    ':hover': TABLE.hover,
                  },
                },
                  h('span', { style: { ...td, padding: '9px 4px' } },
                    h('input', {
                      type: 'checkbox',
                      checked: Boolean(picked[it.id]),
                      onClick: (e) => e.stopPropagation(),
                      onChange: (e) => {
                        e.stopPropagation();
                        setPicked((p) => ({ ...p, [it.id]: e.target.checked }));
                      },
                    })),
                  h('span', { style: { ...td, minWidth: 0, overflow: 'hidden' } },
                    h('span', {
                      style: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                               fontSize: 13, display: 'inline-block',
                               overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                               verticalAlign: 'middle' },
                      title: String(it.cmd || ''),
                    }, String(it.id)),
                    // 文件夹标注（2026-10-20）：任务建在哪个文件夹下。
                    //   boss会在「研究」这类文件夹里建任务，一眼要看出归属。
                    it.folder && h('span', {
                      style: { marginLeft: 6, fontSize: 11, opacity: 0.6,
                               padding: '0 5px', borderRadius: 999,
                               border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.35))',
                               whiteSpace: 'nowrap', verticalAlign: 'middle' },
                      title: '建在文件夹：' + it.folder,
                    }, String(it.folder).replace(/^\\/, '')),
                    // ⚠️⚠️ 2026-10-23 11:20：**兜底报警**（正常情况下这一页不会有 isTwin 的行）
                    //   后端已经把「哨兵任务分身」和「哨兵系统内务」**全部拿掉**了
                    //   （boss 11:15 定的口径：「这一页应该是监控我们常驻项目脚本的活，而不是任务」）。
                    //   ⇒ 这里的红色徽章是**兜底**：万一哪天又有启用的分身混进来
                    //     （真会双跑），页面要能一眼报出来，不能静悄悄跑两遍。
                    //   —— 静悄悄双跑是boss治过的「假绿」。
                    it.isTwin && h('span', {
                      style: {
                        marginLeft: 6, fontSize: 11, fontWeight: 700,
                        padding: '1px 7px', borderRadius: 999,
                        whiteSpace: 'nowrap', verticalAlign: 'middle',
                        color: 'var(--dsw-alias-error-color, #f43146)',
                        border: '1px solid var(--dsw-alias-error-color, #f43146)',
                        background: 'rgba(244,49,70,.12)',
                      },
                      title: '双跑风险：这条 Windows 任务「' + (it.twinOf || '') + '」'
                        + '跟哨兵侧那条同时开着，同一个活会跑两遍。'
                        + '处理：停 Windows 这条、留哨兵那条；停之前先导 XML 存底。',
                    }, '双跑风险'),
                    // ⚠️ 这一段原来混着「会话型」的东西（2026-10-20 boss纠正）：
                    //    绿色「会话型」徽章、「改提示词」按钮、展开编辑框，
                    //    还塞了 23 条哨兵任务进这一页。boss原话：
                    //    「现行脚本既然是只监控脚本，那么会话型任务怎么放进来了？」
                    //    现在这一页**只有 Windows 计划任务**，那些全用不上了。
                    //    要看会话型任务去「哨兵任务」页签（那边有完整编辑能力）。
                  ),
                  // 职责：这条任务是干什么的（boss 2026-10-20 明确要的）
                  //   保活类（登录起/每 5 分钟保活）没有固定时刻，职责尤其重要
                  // ⚠️ 2026-10-22 23:50：分身行额外写一句「真正的活在哨兵那边」
                  //   （写在**同一个格子里**，不能并列成两个 span —— 并列会串列）
                  h('span', {
                    style: { ...td, fontSize: 12, opacity: 0.75, minWidth: 0,
                             overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                    title: String(it.role || ''),
                  },
                    it.role || '—',
                    it.isTwin && h('div', {
                      style: {
                        fontSize: 11, marginTop: 2, fontWeight: 600,
                        color: 'var(--dsw-alias-error-color, #f43146)',
                        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                      },
                      title: '哨兵侧也开着同一条「' + (it.twinOf || '') + '」'
                        + (it.twinAt ? '（' + it.twinAt + '）' : '') + '。',
                    }, '哨兵那边也开着，会跑两遍'),
                  ),
                  h('span', { style: { ...td, ...cell } }, KIND[it.kind] || it.kind || '—'),
                  h('span', { style: { ...td } },
                    it.keepAlive
                      ? h('span', { style: { opacity: 0.5, fontSize: 12 } }, '常驻')
                      : it.at
                        ? h('input', {
                            type: 'time', value: drafts[it.id] || '', disabled: busy === it.id,
                            onClick: (e) => e.stopPropagation(),
                            onChange: (e) => setDrafts((d) => ({ ...d, [it.id]: e.target.value })),
                            style: { fontSize: 12, padding: '3px 6px', borderRadius: 6, width: 92,
                                     border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                                     background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)' },
                          })
                        : h('span', { style: { opacity: 0.4 } }, '触发型')),
                  h('span', { style: { ...td } },
                    h('span', {
                      style: pill(stateOf(it)),
                      // ⚠️ 2026-10-23 19:35：给每种状态加说明（boss 19:3x 问「待运行是开还是关」）
                      //   —— 光看「待运行」三个字容易误会成「开着但没跑起来、是不是坏了」。
                      //   悬停说清楚：到底是**此刻在跑**、**排着队等下个点**、还是**出问题了**。
                      title: STATE_HELP[stateOf(it)] || '',
                    }, PILL[stateOf(it)].text)),
                  h('span', { style: { ...td, fontSize: 12, opacity: 0.8, whiteSpace: 'nowrap' } },
                    it.keepAlive ? h('span', { style: { opacity: 0.55 } }, '常驻') : nextRunText(it)),
                  // 关联会话（boss 2026-10-20 提的：「如果有关联会话的话，也要显示出来」）
                  //   kind='run'     = 这就是这次执行产生的会话（实打实的关联）
                  //   kind='mention' = 会话里提到过这个任务（线索，不等于执行）
                  //   两类分清楚显示，不混为一谈。
                  h('span', { style: { ...td, minWidth: 0, display: 'flex', gap: 4, flexWrap: 'wrap' } },
                    (it.sessions || []).length === 0
                      ? h('span', { style: { fontSize: 13, opacity: 0.4 } }, '无')
                      : it.sessions.slice(0, 2).map((s, si) => h('button', {
                          key: s.id + si,
                          onClick: (e) => { e.stopPropagation(); openSessionById(s.id); },
                          title: (s.kind === 'run' ? '这次执行产生的会话' : '会话里提到过这个任务')
                            + '：' + (s.title || s.id)
                            + (s.at ? '\n' + s.at : ''),
                          style: { fontSize: 11, padding: '2px 7px', borderRadius: 999,
                                   cursor: 'pointer', maxWidth: 150, overflow: 'hidden',
                                   textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                                   border: '1px solid ' + (s.kind === 'run'
                                     ? 'var(--dsw-alias-success-color, #0d9458)'
                                     : 'var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))'),
                                   background: s.kind === 'run' ? 'rgba(13,148,88,.1)' : 'transparent',
                                   color: s.kind === 'run'
                                     ? 'var(--dsw-alias-success-color, #0d9458)'
                                     : 'var(--dsw-alias-body-text-color, inherit)' },
                        }, (s.kind === 'run' ? '本次 · ' : '提到 · ') + (s.title || '会话')),
                      ),
                    (it.sessions || []).length > 2 && h('span', {
                        style: { fontSize: 11, opacity: 0.55, alignSelf: 'center' },
                        title: (it.sessions || []).slice(2).map((s) => (s.title || s.id)).join('\n'),
                      }, '+' + (it.sessions.length - 2)),
                  ),
                  h('span', { style: { ...td, display: 'flex', gap: 6 } },
                    // ⚠️ 「看这次」按钮删掉了（2026-10-20）：那是会话型任务才有的，
                    //    现在这一页只有 Windows 计划任务，不开会话、没有可点的地方。
                    h('button', {
                      // 保活类（登录起/每 5 分钟保活）没有固定时刻，「改时刻」不适用
                      disabled: !edited || busy === it.id || it.keepAlive,
                      title: it.keepAlive ? '常驻类任务没有固定时刻，改不了' : '改触发时刻',
                      onClick: (e) => {
                        e.stopPropagation();
                        send({ id: it.id, op: 'time', time: drafts[it.id] });
                      },
                      style: { fontSize: 12, padding: '3px 9px', borderRadius: 6,
                               cursor: edited ? 'pointer' : 'default',
                               opacity: (edited && !it.keepAlive) ? 1 : 0.35,
                               border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                               background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)' },
                    }, '改'),
                    // 开关（boss 2026-10-20 定：所有任务开关都改成绿白胶囊滑块，
                    //   脚本和任务用同一个组件，不各写一套）
                    h(TaskSwitch, {
                      on: !!on,
                      busy: busy === it.id,
                      title: on ? '现在是启用状态，点一下停用' : '现在是停用状态，点一下启用',
                      onToggle: () => send({ id: it.id, op: 'toggle', enabled: !on }),
                    }),
                    // 删除要点两次：第一次变成红色（图标变实心警示），第二次才真删。
                    // 这是给「手滑」留的一道闸，不是多余的步骤。
                    h('button', {
                      disabled: busy === it.id,
                      onClick: (e) => {
                        e.stopPropagation();
                        if (busy === it.id) return;
                        if (confirmDel !== it.id) { setConfirmDel(it.id); return; }
                        send({ id: it.id, op: 'delete' });
                      },
                      title: busy === it.id ? '正在删除…'
                        : confirmDel === it.id
                          ? '再点一次就真的删除（原件会留底，可恢复）'
                          : '删除这条任务（删除前会自动留底）',
                      'aria-label': '删除这条任务',
                      style: { fontSize: 13, padding: '4px 8px', borderRadius: 6,
                               display: 'inline-flex', alignItems: 'center', gap: 4,
                               cursor: busy === it.id ? 'wait' : 'pointer',
                               border: '1px solid ' + (confirmDel === it.id
                                 ? 'var(--dsw-alias-error-color, #f43146)'
                                 : 'var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))'),
                               background: confirmDel === it.id
                                 ? 'rgba(244,49,70,.14)' : 'transparent',
                               color: confirmDel === it.id
                                 ? 'var(--dsw-alias-error-color, #f43146)'
                                 : 'var(--dsw-alias-body-text-color, inherit)',
                               fontWeight: confirmDel === it.id ? 600 : 400 },
                    },
                      busy === it.id
                        ? h('span', { style: { fontSize: 11 } }, '删除中')
                        : h(TrashIcon, {
                            size: 14,
                            color: confirmDel === it.id
                              ? 'var(--dsw-alias-error-color, #f43146)' : 'currentColor',
                          }),
                      confirmDel === it.id && h('span', { style: { fontSize: 11 } }, '确认'))),
                  h('span', { style: { fontSize: 11, opacity: 0.5, textAlign: 'center' } },
                    isOpen ? '▲' : '▼'),
                ),
                isOpen && h(TaskDetail, {
                  id: it.id, detail,
                  onClose: () => { setOpenTask(''); },
                }),
              );
            }),
          ),
        ),
      );
    }

    /** 一条任务的详情面板 */
    function TaskDetail({ id, detail, onClose }) {
      if (!detail) {
        return h('div', { style: { padding: '14px 16px', fontSize: 13, opacity: 0.7 } }, '正在读取详情…');
      }
      if (detail.error) {
        return h('div', { style: { padding: '14px 16px', fontSize: 13,
                                   color: 'var(--dsw-alias-error-color, #f43146)' } },
          '读取失败：' + detail.error);
      }
      if (detail.found === false) {
        return h('div', { style: { padding: '14px 16px', fontSize: 13, opacity: 0.8, lineHeight: 1.7 } },
          '系统里已经找不到这条任务了（被删或被改名）。它的原件还留着，可以用「编辑留痕」里的 XML 恢复。');
      }

      const row = (k, v, mono) => h('div', {
        style: { display: 'flex', gap: 10, padding: '4px 0', fontSize: 13, lineHeight: 1.7 },
      },
        h('span', { style: { width: 96, flexShrink: 0, opacity: 0.6 } }, k),
        h('span', { style: { flex: 1, minWidth: 0, wordBreak: 'break-all',
                             fontFamily: mono ? 'ui-monospace, SFMono-Regular, Menlo, monospace' : 'inherit' } },
          v === '' || v === undefined || v === null ? '—' : String(v)),
      );
      const box = {
        padding: '14px 16px', margin: '0 12px 10px', borderRadius: 10,
        background: 'var(--dsw-alias-interface-secondary-background-color, rgba(127,127,127,.07))',
        border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.16))',
      };
      const hist = (detail.history || []).filter((r) => Number(r.eventId) === 201).slice(-8).reverse();

      return h('div', { style: box },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 } },
          h('span', { style: { fontSize: 13, fontWeight: 600 } }, '任务详情'),
          h('span', { style: { fontSize: 13, opacity: 0.55 } },
            '改这里的任何一项，都会直接写进 Windows 计划任务'),
        ),
        h('div', { style: { display: 'grid',
                            gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
                            gap: '2px 24px' } },
          h('div', null,
            row('任务名', detail.id, true),
            row('状态', detail.state),
            row('频率', detail.kind),
            row('时刻', detail.at || '触发型（无固定时刻）'),
            row('上次运行', detail.lastRun),
            row('下次运行', detail.nextRun),
            row('返回码', detail.lastResult),
          ),
          h('div', null,
            row('执行命令', detail.cmd, true),
            row('工作目录', detail.workdir, true),
            row('运行身份', detail.logon + ' / ' + detail.runlevel),
            row('运行账户', detail.user, true),
          ),
        ),

        h('div', { style: { marginTop: 12, fontSize: 12, opacity: 0.7 } },
          '改动前的存底（可随时照此还原）：',
          (detail.backups && detail.backups.length)
            ? detail.backups.map((b, i) => h('div', {
                key: i,
                style: { fontSize: 13, opacity: 0.75,
                         fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' } },
                b.at + '  ' + b.file))
            : h('span', null, '还没有存底记录（这条任务还没被改过）')),

        hist.length > 0 && h('div', { style: { marginTop: 12 } },
          h('div', { style: { fontSize: 12, opacity: 0.7, marginBottom: 4 } }, '最近执行记录'),
          h('div', { style: { fontSize: 13, opacity: 0.85, lineHeight: 1.7,
                               fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' } },
            hist.map((r, i) => h('div', { key: i },
              r.at + '   返回码 ' + (r.result === '' ? '—' : r.result)))),
        ),

        h('button', {
          onClick: onClose,
          style: { marginTop: 12, fontSize: UI.fs.small, padding: '3px 9px', borderRadius: UI.r.sm, cursor: 'pointer',
                   border: '1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.4))',
                   background: 'transparent', color: 'var(--dsw-alias-body-text-color, inherit)' },
        }, '收起'),
      );
    }

    return {
      // ⚠️⚠️ 2026-10-26 15:1x 加 'sessions'（boss报「点看这次打不开」查了三轮才到底）：
      //   客户端上下文是**按需注入**的代理：没在 inject 里声明的服务，ctx.get 拿不到
      //   （诊断实测：ctx 键只有 fiber、sessions 拿不到）。
      //   ⇒ 10-24 写的「打开前先刷会话清单」那段，**因为没注入 sessions，
      //      从写下那天起一次都没执行过**；10-26 上一轮我只改了方法名（refresh→refreshList），
      //      没改这个更前面的门 ⇒ 改完照样打不开，白跑一轮。
      //   DSH 自己的会话 UI 插件就是这么拿的（inject = ["sessions","slots","remote","remoteAccess"]）。
      inject: ['slots', 'layout', 'uiWorkspace', 'sessions'],
      apply(ctx) {
        ctxRef = ctx;
        // 只保留一个页面：任务列表（含状态块）。
        // 原来那个独立的「概览页」已并入列表页顶部的「状态」按钮，
        // 不再注册——否则点进来可能落到概览页，跟boss要的「一进来就是任务」相反。
        ctx.slots.inject('main', () => [
          ctx.slots.register({ name: 'main', key: EDIT_KEY }, EditPage),
        ]);
        // ⚠️ 2026-10-29 boss定的「红灯悬浮显示具体情况」补充：
        //   插件列表卡片上那个圆图标是 DSH 统一画的图片，插件给它加不了悬浮提示；
        //   DSH 留了「插件详情页区块」这个口子（plugins.detail.section），
        //   boss点开哨兵卡片的详情页 → 底部直接列出当前所有问题（比悬浮更全，不截断）。
        ctx.slots.inject('plugins.detail.section', () => {
          const SentinelDetailSection = (props) => {
            // hook 放最前（同一实例每轮渲染的 hook 顺序必须一致），再判断这页是不是哨兵的
            // ⚡ A1：改用共享状态灯。这页只在boss打开哨兵卡片详情页时才挂载，
            //   挂上才订阅轮询、关掉就停，不会在后台白跑。
            const { data, error } = useSentinelStatus();
            const subject = props && props.subject;
            const pkgName = subject && subject.pkg && subject.pkg.name;
            if (!subject || subject.kind !== 'bundle' || pkgName !== '@local/dsh-sentinel') return null;
            const lines = sentinelProblemLines(data);
            const lamp = lampState(data, error);
            const bad = lamp === 'bad';
            return h('section', {
              'data-sentinel-problems': true,
              style: { marginTop: 24, padding: '14px 16px', borderRadius: 12,
                       border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))' },
            },
              h('h4', { style: { margin: '0 0 8px', fontSize: 14, fontWeight: 600 } }, '哨兵当前状况'),
              (error || !data) && h('p', { style: { margin: 0, fontSize: 13, opacity: 0.7 } },
                '查不到哨兵状态（接口没响应，打开哨兵面板后自动恢复）。'),
              !error && data && h('p', { style: { margin: '0 0 8px', fontSize: 13 } },
                (data.reason || (bad ? '有异常' : '正常'))
                + (data.recheckAt ? '　（问题核对时间 ' + data.recheckAt + '）' : '')
                + (data.checkedAt ? '　（巡检时间 ' + data.checkedAt + '）' : '')),
              lines.length > 0 && h('ul', { style: { margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.9 } },
                lines.map((l, i) => h('li', { key: i }, l))),
              !error && data && lines.length === 0 && h('p', { style: { margin: 0, fontSize: 13, opacity: 0.75 } },
                '没有要处理的问题。共 ' + (typeof data.total === 'number' ? data.total : '?')
                + ' 条任务，今天完成 ' + (data.completedToday || 0) + ' 条。'),
            );
          };
          return ctx.slots.register(
            { name: 'plugins.detail.section', id: 'sentinel-problems', order: 20, label: '哨兵当前状况' },
            SentinelDetailSection,
          );
        });
        ctx.slots.inject('sidebar.footer.action', () => {
          const Entry = () => {
            // ⚡ A1：改用共享状态灯（三处合一）。侧边栏这盏灯跟面板顶部那份**现在是同一份数据**，
            //   boss看完一条，bump 触发单例重取一次 ⇒ 两处当场一起变（不再各跑一路轮询）。
            const { data, error } = useSentinelStatus();
            const lamp = lampState(data, error);
            const unread = data && typeof data.unread === 'number' ? data.unread : 0;
            // 提示文字也跟着三态走（boss 2026-10-20 定的三态图标）
            // 提示文字：**灯说任务系统的状态，脚本异常另外说**（两层别混，boss 2026-10-20 纠正）
            const scriptBad = data && typeof data.scriptBad === 'number' ? data.scriptBad : 0;
            // ⚠️ 2026-10-23 20:25：模型层单列（紫点），别跟脚本红点混成一句。
            // ⚠️ 2026-10-24：紫点改按**备用链剩几个能用**算（modelDot）——
            //   5 个备用全坏才闪；坏一两个不闪（boss 10-24 定的）。
            const modelDot = data && typeof data.modelDot === 'number' ? data.modelDot : 0;
            const modelBad = data && typeof data.modelBad === 'number' ? data.modelBad : 0;
            // ⚠️ 2026-10-24 11:0x：巡检结果过期时后端给的是 **null**（不是 0）——
            //   不能再说「备用还有 0 个能用」（听着像全挂了，其实是这轮没算）。
            const fbKnown = !!(data && typeof data.fallbackOk === 'number');
            const fbOk = fbKnown ? data.fallbackOk : 0;
            const fbTotal = data && typeof data.fallbackTotal === 'number' ? data.fallbackTotal : 0;
            const tip = !data ? '哨兵系统：还没巡检过'
              : (lamp === 'bad' ? '哨兵系统：' + data.bad + ' 个任务异常（要看）'
                : (lamp === 'warn' ? '哨兵系统：' + unread + ' 条任务跑完了还没看'
                  : (lamp === 'ok' ? '哨兵系统：' + data.total + ' 条任务全部正常'
                    : '哨兵系统：' + (data.reason || '还没巡检'))))
              + (scriptBad > 0 ? ('　⚠ 有 ' + scriptBad + ' 个脚本跑挂了（图标上闪红点）') : '')
              + (modelDot > 0
                ? ('　⚠ 备用模型 ' + (fbTotal || 5) + ' 个全部不可用（图标上闪紫点）')
                : (modelBad > 0
                  ? ('　ℹ 有 ' + modelBad + ' 个模型不可用'
                     + (fbKnown ? ('，备用还有 ' + fbOk + ' 个能用（不闪紫点）')
                                : '（备用情况未知：巡检结果过期）'))
                  : ''));
            // ⚠️⚠️ 2026-10-24 22:5x：**双击跳「待办事项」**（boss要求）。
            //
            //   ⛔ **单击会被双击带偏**（这是本处最容易踩的坑）：
            //     浏览器里双击 = 单击、单击、双击 ⇒ 若单击立刻跳页，
            //     双击就会「先跳到哨兵任务、再跳到待办」，中间闪一下。
            //     ⇒ **单击延迟 250 毫秒**再执行；250 毫秒内来了第二下 ⇒ 取消单击、走双击。
            //
            //   ⛔ 延迟不能太长（boss会觉得卡），也不能太短（双击间隔可能 > 200ms）。
            //     250ms 是常见取值；到点还没第二下 ⇒ 照常走单击。
            const jumpToTab = (wantTab) => {
              pendingTabFromIcon = wantTab;
              // 直接进任务列表（boss 2026-10-19 定：点进来第一眼就该是任务）
              ctx.layout.selectPanel(EDIT_KEY);
              // 面板已经开着时不会重新挂载 ⇒ 再发个事件让里面跳页
              try {
                window.dispatchEvent(new CustomEvent(OPEN_TAB_EVENT, { detail: { tab: wantTab } }));
              } catch { /* 发不出去就靠挂载时读变量那一路 */ }
            };
            // 双击定时器（放在组件里，保证每次渲染都拿到最新的闭包）
            const clickTimerRef = useRef(null);
            const doSingleClick = () => {
              // 点开 = 看过：把 +N 记掉
              try { fetch(API + '/read', { cache: 'no-store' }).catch(() => {}); } catch { /* 无所谓 */ }
              // ⚠️ 2026-10-24 boss定：**黄灯时点图标 → 直接跳「历史完成」**
              //   （黄灯＝有任务跑完了还没看，那正是「历史完成」页里的东西）
              //   其它灯色 → 还是进「哨兵任务」默认页。
              // ⚠️ 这两行**字面保持不变**（`const wantTab = ...`）：
              //   自测 `哨兵黄灯点图标跳历史完成自测_20261024.mjs` 按这串字面核对，
              //   改了写法它就红（虽然行为没变）⇒ 保持原样最省事。
              const wantTab = lamp === 'warn' ? 'history' : 'own';
              jumpToTab(wantTab);
            };
            const onSingleClick = () => {
              // 已经有一次单击在等 ⇒ 说明这是双击的第二下 ⇒ 取消单击
              if (clickTimerRef.current) {
                clearTimeout(clickTimerRef.current);
                clickTimerRef.current = null;
                jumpToTab('todo');
                return;
              }
              clickTimerRef.current = setTimeout(() => {
                clickTimerRef.current = null;
                doSingleClick();
              }, 250);
            };
            // 组件卸载时把定时器清掉（别留下野定时器）
            useEffect(() => () => {
              if (clickTimerRef.current) {
                clearTimeout(clickTimerRef.current);
                clickTimerRef.current = null;
              }
            }, []);
            return h(
              'button',
              {
                onClick: onSingleClick,
                onDoubleClick: () => {
                  // ⚠️ 双击：只**确保**走待办页；单击那边的定时器已在 onSingleClick 里取消。
                  //   这里再显式调一次，保证「双击时单击还没到点」的情况也跳对。
                  if (clickTimerRef.current) {
                    clearTimeout(clickTimerRef.current);
                    clickTimerRef.current = null;
                  }
                  jumpToTab('todo');
                },
                onContextMenu: (e) => {
                  // ⚠️ 右击 = 快捷菜单（boss要求「右击也能跳待办事项」）
                  //   ⚠️ 必须 preventDefault：不然会同时弹出浏览器自己的右键菜单，
                  //   两层菜单叠在一起（10-21 换肤那次踩过「假接口套壳」同类坑）。
                  if (e && typeof e.preventDefault === 'function') e.preventDefault()
                  jumpToTab('todo');
                },
                // ⚠️ 2026-10-29 boss定的「红灯悬浮显示具体情况」：
                //   原来只有一句「2 个任务异常（要看）」，不知道是哪 2 个；
                //   现在逐条列出（谁、什么问题、几分钟了），最多 10 条。
                title: sentinelHoverTitle(data, error)
                  + (lamp === 'warn' ? '\n（点一下直接看「历史完成」）' : '')
                  + '\n【双击或右击 = 直接跳「待办事项」】',
                'aria-label': unread > 0 ? tip + '（今天已完成 ' + unread + ' 条）' : tip,
                style: { display: 'flex', alignItems: 'center', gap: 8, width: '100%',
                         padding: '8px 12px', borderRadius: 8, cursor: 'pointer',
                         border: 'none', background: 'transparent',
                         color: 'var(--dsw-alias-body-text-color, inherit)' },
              },
              h(Beacon, {
                state: lamp,
                scriptBad: data ? data.scriptBad : 0,
                // ⚠️ 2026-10-24：模型层传**紫点决策**（5 个备用全坏才 1）
                modelBad: data ? (data.modelDot || 0) : 0,
                size: 30,
              }),
              h('span', { style: { fontSize: 14 } }, '哨兵'),
              // 「+N」= 今天跑完还没看的条数（boss 2026-10-20 定的：图标后面写 +N）
              //   颜色跟着灯走，一眼能对上：黄灯配黄字、红灯配红字。
              unread > 0 && h('span', {
                style: {
                  fontSize: 12, fontWeight: 700, padding: '1px 7px', borderRadius: 999,
                  lineHeight: 1.7,
                  color: lamp === 'bad' ? UI.color.bad.fg
                    : lamp === 'warn' ? UI.color.warn.fg : UI.color.ok.fg,
                  background: lamp === 'bad' ? UI.color.bad.bg
                    : lamp === 'warn' ? UI.color.warn.bg : UI.color.ok.bg,
                },
              }, '+' + unread),
            );
          };
          return ctx.slots.register(
            { name: 'sidebar.footer.action', id: 'sentinel-entry', order: 20, label: '哨兵系统' },
            Entry,
          );
        });
        return () => { ctxRef = null; };
      },
    };
  },
});
