/* ============================================================
 * api.js —— 可选的大模型深度分析模块
 * ------------------------------------------------------------
 * 只在用户打开「API 配置」开关并填写密钥时才会被调用。
 * 采用 OpenAI 兼容的 /chat/completions 格式，换 Base URL 与模型名
 * 即可对接多数主流大模型服务；关闭开关时本文件完全不生效。
 * 请求失败会自动由 app.js 回退到离线规则报告。
 * ============================================================ */

window.ApiClient = (function () {
  'use strict';

  /** 组装提示词：要求模型只输出 JSON，便于前端结构化渲染 */
  function buildPrompt(personaText, plotText) {
    const system = [
      '你是一位资深短剧编剧与剧本责编，擅长人设一致性（OOC）校验、伏笔管理、台词声线统一、',
      '戏份分配、时间线校对、平台内容合规初审与人物关系梳理。',
      '请严格依据用户给出的「人设设定」审查「剧情正文」，判断要具体、引用原句、给出可执行修改建议。',
      '不要泛泛而谈，不要输出任何解释性前言或后记，只输出一个 JSON 对象。'
    ].join('');

    const schema = [
      '请严格按以下 JSON 结构输出（字段值全部使用中文字符串；数组没有内容时输出空数组 []；',
      '不要使用 markdown 代码块，不要添加注释，不要输出 JSON 以外的任何文字）：',
      '{',
      '  "ooc": [{"人物":"","原句":"","问题":"","等级":"高|中","建议":""}],',
      '  "foreshadow": [{"类型":"未回收|过早剧透|伏笔冗余|已回收","线索":"","说明":"","建议":""}],',
      '  "style": [{"角色":"","台词":"","问题":"","建议":""}],',
      '  "stats": {"说明":"","失衡":[{"现象":"","建议":""}]},',
      '  "timeline": [{"类型":"时间矛盾|年龄矛盾|时序错乱","原句":"","说明":"","建议":""}],',
      '  "relations": {"graph":"用纯文本箭头表示的人物关系图，每人一行","冲突":[{"角色对":"","问题":"","建议":""}]},',
      '  "sensitive": [{"类别":"","风险":"高|中","原句":"","命中":"","建议":"","替换示例":""}],',
      '  "summary": ["按优先级排列的修改建议，5-8 条"],',
      '  "rewrite": "在不改变主线与人物关系的前提下，修复上述问题的完整剧情改写版本，保留台词格式"',
      '}'
    ].join('\n');

    const user = [
      schema,
      '',
      '审查要求：',
      '1. ooc：逐条指出行为、选择、情绪违背人设之处，必须引用原句并说明违反了哪条设定。',
      '2. foreshadow：区分已回收 / 未回收 / 过早剧透 / 冗余伏笔，指出线索物件与建议回收位置。',
      '3. style：对照人设的说话风格与口头禅，标出违和台词。',
      '4. stats：结合台词分布给出戏份失衡判断与分配建议。',
      '5. timeline：核对时间跨度、年龄算术、场景先后顺序。',
      '6. relations：输出文本关系图，检查关系前后矛盾与关系尺度风险。',
      '7. sensitive：按短剧平台常见审核红线标出风险句，给出温和替换方向。',
      '8. rewrite：给出可直接替换的完整改写版本，语气与节奏贴合短剧。',
      '',
      '===== 人设设定 =====',
      personaText,
      '',
      '===== 剧情正文 =====',
      plotText
    ].join('\n');

    return { system: system, user: user };
  }

  /** 从模型回复文本里稳健地取出 JSON 对象 */
  function extractJSON(raw) {
    let s = String(raw || '').trim();
    // 去掉 markdown 代码围栏
    s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('模型未返回可解析的 JSON 内容');
    s = s.slice(start, end + 1);
    try {
      return JSON.parse(s);
    } catch (e) {
      // 容错：去掉尾随逗号后再试一次
      try { return JSON.parse(s.replace(/,\s*([}\]])/g, '$1')); }
      catch (e2) { throw new Error('模型返回的 JSON 格式有误，无法解析'); }
    }
  }

  /** 规范化字段，保证渲染时不会因为缺字段报错 */
  function normalize(data) {
    const arr = function (v) { return Array.isArray(v) ? v : []; };
    const obj = function (v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; };
    const str = function (v, d) { return (typeof v === 'string' && v.trim()) ? v : (d || ''); };
    const stats = obj(data.stats);
    const relations = obj(data.relations);
    return {
      ooc: arr(data.ooc),
      foreshadow: arr(data.foreshadow),
      style: arr(data.style),
      stats: {
        '说明': str(stats['说明'], '模型未给出统计说明'),
        '失衡': arr(stats['失衡'])
      },
      timeline: arr(data.timeline),
      relations: {
        graph: str(relations.graph, '（模型未返回关系图）'),
        '冲突': arr(relations['冲突'])
      },
      sensitive: arr(data.sensitive),
      summary: arr(data.summary),
      rewrite: str(data.rewrite, '（模型未返回改写版本）')
    };
  }

  /** 发起一次请求（带超时） */
  async function request(config, prompt) {
    const base = String(config.base || '').replace(/\/+$/, '');
    const url = base + '/chat/completions';
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, 60000);

    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + config.key
        },
        body: JSON.stringify({
          model: config.model,
          messages: [
            { role: 'system', content: prompt.system },
            { role: 'user', content: prompt.user }
          ],
          temperature: 0.3
        })
      });
    } catch (err) {
      clearTimeout(timer);
      if (err && err.name === 'AbortError') throw new Error('请求超时（60 秒），请检查网络或接口地址');
      throw new Error('网络请求失败：' + (err && err.message ? err.message : '未知错误') +
        '。常见原因是浏览器直连被对方 CORS 策略拦截。');
    }
    clearTimeout(timer);

    if (!res.ok) {
      let detail = '';
      try { detail = (await res.text()).slice(0, 200); } catch (e) { /* 忽略 */ }
      throw new Error('接口返回 HTTP ' + res.status + (detail ? '：' + detail : ''));
    }

    let json;
    try { json = await res.json(); }
    catch (e) { throw new Error('接口返回的不是合法 JSON'); }

    const content = json && json.choices && json.choices[0] &&
      json.choices[0].message && json.choices[0].message.content;
    if (!content) throw new Error('接口响应中缺少 choices[0].message.content，请确认模型名与接口格式');
    return normalize(extractJSON(content));
  }

  /** 对外入口：校验配置 → 组装提示词 → 请求 → 返回结构化结果 */
  async function analyze(config, personaText, plotText) {
    if (!config.base) throw new Error('请填写接口地址 Base URL');
    if (!config.key) throw new Error('请填写 API Key');
    if (!config.model) throw new Error('请填写模型名称');
    const prompt = buildPrompt(personaText, plotText);
    return await request(config, prompt);
  }

  return { analyze: analyze, buildPrompt: buildPrompt, extractJSON: extractJSON };
})();
