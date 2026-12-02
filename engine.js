/* ============================================================
 * engine.js —— 本地规则分析引擎（离线模式核心）
 * ------------------------------------------------------------
 * 流程：文本切分 → 人设解析 → 台词提取 → 7 大检测模块
 *       → 综合建议 + 离线轻改写 → 生成 HTML / 纯文本双份报告
 * 说明：全部为轻量中文规则匹配，无依赖、无网络，适合课程项目展示。
 * ============================================================ */

window.Engine = (function () {
  'use strict';

  const R = window.RULES;

  /* ==========================================================
   * 一、通用工具
   * ========================================================== */

  /** HTML 转义，防止用户输入破坏页面结构 */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /** 按行切分 */
  function lines(text) {
    return String(text || '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
  }

  /** 切分为"句子单元"，保留原始行号，便于台词归属判断 */
  function units(text) {
    const out = [];
    String(text || '').split(/\r?\n/).forEach(function (line, li) {
      const t = line.trim();
      if (!t) return;
      // 用捕获组保留句末标点
      t.split(/([^。！？!?；;]*[。！？!?；;]+)/).forEach(function (p) {
        const s = p.trim();
        if (s) out.push({ text: s, line: li });
      });
    });
    return out;
  }

  /** 规范化说话人：去掉「（压低声音）」这类舞台提示 */
  function normSpeaker(s) {
    return String(s || '').replace(/（[^）]*）|\([^)]*\)|\[[^\]]*\]/g, '').trim();
  }

  /** 是否为舞台提示行而非台词 */
  function isBlackSpeaker(s) {
    return !s || R.SPEAKER_BLACKLIST.test(s) || /^\d/.test(s) || s.length > 12;
  }

  /**
   * 提取台词，支持三种常见写法：
   *   A. 林霜：按程序来。
   *   B. 林霜低声说：「按程序来。」
   *   C. 「按程序来。」——林霜
   */
  function extractDialogues(text) {
    const out = [];
    const push = function (speaker, content, li, seen) {
      const sp = normSpeaker(speaker);
      const ct = String(content || '').trim();
      if (isBlackSpeaker(sp) || !ct) return;
      const key = sp + '|' + ct;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ speaker: sp, text: ct, line: li });
    };

    lines(text).forEach(function (raw, li) {
      const seen = new Set();
      let m;

      // 写法 A：角色名：台词
      m = raw.match(/^([^：:，。！？\s【】()（）]{1,12})\s*[：:]\s*(.+)$/);
      if (m && !isBlackSpeaker(normSpeaker(m[1]))) {
        push(m[1], m[2], li, seen);
        return;
      }

      // 写法 B：角色名 + 说/道/问 + 引号内容
      const reB = /([\u4e00-\u9fa5A-Za-z·]{1,10})\s*(?:低声说|冷笑|说道|开口|回道|应道|说|道|问|答|喊)\s*[：:，,]?\s*["“「『]([^"”」』]+)["”」』]/g;
      while ((m = reB.exec(raw)) !== null) push(m[1], m[2], li, seen);

      // 写法 C：引号内容 —— 角色名
      const reC = /["“「『]([^"”」』]+)["”」』]\s*[—–\-－]{1,2}\s*([\u4e00-\u9fa5A-Za-z·]{1,10})/g;
      while ((m = reC.exec(raw)) !== null) push(m[2], m[1], li, seen);
    });
    return out;
  }

  /** 从人设文本推断主角名 */
  function detectName(text) {
    let m = String(text || '').match(/(?:姓名|名字|角色名|人物|主角)\s*[：:]\s*([\u4e00-\u9fa5A-Za-z·]{1,10})/);
    if (m) return m[1];
    m = String(text || '').match(/^([\u4e00-\u9fa5·]{2,4})\s*[，,]/m);
    if (m) return m[1];
    return '主角';
  }

  /** 解析单个人物块里的「标签：内容」 */
  function makeCharacter(name, body) {
    const fields = {};
    lines(body).forEach(function (l) {
      const m = l.match(/^([^：:]{1,14})\s*[：:]\s*(.+)$/);
      if (!m) return;
      const key = m[1].trim(), val = m[2].trim();
      // 取"最长匹配"的别名，避免「人物关系预设」被「人物」误判成「姓名」
      let best = null, bestLen = 0;
      for (const canon in R.FIELD_ALIAS) {
        R.FIELD_ALIAS[canon].forEach(function (a) {
          if ((key === a || key.indexOf(a) >= 0) && a.length > bestLen) {
            best = canon; bestLen = a.length;
          }
        });
      }
      if (best) fields[best] = (fields[best] ? fields[best] + '；' : '') + val;
    });
    // 没有标签时，整段作为综合设定
    if (!Object.keys(fields).length) fields['综合'] = String(body).replace(/\s+/g, ' ').trim();
    return { name: name || '主角', fields: fields, raw: String(body || '') };
  }

  /**
   * 解析人设输入：
   *   - 支持【角色名】分段的多角色设定
   *   - 不分段时视为单个主角设定
   */
  function parsePersona(text) {
    const parts = String(text || '').split(/【([^】]{1,20})】/);
    const chars = [];
    if (parts.length >= 3) {
      for (let i = 1; i < parts.length; i += 2) {
        chars.push(makeCharacter(parts[i].trim(), parts[i + 1] || ''));
      }
    } else {
      chars.push(makeCharacter(detectName(text), text));
    }
    // 补充从 姓名 字段读到的名字
    chars.forEach(function (c) {
      if (c.fields['姓名']) {
        const m = c.fields['姓名'].match(/[\u4e00-\u9fa5A-Za-z·]{2,10}/);
        if (m) c.name = m[0];
      }
    });
    return chars;
  }

  /** 判断某句话归属于哪个角色 */
  function sentenceOwner(u, ctx) {
    // 句子里最先出现的角色名通常就是主语；找不到时回退到最近一句台词的说话人
    let owner = null, bestPos = Infinity;
    ctx.characters.forEach(function (c) {
      if (!c.name || c.name === '主角') return;
      const p = u.text.indexOf(c.name);
      if (p >= 0 && p < bestPos) { bestPos = p; owner = c.name; }
    });
    if (owner) return owner;
    for (let i = ctx.dialogues.length - 1; i >= 0; i--) {
      if (ctx.dialogues[i].line <= u.line) return ctx.dialogues[i].speaker;
    }
    return ctx.characters.length ? ctx.characters[0].name : '主角';
  }

  /** 按名字找人设对象；只有单主角时，所有句子都归他 */
  function findCharacter(name, ctx) {
    const hit = ctx.characters.filter(function (c) { return c.name === name; })[0];
    if (hit) return hit;
    if (ctx.characters.length === 1) return ctx.characters[0];
    return null;
  }

  /** 解析禁忌描述 → 可检索的触发词 */
  function parseTaboo(text) {
    if (!text) return [];
    const out = [];
    String(text).split(/[；;，,、。\n]/).forEach(function (seg) {
      let core = seg.trim().replace(R.TABOO_NEGATION, '').trim();
      core = core.replace(/[的了吧啊呢]/g, '').trim();
      if (!core || core.length > 12) return;
      let key = null;
      Object.keys(R.TABOO_SIGNALS).forEach(function (k) {
        if (!key && core.indexOf(k) >= 0) key = k;
      });
      out.push({ core: core, signals: key ? R.TABOO_SIGNALS[key] : [core] });
    });
    return out;
  }

  /** 温和替换（按词长倒序，避免短词先替换破坏长词） */
  const SOFT_KEYS = Object.keys(R.SOFT_REPLACE).sort(function (a, b) { return b.length - a.length; });
  function softText(s) {
    let out = String(s || '');
    SOFT_KEYS.forEach(function (k) { out = out.split(k).join(R.SOFT_REPLACE[k]); });
    return out;
  }

  /* ==========================================================
   * 二、报告渲染小工具（同时产出 HTML 与纯文本）
   * ========================================================== */

  function itemHTML(tag, rows, note, tone) {
    tone = tone || 'warn';
    const body = (rows || []).map(function (r) {
      return '<div class="f-row">' +
        (r.k ? '<span class="f-k">' + esc(r.k) + '</span>' : '') +
        '<span class="f-v' + (r.quote ? ' quote' : '') + '">' + esc(r.v) + '</span></div>';
    }).join('');
    return '<div class="f-item f-' + tone + '">' +
      '<span class="f-tag">' + esc(tag) + '</span>' + body +
      (note ? '<div class="f-note">' + esc(note) + '</div>' : '') + '</div>';
  }

  function itemTEXT(tag, rows, note) {
    let s = '• [' + tag + ']\n';
    (rows || []).forEach(function (r) { s += '  ' + (r.k ? r.k + '：' : '') + r.v + '\n'; });
    if (note) s += '  建议：' + note + '\n';
    return s + '\n';
  }

  function summaryHTML(s) { return '<p class="card-summary">' + s + '</p>'; }

  /** 组装一个报告分区 */
  function makeSection(id, title, h, t, level, badge, count) {
    return {
      id: id, title: title, level: level, badge: badge, count: count,
      html: h.join(''), text: t.join('')
    };
  }

  /* ==========================================================
   * 三、模块 1：人设 OOC & 行为逻辑冲突
   * ========================================================== */
  function analyzeOOC(ctx) {
    const h = [], t = [];
    let count = 0;
    const seen = new Set();

    ctx.characters.forEach(function (ch) {
      const all = Object.values(ch.fields).join('；');
      const forbids = [];
      Object.keys(R.TRAIT_FORBID).forEach(function (trait) {
        if (all.indexOf(trait) >= 0) forbids.push({ trait: trait, groups: R.TRAIT_FORBID[trait] });
      });
      const taboos = parseTaboo(ch.fields['禁忌'] || '');
      // 去掉被更长关键词包含的短关键词，避免「程序正义 / 正义」重复出题
      const values = R.VALUE_CONFLICT.filter(function (v) { return all.indexOf(v.key) >= 0; })
        .filter(function (v, i, arr) {
          return !arr.some(function (o) { return o !== v && o.key.indexOf(v.key) >= 0 && o.key.length > v.key.length; });
        });

      ctx.units.forEach(function (u) {
        if (count >= 14) return;
        const owner = sentenceOwner(u, ctx);
        if (findCharacter(owner, ctx) !== ch) return;

        // 3.1 性格反义冲突
        forbids.forEach(function (f) {
          if (count >= 14) return;
          f.groups.forEach(function (g) {
            if (count >= 14) return;
            (R.BEHAVIOR_GROUPS[g] || []).forEach(function (w) {
              if (count >= 14 || u.text.indexOf(w) < 0) return;
              const key = u.line + '|' + g + '|' + w;
              if (seen.has(key)) return;
              seen.add(key); count++;
              const expect = R.TRAIT_EXPECT[f.trait] || '冷静克制';
              const ex = (R.BEHAVIOR_GROUPS[expect] || []).slice(0, 3).join('、');
              const note = '「' + f.trait + '」人设下建议改为「' + expect + '」式表现（如：' + ex +
                '）；或补一句动机过渡，让情绪变化有来由。';
              h.push(itemHTML('OOC 行为冲突', [
                { k: '人物', v: ch.name }, { k: '命中', v: w + '（' + g + '）' },
                { k: '原句', v: u.text, quote: true }
              ], note, 'danger'));
              t.push(itemTEXT('OOC 行为冲突', [
                { k: '人物', v: ch.name }, { k: '命中', v: w + '（' + g + '）' }, { k: '原句', v: u.text }
              ], note));
            });
          });
        });

        // 3.2 违反明写禁忌
        taboos.forEach(function (tb) {
          if (count >= 14) return;
          tb.signals.forEach(function (sig) {
            if (count >= 14 || !sig || u.text.indexOf(sig) < 0) return;
            const key = u.line + '|禁忌|' + tb.core;
            if (seen.has(key)) return;
            seen.add(key); count++;
            const note = '「' + tb.core + '」是明写禁忌。建议删除该动作，改成"想做却停住了"的克制描写，' +
              '用内心冲突代替实际行为；确需破例，请补写代价与后果。';
            h.push(itemHTML('违反人设禁忌', [
              { k: '人物', v: ch.name }, { k: '禁忌', v: tb.core },
              { k: '触发', v: sig }, { k: '原句', v: u.text, quote: true }
            ], note, 'danger'));
            t.push(itemTEXT('违反人设禁忌', [
              { k: '人物', v: ch.name }, { k: '禁忌', v: tb.core },
              { k: '触发', v: sig }, { k: '原句', v: u.text }
            ], note));
          });
        });

        // 3.3 三观 / 原则冲突
        values.forEach(function (v) {
          if (count >= 14) return;
          v.bad.forEach(function (w) {
            if (count >= 14 || u.text.indexOf(w) < 0) return;
            const key = u.line + '|三观|' + v.key;
            if (seen.has(key)) return;
            seen.add(key); count++;
            h.push(itemHTML('三观 / 原则冲突', [
              { k: '人物', v: ch.name }, { k: '设定', v: v.key },
              { k: '冲突词', v: w }, { k: '原句', v: u.text, quote: true }
            ], v.tip, 'warn'));
            t.push(itemTEXT('三观 / 原则冲突', [
              { k: '人物', v: ch.name }, { k: '设定', v: v.key },
              { k: '冲突词', v: w }, { k: '原句', v: u.text }
            ], v.tip));
          });
        });
      });
    });

    h.unshift(summaryHTML('依据人设中的<b>性格 / 禁忌 / 三观</b>逐句比对剧情动作与情绪，共发现 <b>' +
      count + '</b> 处疑似 OOC。'));
    t.unshift('【依据】性格 / 禁忌 / 三观逐句比对，发现 ' + count + ' 处疑似 OOC。\n\n');

    if (count === 0) {
      h.push(itemHTML('未发现明显冲突', [
        { k: '说明', v: '未命中规则词典中的反义行为词、禁忌词与原则冲突词。' }
      ], '可再人工复核情绪转折处（如沉默角色突然长篇独白）与关键抉择的动机铺垫。', 'ok'));
      t.push(itemTEXT('未发现明显冲突', [{ k: '说明', v: '未命中规则词典中的反义行为词、禁忌词与原则冲突词。' }],
        '可再人工复核情绪转折处与关键抉择的动机铺垫。'));
    }

    return makeSection('ooc', '人设 OOC & 行为逻辑冲突', h, t,
      count ? 'danger' : 'ok', count ? '发现 ' + count + ' 处' : '通过', count);
  }

  /* ==========================================================
   * 四、模块 2：伏笔回收检查
   * ========================================================== */
  function analyzeForeshadow(ctx) {
    const h = [], t = [];
    const sents = ctx.units.map(function (u) { return u.text; });
    const total = sents.length;
    const setupIdx = [];
    const nounStat = new Map();
    let payoffCount = 0;

    sents.forEach(function (s, i) {
      const isSetup = R.SETUP_WORDS.some(function (w) { return s.indexOf(w) >= 0; });
      const isPayoff = R.PAYOFF_WORDS.some(function (w) { return s.indexOf(w) >= 0; });
      if (isPayoff) payoffCount++;

      const nouns = [];
      R.CLUE_NOUN_RE.lastIndex = 0;
      let m;
      while ((m = R.CLUE_NOUN_RE.exec(s)) !== null) {
        if (m[1] && m[1].length >= 2) nouns.push(m[1]);
      }
      nouns.forEach(function (n) {
        const st = nounStat.get(n) || { first: i, count: 0 };
        st.count++;
        nounStat.set(n, st);
      });
      if (isSetup) setupIdx.push({ i: i, s: s, nouns: nouns });
    });

    const payoffAfter = function (i) {
      return sents.slice(i + 1).some(function (s) {
        return R.PAYOFF_WORDS.some(function (w) { return s.indexOf(w) >= 0; });
      });
    };

    let issues = 0;

    // 4.1 未回收伏笔
    setupIdx.forEach(function (it) {
      if (issues >= 10) return;
      const reappeared = it.nouns.some(function (n) {
        return sents.slice(it.i + 1).some(function (s) { return s.indexOf(n) >= 0; });
      });
      if (!reappeared && !payoffAfter(it.i)) {
        issues++;
        const clue = it.nouns.length ? '「' + it.nouns[0] + '」' : '悬念 / 承诺';
        const note = '建议在后文安排一次明确回收（人物再次提及、物件复现或一句「原来…」），' +
          '若本集为系列剧的埋线集，可在报告里标注"跨集回收"避免误判。';
        h.push(itemHTML('疑似未回收伏笔', [
          { k: '线索', v: clue }, { k: '位置', v: '第 ' + (it.i + 1) + ' 句' },
          { k: '原句', v: it.s, quote: true }
        ], note, 'warn'));
        t.push(itemTEXT('疑似未回收伏笔', [
          { k: '线索', v: clue }, { k: '位置', v: '第 ' + (it.i + 1) + ' 句' }, { k: '原句', v: it.s }
        ], note));
      }
    });

    // 4.2 过早剧透
    const earlyEnd = Math.max(1, Math.floor(total * 0.3));
    sents.slice(0, earlyEnd).forEach(function (s, i) {
      if (issues >= 10) return;
      R.SPOILER_WORDS.forEach(function (w) {
        if (issues >= 10 || s.indexOf(w) < 0) return;
        issues++;
        const note = '把揭示性信息后置到中段或结尾，或用限知视角只写人物"察觉不对劲"，保留悬念张力。';
        h.push(itemHTML('过早剧透', [
          { k: '位置', v: '第 ' + (i + 1) + ' 句（前 30%）' },
          { k: '命中', v: w }, { k: '原句', v: s, quote: true }
        ], note, 'warn'));
        t.push(itemTEXT('过早剧透', [
          { k: '位置', v: '第 ' + (i + 1) + ' 句（前 30%）' },
          { k: '命中', v: w }, { k: '原句', v: s }
        ], note));
      });
    });

    // 4.3 伏笔冗余
    if (setupIdx.length > 5 && setupIdx.length / Math.max(total, 1) > 0.28) {
      issues++;
      const note = '建议合并同类线索，一集保留 2-3 条主伏笔即可，其余改为人物细节或氛围描写。';
      h.push(itemHTML('伏笔密度偏高', [
        { k: '统计', v: '共 ' + setupIdx.length + ' / ' + total + ' 句含铺垫词' }
      ], note, 'warn'));
      t.push(itemTEXT('伏笔密度偏高', [{ k: '统计', v: '共 ' + setupIdx.length + ' / ' + total + ' 句含铺垫词' }], note));
    }
    nounStat.forEach(function (st, n) {
      if (issues >= 10 || st.count <= 4) return;
      issues++;
      const note = '同一物件反复强调会削弱悬念，建议只保留首次埋线与一次回收，其余用动作侧写代替。';
      h.push(itemHTML('线索重复冗余', [
        { k: '线索', v: '「' + n + '」' }, { k: '出现', v: st.count + ' 次' }
      ], note, 'warn'));
      t.push(itemTEXT('线索重复冗余', [{ k: '线索', v: '「' + n + '」' }, { k: '出现', v: st.count + ' 次' }], note));
    });

    h.unshift(summaryHTML('共识别 <b>' + setupIdx.length + '</b> 处铺垫标记、<b>' + payoffCount +
      '</b> 处回收标记，发现 <b>' + issues + '</b> 项待处理问题。'));
    t.unshift('【统计】铺垫标记 ' + setupIdx.length + ' 处，回收标记 ' + payoffCount + ' 处，待处理 ' + issues + ' 项。\n\n');

    // 线索清单
    if (nounStat.size) {
      const list = [];
      nounStat.forEach(function (st, n) { list.push(n + '（' + st.count + ' 次）'); });
      h.push('<div class="block-label">提取到的线索物件</div><p class="plain-note">' + esc(list.join(' / ')) + '</p>');
      t.push('提取到的线索物件：' + list.join(' / ') + '\n\n');
    }
    if (setupIdx.length === 0) {
      const note = '若确有埋线，建议显式写出「那枚 / 约定 / 曾说过 / 悄悄收着」等线索词，便于工具与团队自检。';
      h.push(itemHTML('未识别到明显伏笔', [{ k: '说明', v: '正文中未命中铺垫关键词。' }], note, 'info'));
      t.push(itemTEXT('未识别到明显伏笔', [{ k: '说明', v: '正文中未命中铺垫关键词。' }], note));
    }

    return makeSection('foreshadow', '伏笔回收情况', h, t,
      issues ? 'warn' : 'ok', issues ? '发现 ' + issues + ' 项' : '通过', issues);
  }

  /* ==========================================================
   * 五、模块 3：台词风格统一校验
   * ========================================================== */
  function analyzeStyle(ctx) {
    const h = [], t = [];
    let issues = 0;
    const bySpeaker = {};
    ctx.dialogues.forEach(function (d) {
      (bySpeaker[d.speaker] = bySpeaker[d.speaker] || []).push(d);
    });

    const add = function (speaker, d, tag, reason, note, tone) {
      if (issues >= 14) return;
      issues++;
      h.push(itemHTML(tag, [
        { k: '角色', v: speaker }, { k: '违和点', v: reason },
        { k: '台词', v: d.text, quote: true }
      ], note, tone || 'warn'));
      t.push(itemTEXT(tag, [
        { k: '角色', v: speaker }, { k: '违和点', v: reason }, { k: '台词', v: d.text }
      ], note));
    };

    Object.keys(bySpeaker).forEach(function (speaker) {
      const ds = bySpeaker[speaker];
      const ch = findCharacter(speaker, ctx);
      const style = ch ? (ch.fields['说话风格'] || '') + '；' + (ch.fields['禁忌'] || '') : '';
      const catchphrase = ch ? (ch.fields['口头禅'] || '').replace(/["“”「」『』]/g, '').trim() : '';

      const concise = /简洁|简短|精炼|少言|命令式|干净利落|惜字如金/.test(style);
      const elegant = /文雅|书面|古风|斯文|文言|客气|彬彬有礼/.test(style);
      const calm = /冷静|克制|平淡|不带情绪|不动声色/.test(style);
      const gentle = /温柔|温和|轻声|柔声/.test(style);
      const noProfanity = /不说脏话|不带脏话|不讲粗口/.test(style);

      const lens = ds.map(function (d) { return d.text.replace(/\s/g, '').length; });
      const avg = lens.reduce(function (a, b) { return a + b; }, 0) / Math.max(lens.length, 1);

      ds.forEach(function (d) {
        const len = d.text.replace(/\s/g, '').length;
        const bang = (d.text.match(/[！!]/g) || []).length;

        if (concise && len > 24) add(speaker, d, '台词过长', '设定为简短 / 命令式，本句 ' + len + ' 字',
          '拆成 2-3 个短句，把解释性信息挪到动作或他人反应里。');
        if (elegant && R.PROFANITY.some(function (w) { return d.text.indexOf(w) >= 0; }))
          add(speaker, d, '用语粗俗', '文雅设定出现粗口', '改为克制的指责或沉默，靠语气而非脏话制造压迫感。');
        if (elegant && R.NET_SLANG.some(function (w) { return d.text.toLowerCase().indexOf(w) >= 0; }))
          add(speaker, d, '语体跳跃', '书面 / 古风设定出现网络用语', '换成符合时代与身份的书面表达。');
        if (calm && bang >= 2) add(speaker, d, '情绪外露', '冷静设定出现连续感叹号',
          '去掉感叹号，改用短停顿与动作描写传递情绪。');
        if (gentle && R.COMMAND_WORDS.some(function (w) { return d.text.indexOf(w) >= 0; }))
          add(speaker, d, '语气过硬', '温和设定出现命令词', '改为商量句式或征询口吻。');
        if ((noProfanity || /不说脏话/.test(ctx.personaText)) && R.PROFANITY.some(function (w) { return d.text.indexOf(w) >= 0; }))
          add(speaker, d, '触及语言禁忌', '命中脏话词表', '换成就事论事的冲突台词，避免平台风险与人设违和。', 'danger');
        if (lens.length >= 3 && len > avg * 2.6 && len > 20)
          add(speaker, d, '风格突变', '本句长度约为该角色平均值的 ' + (len / avg).toFixed(1) + ' 倍',
            '核对是否有信息堆叠；可拆句或改为对白来回，保持角色声线稳定。', 'info');
      });

      // 口头禅辨识度
      if (catchphrase && ds.length >= 3) {
        const hit = ds.filter(function (d) { return d.text.indexOf(catchphrase) >= 0; }).length;
        if (hit / ds.length < 0.25 && issues < 14) {
          issues++;
          const note = '在关键转折点安排 1-2 次口头禅复现（首尾呼应效果最好），强化角色辨识度。';
          h.push(itemHTML('口头禅出现偏少', [
            { k: '角色', v: speaker }, { k: '设定', v: '「' + catchphrase + '」' },
            { k: '统计', v: ds.length + ' 句台词中仅出现 ' + hit + ' 次' }
          ], note, 'info'));
          t.push(itemTEXT('口头禅出现偏少', [
            { k: '角色', v: speaker }, { k: '设定', v: '「' + catchphrase + '」' },
            { k: '统计', v: ds.length + ' 句台词中仅出现 ' + hit + ' 次' }
          ], note));
        }
      }
    });

    h.unshift(summaryHTML('共检查 <b>' + ctx.dialogues.length + '</b> 句台词、<b>' +
      Object.keys(bySpeaker).length + '</b> 个角色，发现 <b>' + issues + '</b> 处风格违和。'));
    t.unshift('【统计】台词 ' + ctx.dialogues.length + ' 句，角色 ' + Object.keys(bySpeaker).length + ' 个，风格违和 ' + issues + ' 处。\n\n');

    if (!ctx.dialogues.length) {
      const note = '建议用「角色名：台词」或「角色名说：「台词」」格式书写，工具可自动归属声线。';
      h.push(itemHTML('未识别到台词', [{ k: '说明', v: '没有从正文中提取到带说话人的台词。' }], note, 'info'));
      t.push(itemTEXT('未识别到台词', [{ k: '说明', v: '没有从正文中提取到带说话人的台词。' }], note));
    } else if (issues === 0) {
      const note = '可再人工听读一遍，检查不同角色之间是否存在"同一个声线"的问题。';
      h.push(itemHTML('风格基本一致', [{ k: '说明', v: '未命中风格违和规则。' }], note, 'ok'));
      t.push(itemTEXT('风格基本一致', [{ k: '说明', v: '未命中风格违和规则。' }], note));
    }

    return makeSection('style', '台词风格一致性问题', h, t,
      issues ? 'warn' : 'ok', issues ? '发现 ' + issues + ' 处' : '通过', issues);
  }

  /* ==========================================================
   * 六、模块 4：角色台词占比统计
   * ========================================================== */
  function analyzeStats(ctx) {
    const h = [], t = [];
    const stat = {};
    ctx.dialogues.forEach(function (d) {
      const len = d.text.replace(/\s/g, '').length;
      const s = stat[d.speaker] = stat[d.speaker] || { chars: 0, lines: 0 };
      s.chars += len; s.lines++;
    });
    const rows = Object.keys(stat).map(function (k) {
      return { name: k, chars: stat[k].chars, lines: stat[k].lines };
    }).sort(function (a, b) { return b.chars - a.chars; });
    const totalChars = rows.reduce(function (a, b) { return a + b.chars; }, 0) || 1;
    rows.forEach(function (r) { r.pct = r.chars / totalChars * 100; });

    let imbalance = 0;
    const problems = [], suggestions = [];

    if (rows.length >= 2) {
      const top = rows[0];
      if (top.pct > 55) {
        imbalance++;
        problems.push('「' + top.name + '」占 ' + top.pct.toFixed(1) + '%，戏份过度集中');
        suggestions.push('把 ' + top.name + ' 的 2-3 句信息型台词改为动作 / 反应描写，或拆分给对手角色接话。');
      }
      rows.slice(1).forEach(function (r) {
        if (r.pct < 10 && r.lines >= 2) {
          imbalance++;
          problems.push('「' + r.name + '」仅占 ' + r.pct.toFixed(1) + '%，存在感偏弱');
          suggestions.push('为 ' + r.name + ' 增加 1-2 段能推动信息的对白，避免只做点头附和。');
        }
      });
    }
    if (rows.length === 1) {
      imbalance++;
      problems.push('仅识别到 1 个角色的台词，缺少对手戏');
      suggestions.push('补入至少一名对手角色，用问答 / 反驳制造冲突，短剧单集更依赖对话推进。');
    }
    // 主角（人设第一人）戏份核对
    if (ctx.characters.length && ctx.characters[0].name !== '主角') {
      const main = rows.filter(function (r) { return r.name === ctx.characters[0].name; })[0];
      if (main && main.pct < 25 && rows.length >= 2) {
        imbalance++;
        problems.push('人设主角「' + main.name + '」台词占比仅 ' + main.pct.toFixed(1) + '%');
        suggestions.push('让主角在关键抉择处至少有一次明确表态，避免被配角带着走。');
      }
    }

    // HTML 表格
    let tbl = '<table class="tbl"><thead><tr><th>角色</th><th>台词句数</th><th>字数</th><th>占比</th><th style="width:34%">分布</th></tr></thead><tbody>';
    rows.forEach(function (r) {
      tbl += '<tr><td>' + esc(r.name) + '</td><td class="num">' + r.lines + '</td><td class="num">' + r.chars +
        '</td><td class="num">' + r.pct.toFixed(1) + '%</td><td><div class="bar-cell"><div class="bar-track"><div class="bar-fill' +
        (r.pct > 55 ? ' hot' : '') + '" style="width:' + Math.min(r.pct, 100).toFixed(1) + '%"></div></div></div></td></tr>';
    });
    tbl += '</tbody></table>';

    h.push(summaryHTML('共统计 <b>' + ctx.dialogues.length + '</b> 句台词、<b>' + totalChars +
      '</b> 字，涉及 <b>' + rows.length + '</b> 个角色。'));
    t.push('【统计】台词 ' + ctx.dialogues.length + ' 句 / ' + totalChars + ' 字，角色 ' + rows.length + ' 个。\n');
    if (rows.length) {
      h.push(tbl);
      rows.forEach(function (r) {
        t.push('  ' + r.name + '：' + r.lines + ' 句 / ' + r.chars + ' 字 / ' + r.pct.toFixed(1) + '%');
      });
      t.push('\n');
    } else {
      h.push('<p class="plain-note">未识别到台词，无法统计占比。</p>');
      t.push('未识别到台词，无法统计占比。\n\n');
    }

    if (problems.length) {
      h.push('<div class="block-label">戏份失衡提示</div>');
      t.push('戏份失衡提示：\n');
      problems.forEach(function (p, i) {
        h.push(itemHTML('失衡 ' + (i + 1), [{ k: '现象', v: p }], suggestions[i] || '', 'warn'));
        t.push(itemTEXT('失衡 ' + (i + 1), [{ k: '现象', v: p }], suggestions[i] || ''));
      });
    } else if (rows.length) {
      const note = '当前分配较均衡。可在高潮段有意识地集中给主角 2-3 句关键台词，强化记忆点。';
      h.push(itemHTML('分配基本均衡', [{ k: '说明', v: '未发现明显戏份失衡。' }], note, 'ok'));
      t.push(itemTEXT('分配基本均衡', [{ k: '说明', v: '未发现明显戏份失衡。' }], note));
    }

    return { section: makeSection('stats', '角色台词统计结果', h, t,
      imbalance ? 'warn' : 'info', imbalance ? imbalance + ' 项提示' : '分布均衡', imbalance),
      rows: rows, totalChars: totalChars };
  }

  /* ==========================================================
   * 七、模块 5：时间线自检
   * ========================================================== */
  function parseCnNum(s) {
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    if (R.CN_NUM[s] != null) return R.CN_NUM[s];
    const m = s.match(/^十([一二三四五六七八九])$/);
    if (m) return 10 + R.CN_NUM[m[1]];
    return NaN;
  }

  function analyzeTimeline(ctx) {
    const h = [], t = [];
    const markers = [];
    const seen = new Set();

    ctx.units.forEach(function (u, i) {
      R.TIME_RULES.forEach(function (rule) {
        rule.re.lastIndex = 0;
        let m;
        while ((m = rule.re.exec(u.text)) !== null) {
          const key = i + '|' + m[0];
          if (!seen.has(key)) { seen.add(key); markers.push({ text: m[0], kind: rule.kind, idx: i, unit: u.text }); }
          if (!m[0]) break;
        }
      });
    });

    let issues = 0;
    const add = function (tag, rows, note, tone) {
      if (issues >= 10) return;
      issues++;
      h.push(itemHTML(tag, rows, note, tone || 'danger'));
      t.push(itemTEXT(tag, rows, note));
    };

    // 7.1 时间表述混用
    ctx.units.forEach(function (u, i) {
      if (issues >= 10 || !R.MIXED_TIME_RE.test(u.text)) return;
      add('时间表述混用', [
        { k: '位置', v: '第 ' + (i + 1) + ' 句' }, { k: '原句', v: u.text, quote: true }
      ], '把回溯信息单独成句或加「闪回」标记，避免同一句里现在时与过去时并置。');
    });

    // 7.2 年龄提取与矛盾
    const ages = [];
    let yearOffset = NaN;
    ctx.units.forEach(function (u, i) {
      R.AGE_RE.lastIndex = 0;
      let m;
      while ((m = R.AGE_RE.exec(u.text)) !== null) {
        ages.push({ age: parseInt(m[1], 10), idx: i, owner: sentenceOwner(u, ctx), unit: u.text });
        if (!m[0]) break;
      }
      const om = u.text.match(/(\d+|[一二三四五六七八九十]+)\s*年前/);
      if (om && isNaN(yearOffset)) {
        const n = parseCnNum(om[1]);
        if (!isNaN(n)) yearOffset = n;
      }
    });
    for (let i = 0; i < ages.length; i++) {
      for (let j = i + 1; j < ages.length; j++) {
        if (issues >= 10) break;
        if (ages[j].idx === ages[i].idx) continue;
        if (ages[j].age < ages[i].age - 1) {
          add('年龄倒退', [
            { k: '人物', v: ages[i].owner },
            { k: '矛盾', v: '前文 ' + ages[i].age + ' 岁 → 后文 ' + ages[j].age + ' 岁' },
            { k: '后句', v: ages[j].unit, quote: true }
          ], '统一年龄设定；若为回忆段落，请显式标注「X 年前」并核对差值。');
        }
      }
    }
    // 「X 年前 N 岁」与「如今 M 岁」的算术核对
    if (!isNaN(yearOffset) && ages.length >= 2) {
      const last = ages[ages.length - 1];
      const expected = ages[0].age + yearOffset;
      if (Math.abs(last.age - expected) > 2) {
        add('年龄与时间跨度不符', [
          { k: '跨度', v: yearOffset + ' 年前' },
          { k: '推算', v: ages[0].age + ' 岁 + ' + yearOffset + ' 年 ≈ ' + expected + ' 岁' },
          { k: '正文', v: '后文写作 ' + last.age + ' 岁' }
        ], '把「X 年前」或年龄改成一致数值，短剧里这类硬伤最容易被观众截图。');
      }
    }

    // 7.3 同一天内时刻顺序错乱
    let lastOrder = -1;
    markers.filter(function (m) { return m.kind === 'point' || m.kind === 'reset'; })
      .sort(function (a, b) { return a.idx - b.idx; })
      .forEach(function (m) {
        if (m.kind === 'reset') { lastOrder = -1; return; }
        const order = R.DAYPART_ORDER[m.text];
        if (order == null) return;
        if (lastOrder >= 0 && order < lastOrder) {
          add('时序错乱', [
            { k: '时刻', v: m.text + ' 出现在更晚的时刻之后' },
            { k: '原句', v: m.unit, quote: true }
          ], '加「次日 / 当晚」等过渡词分段，或调整场景顺序，保证时间单向推进。');
        }
        lastOrder = order;
      });

    // 7.4 绝对年份倒退
    const years = [];
    markers.forEach(function (m) {
      const y = m.text.match(/((?:19|20)\d{2})/);
      if (y) years.push({ y: parseInt(y[1], 10), idx: m.idx, unit: m.unit });
    });
    for (let i = 1; i < years.length; i++) {
      if (years[i].y < years[i - 1].y) {
        add('年份前后矛盾', [
          { k: '矛盾', v: years[i - 1].y + ' 年 → ' + years[i].y + ' 年' },
          { k: '原句', v: years[i].unit, quote: true }
        ], '除非是明确标注的回忆 / 闪回，否则年份应随时间递增。');
      }
    }

    h.unshift(summaryHTML('共提取 <b>' + markers.length + '</b> 个时间标记、<b>' + ages.length +
      '</b> 处年龄表述，发现 <b>' + issues + '</b> 项疑似矛盾。'));
    t.unshift('【统计】时间标记 ' + markers.length + ' 个，年龄表述 ' + ages.length + ' 处，疑似矛盾 ' + issues + ' 项。\n\n');

    // 时间线清单
    if (markers.length) {
      let ol = '<div class="block-label">提取到的时间线（前 12 条）</div><ol class="line-list">';
      t.push('提取到的时间线：\n');
      markers.slice(0, 12).forEach(function (m, i) {
        ol += '<li><b>' + esc(m.text) + '</b> · ' + esc(m.unit.slice(0, 42)) + '</li>';
        t.push('  ' + (i + 1) + '. ' + m.text + ' · ' + m.unit.slice(0, 42) + '\n');
      });
      h.push(ol + '</ol>');
      t.push('\n');
    }
    if (!markers.length) {
      const note = '建议在场景头写明「三年前 / 次日 / 深夜」等时间，便于工具与剪辑核对。';
      h.push(itemHTML('未提取到时间标记', [{ k: '说明', v: '正文没有明确的时间词。' }], note, 'info'));
      t.push(itemTEXT('未提取到时间标记', [{ k: '说明', v: '正文没有明确的时间词。' }], note));
    } else if (issues === 0) {
      const note = '仍建议人工核对跨集时间跨度与角色年龄表，规则检测只覆盖显性表述。';
      h.push(itemHTML('未发现明显矛盾', [{ k: '说明', v: '时序与年龄数值未命中矛盾规则。' }], note, 'ok'));
      t.push(itemTEXT('未发现明显矛盾', [{ k: '说明', v: '时序与年龄数值未命中矛盾规则。' }], note));
    }

    return makeSection('timeline', '时间线矛盾问题', h, t,
      issues ? 'danger' : 'ok', issues ? '发现 ' + issues + ' 项' : '通过', issues);
  }

  /* ==========================================================
   * 八、模块 6：简易人物关系图谱
   * ========================================================== */
  function analyzeRelations(ctx) {
    const h = [], t = [];
    const edges = [];
    const seen = new Set();
    const LBL = R.RELATION_LABELS.slice().sort(function (a, b) { return b.length - a.length; }).join('|');

    // 过滤掉「人物关系预设」这类被误当成角色名的词
    const BAD_NAME = /关系|预设|设定|人设|人物|台词|剧情|场景|时间|地点|与|和|跟|同|是|的|第|【|】/;
    const add = function (a, b, label, src) {
      if (!a || !b || a === b || !label) return;
      if (a.length > 5 || b.length > 5 || BAD_NAME.test(a) || BAD_NAME.test(b)) return;
      const key = [a, b].sort().join('~') + '|' + label;
      if (seen.has(key)) return;
      seen.add(key);
      edges.push({ a: a, b: b, label: label, src: src });
    };

    // 8.1 从人设「人物关系预设」解析（形如：与沈砚是师徒；林建国：父女）
    ctx.characters.forEach(function (ch) {
      const rel = ch.fields['人物关系'] || '';
      String(rel).split(/[；;，,、\n]/).forEach(function (segRaw) {
        const seg = segRaw.trim();
        if (!seg) return;
        // 角色名用惰性量词，避免把「是」吞进名字里（与沈砚是师徒 → 沈砚 / 师徒）
        let m = seg.match(new RegExp('^(?:与|和|跟|同|对)?\\s*([\\u4e00-\\u9fa5A-Za-z·]{1,8}?)\\s*(?:是|为|结为)?\\s*(' + LBL + ')$'));
        if (m) { add(ch.name, m[1].replace(/[是为]$/, ''), m[2], '人设预设'); return; }
        m = seg.match(new RegExp('^([\\u4e00-\\u9fa5A-Za-z·]{1,8}?)\\s*[：:]\\s*(' + LBL + ')$'));
        if (m) { add(ch.name, m[1], m[2], '人设预设'); return; }
        m = seg.match(new RegExp('^(' + LBL + ')\\s*[：:]\\s*([\\u4e00-\\u9fa5A-Za-z·]{1,8})$'));
        if (m) { add(ch.name, m[2], m[1], '人设预设'); }
      });
    });

    // 8.2 从整段文本解析「A 与 B 是 X」「A 爱慕 B」
    const whole = ctx.personaText + '\n' + ctx.plotText;
    const re1 = new RegExp('([\\u4e00-\\u9fa5A-Za-z·]{1,8}?)\\s*(?:与|和|跟|同|对)\\s*([\\u4e00-\\u9fa5A-Za-z·]{1,8}?)\\s*(?:是|为|结为|成了)\\s*(' + LBL + ')', 'g');
    let m;
    while ((m = re1.exec(whole)) !== null) add(m[1], m[2], m[3], '正文提取');

    // 角色清单
    const names = new Set();
    ctx.characters.forEach(function (c) { if (c.name && c.name !== '主角') names.add(c.name); });
    ctx.dialogues.forEach(function (d) { names.add(d.speaker); });
    edges.forEach(function (e) { names.add(e.a); names.add(e.b); });

    // 图谱文本
    let graph = '';
    if (edges.length) {
      edges.forEach(function (e) {
        graph += e.a + ' ──[' + e.label + ']── ' + e.b + '   （' + e.src + '）\n';
      });
    } else {
      graph = '（未提取到明确关系标签）\n';
    }
    graph += '\n角色清单：' + (names.size ? Array.from(names).join('、') : '（未识别）');

    h.push(summaryHTML('共提取 <b>' + names.size + '</b> 个角色、<b>' + edges.length +
      '</b> 条关系边，生成文本型关系图谱如下。'));
    t.push('【统计】角色 ' + names.size + ' 个，关系边 ' + edges.length + ' 条。\n\n');
    h.push('<div class="block-label">文本型人物关系图谱</div><pre class="graph">' + esc(graph) + '</pre>');
    t.push('文本型人物关系图谱：\n' + graph + '\n\n');

    let issues = 0;
    const addIssue = function (tag, rows, note, tone) {
      if (issues >= 10) return;
      issues++;
      h.push(itemHTML(tag, rows, note, tone || 'warn'));
      t.push(itemTEXT(tag, rows, note));
    };

    // 8.3 同一对角色关系互斥
    const pairs = {};
    edges.forEach(function (e) {
      const k = [e.a, e.b].sort().join('~');
      (pairs[k] = pairs[k] || []).push(e.label);
    });
    Object.keys(pairs).forEach(function (k) {
      const labels = pairs[k];
      R.RELATION_CONFLICTS.forEach(function (pair) {
        if (issues >= 10 || labels.indexOf(pair[0]) < 0 || labels.indexOf(pair[1]) < 0) return;
        addIssue('关系设定前后冲突', [
          { k: '角色对', v: k.replace('~', ' / ') },
          { k: '冲突标签', v: pair[0] + ' ↔ ' + pair[1] }
        ], '统一关系设定；若为剧情反转，请写明"表面 X、实为 Y"并给出揭示节点。', 'danger');
      });
    });

    // 8.4 正文行为与预设关系冲突
    ctx.units.forEach(function (u) {
      if (issues >= 10) return;
      R.PLOT_RELATION_SIGNALS.forEach(function (sig) {
        if (issues >= 10 || !sig.words.some(function (w) { return u.text.indexOf(w) >= 0; })) return;
        edges.forEach(function (e) {
          if (issues >= 10) return;
          if (u.text.indexOf(e.a) < 0 && u.text.indexOf(e.b) < 0) return;
          const hostile = ['敌对', '仇人', '死敌', '对手'].indexOf(e.label) >= 0;
          const intimate = ['恋人', '爱慕', '暗恋', '喜欢', '夫妻', '情侣'].indexOf(e.label) >= 0;
          const kin = ['亲人', '家人', '父女', '父子', '母女', '母子', '兄妹', '姐弟', '兄弟', '姐妹'].indexOf(e.label) >= 0;
          if (hostile && sig.imply === '亲密') {
            addIssue('关系与行为矛盾', [
              { k: '关系', v: e.a + ' ──[' + e.label + ']── ' + e.b },
              { k: '正文', v: '出现亲密行为「' + sig.words.filter(function (w) { return u.text.indexOf(w) >= 0; })[0] + '」' },
              { k: '原句', v: u.text, quote: true }
            ], '补写关系转变的过渡情节（和解 / 伪装 / 立场动摇），否则观众会认为设定崩了。', 'danger');
          } else if (intimate && sig.imply === '敌对') {
            addIssue('关系与行为矛盾', [
              { k: '关系', v: e.a + ' ──[' + e.label + ']── ' + e.b },
              { k: '正文', v: '出现敌对行为' }, { k: '原句', v: u.text, quote: true }
            ], '若为"爱恨交织"请补一句内心独白；若为决裂，请同步更新关系预设。');
          } else if (kin && sig.imply === '亲密') {
            addIssue('关系尺度风险', [
              { k: '关系', v: e.a + ' ──[' + e.label + ']── ' + e.b },
              { k: '正文', v: '亲属关系出现亲密肢体描写' }, { k: '原句', v: u.text, quote: true }
            ], '改为拥抱 / 扶住等非暧昧动作，规避平台内容风险。', 'danger');
          }
        });
      });
    });

    if (!edges.length) {
      const note = '在人设里补写「人物关系预设：与X是师徒；Y：父女」，工具即可自动建图并核对前后冲突。';
      h.push(itemHTML('未提取到关系标签', [{ k: '说明', v: '使用了角色清单，但没有识别到关系标签。' }], note, 'info'));
      t.push(itemTEXT('未提取到关系标签', [{ k: '说明', v: '使用了角色清单，但没有识别到关系标签。' }], note));
    } else if (issues === 0) {
      const note = '建议每集收尾复核一次关系表，尤其是反转集与"表面敌对、实则同盟"的双线设定。';
      h.push(itemHTML('关系前后一致', [{ k: '说明', v: '未发现互斥标签或行为与预设冲突。' }], note, 'ok'));
      t.push(itemTEXT('关系前后一致', [{ k: '说明', v: '未发现互斥标签或行为与预设冲突。' }], note));
    }

    return makeSection('relations', '人物关系梳理与冲突', h, t,
      issues ? 'danger' : 'ok', issues ? '发现 ' + issues + ' 项' : '通过', issues);
  }

  /* ==========================================================
   * 九、模块 7：敏感内容初审
   * ========================================================== */
  function analyzeSensitive(ctx) {
    const h = [], t = [];
    const found = [];

    ctx.units.forEach(function (u, i) {
      const hits = [];
      R.SENSITIVE_GROUPS.forEach(function (g) {
        g.words.forEach(function (w) {
          if (u.text.indexOf(w) >= 0) hits.push({ cat: g.cat, level: g.level, w: w, tip: g.tip });
        });
      });
      if (hits.length) found.push({ u: u, i: i, hits: hits });
    });

    const high = found.filter(function (f) { return f.hits.some(function (x) { return x.level === '高'; }); }).length;
    const mid = found.length - high;
    let issues = 0;

    h.push(summaryHTML('共筛查 <b>' + ctx.units.length + '</b> 句，命中 <b>' + found.length +
      '</b> 句风险表述（高风险 <b>' + high + '</b> 句 / 中风险 <b>' + mid + '</b> 句）。'));
    t.push('【统计】筛查 ' + ctx.units.length + ' 句，命中 ' + found.length + ' 句（高风险 ' + high + ' / 中风险 ' + mid + '）。\n\n');

    found.slice(0, 12).forEach(function (f) {
      const cats = Array.from(new Set(f.hits.map(function (x) { return x.cat; }))).join('、');
      const words = Array.from(new Set(f.hits.map(function (x) { return x.w; }))).join('、');
      const tip = f.hits[0].tip;
      const example = softText(f.u.text);
      issues++;
      h.push(itemHTML('敏感风险 · ' + (f.hits[0].level === '高' ? '高风险' : '中风险'), [
        { k: '类别', v: cats }, { k: '命中', v: words },
        { k: '原句', v: f.u.text, quote: true },
        { k: '替换示例', v: example }
      ], tip, f.hits[0].level === '高' ? 'danger' : 'warn'));
      t.push(itemTEXT('敏感风险 · ' + (f.hits[0].level === '高' ? '高风险' : '中风险'), [
        { k: '类别', v: cats }, { k: '命中', v: words },
        { k: '原句', v: f.u.text }, { k: '替换示例', v: example }
      ], tip));
    });

    if (!found.length) {
      const note = '规则词库只覆盖常见高危表述，送审前仍请对照目标平台最新审核规范人工复核。';
      h.push(itemHTML('未命中风险词', [{ k: '说明', v: '基础词库筛查通过。' }], note, 'ok'));
      t.push(itemTEXT('未命中风险词', [{ k: '说明', v: '基础词库筛查通过。' }], note));
    } else {
      h.push('<p class="plain-note">说明：以上为规则词库的初筛结果，"替换示例"仅为温和改写方向，' +
        '不保证语义完全等价，请人工润色后再送审。</p>');
      t.push('说明：以上为规则词库初筛，替换示例仅为方向参考，请人工润色后再送审。\n');
    }

    return { section: makeSection('sensitive', '敏感风险提示', h, t,
      high ? 'danger' : (found.length ? 'warn' : 'ok'),
      found.length ? high + ' 高 / ' + mid + ' 中' : '通过', found.length),
      high: high, mid: mid, total: found.length };
  }

  /* ==========================================================
   * 十、模块 8：综合修改建议 + 可选剧情改写版本
   * ========================================================== */
  function analyzeSummary(ctx, secs) {
    const h = [], t = [];
    const ooc = secs.ooc, fore = secs.foreshadow, style = secs.style,
      stats = secs.stats, timeline = secs.timeline, rel = secs.relations, sen = secs.sensitive;
    const total = ooc.count + fore.count + style.count + stats.count + timeline.count + rel.count + sen.total;

    const advice = [];
    if (sen.high) advice.push('【P0 送审优先】处理 ' + sen.high + ' 句高风险表述：删除血腥 / 自伤 / 违法细节，改成结果式描写，并补上后果视角。');
    if (ooc.count) advice.push('【P0 人设优先】修订 ' + ooc.count + ' 处 OOC：把外放情绪改成符合性格的克制动作，或补写一句动机过渡。');
    if (timeline.count) advice.push('【P1 硬伤】修正 ' + timeline.count + ' 项时间 / 年龄矛盾，统一场景头的时间标记。');
    if (rel.count) advice.push('【P1 设定】核对 ' + rel.count + ' 项人物关系冲突，同步更新人设关系表与正文行为。');
    if (style.count) advice.push('【P2 声线】调整 ' + style.count + ' 句违和台词，重点统一句长、语气与口头禅复现。');
    if (fore.count) advice.push('【P2 结构】处理 ' + fore.count + ' 项伏笔问题，明确哪些是本集回收、哪些是跨集埋线。');
    if (stats.count) advice.push('【P2 戏份】按台词占比建议调整对白分配，避免一人独讲或主角失焦。');
    advice.push('【通稿】把高频信息型台词改成"动作 + 短句 + 反应"，短剧单集节奏会更紧凑。');
    advice.push('【复核】规则检测只覆盖显性表述，关键反转、动机与情绪弧光仍需人工通读确认。');

    h.push('<div class="block-label">综合修改建议（按优先级）</div><ul class="advice">');
    t.push('综合修改建议（按优先级）：\n');
    advice.forEach(function (a, i) {
      h.push('<li>' + esc(a) + '</li>');
      t.push('  ' + (i + 1) + '. ' + a + '\n');
    });
    h.push('</ul>');
    t.push('\n');

    // 离线轻改写：温和替换 + OOC 情绪词替换
    const rewrite = softText(ctx.plotText);
    h.push('<div class="block-label">可选剧情改写版本 · 离线规则级轻改写</div>');
    h.push('<pre class="rewrite">' + esc(rewrite || '（正文为空，无改写内容）') + '</pre>');
    h.push('<p class="plain-note">当前为离线模式：改写基于词典替换，主要用于消除敏感表述与外放情绪词，' +
      '不重写剧情结构。开启 API 后，本区块将替换为大模型的完整剧情改写版本。</p>');
    t.push('可选剧情改写版本（离线规则级轻改写）：\n' + (rewrite || '（正文为空）') + '\n\n' +
      '说明：离线改写为词典替换，开启 API 后可获得完整剧情改写。\n');

    return makeSection('summary', '综合修改建议 + 可选剧情改写版本', h, t,
      'info', '共 ' + total + ' 项待办', total);
  }

  /* ==========================================================
   * 十一、对外入口
   * ========================================================== */
  function run(personaText, plotText) {
    const characters = parsePersona(personaText);
    const ctx = {
      personaText: String(personaText || ''),
      plotText: String(plotText || ''),
      characters: characters,
      units: units(plotText),
      dialogues: extractDialogues(plotText)
    };
    ctx.lines = lines(plotText);

    const ooc = analyzeOOC(ctx);
    const foreshadow = analyzeForeshadow(ctx);
    const style = analyzeStyle(ctx);
    const stats = analyzeStats(ctx);
    const timeline = analyzeTimeline(ctx);
    const relations = analyzeRelations(ctx);
    const sensitive = analyzeSensitive(ctx);

    const summary = analyzeSummary(ctx, {
      ooc: ooc, foreshadow: foreshadow, style: style, stats: stats.section,
      timeline: timeline, relations: relations, sensitive: sensitive
    });

    const sections = [ooc, foreshadow, style, stats.section, timeline, relations, sensitive.section, summary];
    const totalIssues = ooc.count + foreshadow.count + style.count + stats.section.count +
      timeline.count + relations.count + sensitive.total;

    const overview = {
      issues: totalIssues,
      roles: stats.rows.length,
      lines: ctx.dialogues.length,
      risk: sensitive.total
    };

    // 纯文本报告（复制 / 导出用）
    let plain = '人设逻辑校验器 · 检测报告\n' +
      '生成时间：' + new Date().toLocaleString('zh-CN') + '\n' +
      '运行模式：离线规则筛查（本地独立运行）\n' +
      '人设字数：' + ctx.personaText.length + '  /  剧情字数：' + ctx.plotText.length + '\n' +
      '========================================\n\n';
    sections.forEach(function (s, i) {
      plain += '----------------------------------------\n' +
        (i + 1) + '. ' + s.title + '  [' + s.badge + ']\n' +
        '----------------------------------------\n' + s.text + '\n';
    });

    return {
      mode: 'local', sections: sections, overview: overview,
      plainText: plain, statsRows: stats.rows, ctx: ctx
    };
  }

  return { run: run, esc: esc, itemHTML: itemHTML, itemTEXT: itemTEXT, softText: softText, lines: lines };
})();
