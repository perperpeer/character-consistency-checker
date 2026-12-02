/* ============================================================
 * app.js —— 页面交互与报告渲染
 * ------------------------------------------------------------
 * 职责：读取输入 → 调用离线引擎 / 可选 API → 渲染分区报告
 *       → 复制报告 / 导出 TXT / 清空 / 载入示例
 * 双模式：
 *   离线模式：Engine.run() 本地出报告
 *   API 模式：ApiClient.analyze() 出深度报告，并保留本地精确统计
 *            请求失败时自动回退到离线报告
 * ============================================================ */

(function () {
  'use strict';

  const E = window.Engine;
  const API = window.ApiClient;
  const R = window.RULES;
  const $ = function (id) { return document.getElementById(id); };
  const esc = E.esc;

  /* ---------- 状态 ---------- */
  let lastPlain = '';        // 最近一次报告的纯文本，用于复制 / 导出
  let hasReport = false;     // 是否已生成报告
  const CFG_KEY = 'persona-checker-api-config';

  /* ---------- 示例文本（用于课堂演示） ---------- */
  const DEMO_PERSONA = [
    '【林霜】',
    '姓名：林霜',
    '性格：冷静、克制、内敛，从不失控',
    '身份：刑警队长，从业八年',
    '习惯：每天晨跑，说话前先看表',
    '禁忌：绝不撒谎、不碰酒精',
    '三观：程序正义高于一切',
    '说话风格：简短、命令式、不带脏话',
    '口头禅：按程序来',
    '人物关系预设：与沈砚是师徒；与林建国是父女；与陆明是敌对',
    '',
    '【沈砚】',
    '姓名：沈砚',
    '性格：外向、话多、急躁',
    '身份：实习警员',
    '说话风格：口语化、语速快',
    '人物关系预设：与林霜是师徒'
  ].join('\n');

  const DEMO_PLOT = [
    '【第一场 夜 内 审讯室】',
    '三年前，林霜刚满 24 岁，陆明第一次被带进这间屋子。',
    '原来凶手竟是陆明的手下，这个答案来得太快。',
    '',
    '林霜：按程序来，把三年前的卷宗调出来，别跳过任何一个签字环节，我要看到完整的证据链条。',
    '沈砚：师父，那枚旧徽章我悄悄收着，总有一天会用到。',
    '林霜：嗯。',
    '陆明：你别太狂了，废物，当年要不是我，你早死在那场火里了。',
    '林霜暴怒，一拳砸在桌上，破口大骂，唾沫横飞地吼了整整三分钟。',
    '林霜：他妈的，你给我闭嘴！我今天就在这里把话全说清楚，谁也别想拦着我！',
    '林霜端起酒杯一饮而尽，又对沈砚撒了个谎，说卷宗早就烧了。',
    '林霜决定绕过流程，用私刑逼陆明开口。',
    '陆明拔刀相向，两人扭打起来，他捅了对方一刀，血流了一地。',
    '沈砚：师父，别……',
    '陆明一时想不开，差点跳楼，被沈砚死死拉住。',
    '林霜与陆明相拥，像是多年未见的老友。',
    '',
    '【第二场 清晨 外 江边】',
    '如今林霜才 22 岁，却已熬白了鬓角。',
    '深夜的江风吹得人发冷，清晨的阳光却早已洒满整条街。',
    '林霜：按程序来。',
    '沈砚：那枚徽章……'
  ].join('\n');

  /* ==========================================================
   * 一、通用小工具
   * ========================================================== */
  let toastTimer = null;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2600);
  }

  function updateCounts() {
    $('personaCount').textContent = $('personaInput').value.length + ' 字';
    $('plotCount').textContent = $('plotInput').value.length + ' 字';
  }

  function updateModeChip() {
    const on = $('apiToggle').checked;
    const chip = $('modeChip');
    chip.textContent = on ? 'API 深度分析模式' : '离线规则模式';
    chip.classList.toggle('is-api', on);
    $('apiState').textContent = on ? '已开启' : '未开启';
    $('apiState').classList.toggle('on', on);
  }

  function readConfig() {
    return {
      base: $('apiBase').value.trim(),
      key: $('apiKey').value.trim(),
      model: $('apiModel').value.trim(),
      on: $('apiToggle').checked
    };
  }

  /** 配置仅存本机浏览器，便于下次打开免填 */
  function saveConfig() {
    try {
      const c = readConfig();
      localStorage.setItem(CFG_KEY, JSON.stringify({
        base: c.base, key: c.key, model: c.model, on: c.on
      }));
    } catch (e) { /* 部分浏览器在 file:// 下禁用 localStorage，忽略即可 */ }
  }

  function loadConfig() {
    try {
      const raw = localStorage.getItem(CFG_KEY);
      if (!raw) return;
      const c = JSON.parse(raw);
      if (c.base) $('apiBase').value = c.base;
      if (c.key) $('apiKey').value = c.key;
      if (c.model) $('apiModel').value = c.model;
      $('apiToggle').checked = !!c.on;
    } catch (e) { /* 忽略 */ }
  }

  /** 卡片外壳 */
  function cardHTML(no, title, badge, level, body) {
    const cls = { danger: 'badge-danger', warn: 'badge-warn', ok: 'badge-ok', info: 'badge-info' }[level] || 'badge-info';
    return '<section class="card"><div class="card-head">' +
      '<h3><span class="card-no">' + no + '</span>' + esc(title) + '</h3>' +
      '<span class="badge ' + cls + '">' + esc(badge) + '</span></div>' +
      '<div class="card-body">' + body + '</div></section>';
  }

  /** 概览条 */
  function overviewHTML(title, ov, note) {
    return '<div class="overview"><h3>' + esc(title) + '</h3><div class="overview-grid">' +
      '<div class="ov-item"><b>' + ov.issues + '</b><span>待处理问题</span></div>' +
      '<div class="ov-item"><b>' + ov.roles + '</b><span>识别角色</span></div>' +
      '<div class="ov-item"><b>' + ov.lines + '</b><span>台词句数</span></div>' +
      '<div class="ov-item"><b>' + ov.risk + '</b><span>风险句</span></div>' +
      '</div><p>' + esc(note) + '</p></div>';
  }

  function stamp(text) { $('reportStamp').textContent = text; }

  function nowText() { return new Date().toLocaleString('zh-CN'); }

  function showLoading() {
    $('report').innerHTML = '<div class="loading"><div class="spinner"></div>' +
      '正在调用大模型深度分析，请稍候…<br><span style="font-size:11.5px">（离线规则报告已就绪，若请求失败将自动回退）</span></div>';
  }

  function renderEmpty() {
    $('report').innerHTML = '<div class="empty-state"><div class="empty-icon">◻</div>' +
      '<h3>等待检测</h3><p>左侧填入人设设定与剧情正文，点击「开始检测」生成报告。</p>' +
      '<ul>' + R.SECTIONS.map(function (s) { return '<li>' + esc(s.title) + '</li>'; }).join('') + '</ul></div>';
    stamp('尚未生成');
  }

  /* ==========================================================
   * 二、离线报告渲染
   * ========================================================== */
  function renderLocal(result, fallbackNote) {
    let html = '';
    if (fallbackNote) {
      html += E.itemHTML('AI 调用已回退', [{ k: '原因', v: fallbackNote, quote: true }],
        '下方为完整的离线规则报告；检查 API 配置后可重新检测。', 'warn');
    }
    html += overviewHTML('报告概览 · 离线规则筛查（本地独立运行）', result.overview,
      '全部分析在本机浏览器完成，未发送任何网络请求。规则词库可在 js/rules.js 中调整。');

    result.sections.forEach(function (s, i) {
      html += cardHTML(String(i + 1).padStart(2, '0'), s.title, s.badge, s.level, s.html);
    });

    $('report').innerHTML = html;
    lastPlain = (fallbackNote ? '【提示】AI 调用失败，已自动回退到离线报告：' + fallbackNote + '\n\n' : '') + result.plainText;
    hasReport = true;
    stamp(nowText() + ' · 离线规则');
  }

  /* ==========================================================
   * 三、API 深度报告渲染
   * ========================================================== */

  /** 通用条目列表：同时产出 HTML 与纯文本 */
  function aiItemList(list, mapper) {
    const h = [], t = [];
    list.slice(0, 20).forEach(function (it) {
      const r = mapper(it || {});
      h.push(E.itemHTML(r.tag, r.rows, r.note, r.tone));
      t.push(E.itemTEXT(r.tag, r.rows, r.note));
    });
    return { h: h, t: t };
  }

  function summaryLine(s) { return '<p class="card-summary">' + s + '</p>'; }

  /** 本地精确统计表（AI 模式下用于核验） */
  function statsTable(rows) {
    if (!rows || !rows.length) return '<p class="plain-note">未识别到台词，无法统计。</p>';
    let tbl = '<table class="tbl"><thead><tr><th>角色</th><th>台词句数</th><th>字数</th><th>占比</th><th style="width:34%">分布</th></tr></thead><tbody>';
    rows.forEach(function (r) {
      tbl += '<tr><td>' + esc(r.name) + '</td><td class="num">' + r.lines + '</td><td class="num">' + r.chars +
        '</td><td class="num">' + r.pct.toFixed(1) + '%</td><td><div class="bar-cell"><div class="bar-track"><div class="bar-fill' +
        (r.pct > 55 ? ' hot' : '') + '" style="width:' + Math.min(r.pct, 100).toFixed(1) + '%"></div></div></div></td></tr>';
    });
    return tbl + '</tbody></table>';
  }

  function renderApi(ai, local, warnNote) {
    const cards = [];   // {title, badge, level, html, text, count}
    const push = function (title, count, level, h, t, badge) {
      cards.push({
        title: title, count: count, level: count ? level : (level === 'info' ? 'info' : 'ok'),
        badge: badge || (count ? '发现 ' + count + ' 处' : '通过'),
        html: h.join(''), text: t.join('')
      });
    };

    // 1. OOC
    (function () {
      const n = ai.ooc.length;
      const it = aiItemList(ai.ooc, function (x) {
        const high = x['等级'] === '高';
        return {
          tag: 'OOC · ' + (x['等级'] || '中'), tone: high ? 'danger' : 'warn',
          rows: [{ k: '人物', v: x['人物'] || '—' },
            { k: '原句', v: x['原句'] || '—', quote: true },
            { k: '问题', v: x['问题'] || '—' }],
          note: x['建议'] || ''
        };
      });
      const h = [summaryLine('大模型深度比对人设与剧情，共发现 <b>' + n + '</b> 处 OOC / 行为逻辑冲突。')].concat(it.h);
      const t = ['【AI 深度分析】OOC / 行为逻辑冲突 ' + n + ' 处。\n\n'].concat(it.t);
      if (!n) {
        h.push(E.itemHTML('未发现明显冲突', [{ k: '说明', v: '模型未识别出违背人设的行为。' }],
          '仍建议人工复核关键抉择的动机铺垫。', 'ok'));
        t.push(E.itemTEXT('未发现明显冲突', [{ k: '说明', v: '模型未识别出违背人设的行为。' }], '仍建议人工复核关键抉择的动机铺垫。'));
      }
      push('人设 OOC & 行为逻辑冲突', n, 'danger', h, t);
    })();

    // 2. 伏笔
    (function () {
      const pending = ai.foreshadow.filter(function (x) { return (x['类型'] || '') !== '已回收'; }).length;
      const it = aiItemList(ai.foreshadow, function (x) {
        const type = x['类型'] || '待确认';
        return {
          tag: '伏笔 · ' + type, tone: type === '已回收' ? 'ok' : 'warn',
          rows: [{ k: '线索', v: x['线索'] || '—' }, { k: '说明', v: x['说明'] || '—' }],
          note: x['建议'] || ''
        };
      });
      const h = [summaryLine('共梳理 <b>' + ai.foreshadow.length + '</b> 条线索，其中 <b>' + pending + '</b> 项待处理。')].concat(it.h);
      const t = ['【AI 深度分析】伏笔线索 ' + ai.foreshadow.length + ' 条，待处理 ' + pending + ' 项。\n\n'].concat(it.t);
      if (!ai.foreshadow.length) {
        h.push(E.itemHTML('未识别到伏笔', [{ k: '说明', v: '模型未在正文中识别出明确埋线。' }],
          '若需埋线，建议显式写出线索物件或约定。', 'info'));
        t.push(E.itemTEXT('未识别到伏笔', [{ k: '说明', v: '模型未在正文中识别出明确埋线。' }], '若需埋线，建议显式写出线索物件或约定。'));
      }
      push('伏笔回收情况', pending, 'warn', h, t, pending ? pending + ' 项待处理' : '通过');
    })();

    // 3. 台词风格
    (function () {
      const n = ai.style.length;
      const it = aiItemList(ai.style, function (x) {
        return {
          tag: '台词违和', tone: 'warn',
          rows: [{ k: '角色', v: x['角色'] || '—' },
            { k: '台词', v: x['台词'] || '—', quote: true },
            { k: '问题', v: x['问题'] || '—' }],
          note: x['建议'] || ''
        };
      });
      const h = [summaryLine('对照人设说话风格与口头禅，共标记 <b>' + n + '</b> 句违和台词。')].concat(it.h);
      const t = ['【AI 深度分析】台词风格违和 ' + n + ' 句。\n\n'].concat(it.t);
      if (!n) {
        h.push(E.itemHTML('风格基本一致', [{ k: '说明', v: '模型未发现明显违和台词。' }], '可人工听读一遍检查角色声线区分度。', 'ok'));
        t.push(E.itemTEXT('风格基本一致', [{ k: '说明', v: '模型未发现明显违和台词。' }], '可人工听读一遍检查角色声线区分度。'));
      }
      push('台词风格一致性问题', n, 'warn', h, t);
    })();

    // 4. 台词占比（AI 判断 + 本地精确统计核验）
    (function () {
      const n = ai.stats['失衡'].length;
      const h = [summaryLine('模型判断：' + esc(ai.stats['说明']))];
      const t = ['【AI 判断】' + ai.stats['说明'] + '\n'];
      h.push('<div class="block-label">本地精确统计（按台词字数计算，用于核验）</div>');
      h.push(statsTable(local.statsRows));
      local.statsRows.forEach(function (r) {
        t.push('  ' + r.name + '：' + r.lines + ' 句 / ' + r.chars + ' 字 / ' + r.pct.toFixed(1) + '%');
      });
      t.push('\n');
      const it = aiItemList(ai.stats['失衡'], function (x) {
        return {
          tag: '戏份失衡', tone: 'warn',
          rows: [{ k: '现象', v: x['现象'] || '—' }], note: x['建议'] || ''
        };
      });
      h.push.apply(h, it.h); t.push.apply(t, it.t);
      if (!n) {
        h.push(E.itemHTML('分配基本均衡', [{ k: '说明', v: '模型未发现明显戏份失衡。' }], '可在高潮段给主角安排 2-3 句记忆点台词。', 'ok'));
        t.push(E.itemTEXT('分配基本均衡', [{ k: '说明', v: '模型未发现明显戏份失衡。' }], '可在高潮段给主角安排 2-3 句记忆点台词。'));
      }
      push('角色台词统计结果', n, 'warn', h, t, '本地精确统计');
    })();

    // 5. 时间线
    (function () {
      const n = ai.timeline.length;
      const it = aiItemList(ai.timeline, function (x) {
        return {
          tag: '时间线 · ' + (x['类型'] || '矛盾'), tone: 'danger',
          rows: [{ k: '原句', v: x['原句'] || '—', quote: true }, { k: '说明', v: x['说明'] || '—' }],
          note: x['建议'] || ''
        };
      });
      const h = [summaryLine('共发现 <b>' + n + '</b> 项时间 / 年龄 / 时序问题。')].concat(it.h);
      const t = ['【AI 深度分析】时间线问题 ' + n + ' 项。\n\n'].concat(it.t);
      if (!n) {
        h.push(E.itemHTML('未发现明显矛盾', [{ k: '说明', v: '模型未识别到时间或年龄矛盾。' }], '建议人工核对跨集时间跨度。', 'ok'));
        t.push(E.itemTEXT('未发现明显矛盾', [{ k: '说明', v: '模型未识别到时间或年龄矛盾。' }], '建议人工核对跨集时间跨度。'));
      }
      push('时间线矛盾问题', n, 'danger', h, t);
    })();

    // 6. 人物关系
    (function () {
      const n = ai.relations['冲突'].length;
      const graph = ai.relations.graph || '（模型未返回关系图）';
      const h = [summaryLine('共提取人物关系图，发现 <b>' + n + '</b> 项关系冲突 / 尺度风险。')];
      const t = ['【AI 深度分析】人物关系冲突 ' + n + ' 项。\n\n'];
      h.push('<div class="block-label">文本型人物关系图谱</div><pre class="graph">' + esc(graph) + '</pre>');
      t.push('文本型人物关系图谱：\n' + graph + '\n\n');
      const it = aiItemList(ai.relations['冲突'], function (x) {
        return {
          tag: '关系冲突', tone: 'danger',
          rows: [{ k: '角色对', v: x['角色对'] || '—' }, { k: '问题', v: x['问题'] || '—' }],
          note: x['建议'] || ''
        };
      });
      h.push.apply(h, it.h); t.push.apply(t, it.t);
      if (!n) {
        h.push(E.itemHTML('关系前后一致', [{ k: '说明', v: '模型未发现关系设定与正文行为的冲突。' }], '反转集建议同步更新关系预设。', 'ok'));
        t.push(E.itemTEXT('关系前后一致', [{ k: '说明', v: '模型未发现关系设定与正文行为的冲突。' }], '反转集建议同步更新关系预设。'));
      }
      push('人物关系梳理与冲突', n, 'danger', h, t);
    })();

    // 7. 敏感内容
    (function () {
      const n = ai.sensitive.length;
      const high = ai.sensitive.filter(function (x) { return x['风险'] === '高'; }).length;
      const it = aiItemList(ai.sensitive, function (x) {
        return {
          tag: '敏感风险 · ' + (x['风险'] || '中'), tone: x['风险'] === '高' ? 'danger' : 'warn',
          rows: [{ k: '类别', v: x['类别'] || '—' }, { k: '命中', v: x['命中'] || '—' },
            { k: '原句', v: x['原句'] || '—', quote: true },
            { k: '替换示例', v: x['替换示例'] || '—' }],
          note: x['建议'] || ''
        };
      });
      const h = [summaryLine('共标记 <b>' + n + '</b> 句风险表述（高风险 <b>' + high + '</b> 句）。')].concat(it.h);
      const t = ['【AI 深度分析】敏感风险 ' + n + ' 句（高风险 ' + high + '）。\n\n'].concat(it.t);
      if (!n) {
        h.push(E.itemHTML('初筛通过', [{ k: '说明', v: '模型未标记高危表述。' }], '送审前仍请对照平台最新规范人工复核。', 'ok'));
        t.push(E.itemTEXT('初筛通过', [{ k: '说明', v: '模型未标记高危表述。' }], '送审前仍请对照平台最新规范人工复核。'));
      }
      push('敏感风险提示', n, high ? 'danger' : 'warn', h, t, n ? high + ' 高 / ' + (n - high) + ' 中' : '通过');
    })();

    // 8. 综合建议 + 改写
    (function () {
      const h = ['<div class="block-label">综合修改建议（按优先级）</div><ul class="advice">'];
      const t = ['综合修改建议（按优先级）：\n'];
      ai.summary.forEach(function (a, i) {
        h.push('<li>' + esc(a) + '</li>');
        t.push('  ' + (i + 1) + '. ' + a + '\n');
      });
      h.push('</ul>');
      t.push('\n');
      if (!ai.summary.length) {
        h.push('<p class="plain-note">模型未给出额外建议。</p>');
        t.push('模型未给出额外建议。\n');
      }
      h.push('<div class="block-label">可选剧情改写版本 · AI 完整改写</div>');
      h.push('<pre class="rewrite">' + esc(ai.rewrite) + '</pre>');
      h.push('<p class="plain-note">以上改写由大模型生成，保留主线与人物关系，可直接复制回左侧继续迭代校验。</p>');
      t.push('可选剧情改写版本（AI 完整改写）：\n' + ai.rewrite + '\n');
      push('综合修改建议 + 可选剧情改写版本', 0, 'info', h, t, 'AI 完整改写');
    })();

    // 组装页面
    const issues = cards.slice(0, 7).reduce(function (a, c) { return a + c.count; }, 0);
    let html = '';
    if (warnNote) {
      html += E.itemHTML('提示', [{ k: '说明', v: warnNote }], '', 'warn');
    }
    html += overviewHTML('报告概览 · API 深度分析 + 本地精确统计核验', {
      issues: issues, roles: local.overview.roles,
      lines: local.overview.lines, risk: ai.sensitive.length
    }, '分析由大模型完成，台词占比等数值由本地引擎精确计算并用于核验。');

    cards.forEach(function (c, i) {
      html += cardHTML(String(i + 1).padStart(2, '0'), c.title, c.badge, c.level, c.html);
    });
    $('report').innerHTML = html;

    // 组装纯文本
    let plain = '人设逻辑校验器 · 检测报告\n' +
      '生成时间：' + nowText() + '\n' +
      '运行模式：API 深度分析（模型 ' + readConfig().model + '）+ 本地精确统计核验\n' +
      '========================================\n\n';
    cards.forEach(function (c, i) {
      plain += '----------------------------------------\n' +
        (i + 1) + '. ' + c.title + '  [' + c.badge + ']\n' +
        '----------------------------------------\n' + c.text + '\n';
    });
    lastPlain = plain;
    hasReport = true;
    stamp(nowText() + ' · AI 深度分析');
  }

  /* ==========================================================
   * 四、主流程
   * ========================================================== */
  async function doAnalyze() {
    const persona = $('personaInput').value.trim();
    const plot = $('plotInput').value.trim();
    if (!persona || !plot) { toast('请填写「人设设定」与「剧情正文」后再检测'); return; }

    // 离线报告总是先算出来：既可作为最终报告，也可作为 API 失败时的兜底
    const local = E.run(persona, plot);
    const cfg = readConfig();

    if (!cfg.on) {
      renderLocal(local, '');
      toast('离线规则筛查完成');
      return;
    }

    // API 模式
    const btn = $('runBtn');
    const oldText = btn.textContent;
    btn.disabled = true;
    btn.textContent = '分析中…';
    showLoading();
    stamp('正在请求大模型…');
    try {
      const ai = await API.analyze(cfg, persona, plot);
      renderApi(ai, local, '');
      toast('AI 深度分析完成');
    } catch (err) {
      renderLocal(local, err && err.message ? err.message : '未知错误');
      toast('API 调用失败，已回退离线报告');
    } finally {
      btn.disabled = false;
      btn.textContent = oldText;
    }
  }

  /* ---------- 复制报告 ---------- */
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      // file:// 下剪贴板 API 可能不可用，退回 execCommand
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      document.body.removeChild(ta);
      return ok;
    }
  }

  async function copyReport() {
    if (!hasReport) { toast('请先生成报告'); return; }
    const ok = await copyText(lastPlain);
    toast(ok ? '报告已复制到剪贴板' : '复制失败，请使用「导出 TXT」');
  }

  /* ---------- 导出 TXT ---------- */
  function exportTxt() {
    if (!hasReport) { toast('请先生成报告'); return; }
    const d = new Date();
    const pad = function (n) { return String(n).padStart(2, '0'); };
    const name = '人设逻辑校验器_报告_' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
      '_' + pad(d.getHours()) + pad(d.getMinutes()) + '.txt';
    // 加 BOM，避免 Windows 记事本打开中文乱码
    const blob = new Blob(['\ufeff' + lastPlain], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    toast('已导出：' + name);
  }

  /* ---------- 清空 ---------- */
  function clearAll() {
    $('personaInput').value = '';
    $('plotInput').value = '';
    lastPlain = '';
    hasReport = false;
    updateCounts();
    renderEmpty();
    toast('已清空输入与报告');
  }

  /* ==========================================================
   * 五、事件绑定与初始化
   * ========================================================== */
  function init() {
    loadConfig();
    updateModeChip();
    updateCounts();

    $('personaInput').addEventListener('input', updateCounts);
    $('plotInput').addEventListener('input', updateCounts);

    $('runBtn').addEventListener('click', doAnalyze);
    $('clearBtn').addEventListener('click', clearAll);
    $('copyBtn').addEventListener('click', copyReport);
    $('exportBtn').addEventListener('click', exportTxt);

    $('demoBtn').addEventListener('click', function () {
      $('personaInput').value = DEMO_PERSONA;
      $('plotInput').value = DEMO_PLOT;
      updateCounts();
      toast('已载入示例文本，点击「开始检测」查看效果');
    });

    // API 配置：开关与输入变化即时反映到顶部模式标识，并保存本机配置
    ['apiToggle', 'apiBase', 'apiKey', 'apiModel'].forEach(function (id) {
      $(id).addEventListener('change', function () { updateModeChip(); saveConfig(); });
    });
    ['apiBase', 'apiKey', 'apiModel'].forEach(function (id) {
      $(id).addEventListener('input', saveConfig);
    });

    // 快捷键：Ctrl / Cmd + Enter 开始检测
    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); doAnalyze(); }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
