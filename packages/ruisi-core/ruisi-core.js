/*!
 * ruisi-core — Ruisi Editor CRDT 协作内核（纯 JS，零依赖，UMD）
 * 从 RuisiEditor v3.4.2 抽离，可独立用于 Node / 浏览器 / 桌面：
 *   Doc / UndoManager / SyncClient / 存储实现 / 向量工具 / Markdown 往返 / selfTest
 * 不含任何 UI/DOM 代码；safeUrl 的 HTML 实体解码为纯 JS 实现。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else if (typeof define === 'function' && define.amd) define([], factory);
  else root.RuisiCore = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = '3.4.2';
  var PROTOCOL = 3;
  var MARK_ORDER = ['strong', 'em', 'code', 'del', 'link']; // 导出 / 渲染的固定嵌套顺序（外 → 内）
  /* ================= 基础工具 ================= */
  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  // 属性选择器里的值必须转义：远端 site 是任意字符串，
  // 直接拼进 '[data-bid="..."]' 可以闭合引号注入选择器（甚至让 querySelector 抛 SyntaxError）。
  // bid → data-bid 属性选择器。bid 由本端生成（uuid 前缀），但快照/远端路径
  // 仍可能带进畸形字符；统一走这里转义并捕获异常，选择器注入一发全灭。
  function bidSel(bid) {
    try { return '[data-bid="' + cssEsc(String(bid)) + '"]'; }
    catch (e) { return null; }
  }
  function cssEsc(s) {
    return String(s == null ? '' : s).replace(/[\\"\]\[\^$*+?.()|{}\-]/g, '\\$&')
      .replace(/[\u0000-\u001f\u007f]/g, '');
  }
  // HTML 实体解码（纯 JS，不依赖 DOM）：供 safeUrl 在浏览器 / Node / 桌面统一使用
  function decodeEntities(s) {
    var MAP = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', colon: ':' };
    return String(s).replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z][a-zA-Z0-9]*));/g, function (m, dec, hex, name) {
      var cp = -1;
      if (dec) cp = parseInt(dec, 10);
      else if (hex) cp = parseInt(hex, 16);
      else if (name && Object.prototype.hasOwnProperty.call(MAP, name)) return MAP[name];
      if (cp >= 0 && cp <= 0x10FFFF) { try { return String.fromCodePoint(cp); } catch (e) { return m; } }
      return m;
    });
  }
  function safeUrl(u) {
    var raw = String(u == null ? '' : u);
    // 先做实体解码再判协议，挡住 &#106;avascript: 之类编码绕过；纯 JS 解码，零 DOM 依赖
    var decoded = decodeEntities(raw);
    var probe = decoded.replace(/[\u0000-\u0020\u007f-\u009f]/g, '');
    if (/^(javascript|vbscript|data:text|data:image\/svg)/i.test(probe)) return '';
    // data: 只放行位图，application/xhtml+xml 等其它 data: 一律拒绝
    if (/^data:/i.test(probe) && !/^data:image\/(png|jpeg|jpg|gif|webp);/i.test(probe)) return '';
    return raw.trim();
  }
  function randomSite() {
    var s = '';
    for (var i = 0; i < 10; i++) s += Math.floor(Math.random() * 36).toString(36);
    return Date.now().toString(36).slice(-4) + s;
  }
  // 可复现的伪随机数（测试用，mulberry32）
  function prng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function stableStringify(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
    return '{' + Object.keys(v).sort().filter(function (k) { return v[k] !== undefined; })
      .map(function (k) { return JSON.stringify(k) + ':' + stableStringify(v[k]); }).join(',') + '}';
  }

  /* ================= 行内注册表：原子行内节点（图片 / 公式 / 双链 / mention） ================= */
  // 每种节点：md(node) → Markdown 文本；text(node) → 纯文本；html(node, oid) → 渲染 HTML；parse 由 parseInline 完成
  var INLINE_KINDS = {
    image: {
      md: function (n) { return '![' + mdAltText(n.alt) + '](' + mdUrlText(n.url) + ')'; },
      text: function (n) { return n.alt || ''; },
      html: function (n, oid) {
        var u = safeUrl(n.url);
        if (!u) return '<span class="rs-code">[图片]</span>';
        return '<img class="rs-img" src="' + esc(u) + '" alt="' + esc(n.alt || '') + '"' + (oid ? ' data-oid="' + esc(oid) + '"' : '') + '>';
      },
      norm: function (n) { return { kind: 'image', url: String(n.url || ''), alt: String(n.alt || '') }; }
    },
    math: {
      md: function (n) { return '$' + (n.tex || '') + '$'; },
      text: function (n) { return n.tex || ''; },
      html: function (n) { return '<span class="rs-math" contenteditable="false">' + esc(n.tex || '') + '</span>'; },
      norm: function (n) { return { kind: 'math', tex: String(n.tex || '') }; }
    },
    wikilink: {
      md: function (n) { return '[[' + (n.target || '') + ']]'; },
      text: function (n) { return n.target || ''; },
      html: function (n) { return '<span class="rs-wl" contenteditable="false">' + esc(n.target || '') + '</span>'; },
      norm: function (n) { return { kind: 'wikilink', target: String(n.target || '') }; }
    },
    mention: {
      md: function (n) { return '@' + (n.label || ''); },
      text: function (n) { return '@' + (n.label || ''); },
      html: function (n) { return '<span class="rs-mention" contenteditable="false">@' + esc(n.label || '') + '</span>'; },
      norm: function (n) { return { kind: 'mention', label: String(n.label || '') }; }
    },
    // 硬换行（GFM 行尾反斜杠）：必须与软换行分开建模。
    // 两者在 Markdown 里写法不同、语义不同（硬换行保留断行，软换行可被合并），
    // 若都存成 '\n' 字符就永远无法正确导出 —— 这是硬换行 round-trip 丢格式的根因。
    hardbreak: {
      md: function () { return '\\'; },          // 行尾反斜杠，导出时其后接真实换行
      text: function () { return ''; },            // 可见文本里不占位（由渲染层画 <br>）
      html: function (n, oid) {
        return '<br class="rs-hbr"' + (oid ? ' data-oid="' + esc(oid) + '"' : '') + '>';
      },
      norm: function () { return { kind: 'hardbreak' }; }
    }
  };
  // 注册 / 替换原子行内节点类型（扩展点）
  function registerInlineKind(name, def) {
    INLINE_KINDS[name] = def;
  }

  /* ================= 行内解析（Markdown → Token） ================= */
  var MAX_DEPTH = 24;
  function matchLink(s, i) {
    var depth = 0, close = -1, k;
    for (k = i + 1; k < s.length; k++) {
      if (s[k] === '\\') { k++; continue; }
      if (s[k] === '[') depth++;
      else if (s[k] === ']') { if (depth === 0) { close = k; break; } depth--; }
    }
    if (close < 0 || s[close + 1] !== '(') return null;
    // URL 段按括号配平 + 跳过转义找结尾（与导出的 mdUrlText 对称）
    var pd = 0, end = -1, u = '', q;
    for (q = close + 2; q < s.length; q++) {
      var c = s[q];
      if (c === '\\' && q + 1 < s.length) { u += s[q + 1]; q++; continue; }
      if (c === '(') { pd++; u += c; continue; }
      if (c === ')') { if (pd === 0) { end = q; break; } pd--; u += c; continue; }
      if (c === '\n') return null;
      u += c;
    }
    if (end < 0) return null;
    var text = s.slice(i + 1, close);
    if (text.indexOf('\n') >= 0) return null;
    // 还原 alt 里的转义：导出侧把 '[' ']' '\\' 转义过，这里对称地还原，
    // 否则每轮 "导出 → 再解析" 都会多出一层反斜杠（不幂等）。
    if (text.indexOf('\\') >= 0) text = text.replace(/\\([\\`*_{}\[\]()#+\-.!|~>$@])/g, '$1');
    return { end: end + 1, text: text, url: u };
  }
  function findClose(s, from, d) {
    var j = s.indexOf(d, from);
    return (j < 0 || s.slice(from, j).indexOf('\n') >= 0) ? -1 : j;
  }
  function findClose1(s, from, ch) {
    var j = from;
    for (;;) {
      j = s.indexOf(ch, j);
      if (j < 0 || s.slice(from, j).indexOf('\n') >= 0) return -1;
      if (s[j + 1] === ch) { j += 2; continue; }
      if (s[j - 1] === '\\') { j++; continue; }
      return j;
    }
  }
  // 原子节点：$公式$、[[双链]]、@mention（需在行首或空白之后）
  function matchAtomic(s, i) {
    var ch = s[i], j, m;
    if (ch === '$') {
      j = s.indexOf('$', i + 1);
      if (j > i + 1 && s.slice(i, j).indexOf('\n') < 0 && !/\d/.test(s[j + 1] || '')) {
        var tex = s.slice(i + 1, j);
        if (tex.indexOf('\\$') < 0) return { type: 'atom', node: { kind: 'math', tex: tex }, end: j + 1 };
      }
    }
    if (ch === '[' && s[i + 1] === '[') {
      j = s.indexOf(']]', i + 2);
      if (j > i + 2 && s.slice(i, j).indexOf('\n') < 0) return { type: 'atom', node: { kind: 'wikilink', target: s.slice(i + 2, j) }, end: j + 2 };
    }
    if (ch === '@' && (i === 0 || /\s/.test(s[i - 1]))) {
      m = /^@([\w\u4e00-\u9fa5.-]{1,64})/.exec(s.slice(i));
      if (m) return { type: 'atom', node: { kind: 'mention', label: m[1] }, end: i + m[0].length };
    }
    return null;
  }
  function parseInline(src) {
    var T = [], i = 0, ts = 0, n = src.length, at;
    function flush(e) { if (e > ts) T.push({ type: 'text', start: ts, end: e }); }
    while (i < n) {
      var ch = src[i];
      // 硬换行：行尾单个反斜杠（后接换行，或就在文本末尾）。
      // 必须先于通用转义判断 —— 原本 '\' + '\n' 会落进"未转义字符"分支变成平文。
      if (ch === '\\' && (i + 1 >= n || src[i + 1] === '\n')) {
        flush(i); T.push({ type: 'linebreak', start: i, end: i + 1 });
        i += 1; ts = i;
        if (i < n && src[i] === '\n') { i++; ts = i; }
        continue;
      }
      if (ch === '\\' && i + 1 < n && /[\\`*_{}\[\]()#+\-.!|~>$@]/.test(src[i + 1])) {
        flush(i); T.push({ type: 'escape', start: i, end: i + 2, text: src[i + 1] });
        i += 2; ts = i; continue;
      }
      if (ch === '`') {
        var bt = i; while (src[bt] === '`') bt++;
        var cnt = bt - i, j = bt, close = -1;
        while (j < n) {
          if (src[j] === '`') {
            var k = j; while (src[k] === '`') k++;
            if (k - j === cnt) { close = j; break; }
            j = k;
          } else j++;
        }
        if (close >= 0 && src.slice(bt, close).indexOf('\n') < 0) {
          flush(i);
          T.push({ type: 'code', start: i, end: close + cnt, delim: '`'.repeat(cnt), text: src.slice(bt, close) });
          i = close + cnt; ts = i; continue;
        }
      }
      if (ch === '!' && src[i + 1] === '[') {
        var mi = matchLink(src, i + 1);
        if (mi) { flush(i); T.push({ type: 'image', start: i, end: mi.end, alt: mi.text, url: mi.url }); i = mi.end; ts = i; continue; }
      }
      if (ch === '[' && src[i + 1] !== '[') {
        var ml = matchLink(src, i);
        if (ml) { flush(i); T.push({ type: 'link', start: i, end: ml.end, text: ml.text, url: ml.url }); i = ml.end; ts = i; continue; }
      }
      if ((at = matchAtomic(src, i))) { flush(i); T.push({ type: 'atom', start: i, end: at.end, node: at.node }); i = at.end; ts = i; continue; }
      if ((ch === '*' || ch === '_') && !(ch === '_' && /\w/.test(src[i - 1] || ''))) {
        if (src[i + 1] === ch) {
          var j2 = findClose(src, i + 2, ch + ch);
          if (j2 >= 0) {
            flush(i);
            T.push({ type: 'strong', start: i, end: j2 + 2, delim: ch + ch, text: src.slice(i + 2, j2) });
            i = j2 + 2; ts = i; continue;
          }
        }
        var j1 = findClose1(src, i + 1, ch);
        if (j1 >= 0 && src[i + 1] !== ' ') {
          flush(i);
          T.push({ type: 'em', start: i, end: j1 + 1, delim: ch, text: src.slice(i + 1, j1) });
          i = j1 + 1; ts = i; continue;
        }
      }
      if (ch === '~' && src[i + 1] === '~') {
        var j3 = src.indexOf('~~', i + 2);
        if (j3 >= 0 && src.slice(i + 2, j3).indexOf('\n') < 0) {
          flush(i);
          T.push({ type: 'del', start: i, end: j3 + 2, text: src.slice(i + 2, j3) });
          i = j3 + 2; ts = i; continue;
        }
      }
      if (ch === '\n') { flush(i); T.push({ type: 'br', start: i, end: i + 1 }); i++; ts = i; continue; }
      // <br> / <br/> 也按硬换行处理（粘贴自 HTML 时常见）
      if (ch === '<' && /^<br\s*\/?>/i.test(src.slice(i, i + 8))) {
        var bm = /^<br\s*\/?>/i.exec(src.slice(i, i + 8));
        flush(i); T.push({ type: 'linebreak', start: i, end: i + bm[0].length });
        i += bm[0].length; ts = i; continue;
      }
      i++;
    }
    flush(n);
    return T;
  }
  // Markdown 行内文本 → 行内项数组 [{ ch, marks }]（供 Doc 使用）
  function parseInlineItems(src, marks, depth) {
    marks = marks || {};
    if (depth == null) depth = 0;
    var out = [];
    if (depth > MAX_DEPTH) { for (var c = 0; c < src.length; c++) out.push({ ch: src[c], marks: marks }); return out; }
    var T = parseInline(src);
    function pushText(t, m) { var cs = Array.from(t); for (var k = 0; k < cs.length; k++) out.push({ ch: cs[k], marks: m }); }
    function withMark(m, key, v) { var o = {}; for (var k in m) o[k] = m[k]; if (v == null) delete o[key]; else o[key] = v; return o; }
    for (var i = 0; i < T.length; i++) {
      var t = T[i];
      switch (t.type) {
        case 'text': pushText(src.slice(t.start, t.end), marks); break;
        case 'br': out.push({ ch: '\n', marks: marks }); break;
        case 'linebreak': out.push({ ch: { kind: 'hardbreak' }, marks: marks }); break;
        case 'escape': out.push({ ch: t.text, marks: marks }); break;
        case 'code': {
          var cm = { code: 1 };
          var ccs = Array.from(t.text);
          for (var k2 = 0; k2 < ccs.length; k2++) out.push({ ch: ccs[k2], marks: cm });
          break;
        }
        case 'strong': out = out.concat(parseInlineItems(t.text, withMark(marks, 'strong', 1), depth + 1)); break;
        case 'em': out = out.concat(parseInlineItems(t.text, withMark(marks, 'em', 1), depth + 1)); break;
        case 'del': out = out.concat(parseInlineItems(t.text, withMark(marks, 'del', 1), depth + 1)); break;
        case 'link': out = out.concat(parseInlineItems(t.text, withMark(marks, 'link', t.url), depth + 1)); break;
        case 'image': out.push({ ch: { kind: 'image', url: t.url, alt: t.alt }, marks: marks }); break;
        case 'atom': out.push({ ch: t.node, marks: marks }); break;
      }
    }
    return out;
  }

  /* ═══════════════════════════════════════════════════════════════════════
   * CRDT 内核（无 DOM 依赖：浏览器 / Tauri 桌面 / Node 服务端 / 测试跑同一份代码）
   * ═══════════════════════════════════════════════════════════════════════
   *  OpId      { c: counter, s: site } —— counter 是 lamport 逻辑时钟，"先 counter 后 site"构成全端一致的全序
   *  CharItem  { id, ch, origin, del, marks }
   *              ch: 字符，或原子节点 { kind, ... }；origin: 左锚点；del: 删除寄存器（LWW）；marks: 逐字符 per-key LWW
   *  BlockItem { id, props, parent, after, text, del, mod }
   *              props: 块属性（LWW，含 type）；parent / after: 位置寄存器（LWW）；del: 删除寄存器；mod: 本块的状态向量
   *  Update    { protocol, sv, blocks } —— 同步单位：一批块（含 tombstone）的并集
   *
   *  线性顺序不是数组，是从锚点实时解析出来的：以锚点建树（origin / after 指向父亲），
   *  同一父亲的子节点按放置戳降序排列，前序遍历即线性序 —— 这正是 RGA "跳过 id 更大元素"的等价形式。
   */

  function gid(c, s) { return { c: c, s: s }; }
  function keyOf(id) { return id ? id.c + ':' + id.s : null; }
  // 统一 id 三种形态：'c:s' 字符串 / 块对象 / {c,s}；返回 {c,s}
  function normId(x) {
    if (!x) return null;
    if (typeof x === 'string') {
      var i = x.indexOf(':');
      if (i < 0) return null;
      return { c: Number(x.slice(0, i)), s: x.slice(i + 1) };
    }
    if (x.c !== undefined && x.s !== undefined) return x;
    if (x.id) return x.id;
    return null;
  }
  function sameId(a, b) { return !!a && !!b && a.c === b.c && a.s === b.s; }
  // 全端一致的虚拟时间：先 counter 后 site
  function gt(a, b) { return a.c !== b.c ? a.c > b.c : a.s > b.s; }
  // 'c:s' 形态 key 的稳定比较：counter 按数值，site 按字符串
  function cmpKey(a, b) {
    var ai = a.indexOf(':'), bi = b.indexOf(':');
    var ac = +a.slice(0, ai), bc = +b.slice(0, bi);
    if (ac !== bc) return ac < bc ? -1 : 1;
    var as = a.slice(ai + 1), bs = b.slice(bi + 1);
    return as === bs ? 0 : (as < bs ? -1 : 1);
  }
  function reg(v, id) { return { v: v, lam: id.c, site: id.s }; }
  function anchorReg(id, stamp) { return { id: id ? { c: id.c, s: id.s } : null, lam: stamp.c, site: stamp.s }; }
  // 寄存器比较：a 是否比 b 新（不存在 = 最旧）
  function regGt(a, b) {
    if (!a) return false;
    if (!b) return true;
    return a.lam !== b.lam ? a.lam > b.lam : a.site > b.site;
  }
  function isDel(x) { return !!(x.del && x.del.v === 1); }
  function cloneBlock(b) {
    var out = JSON.parse(JSON.stringify({
      id: b.id, props: b.props, parent: b.parent, after: b.after, text: b.text, del: b.del, mod: b.mod
    }));
    // JSON.parse 会把 "__proto__" 造成自有属性；重建为普通对象丢掉它
    out.props = Object.assign({}, out.props); out.mod = Object.assign({}, out.mod);
    delete out.props.__proto__; delete out.mod.__proto__;
    return out;
  }

  // 网络边界上的结构校验：畸形块一律拒收，而不是让它在 doc 里制造半个对象
  function validSite(x) { return typeof x === 'string' && x.length > 0 && x.length <= 128; }
  // counter/lamport 上限：2^53 内可安全自增（Number.MAX_SAFE_INTEGER）。
  // 实锤过的攻击：远端发 c=1e308 → clock=1e308 → 1e308+1===1e308 → nextId() 永远重复 → 本端编辑全丢。
  var MAX_CLOCK = Math.pow(2, 53) - 1;
  function validOpId(x) { return !!x && typeof x === 'object' && typeof x.c === 'number' && isFinite(x.c) && x.c >= 0 && x.c <= MAX_CLOCK && validSite(x.s); }
  function validReg(r) { return r == null || (typeof r === 'object' && typeof r.lam === 'number' && isFinite(r.lam) && r.lam <= MAX_CLOCK && validSite(r.site)); }
  function validAnchor(r) { return r == null || (typeof r === 'object' && validReg(r) && (r.id == null || validOpId(r.id))); }
  // 校验 + 就地规整：返回 null = 整块拒收；返回对象 = 已补齐默认字段，可直接入库。
  // 只校验不规整是错的：缺 text 的块会通过校验，然后在 cloneBlock/forEach 处抛。
  function normalizeBlock(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (!validOpId(raw.id)) return null;
    if (raw.props != null && typeof raw.props !== 'object') return null;
    if (raw.mod != null && typeof raw.mod !== 'object') return null;
    if (!validAnchor(raw.parent) || !validAnchor(raw.after) || !validReg(raw.del)) return null;
    if (raw.text != null && !Array.isArray(raw.text)) return null;
    var text = [];
    var src = raw.text || [];
    for (var i = 0; i < src.length; i++) {
      var it = src[i];
      if (!it || typeof it !== 'object' || !validOpId(it.id)) return null;
      if (it.origin != null && !validOpId(it.origin)) return null;
      if (!validReg(it.del)) return null;
      // ch 内容约束：字符串照收；对象必须是已注册原子节点并过 norm 规整；
      // 其余（数字/数组/未知结构）一律置空，绝不让远端脏数据进模型。
      if (it.ch != null && typeof it.ch === 'object') {
        var sch = sanitizeAtomCh(it.ch);
        if (!sch) { it.ch = ''; } else { it.ch = sch; }
      } else if (it.ch != null && typeof it.ch !== 'string') {
        it.ch = '';
      }
      text.push(it);
    }
    return {
      id: raw.id, props: raw.props || {}, parent: raw.parent, after: raw.after,
      text: text, del: raw.del || null, mod: raw.mod || {}
    };
  }

  // 锚点树线性化。anchorKeyOf(node) → 锚点 key 或 null；stampOf(node) → 放置戳（同锚点竞争时大者在前）
  // 环（A after B 且 B after A）与悬空链：按"放置戳最小者优先断边"落到末尾，全端裁决一致
  // 不变量：返回值恰好是输入的一个排列（out.length === nodes.length）。
  // 曾经的实现只把"孤儿/环"排序后逐个 visit，被环包住的子链依然到不了，
  // 于是整棵子树从 rootBlocks() 消失 —— 块还 alive、内容还在，却永远导不出来。
  function linearize(nodes, anchorKeyOf, stampOf) {
    var byKey = new Map(), kids = new Map(), i, n;
    for (i = 0; i < nodes.length; i++) { n = nodes[i]; byKey.set(keyOf(n.id), n); }
    for (i = 0; i < nodes.length; i++) {
      n = nodes[i];
      var a = anchorKeyOf(n);
      if (a !== null && !byKey.has(a)) a = null;
      if (!kids.has(a)) kids.set(a, []);
      kids.get(a).push(n);
    }
    var out = [], seen = new Set();
    // 显式栈代替递归：块的锚点天然是链式的（每块挂在上一块之后），
    // 深文档用递归会爆栈 —— 实测 4000 组标题+段落（6000 块）即 Maximum call stack。
    // 遍历语义与递归版完全一致：先访问父，再按放置戳降序访问其子（前序）。
    function visit(rootKey) {
      var stack = [rootKey];
      while (stack.length) {
        var k = stack.pop();
        var arr = kids.get(k);
        if (!arr) continue;
        if (arr.length > 1) arr.sort(function (x, y) {
          var a = stampOf(x), b2 = stampOf(y);
          return a.c === b2.c ? (a.s === b2.s ? 0 : (a.s > b2.s ? -1 : 1)) : (a.c > b2.c ? -1 : 1);
        });
        var nextKeys = [];
        for (var q = 0; q < arr.length; q++) {
          var x = arr[q], xk = keyOf(x.id);
          if (seen.has(xk)) continue;
          seen.add(xk);
          out.push(x);
          nextKeys.push(xk);
        }
        // 反向压栈，保证第一个兄弟先出栈（与递归正序一致）
        for (var r = nextKeys.length - 1; r >= 0; r--) stack.push(nextKeys[r]);
      }
    }
    visit(null);
    if (out.length < nodes.length) {
      // 断边兜底：反复扫描"其锚点已可达"的节点并接入，直到不动；
      // 剩下的只能是真环 —— 按放置戳（新者在前）整体追加，再把它们的后代接上。
      var changed = true;
      while (changed) {
        changed = false;
        for (i = 0; i < nodes.length; i++) {
          n = nodes[i];
          if (seen.has(keyOf(n.id))) continue;
          var a2 = anchorKeyOf(n);
          if (a2 !== null && seen.has(a2)) {
            seen.add(keyOf(n.id)); out.push(n); visit(keyOf(n.id)); changed = true;
          }
        }
      }
      var rest = nodes.filter(function (x) { return !seen.has(keyOf(x.id)); });
      // 孤儿/成环节点也用与主分支相同的次序（新戳在前），免得两套方向各自为政
      rest.sort(function (x, y) {
        var a = stampOf(x), b2 = stampOf(y);
        return a.c === b2.c ? (a.s === b2.s ? 0 : (a.s > b2.s ? -1 : 1)) : (a.c > b2.c ? -1 : 1);
      });
      for (i = 0; i < rest.length; i++) {
        var rt = rest[i], rk = keyOf(rt.id);
        if (seen.has(rk)) continue;
        seen.add(rk);
        out.push(rt);
        visit(rk);
      }
    }
        if (out.length !== nodes.length) {
      // 理论上不可达；真到了这里也不能吞内容
      for (i = 0; i < nodes.length; i++) if (!seen.has(keyOf(nodes[i].id))) out.push(nodes[i]);
    }
    return out;
  }

  class Doc {
    constructor(site) {
      this.site = site || randomSite();
      this.clock = 0;
      this.blocks = new Map();
      this._tx = null;
      this._dirty = new Set();
      this._ord = new Map();
      this._l = {};
    }

    /* ---------- 事件 ---------- */
    on(ev, fn) { (this._l[ev] || (this._l[ev] = [])).push(fn); return this; }
    off(ev, fn) { this._l[ev] = (this._l[ev] || []).filter(function (f) { return f !== fn; }); return this; }
    emit(ev, a) { (this._l[ev] || []).slice().forEach(function (f) { f(a); }); }

    /* ---------- 基础访问 ---------- */
    nextId() { this.clock++; return gid(this.clock, this.site); }
    block(id, must) {
      var nid = normId(id);
      var b = this.blocks.get(keyOf(nid));
      if (!b && must) throw new Error('RuisiEditor.Doc: 块不存在 ' + keyOf(nid));
      return b;
    }
    // structural 只在锚点/父级变化时传 true：文本、属性变更不需要清空全局顺序缓存
    touch(b, id, structural) {
      if (id.c > (b.mod[id.s] || 0)) b.mod[id.s] = id.c;
      if (id.c > this.clock) this.clock = id.c;
      b._seq = null;
      if (structural) this._ord.clear();
      this._dirty.add(keyOf(b.id));
    }
    type(b) { return this.prop(b, 'type', 'p'); }
    prop(b, k, dflt) { var r = b.props && b.props[k]; return r && r.v !== undefined && r.v !== null ? r.v : dflt; }
    seq(b) {
      if (!b._seq) b._seq = linearize(b.text, function (it) { return keyOf(it.origin); }, function (it) { return it.id; });
      return b._seq;
    }
    aliveItems(b) { return this.seq(b).filter(function (it) { return !isDel(it); }); }
    alive(b) { return !isDel(b); }
    // 某父块下的全部块（含 tombstone）按线性序排列；不传 parent = 文档根
    order(parentId) {
      var pk = parentId ? keyOf(normId(parentId)) : null;
      var cached = this._ord.get(pk);
      if (!cached) {
        var arr = [];
        this.blocks.forEach(function (b) { if (keyOf(b.parent.id) === pk) arr.push(b); });
        cached = linearize(arr, function (b) { return keyOf(b.after.id); }, function (b) { return gid(b.after.lam, b.after.site); });
        this._ord.set(pk, cached);
      }
      return cached;
    }
    rootBlocks() { return this.order(null).filter(this.alive.bind(this)); }
    stateVector() {
      // 报"实体水位"而非"见过水位"（b.mod）：远端伪造的 mod 段抬的"见过"不能
      // 进入同步请求，否则对端会误判"你都有了"而拒发真 op —— 数据永久丢失（实锤过）。
      var sv = {};
      this.blocks.forEach(function (b) {
        var real = b._modReal || b.mod;
        for (var s in real) if (real[s] > (sv[s] || 0)) sv[s] = real[s];
      });
      return sv;
    }
    // 文档根为保证非空自动持有的段落块
    ensureParagraph() {
      var roots = this.rootBlocks();
      if (roots.length) return roots[roots.length - 1];
      var b = this.insertBlock(null, null, 'p', {}, []);
      return b;
    }

    /* ---------- 事务：一组本地操作 + 逆操作 ---------- */
    transact(fn) {
      if (this._tx) return fn();
      var self = this;
      var before = this.stateVector();
      var tx = { ops: [], inv: [], site: this.site };
      this._tx = tx;
      try { fn(); } finally { this._tx = null; }
      // update 惰性计算：原先每个事务（= 每次按键）都无条件 diff(before)，
      // 而 diff 会 cloneBlock 全部块 —— 4000 块文档一次按键白烧 70ms+（实测）。
      // 真正读 tx.update 的只有外部订阅者，绝大多数事务根本没人读。
      var cached = null, computing = false;
      Object.defineProperty(tx, 'update', {
        enumerable: true,
        configurable: true,
        get: function () {
          if (cached) return cached;
          if (computing) return null;   // 防止 getter 内部再次触发
          computing = true;
          try { cached = self.diff(before); } finally { computing = false; }
          return cached;
        }
      });
      this._changed();
      this.emit('tx', tx);
      return tx;
    }
    _changed() {
      var d = this._dirty;
      this._dirty = new Set();
      this.emit('change', d);
    }
    _rec(op, inv) {
      if (!this._tx) return;
      this._tx.ops.push(op);
      if (inv) this._tx.inv.push(inv);
    }

    /* ---------- 块操作 ---------- */
    // 在 afterId 之后插入块；返回新块（afterId / parentId 接受 id 或块对象）
    insertBlock(afterId, parentId, type, props, text) {
      afterId = normId(afterId);
      parentId = normId(parentId);
      var id = this.nextId();
      var b = { id: id, props: {}, parent: anchorReg(parentId, id), after: anchorReg(afterId, id), text: [], del: null, mod: {}, _seq: null };
      var self = this;
      var p = Object.assign({ type: type }, props || {});
      Object.keys(p).forEach(function (k) { b.props[k] = reg(p[k], id); });
      this.blocks.set(keyOf(id), b);
      this.touch(b, id, true);
      if (text && text.length) this.insert(b, 0, text, true);
      this._rec({ kind: 'insertBlock', blockId: id }, { kind: 'delBlock', blockId: id, v: 1 });
      return b;
    }
    setProp(blockId, key, v) {
      var b = this.block(blockId, true);
      var old = b.props[key];
      if (old && old.v === v) return;
      var id = this.nextId();
      b.props[key] = reg(v, id);
      this.touch(b, id);
      this._rec({ kind: 'setProp', blockId: b.id, key: key, v: v },
        { kind: 'prop', blockId: b.id, key: key, v: old ? old.v : null, has: !!old });
    }
    // 一次设置多个属性（同一个戳）
    setProps(blockId, props) {
      var b = this.block(blockId, true);
      var id = this.nextId(), changed = false, inv = [];
      for (var k in props) {
        var old = b.props[k];
        if (old && old.v === props[k]) continue;
        b.props[k] = reg(props[k], id);
        inv.push({ kind: 'prop', blockId: b.id, key: k, v: old ? old.v : null, has: !!old });
        changed = true;
      }
      if (!changed) return;
      this.touch(b, id);
      this._rec({ kind: 'setProps', blockId: b.id, props: props }, inv.length === 1 ? inv[0] : { kind: 'multi', list: inv });
    }
    setDel(blockId, v) {
      var b = this.block(blockId, true);
      var old = isDel(b) ? 1 : 0;
      if (old === v) return;
      var id = this.nextId();
      b.del = reg(v, id);
      this.touch(b, id);
      this._rec({ kind: v ? 'deleteBlock' : 'undeleteBlock', blockId: b.id }, { kind: 'delBlock', blockId: b.id, v: old });
    }
    // parentId 是否是 blockId 自己的后代？是的话再设 parent = parentId 就会成环，
    // 环里的整棵子树会从 rootBlocks() 消失（内容静默丢失），所以一律拒绝。
    isDescendant(nodeId, candidateParentId) {
      var self0 = normId(nodeId), p = normId(candidateParentId);
      if (!self0 || !p) return false;
      var guard = 0;
      while (p && guard++ < 10000) {
        if (sameId(p, self0)) return true;      // 自己也算（parent = 自己同样是环）
        var pb = this.blocks.get(keyOf(p));
        if (!pb) return false;
        p = pb.parent && pb.parent.id;
      }
      return false;
    }
    // move 不改 blockId
    moveBlock(blockId, parentId, afterId) {
      var b = this.block(blockId, true);
      parentId = normId(parentId); afterId = normId(afterId);
      if (sameId(b.parent.id, parentId) && sameId(b.after.id, afterId)) return;
      if (this.isDescendant(b.id, parentId)) return;   // 拒绝成环（parent 指向自己或自己的后代）
      var id = this.nextId();
      var old = { kind: 'move', blockId: b.id, parent: b.parent.id, after: b.after.id };
      b.parent = anchorReg(parentId, id);
      b.after = anchorReg(afterId, id);
      this.touch(b, id, true);
      this._rec({ kind: 'moveBlock', blockId: b.id, parent: parentId, after: afterId }, old);
    }
    // 把 blockId 移到 afterId（同父级）之后；afterId 为 null = 移到父级开头
    moveAfter(blockId, afterId) {
      var b = this.block(blockId, true);
      afterId = normId(afterId);
      if (sameId(b.after.id, afterId)) return;
      var id = this.nextId();
      var old = { kind: 'move', blockId: b.id, parent: b.parent.id, after: b.after.id };
      b.after = anchorReg(afterId, id);
      this.touch(b, id, true);
      this._rec({ kind: 'moveBlock', blockId: b.id, parent: b.parent.id, after: afterId }, old);
    }

    /* ---------- 文本操作（索引均指块内"可见字符"的下标） ---------- */
    // 在 index 处插入 items: [{ ch, marks }]；返回新项
    insert(b, index, items, silent) {
      var al = this.aliveItems(b);
      index = Math.max(0, Math.min(index, al.length));
      var prev = index > 0 ? al[index - 1].id : null;
      var created = [];
      for (var i = 0; i < items.length; i++) {
        var src = items[i], id = this.nextId();
        var ch = src.ch;
        if (ch && typeof ch === 'object') {
          var def = INLINE_KINDS[ch.kind];
          ch = def ? def.norm(ch) : { kind: 'unknown' };
        }
        var it = { id: id, ch: ch, origin: prev, del: null, marks: null };
        if (src.marks) {
          it.marks = {};
          for (var k in src.marks) if (src.marks[k] != null) it.marks[k] = reg(src.marks[k], id);
        }
        b.text.push(it);
        created.push(it);
        prev = id;
      }
      if (created.length) {
        this.touch(b, created[created.length - 1].id);
        if (!silent) this._rec({ kind: 'insertText', blockId: b.id, ids: created.map(function (x) { return x.id; }) },
          { kind: 'delItems', blockId: b.id, ids: created.map(function (x) { return x.id; }) });
      }
      return created;
    }
    insertString(b, index, str, marks) {
      // 按 Unicode code point 切分：emoji（😀 = 2 个 UTF-16 code unit）必须作为
      // 一个字符入模，否则退格删半个、渲染出孤立代理、导出不可逆（实锤过）
      var chars = Array.from(String(str == null ? '' : str));
      var items = [];
      for (var i = 0; i < chars.length; i++) items.push({ ch: chars[i], marks: marks });
      return this.insert(b, index, items);
    }
    _setDel(b, items, oid, inv) {
      var changed = false;
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        if (isDel(it)) continue;
        inv.push({ id: it.id, ch: it.ch, marks: it.marks });
        it.del = reg(1, oid);
        changed = true;
      }
      if (changed) this.touch(b, oid);
      return changed;
    }
    deleteByIds(b, ids, silent) {
      var idx = new Map();
      b.text.forEach(function (it) { idx.set(keyOf(it.id), it); });
      var items = [];
      ids.forEach(function (id) { var it = idx.get(keyOf(id)); if (it) items.push(it); });
      var oid = this.nextId(), inv = [];
      if (!this._setDel(b, items, oid, inv)) return;
      if (!silent) this._rec({ kind: 'deleteText', blockId: b.id, ids: ids }, { kind: 'restore', blockId: b.id, items: inv });
    }
    // 删除 [start, end) 的可见字符
    remove(b, start, end) {
      start = Math.max(0, start); end = Math.max(start, end);
      var al = this.aliveItems(b);
      var items = al.slice(start, end);
      var oid = this.nextId(), inv = [];
      if (!this._setDel(b, items, oid, inv)) return [];
      this._rec({ kind: 'deleteText', blockId: b.id, from: start, to: end }, { kind: 'restore', blockId: b.id, items: inv });
      return items;
    }
    // 替换 [start, end) 为 items
    splice(b, start, end, items) {
      this.remove(b, start, end);
      if (items && items.length) this.insert(b, start, items);
    }
    // 对 [start, end) 的可见字符设置 mark：v 为 null 表示移除
    format(b, start, end, key, v) {
      var al = this.aliveItems(b);
      start = Math.max(0, start); end = Math.max(start, Math.min(end, al.length));
      var oid = this.nextId(), entries = [], changed = false;
      for (var i = start; i < end; i++) {
        var it = al[i], cur = it.marks && it.marks[key];
        if ((cur == null && v == null) || (cur && v != null && cur.v === v)) continue;
        entries.push({ id: it.id, key: key, reg: cur ? { v: cur.v, lam: cur.lam, site: cur.site } : null });
        if (v == null) {
          // 取消 mark 必须留墓碑寄存器：纯 delete 不产生可传播实体，
          // 对端的 mod 水位永远追不上，两端 stateVector 失配（实测 hash 不一致）。
          (it.marks || (it.marks = {}))[key] = reg(null, oid);
        }
        else (it.marks || (it.marks = {}))[key] = reg(v, oid);
        changed = true;
      }
      if (!changed) return 0;
      this.touch(b, oid);
      this._rec({ kind: 'format', blockId: b.id, from: start, to: end, key: key, v: v }, { kind: 'marks', blockId: b.id, entries: entries });
      return entries.length;
    }
    // 批量设置 marks：changes: [{ key, v }]
    formatMany(b, start, end, changes) {
      var n = 0;
      for (var i = 0; i < changes.length; i++) n += this.format(b, start, end, changes[i].key, changes[i].v);
      return n;
    }
    // 复制 [start, end) 的可见项（去掉 id），供跨块搬移 / 粘贴
    sliceItems(b, start, end) {
      return this.aliveItems(b).slice(start, end).map(function (it) {
        var m = null;
        if (it.marks) { m = {}; for (var k in it.marks) m[k] = it.marks[k].v; }
        return { ch: cloneCh(it.ch), marks: m };
      });
    }
    textOf(b) {
      return this.aliveItems(b).map(itemText).join('');
    }

    /* ---------- 光标锚点 ---------- */
    anchorAt(b, index) {
      var al = this.aliveItems(b);
      index = Math.max(0, Math.min(index, al.length));
      var it = index > 0 ? al[index - 1] : null;
      return { blockId: { c: b.id.c, s: b.id.s }, left: it ? { c: it.id.c, s: it.id.s } : null, idx: index };
    }
    indexOfAnchor(b, a) {
      if (!a) return 0;
      var seq = this.seq(b), n = 0;
      for (var i = 0; i < seq.length; i++) {
        var it = seq[i];
        if (sameId(it.id, a.left)) return n + (isDel(it) ? 0 : 1);
        if (!isDel(it)) n++;
      }
      return Math.max(0, Math.min(a.idx || 0, n));
    }

    /* ---------- 逆操作（撤销 / 重做都走这里，永不回滚） ---------- */
    applyInverse(list) {
      var self = this;
      return this.transact(function () {
        for (var i = list.length - 1; i >= 0; i--) self._applyInv(list[i]);
      });
    }
    _applyInv(d) {
      var b, i, it;
      switch (d.kind) {
        case 'multi':
          for (i = d.list.length - 1; i >= 0; i--) this._applyInv(d.list[i]);
          return;
        case 'delItems':
          b = this.block(d.blockId);
          if (b) this.deleteByIds(b, d.ids);
          return;
        case 'restore': {
          b = this.block(d.blockId);
          if (!b) return;
          var idx = new Map();
          b.text.forEach(function (x) { idx.set(keyOf(x.id), x); });
          var prev = null;
          for (i = 0; i < d.items.length; i++) {
            var src = d.items[i], ex = idx.get(keyOf(src.id));
            if (ex && ex.ch != null) {
              if (!isDel(ex)) { prev = ex.id; continue; }
              var id = this.nextId();
              ex.del = reg(0, id);
              this.touch(b, id);
              this._rec({ kind: 'undeleteText', blockId: b.id, ids: [src.id] }, { kind: 'delItems', blockId: b.id, ids: [ex.id] });
              prev = ex.id;
            } else {
              // 内容已被快照回收：作为新项重新插入（紧跟原 tombstone）
              var nid = this.nextId();
              var marks = null;
              if (src.marks) { marks = {}; for (var k in src.marks) marks[k] = reg(src.marks[k].v, nid); }
              var it2 = { id: nid, ch: cloneCh(src.ch), origin: prev || src.id, del: null, marks: marks };
              b.text.push(it2);
              this.touch(b, nid);
              this._rec({ kind: 'insertText', blockId: b.id, ids: [nid] }, { kind: 'delItems', blockId: b.id, ids: [nid] });
              prev = nid;
            }
          }
          return;
        }
        case 'marks': {
          b = this.block(d.blockId);
          if (!b) return;
          var idx2 = new Map();
          b.text.forEach(function (x) { idx2.set(keyOf(x.id), x); });
          var id2 = this.nextId();
          for (i = 0; i < d.entries.length; i++) {
            var e = d.entries[i], t = idx2.get(keyOf(e.id));
            if (!t) continue;
            if (e.reg) (t.marks || (t.marks = {}))[e.key] = reg(e.reg.v, id2);
            else if (t.marks) delete t.marks[e.key];
            this.touch(b, id2);
          }
          this._rec({ kind: 'format', blockId: b.id }, { kind: 'marks', blockId: b.id, entries: d.entries.map(function (x) {
            var t2 = idx2.get(keyOf(x.id)), cur = t2 && t2.marks && t2.marks[x.key];
            return { id: x.id, key: x.key, reg: cur ? { v: cur.v, lam: cur.lam, site: cur.site } : null };
          }) });
          return;
        }
        case 'prop': {
          b = this.block(d.blockId);
          if (!b) return;
          var id3 = this.nextId();
          var old = b.props[d.key];
          b.props[d.key] = reg(d.has ? d.v : null, id3);
          this.touch(b, id3);
          this._rec({ kind: 'setProp', blockId: b.id, key: d.key, v: d.v },
            { kind: 'prop', blockId: b.id, key: d.key, v: old ? old.v : null, has: !!old });
          return;
        }
        case 'delBlock':
          this.setDel(d.blockId, d.v);
          return;
        case 'move':
          this.moveBlock(d.blockId, d.parent, d.after);
          return;
      }
    }

    /* ---------- 同步：diff / merge ---------- */
    static newer(mod, sv) {
      for (var s in mod) if (mod[s] > (sv[s] || 0)) return true;
      return false;
    }
    // 对方缺的部分（含被引用的锚点块，避免对方拿到"块"却没有它的邻居）
    diff(sv) {
      sv = sv || {};
      var out = [], self = this, inOut = new Set();
      this.blocks.forEach(function (b) {
        if (Doc.newer(b.mod, sv)) { out.push(b); inOut.add(keyOf(b.id)); }
      });
      // 用 Set 判重：原先 out.indexOf(rb) 在 out 大时是 O(n^2)，
      // 一次按键就把 4000 块的文档推到 40ms+ —— 这是输入卡顿的真正来源（实测）。
      for (var i = 0; i < out.length; i++) {
        [out[i].after && out[i].after.id, out[i].parent && out[i].parent.id].forEach(function (ref) {
          if (!ref) return;
          var rk = keyOf(ref);
          if (inOut.has(rk)) return;
          var rb = self.blocks.get(rk);
          if (rb) { out.push(rb); inOut.add(rk); }
        });
      }
      return { protocol: PROTOCOL, sv: this.stateVector(), blocks: out.map(cloneBlock) };
    }
    // 全量快照。confirmed 是"所有已知 site 的最小确认向量"（见 minVector）：
    //   - 不传 confirmed → 一个字节都不回收（安全默认，离线端不会丢内容）
    //   - 传了 → 只回收"删除戳已被 confirmed 覆盖"的块文本 / 字符内容，id 与锚点永远保留
    snapshot(confirmed) {
      var u = this.diff({});
      if (!confirmed) return u;
      u.blocks.forEach(function (b) {
        if (!Array.isArray(b.text)) { b.text = []; return; }
        if (b.del && isDel(b) && (confirmed[b.del.site] || 0) >= b.del.lam) { b.text = []; return; }
        b.text.forEach(function (it) {
          if (!it || !isDel(it)) return;
          if ((confirmed[it.del.site] || 0) >= it.del.lam) { it.ch = null; it.marks = null; }
        });
      });
      return u;
    }
    // 内容级替换：既不换 Doc 实例，也不复用旧 id（旧内容全部 tombstones）
    // 逐字节相同的内容直接跳过，避免源码模式来回切换时堆积 tombstone
    replaceAll(md) {
      var self = this;
      var text = md == null ? '' : String(md);
      if (this.blocks.size && text === this.toMarkdown()) return null;
      var raws = parseBlocks(text);
      return this.transact(function () {
        self.blocks.forEach(function (b) {
          if (isDel(b)) return;
          var n = self.aliveItems(b).length;
          if (n) self.remove(b, 0, n);
          self.setDel(b.id, 1);
        });
        var prev = null;
        for (var i = 0; i < raws.length; i++) prev = appendRawBlock(self, prev, raws[i].raw);
        if (!raws.length) self.insertBlock(null, null, 'p', {}, []);
      });
    }
    merge(u) {
      if (!u || !u.blocks) return this;
      if (u.protocol != null && u.protocol !== PROTOCOL) throw new Error('RuisiEditor: protocol mismatch, need ' + PROTOCOL + ', got ' + u.protocol);
      if (!Array.isArray(u.blocks)) return this;
      // 时钟爆炸防护：任何块的 mod 向量越过 MAX_CLOCK 都整包拒收（validOpId 已限单键）
      var list = [];
      for (var i = 0; i < u.blocks.length; i++) {
        // 单条块畸形只丢这一条：绝不让它污染 doc（否则之后每次 snapshot/diff 都会抛）
        var nb0 = normalizeBlock(u.blocks[i]);
        if (nb0) list.push(nb0);
      }
      // 先落 parent 可能已存在的块（按 parent 锚点的 lamport 升序），
      // 这样 Flood 式批量入库时，子块看到的是已入库的父块，环检查才有意义。
      list.sort(function (x, y) { return (x.parent && x.parent.lam || 0) - (y.parent && y.parent.lam || 0); });
      for (var j = 0; j < list.length; j++) this._mergeBlock(list[j]);
      this._fixCycles();
      this._changed();
      return this;
    }
    // 环修复：把指回自己/后代/violative 的 parent 重置为根，保证每个块都可达 rootBlocks()。
    // 正常数据下这是一个零成本的不动点检查。
    _fixCycles() {
      var self = this, broken = [];
      this.blocks.forEach(function (b) {
        var p = b.parent && b.parent.id;
        if (!p) return;
        var cur = p, guard = 0;
        while (cur && guard++ < 10000) {
          if (sameId(cur, b.id)) { broken.push(b); return; }
          var pb = self.blocks.get(keyOf(cur));
          if (!pb) return;                    // 悬空锚点由 linearize 兜底为根
          cur = pb.parent && pb.parent.id;
        }
      });
      for (var i = 0; i < broken.length; i++) {
        var b2 = broken[i];
        b2.parent = anchorReg(null, b2.id);
        b2._seq = null;
        this.touch(b2, b2.id, true);
      }
      if (broken.length) this._ord.clear();
      return broken.length;
    }
    _mergeBlock(raw) {
      var k = keyOf(raw.id);
      var b = this.blocks.get(k);
      if (!b) {
        b = cloneBlock(raw);
        b._seq = null;
        if (!b.parent) b.parent = anchorReg(null, b.id);
        if (!b.after) b.after = anchorReg(null, b.id);
        // 成环守卫：parent 指向自己 → 直接拉回根；指向未来的后代（尚未入库）时，
        // 由调用方自底向上处理，这里只能挡住"指向自己"这一种自环。
        if (b.parent.id && sameId(b.parent.id, b.id)) b.parent = anchorReg(null, b.id);
        if (!b.props) b.props = {};
        if (!b.mod) b.mod = {};
        b.text.forEach(function (it) { if (!it.del) it.del = null; if (!it.marks) it.marks = null; });
        this.blocks.set(k, b);
        for (var s in b.mod) if (b.mod[s] > this.clock) this.clock = b.mod[s];
        this.touch(b, b.id, true);
        this._recalcMod(b);   // 远端 mod 可能伪造（实锤：mod.A=100 → C 永久拉不到 A 的真 op）
        return;
      }
      var touched = false, id;
      if (regGt(raw.del, b.del)) { b.del = raw.del; id = gid(raw.del.lam, raw.del.site); this.touch(b, id); touched = true; }
      if (regGt(raw.after, b.after)) { b.after = raw.after; id = gid(raw.after.lam, raw.after.site); this.touch(b, id, true); touched = true; }
      if (regGt(raw.parent, b.parent)) {
        // 远端来的挪动也要过环检查：parent 指向自己（或自己的后代）时丢弃这次改动
        if (!raw.parent.id || !this.isDescendant(b.id, raw.parent.id)) {
          b.parent = raw.parent; id = gid(raw.parent.lam, raw.parent.site); this.touch(b, id, true); touched = true;
        }
      }
      // Object.keys 只取自有可枚举键：JSON.parse 造出的自有 __proto__ 不会再被遍历，
      // for...in 会沿原型链枚举（原型被污染后连 v/lam/site 都会遍历到），必须换成 Object.keys。
      if (raw.props) {
        var pks = Object.keys(raw.props);
        for (var pi = 0; pi < pks.length; pi++) {
          var pk = pks[pi];
          if (pk === '__proto__' || pk === 'constructor' || pk === 'prototype') continue;
          if (regGt(raw.props[pk], b.props[pk])) {
            b.props[pk] = raw.props[pk];
            id = gid(raw.props[pk].lam, raw.props[pk].site);
            this.touch(b, id);
            touched = true;
          }
        }
      }
      // mod 段：抬 b.mod（"见过"语义，LWW 比较过就算）与全局 clock。
      // 见过集合两端一致是 hash 收敛的前提；落选 op 的内容差异由赢者实体传播。
      // 注意：stateVector 只报"实体水位"（_modReal），伪造 mod 无法污染同步请求。
      if (raw.mod) {
        var modChanged = false;
        var mks = Object.keys(raw.mod);
        for (var mi = 0; mi < mks.length; mi++) {
          var ms = mks[mi];
          if (ms === '__proto__' || ms === 'constructor' || ms === 'prototype') continue;
          if (raw.mod[ms] > (b.mod[ms] || 0)) { b.mod[ms] = raw.mod[ms]; modChanged = true; }
          if (raw.mod[ms] > this.clock) this.clock = raw.mod[ms];
        }
        if (modChanged) { b._seq = null; this._ord.clear(); this._dirty.add(k); touched = true; }
      }
      // 文本并集：已存在 → 只合并删除寄存器与 marks；不存在 → 并入（顺序由锚点树决定，与到达顺序无关）
      var idx = new Map();
      b.text.forEach(function (it) { idx.set(keyOf(it.id), it); });
      var fresh = [];
      for (var i = 0; i < raw.text.length; i++) {
        var it = raw.text[i], ex = idx.get(keyOf(it.id));
        if (ex) {
          if (regGt(it.del, ex.del)) { ex.del = it.del; this.touch(b, gid(it.del.lam, it.del.site)); touched = true; }
          if (it.ch != null && ex.ch == null) ex.ch = it.ch;
          if (it.marks) {
            var mc = false;
            // 只统计真正合并进 ex.marks 的 reg：LWW 落选的 mark 也拿来抬 b.mod，
            // 会让 stateVector 高估 → 对端按 sv 请求 diff 时漏发该块 → 内容永久不同步（实锤过）
            var mMax = null;
            for (var mk in it.marks) {
              if (regGt(it.marks[mk], ex.marks && ex.marks[mk])) {
                (ex.marks || (ex.marks = {}))[mk] = it.marks[mk]; mc = true;
                if (!mMax || regGt(it.marks[mk], mMax)) mMax = it.marks[mk];
              }
            }
            if (mc && mMax) this.touch(b, gid(mMax.lam, mMax.site));
            touched = true;
          }
          continue;
        }
        var nit = { id: it.id, ch: it.ch, origin: it.origin || null, del: it.del || null, marks: it.marks || null };
        b.text.push(nit);
        fresh.push(nit);
      }
      if (fresh.length) {
        for (var f = 0; f < fresh.length; f++) this.touch(b, fresh[f].id);
      }
      if (touched || fresh.length) { b._seq = null; this._dirty.add(k); this._recalcMod(b); }
    }
    // 按"本块实际入库的寄存器"重算 mod 水位。全端一致：所有端看到的寄存器集合
    // 相同（LWW 收敛），因此算出的 mod 也相同 —— 这正是 stateVector 可靠的前提。
    _recalcMod(b) {
      // 扫描本块所有寄存器得到"真实入库水位"；与现有 mod 取 max 写回。
      // 只取扫描值会把"已被 LWW 覆盖的寄存器 op"从水位里丢掉（两端 mod 从此发散，
      // hash 失配——实测过），mod 必须单调不减：见过就是见过。
      var m = {};
      function bumpOp(id) { if (id && typeof id.c === 'number' && id.c > (m[id.s] || 0)) m[id.s] = id.c; }
      function bumpReg(r) { if (r && typeof r.lam === 'number' && r.lam > (m[r.site] || 0)) m[r.site] = r.lam; }
      bumpOp(b.id);
      bumpReg(b.del);
      for (var pk in b.props) if (Object.prototype.hasOwnProperty.call(b.props, pk)) bumpReg(b.props[pk]);
      bumpReg(b.parent); bumpReg(b.after);
      for (var ti = 0; ti < b.text.length; ti++) {
        var it = b.text[ti];
        bumpOp(it.id); bumpReg(it.del);
        if (it.origin) bumpOp(it.origin);
        if (it.marks) for (var mk in it.marks) if (Object.prototype.hasOwnProperty.call(it.marks, mk)) bumpReg(it.marks[mk]);
      }
      // _modReal = 实体水位（只按实际入库寄存器算，不含"见过"）。
      // 非枚举存储：JSON.stringify / Object.keys / stableStringify 都看不到它，
      // 不会进 hash、快照与 update —— 它只是本端 stateVector 的判定缓存。
      var real = {};
      for (var s2 in m) if (Object.prototype.hasOwnProperty.call(m, s2)) real[s2] = m[s2];
      Object.defineProperty(b, '_modReal', { value: real, configurable: true });
    }

    /* ---------- 规范状态指纹（测试用：比对两个文档内部状态是否完全一致） ---------- */
    hash() {
      var arr = [];
      this.blocks.forEach(function (b) {
        arr.push({
          id: keyOf(b.id), props: b.props, parent: b.parent, after: b.after, del: b.del, mod: b.mod,
          text: b.text.slice().sort(function (x, y) { return cmpKey(keyOf(x.id), keyOf(y.id)); })
        });
      });
      arr.sort(function (a, b) { return cmpKey(a.id, b.id); });
      return stableStringify(arr);
    }
    toMarkdown() { return docToMarkdown(this); }
  }

  function cloneCh(ch) {
    if (ch && typeof ch === 'object') {
      var def = INLINE_KINDS[ch.kind];
      return def ? def.norm(ch) : Object.assign({}, ch);
    }
    return ch;
  }
  function itemText(it) {
    if (it.ch && typeof it.ch === 'object') {
      var def = INLINE_KINDS[it.ch.kind];
      return def ? def.text(it.ch) : '';
    }
    return it.ch == null ? '' : it.ch;
  }
  // 原子行内节点（图片/公式/双链/mention）在"可见文本"里固定占 1 个位置（U+FFFC）。
  // 这条等式（可见文本偏移 == aliveItems 下标）是 syncBlockFromDom、选区换算与
  // 程序化插入三者对齐的唯一前提：DOM 侧曾经图片算 0、公式算 tex 长度，
  // 于是在原子节点旁敲一个字就会把节点删掉或复制一份。
  var ATOM = '\uFFFC';
  var ATOM_CLASS = { 'rs-math': 1, 'rs-wl': 1, 'rs-mention': 1 };
  function itemVis(it) {
    if (it.ch === '\n') return '\n';
    if (it.ch && typeof it.ch === 'object' && INLINE_KINDS[it.ch.kind]) return ATOM;
    return it.ch == null ? '' : it.ch;
  }
  function itemsVis(items) {
    var o = '';
    for (var i = 0; i < items.length; i++) o += itemVis(items[i]);
    return o;
  }
  function isAtomItem(it) {
    return !!(it && it.ch && typeof it.ch === 'object' && INLINE_KINDS[it.ch.kind]);
  }
  function atomSpanClass(n) {
    if (!n.classList) return null;
    for (var c in ATOM_CLASS) if (n.classList.contains(c)) return c;
    return null;
  }
  function itemMd(it) {
    if (it.ch && typeof it.ch === 'object') {
      var def = INLINE_KINDS[it.ch.kind];
      return def ? def.md(it.ch) : '';
    }
    return it.ch == null ? '' : it.ch;
  }
  function markSig(marks) {
    if (!marks) return '';
    var keys = Object.keys(marks).sort(), out = [];
    keys.forEach(function (k) {
      // v==null 是取消 mark 的墓碑寄存器（可传播实体），渲染上等于无 mark，不参与分组
      if (marks[k] == null || marks[k].v == null) return;
      out.push(k + '=' + stableStringify(marks[k].v));
    });
    return out.join('|');
  }
  // 两个 Update 求并（不依赖任一端文档）
  function mergeUpdates(a, b) {
    var d = new Doc('merge');
    d.merge(a);
    d.merge(b);
    return d.diff({});
  }

  /* ---------- 撤销管理器：每个条目 = 一个用户动作事务 ---------- */
  class UndoManager {
    constructor(doc, opts) {
      opts = opts || {};
      this.doc = doc;
      this.stack = [];
      this.redoStack = [];
      this.captureTimeout = opts.captureTimeout || 500;
      this.maxSize = opts.maxSize || 100;
      this._cur = null;
      this._last = 0;
      this._applying = false;
      this._split = false;
      var self = this;
      doc.on('tx', function (tx) { self._onTx(tx); });
    }
    _onTx(tx) {
      if (this._applying || !tx.inv.length) return;
      var now = Date.now();
      // 结构性事务（插块/删块/移动/属性/表格）不能和刚打的字并成同一个撤销单元，
      // 否则"打字 → 加粗 → 再打字"一次 Ctrl+Z 会连文字一起撤掉
      var structural = false;
      if (tx.ops) for (var i = 0; i < tx.ops.length; i++) {
        var kd = tx.ops[i].kind;
        if (kd !== 'insertText' && kd !== 'deleteText' && kd !== 'format') { structural = true; break; }
      }
      if (this._cur && !this._split && !structural && now - this._last < this.captureTimeout) {
        this._cur.inv = this._cur.inv.concat(tx.inv);
      } else {
        this._cur = { inv: tx.inv.slice() };
        this.stack.push(this._cur);
        if (this.stack.length > this.maxSize) this.stack.shift();
      }
      this._last = now;
      this._split = false;
      this.redoStack.length = 0;
    }
    // 下一个事务开启新的撤销单元（命令式操作前调用）
    capture() { this._split = true; this._cur = null; }
    clear() { this.stack.length = 0; this.redoStack.length = 0; this._cur = null; }
    canUndo() { return this.stack.length > 0; }
    canRedo() { return this.redoStack.length > 0; }
    undo() {
      if (!this.stack.length) return false;
      var item = this.stack.pop();
      this._applying = true;
      var tx = this.doc.applyInverse(item.inv);
      this._applying = false;
      this.redoStack.push({ inv: tx.inv.slice() });
      this._cur = null;
      return true;
    }
    redo() {
      if (!this.redoStack.length) return false;
      var item = this.redoStack.pop();
      this._applying = true;
      var tx = this.doc.applyInverse(item.inv);
      this._applying = false;
      this.stack.push({ inv: tx.inv.slice() });
      this._cur = null;
      return true;
    }
  }

  /* ═══════════════════════════════════════════════════════════════════════
   * Markdown 往返：块级识别（沿用 v2 规则）+ 确定性导出
   * ═══════════════════════════════════════════════════════════════════════ */
  // frontmatter 正文：raw 形如 ---\n...\n--- 时返回三条横线之间的内容，否则 null。
  // 收尾行必须是 --- 或 ...（YAML 文档结束标记）。
  function fmBody(raw) {
    var ls = String(raw == null ? '' : raw).replace(/\r/g, '').split('\n');
    if (!/^---\s*$/.test(ls[0] || '')) return null;
    for (var i = 1; i < ls.length; i++) {
      if (/^(---|\.\.\.)\s*$/.test(ls[i])) {
        var body = ls.slice(1, i).join('\n');
        // 空的 --- --- 是两条水平线，不是 frontmatter（否则会把 hr 吞成元数据）
        if (!body.trim()) return null;
        // 收尾符可能是 --- 或 ...，导出必须还原原样，否则每轮往返都在改写元数据
        return { body: body, close: ls[i].trim() };
      }
    }
    return null;
  }
  function classify(raw) {
    var nl = raw.indexOf('\n');
    var first = nl < 0 ? raw : raw.slice(0, nl);
    var m;
    // frontmatter 必须排在 hr 判定之前：否则首行 --- 被当成水平线，
    // YAML 元数据被拆成正文段落，带元数据的笔记进出一次就结构性损坏。
    if (fmBody(raw)) return { type: 'frontmatter' };
    if (/^(```|~~~)/.test(raw)) {
      m = first.match(/^(```+|~~~+)\s*(.*)$/);
      return { type: 'code', lang: (m[2] || '').trim(), fence: m[1] };
    }
    if (first.trim() && /^\s*([-*_])(\s*\1){2,}\s*$/.test(first)) return { type: 'hr' };
    if (m = first.match(/^(#{1,6})(\s+|$)(.*)$/))
      return { type: 'heading', level: m[1].length, lead: m[1].length + m[2].length };
    if (m = first.match(/^(\s*)([-*+])\s+\[( |x|X)\]\s+(.*)$/))
      return { type: 'task', indent: Math.min(3, Math.floor(m[1].length / 2)), checked: m[3] !== ' ', lead: m[0].length - m[4].length };
    if (m = first.match(/^(\s*)([-*+])\s+(.*)$/))
      return { type: 'li', ordered: false, indent: Math.min(3, Math.floor(m[1].length / 2)), lead: m[0].length - m[3].length };
    if (m = first.match(/^(\s*)(\d{1,9})([.)])\s+(.*)$/))
      return {
        type: 'li', ordered: true, indent: Math.min(3, Math.floor(m[1].length / 2)),
        lead: m[0].length - m[4].length,
        // 起始编号是语义的一部分（"接着上文编号"）：不建模会在往返里被改成 1
        start: Math.max(1, Math.min(999999999, parseInt(m[2], 10) || 1))
      };
    if (m = first.match(/^>\s?(.*)$/)) return { type: 'quote', lead: m[0].length - m[1].length };
    if (/^\|.*\|\s*$/.test(first)) {
      var second = raw.split('\n')[1] || '';
      if (/^\s*\|?[\s:|-]+\|?\s*$/.test(second) && second.indexOf('-') >= 0) return { type: 'table' };
    }
    return { type: 'p', lead: 0 };
  }
  function codeBody(raw) {
    var ls = raw.split('\n'), body = ls.slice(1);
    if (body.length && /^\s*(```+|~~~+)\s*$/.test(body[body.length - 1])) body = body.slice(0, -1);
    return body.join('\n');
  }
  function tableCells(line) {
    var s = line.trim();
    var cells = [], cur = '', i = s.charAt(0) === '|' ? 1 : 0;
    for (; i < s.length; i++) {
      if (s[i] === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue; }
      if (s[i] === '|') { cells.push(cur.trim()); cur = ''; continue; }
      cur += s[i];
    }
    // 行尾的 "|" 产生的是空尾格：只在不是尾分隔符时才收集
    if (cur.trim() !== '' || !/\|$/.test(s)) cells.push(cur.trim());
    return cells;
  }
  // 整篇 Markdown → 块 raw 列表（含引用 / 代码 / 表格的多行合并，以及段落的惰性续行）
  function parseBlocks(text) {
    var lines = String(text == null ? '' : text).replace(/\r/g, '').split('\n');
    var blocks = [], i = 0, blank = true;
    // wasBlank：本行进入时的空行状态快照（lazy 在 "blank = false" 之后调用，必须用快照而非实时值）
    function lazy(line, wasBlank) {
      if (!blocks.length || wasBlank) return false;
      var last = blocks[blocks.length - 1], lt = classify(last.raw).type;
      if (lt !== 'p' && lt !== 'li' && lt !== 'task') return false;
      var c = classify(line);
      return c.type === 'p' && c.lead === 0 && line.trim() !== '';
    }
    while (i < lines.length) {
      var line = lines[i], wasBlank = blank;
      if (!line.trim()) { i++; blank = true; continue; }
      blank = false;
      // frontmatter 整段吞下：三条横线之间允许空行与 YAML 缩进，
      // 逐行规则会把它们拆成 hr + 段落 + hr
      if (i === 0 && /^---\s*$/.test(line)) {
        var fe = -1;
        for (var fj = 1; fj < lines.length; fj++) {
          if (/^(---|\.\.\.)\s*$/.test(lines[fj])) { fe = fj; break; }
        }
        if (fe > 0) {
          blocks.push({ raw: lines.slice(0, fe + 1).join('\n') });
          i = fe + 1;
          continue;
        }
      }
      if (/^\s*(```|~~~)/.test(line)) {
        var fo = /^\s*(`{3,}|~{3,})/.exec(line);
        var fch = fo ? fo[1].charAt(0) : '`', flen = fo ? fo[1].length : 3;
        var closeRe = new RegExp('^\\s*' + (fch === '`' ? '`' : '~') + '{' + flen + ',}\\s*$');
        var buf = [line]; i++;
        while (i < lines.length && !closeRe.test(lines[i])) { buf.push(lines[i]); i++; }
        if (i < lines.length) { buf.push(lines[i]); i++; }
        blocks.push({ raw: buf.join('\n') });
        continue;
      }
      if (/^\|.*\|\s*$/.test(line)) {
        var buf2 = [line]; i++;
        while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) { buf2.push(lines[i]); i++; }
        blocks.push({ raw: buf2.join('\n') });
        continue;
      }
      if (/^>\s?/.test(line)) {
        var buf3 = [line]; i++;
        while (i < lines.length && /^>\s?/.test(lines[i])) { buf3.push(lines[i]); i++; }
        blocks.push({ raw: buf3.join('\n') });
        continue;
      }
      if (lazy(line, wasBlank)) {
        blocks[blocks.length - 1].raw += '\n' + line;
        i++;
        continue;
      }
      blocks.push({ raw: line });
      i++;
    }
    return blocks;
  }
  function stringItems(str, marks) {
    var out = [];
    for (var i = 0; i < str.length; i++) out.push({ ch: str[i], marks: marks || null });
    return out;
  }
  function quoteLines(raw) {
    return raw.split('\n').map(function (l) { return l.replace(/^>\s?/, ''); }).join('\n');
  }
  // 追加一个 Markdown 块到文档，返回新块（供下一个块作 after 锚点）
  function appendRawBlock(doc, after, raw) {
    var b = classify(raw), items;
    switch (b.type) {
      case 'code':
        return doc.insertBlock(after, null, 'code', { lang: b.lang, fence: b.fence }, stringItems(codeBody(raw)));
      case 'hr':
        return doc.insertBlock(after, null, 'hr', {}, []);
      case 'frontmatter': {
        var fb = fmBody(raw);
        return doc.insertBlock(after, null, 'frontmatter',
          { fmClose: fb && fb.close === '...' ? '...' : '---' },
          stringItems(fb ? fb.body : ''));
      }
      case 'table': {
        var lines = raw.split('\n').filter(function (l) { return l.trim(); });
        var rows = lines.map(tableCells);
        var cols = Math.max.apply(null, rows.map(function (r) { return r.length; }));
        var align = (rows[1] || []).map(function (c) {
          // 按 GFM 规则区分三种带冒号的对齐，以及"没有对齐标记"的默认列。
          // ':---' 是显式左对齐，'---' 是不带标记 —— 两者渲染等价但写法不同，
          // 必须分开存，否则往返会把 ':-' 改写成 '---'（逐字节不幂等）。
          if (/^:-+:$/.test(c)) return 'center';
          if (/^:-+$/.test(c)) return 'left';
          if (/^-+:$/.test(c)) return 'right';
          return '';
        });
        var t = doc.insertBlock(after, null, 'table', { cols: cols, align: align }, []);
        var last = null;
        for (var r = 0; r < rows.length; r++) {
          if (r === 1) continue;
          for (var c = 0; c < cols; c++) {
            last = doc.insertBlock(last, t.id, 'cell', {}, parseInlineItems((rows[r][c] || '').replace(/\\\|/g, '|')));
          }
        }
        return t;
      }
      case 'heading':
        return doc.insertBlock(after, null, 'heading', { level: b.level }, parseInlineItems(raw.slice(b.lead)));
      case 'li':
        return doc.insertBlock(after, null, 'li',
          b.ordered ? { ordered: true, indent: b.indent, start: b.start || 1 } : { ordered: false, indent: b.indent },
          parseInlineItems(raw.slice(b.lead)));
      case 'task':
        return doc.insertBlock(after, null, 'task', { checked: b.checked, indent: b.indent }, parseInlineItems(raw.slice(b.lead)));
      case 'quote':
        return doc.insertBlock(after, null, 'quote', {}, parseInlineItems(quoteLines(raw)));
      default:
        return doc.insertBlock(after, null, 'p', {}, parseInlineItems(raw));
    }
  }
  function docFromMarkdown(md, site) {
    var doc = new Doc(site);
    var raws = parseBlocks(md), prev = null;
    if (!raws.length) { doc.insertBlock(null, null, 'p', {}, []); return doc; }
    for (var i = 0; i < raws.length; i++) prev = appendRawBlock(doc, prev, raws[i].raw);
    return doc;
  }

  /* ---------- 确定性导出 ---------- */
  function escapeChar(ch, o) {
    if (ch == null) return '';
    if (o && o.code) return ch;
    if ('\\`*_~[]$@'.indexOf(ch) >= 0) return '\\' + ch;
    if (o && o.table && ch === '|') return '\\|';
    return ch;
  }
  // 链接目标 / 图片地址在 Markdown 里是 "](...)"，裸 ')' 会提前闭合链接，
  // 于是后面的内容会被当成平文/图片语法注入。这里与 parseInline 的 matchLink 对称地转义。
  function mdUrlText(u) {
    var s = String(u == null ? '' : u).replace(/\n/g, ' ');
    // 解析端 matchLink 认 \x 为字面量、并按括号配平找结尾，所以：
    //   - 出现 '(' 或 ')' 时必须逐字转义，否则会提前闭合链接、甚至造出图片语法；
    //   - 没出现括号时保持原样（否则每轮往返都会多出一层反斜杠，不幂等）。
    if (s.indexOf('(') < 0 && s.indexOf(')') < 0) return s;
    return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  }
  // alt 文本出现在 "[...]" 里：'[' ']' 必须转义，反斜杠也要加倍
  function mdAltText(a) {
    var s = String(a == null ? '' : a);
    return s.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]').replace(/\n/g, ' ');
  }
  function codeDelims(t) {
    if (t.indexOf('`') < 0) return { o: '`', c: '`' };
    var max = 0, run = 0, k;
    for (k = 0; k < t.length; k++) {
      if (t[k] === '`') { run++; if (run > max) max = run; }
      else run = 0;
    }
    var fence = '';
    for (k = 0; k < max + 1; k++) fence += '`';
    var pad = (t.charAt(0) === '`' || t.charAt(t.length - 1) === '`') ? ' ' : '';
    return { o: fence + pad, c: pad + fence };
  }
  function codeSpan(items) {
    var t = '';
    items.forEach(function (it) { t += itemText(it); });
    if (t === '') return '';
    var d = codeDelims(t);
    return d.o + t + d.c;
  }
  function openTok(k, v) {
    if (k === 'strong') return '**';
    if (k === 'em') return '*';
    if (k === 'del') return '~~';
    if (k === 'link') return '[';
    return '';
  }
  function closeTok(k, v) {
    if (k === 'strong') return '**';
    if (k === 'em') return '*';
    if (k === 'del') return '~~';
    if (k === 'link') return '](' + mdUrlText(v) + ')';
    return '';
  }
  function hasMark(marks, k) { return !!(marks && marks[k] != null && marks[k].v != null); }
  // 行内项 → Markdown。o.br：换行符的输出形式；o.table：表格单元格（转义 |）；o.code：代码块内（不转义）
  function inlineMd(items, o) {
    o = o || {};
    var spans = [], cur = null, i, it;
    for (i = 0; i < items.length; i++) {
      it = items[i];
      var sig = markSig(it.marks);
      if (!cur || cur.sig !== sig) { cur = { sig: sig, marks: it.marks, items: [] }; spans.push(cur); }
      cur.items.push(it);
    }
    var out = '', open = [];
    function closeAll() {
      while (open.length) { var x = open.pop(); out += closeTok(x.k, x.v); }
    }
    function text(items2) {
      var s = '';
      items2.forEach(function (x) {
        if (x.ch === '\n') {
          // br 输出自带硬换行标记（o.br 以空白开头，如 '  \n'）；吞掉先前累积的行尾空格避免翻倍
          if (o.br != null) {
            var trimmed = s.replace(/[ \t]+$/, '');
            var leadWs = /^[ \t]*/.exec(o.br)[0];
            s = trimmed + (o.br.slice(leadWs.length) || '\n');
            if (o.br === '  \n') s = trimmed + '  \n';
          } else s += '\n';
          return;
        }
        if (x.ch && typeof x.ch === 'object') {
          if (x.ch.kind === 'hardbreak') {
            // 硬换行 = 行尾反斜杠 + 真实换行；行内续行沿用 o.br 的行前缀（列表缩进）
            var prefix = o.br != null ? o.br.replace(/^[ \t]*/, '') : '\n';
            s = s.replace(/[ \t]+$/, '') + '\\' + prefix;
            return;
          }
          s += itemMd(x); return;
        }
        s += escapeChar(x.ch, o);
      });
      return s;
    }
    for (i = 0; i < spans.length; i++) {
      var sp = spans[i];
      if (hasMark(sp.marks, 'code')) { closeAll(); out += codeSpan(sp.items); continue; }
      var want = MARK_ORDER.filter(function (k) { return hasMark(sp.marks, k); });
      while (open.length && open.some(function (x) { return want.indexOf(x.k) < 0; })) {
        var c = open.pop();
        out += closeTok(c.k, c.v);
      }
      want.forEach(function (k) {
        if (open.some(function (x) { return x.k === k; })) return;
        var v = sp.marks[k].v;
        open.push({ k: k, v: v });
        out += openTok(k, v);
      });
      out += text(sp.items);
    }
    closeAll();
    return out;
  }
  // 行首会被误识别为块标记的文本：加反斜杠转义，保证往返无损
  function escapeLineStarts(s) {
    return s.replace(/(^|\n)(\s*)(#{1,6}\s+|>|[-*+]\s|\d{1,9}[.)]\s|([-*_])(\s*\4){2,}\s*$)/g, function (m, nl, sp, marker) {
      // 数字前缀只能转义分隔符：`\1` 不是合法 Markdown 转义（1 不在可转义字符集里），
      // 会被当字面量 `\1` 留着，于是每存一次就多一根反斜杠。
      var om = /^(\d{1,9})([.)])(\s)$/.exec(marker);
      if (om) return nl + sp + om[1] + '\\' + om[2] + om[3];
      return nl + sp + '\\' + marker;
    });
  }
  function blockMd(doc, b, num) {
    var items = doc.aliveItems(b), t = doc.type(b), indent = Math.max(0, Math.min(3, +doc.prop(b, 'indent', 0) || 0)), pad = '';
    while (pad.length < indent * 2) pad += '  ';
    switch (t) {
      case 'heading': {
        var lv = Math.max(1, Math.min(6, (+doc.prop(b, 'level', 1) | 0) || 1));
        return '#'.repeat(lv) + ' ' + inlineMd(items, { br: '\n' });
      }
      case 'li':
        return pad + (doc.prop(b, 'ordered', false) ? num + '. ' : '- ') + inlineMd(items, { br: '\n' + pad });
      case 'task':
        return pad + '- [' + (doc.prop(b, 'checked', false) ? 'x' : ' ') + '] ' + inlineMd(items, { br: '\n' + pad });
      case 'quote':
        return '> ' + inlineMd(items, { br: '\n> ' });
      case 'code': {
        var body = doc.textOf(b);
        // 围栏长度必须严格大于内容里最长的反引号串，否则闭合判定会提前收尾
        // （内容含一行 ``` 的代码块会被切成好几个空块，内容直接丢）
        var max = 0, run = 0, k;
        for (k = 0; k < body.length; k++) { if (body[k] === '`') { run++; if (run > max) max = run; } else run = 0; }
        var f0 = doc.prop(b, 'fence', '');
        var fence = (typeof f0 === 'string' && f0.length >= 3 && /^`+$/.test(f0)) ? f0 : '```';
        while (fence.length <= max) fence += '`';
        var lang = String(doc.prop(b, 'lang', '') || '').replace(/\n/g, ' ').replace(/`/g, '');
        return fence + lang + '\n' + body + '\n' + fence;
      }
      case 'frontmatter': {
        // 原样还原（含收尾符 --- 或 ...），不做任何转义：
        // 元数据要能被 Obsidian / Hugo 之类原封不动读回
        var fc = doc.prop(b, 'fmClose', '---');
        return '---\n' + doc.textOf(b) + '\n' + (fc === '...' ? '...' : '---');
      }
      case 'hr':
        return '---';
      case 'table': {
        var cols = Math.max(1, Math.min(64, doc.prop(b, 'cols', 1) | 0));
        var align = doc.prop(b, 'align', null) || [];
        var cells = doc.order(b.id).filter(doc.alive.bind(doc));
        var al = [];
        for (var c = 0; c < cols; c++) {
          al.push(align[c] === 'center' ? ':-:' : align[c] === 'right' ? '-:' : align[c] === 'left' ? ':---' : '---');
        }
        var delim = '| ' + al.join(' | ') + ' |';
        // 先按 cols 切行，再把多出来的单元格放进最后一行 —— 绝不因缺格而错位，
        // 也不丢单元格（旧实现用 cells[r*cols+c] 取模，少一格就整行挪位）
        var rows = [];
        for (var i0 = 0; i0 < cells.length; i0 += cols) rows.push(cells.slice(i0, i0 + cols));
        if (!rows.length) rows.push([]);
        var lines = [];
        for (var r = 0; r < rows.length; r++) {
          var row = [];
          for (var c2 = 0; c2 < cols; c2++) {
            var cell = rows[r][c2];
            row.push(cell ? inlineMd(doc.aliveItems(cell), { table: 1, br: ' ' }) : '');
          }
          lines.push('| ' + row.join(' | ') + ' |');
          if (r === 0) lines.push(delim); // 表头之下插入对齐分隔行
        }
        return lines.join('\n');
      }
      default:
        return escapeLineStarts(inlineMd(items, { br: '\n' }));
    }
  }
  function docToMarkdown(doc) {
    var roots = doc.rootBlocks(), parts = [], counters = {};
    var isList = function (x) { return x === 'li' || x === 'task'; };
    for (var i = 0; i < roots.length; i++) {
      var b = roots[i], t = doc.type(b), pt = i > 0 ? doc.type(roots[i - 1]) : null;
      if (i > 0 && !isList(pt)) counters = {};
      var num = 1;
      if (isList(t)) {
        var ind = doc.prop(b, 'indent', 0);
        Object.keys(counters).forEach(function (k) { if (+k > ind) delete counters[k]; });
        // 本层还没开始计数 → 以块自带 start 为基准（`3. c` 导出仍是 3）
        if (!counters[ind]) counters[ind] = Math.max(1, +doc.prop(b, 'start', 1) || 1) - 1;
        counters[ind] += 1;
        num = counters[ind];
      }
      if (i > 0) parts.push(isList(t) && isList(pt) ? '\n' : '\n\n');
      parts.push(blockMd(doc, b, num));
    }
    return parts.join('');
  }

  function vecCovers(sv, ack) {
    if (!sv) return true;
    for (var s in sv) if (sv[s] > ((ack && ack[s]) || 0)) return false;
    return true;
  }
  // 所有 site 都确认到的最小向量；未被任何向量覆盖的 site 记 0（= 未确认，不能回收）
  function minVector(vectors) {
    var out = {}, sites = {}, i, s;
    for (i = 0; i < vectors.length; i++) for (s in (vectors[i] || {})) sites[s] = 1;
    for (s in sites) {
      var m = Infinity;
      for (i = 0; i < vectors.length; i++) {
        var v = (vectors[i] || {})[s] || 0;
        if (v < m) m = v;
      }
      out[s] = m === Infinity ? 0 : m;
    }
    return out;
  }

  function MemoryStore() { this.snaps = {}; this.metas = {}; this.pends = {}; this.seq = 0; }
  MemoryStore.prototype.loadMeta = function (n) { return Promise.resolve(this.metas[n] || null); };
  MemoryStore.prototype.saveMeta = function (n, m) { this.metas[n] = m; return Promise.resolve(); };
  MemoryStore.prototype.loadSnapshot = function (n) { return Promise.resolve(this.snaps[n] || null); };
  MemoryStore.prototype.saveSnapshot = function (n, u) { this.snaps[n] = u; return Promise.resolve(); };
  MemoryStore.prototype.appendUpdate = function (n, u, sv) {
    var s = ++this.seq;
    (this.pends[n] || (this.pends[n] = [])).push({ seq: s, update: u, sv: sv || null });
    return Promise.resolve(s);
  };
  MemoryStore.prototype.pending = function (n) { return Promise.resolve((this.pends[n] || []).slice()); };
  MemoryStore.prototype.ack = function (n, sv) {
    var list = this.pends[n] || [];
    this.pends[n] = list.filter(function (e) { return !vecCovers(e.sv, sv); });
    return Promise.resolve();
  };

  function IndexedDBJournal(name) {
    this.name = name || 'ruisi-editor-journal';
    this._db = null;
  }
  IndexedDBJournal.prototype._open = function () {
    var self = this;
    if (this._db) return Promise.resolve(this._db);
    return new Promise(function (resolve, reject) {
      if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB 不可用')); return; }
      var req = indexedDB.open(self.name, 2);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains('entries')) db.createObjectStore('entries', { autoIncrement: true });
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      };
      req.onsuccess = function () { self._db = req.result; resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  };
  IndexedDBJournal.prototype._tx = function (store, mode, fn) {
    return this._open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(store, mode), out;
        var req = fn(tx.objectStore(store));
        if (req) req.onsuccess = function () { out = req.result; };
        tx.oncomplete = function () { resolve(out); };
        tx.onerror = function () { reject(tx.error); };
        tx.onabort = function () { reject(tx.error); };
      });
    });
  };
  IndexedDBJournal.prototype._get = function (k) {
    return this._tx('kv', 'readonly', function (st) { return st.get(k); }).then(function (v) { return v === undefined ? null : v; });
  };
  IndexedDBJournal.prototype._put = function (k, v) {
    return this._tx('kv', 'readwrite', function (st) { return st.put(v, k); });
  };
  IndexedDBJournal.prototype.loadMeta = function (n) { return this._get('meta:' + n); };
  IndexedDBJournal.prototype.saveMeta = function (n, m) { return this._put('meta:' + n, m); };
  IndexedDBJournal.prototype.loadSnapshot = function (n) { return this._get('snap:' + n); };
  IndexedDBJournal.prototype.saveSnapshot = function (n, u) { return this._put('snap:' + n, u); };
  IndexedDBJournal.prototype.appendUpdate = function (n, u, sv) {
    var key = 'u:' + n;
    return this._tx('entries', 'readwrite', function (st) { return st.add({ key: key, update: u, sv: sv || null, t: Date.now() }); });
  };
  IndexedDBJournal.prototype.pending = function (n) {
    var key = 'u:' + n;
    return this._tx('entries', 'readonly', function (st) { return st.getAll(); }).then(function (all) {
      var out = [];
      (all || []).forEach(function (e, i) { if (e && e.key === key) out.push({ seq: i, update: e.update, sv: e.sv }); });
      return out;
    });
  };
  IndexedDBJournal.prototype.ack = function (n, sv) {
    var key = 'u:' + n, self = this;
    return this._tx('entries', 'readonly', function (st) { return st.getAll(); }).then(function (all) {
      var drop = [];
      (all || []).forEach(function (e, i) {
        if (e && e.key === key && vecCovers(e.sv, sv)) drop.push(i);
      });
      if (!drop.length) return null;
      return self._open().then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction('entries', 'readwrite'), st = tx.objectStore('entries');
          // getAll 的数组下标并不是 key：按 key 游标删除
          var req = st.openCursor();
          req.onsuccess = function () {
            var cur = req.result;
            if (!cur) return;
            if (cur.value && cur.value.key === key && vecCovers(cur.value.sv, sv)) cur.delete();
            cur.continue();
          };
          tx.oncomplete = function () { resolve(); };
          tx.onerror = function () { reject(tx.error); };
        });
      });
    });
  };
  // 兼容旧名
  var IndexedDBStore = IndexedDBJournal;

  /* ---------- Node 文件存储：原子写（tmp + rename），零依赖 ---------- */
  function noteKey(note) {
    var s = String(note == null ? 'default' : note), h = 0;
    for (var i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) | 0; }
    return s.replace(/[^\w.-]+/g, '_').slice(0, 64) + '-' + (h >>> 0).toString(36);
  }
  function NodeFileStore(dir) {
    this.dir = dir || ('.ruisi-store');
    this._fs = null;
  }
  NodeFileStore.prototype._m = function () {
    if (this._fs) return this._fs;
    if (typeof require !== 'function') throw new Error('NodeFileStore 仅可在 Node 环境使用');
    this._fs = require('fs');
    try { this._fs.mkdirSync(this.dir, { recursive: true }); } catch (e) {}
    return this._fs;
  };
  NodeFileStore.prototype._path = function (note, kind) {
    return this.dir.replace(/[\\/]+$/, '') + '/' + kind + '-' + noteKey(note) + '.json';
  };
  NodeFileStore.prototype._read = function (p, dflt) {
    try { return JSON.parse(this._m().readFileSync(p, 'utf8')); } catch (e) { return dflt; }
  };
  NodeFileStore.prototype._write = function (p, obj) {
    var fs = this._m(), tmp = p + '.' + process.pid + '.' + Date.now().toString(36) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj));
    fs.renameSync(tmp, p);
  };
  NodeFileStore.prototype.loadMeta = function (n) {
    try { return Promise.resolve(this._read(this._path(n, 'meta'), null)); } catch (e) { return Promise.resolve(null); }
  };
  NodeFileStore.prototype.saveMeta = function (n, m) {
    try { this._write(this._path(n, 'meta'), m); return Promise.resolve(); } catch (e) { return Promise.reject(e); }
  };
  NodeFileStore.prototype.loadSnapshot = function (n) {
    try { return Promise.resolve(this._read(this._path(n, 'snap'), null)); } catch (e) { return Promise.resolve(null); }
  };
  NodeFileStore.prototype.saveSnapshot = function (n, u) {
    try { this._write(this._path(n, 'snap'), u); return Promise.resolve(); } catch (e) { return Promise.reject(e); }
  };
  NodeFileStore.prototype.appendUpdate = function (n, u, sv) {
    try {
      var p = this._path(n, 'pending'), list = this._read(p, []);
      list.push({ seq: list.length + 1, t: Date.now(), update: u, sv: sv || null });
      this._write(p, list);
      return Promise.resolve(list.length);
    } catch (e) { return Promise.reject(e); }
  };
  NodeFileStore.prototype.pending = function (n) {
    try { return Promise.resolve(this._read(this._path(n, 'pending'), [])); } catch (e) { return Promise.resolve([]); }
  };
  NodeFileStore.prototype.ack = function (n, sv) {
    try {
      var p = this._path(n, 'pending'), list = this._read(p, []);
      var keep = list.filter(function (e) { return !vecCovers(e.sv, sv); });
      if (keep.length !== list.length) this._write(p, keep);
      return Promise.resolve();
    } catch (e) { return Promise.reject(e); }
  };

  /* ═══════════════════════════════════════════════════════════════════════
   * SyncClient：hello 握手（protocol 校验）→ diff → update → ack
   *   消息：{ t:'hello', protocol, site, sv, note, name, color }
   *         { t:'update', update } / { t:'ack', sv } / { t:'cursor', cursor }
   *         { t:'peer'|'bye' }（awareness）/ { t:'protocol-mismatch', need }
   *   协议不匹配 = 终态：不再重连、不再静默解析新格式
   * ═══════════════════════════════════════════════════════════════════════ */
  function SyncClient(doc, opts) {
    opts = opts || {};
    this.doc = doc;
    this.url = opts.url;
    this.noteId = opts.noteId || 'default';
    this.token = opts.token || '';
    this.name = opts.name || '';
    this.color = opts.color || '#A8452E';
    this.autoConnect = opts.autoConnect !== false;
    this.protocol = opts.protocol || PROTOCOL;
    this._ws = null;
    this._peers = new Map();
    this._cbs = {};
    this._reopenT = null;
    this._delay = 800;
    this._closed = false;
    this._fatal = false;
    this._lastSv = null;
    this._seed = opts.seed != null ? String(opts.seed) : null;   // 房间为空时才播种的初始内容
    this.store = null;
    var self = this;
    doc.on('change', function () {
      // 合并远端 update 引起的 change 不得回发（否则每次收到都多一个来回）
      if (self._suppress) { if (self._cbs.change) self._cbs.change(); return; }
      if (self._ws && self._ws.readyState === 1) self._flush();
      if (self._cbs.change) self._cbs.change();
    });
  }
  SyncClient.prototype.on = function (ev, fn) { this._cbs[ev] = fn; return this; };
  SyncClient.prototype.attachStore = function (store, noteId) {
    this.store = store || null;
    if (noteId) this.noteId = noteId;
    return this;
  };
  // 本地增量：发出去的同时写 journal（未确认），ack 后裁剪
  SyncClient.prototype._flush = function () {
    var u = this.doc.diff(this._lastSv || {});
    if (!u.blocks.length) return;
    // 没连上就只写 journal、不推进 _lastSv：否则重连后 hello 里报的 sv
    // 会让服务端以为这段内容已经收到，实际从未出过浏览器。
    if (!this._send({ t: 'update', update: u })) {
      this._queueJournal(u);
      return;
    }
    this._lastSv = this.doc.stateVector();
    this._queueJournal(u);
  };
  // journal 写入失败不能静默：异步 reject 也要兜住，并把水位退回，
  // 让下一轮 _flush 重新发送（宁可重发，不可丢）。
  SyncClient.prototype._queueJournal = function (u) {
    if (!this.store || !this.store.appendUpdate) return;
    var self = this;
    try {
      var ret = this.store.appendUpdate(this.noteId, u, this._lastSv);
      if (ret && typeof ret.then === 'function') {
        ret.then(null, function () { self._lastSv = null; });
      }
    } catch (e) { this._lastSv = null; }
  };
  SyncClient.prototype.connect = function () {
    var self = this;
    if (typeof WebSocket === 'undefined') return;
    if (this._fatal) return;
    if (this._ws) { try { this._ws.close(); } catch (e) {} }
    var proto = this.token ? ['rs.' + this.token] : [];
    var ws;
    try { ws = new WebSocket(this.url, proto); } catch (e) { return this._scheduleReopen(); }
    this._ws = ws;
    this._closed = false;
    ws.onopen = function () {
      self._delay = 800;
      self._send({
        t: 'hello', protocol: self.protocol, site: self.doc.site, sv: self.doc.stateVector(),
        note: self.noteId, name: self.name, color: self.color
      });
      if (self._cbs.open) self._cbs.open();
    };
    ws.onmessage = function (ev) {
      var msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      self._onMsg(msg);
    };
    ws.onclose = function () {
      if (self._cbs.close) self._cbs.close();
      if (!self._closed && !self._fatal) self._scheduleReopen();
    };
    ws.onerror = function () { if (self._cbs.error) self._cbs.error(); };
  };
  SyncClient.prototype.disconnect = function () {
    this._closed = true;
    clearTimeout(this._reopenT);
    if (this._ws) { try { this._ws.close(); } catch (e) {} }
    this._ws = null;
    this._peers.clear();
  };
  SyncClient.prototype._scheduleReopen = function () {
    var self = this;
    if (this._closed || this._fatal) return;
    clearTimeout(this._reopenT);
    var wait = this._delay + Math.floor(Math.random() * 400);
    this._delay = Math.min(this._delay * 2, 30000);
    this._reopenT = setTimeout(function () { self.connect(); }, wait);
  };
  SyncClient.prototype._send = function (obj) {
    if (!this._ws || this._ws.readyState !== 1) return false;
    try { this._ws.send(JSON.stringify(obj)); return true; } catch (e) { return false; }
  };
  SyncClient.prototype._emitPeers = function () { if (this._cbs.peers) this._cbs.peers(this.getPeers()); };
  SyncClient.prototype._onMsg = function (msg) {
    var self = this;
    switch (msg.t) {
      case 'hello': {
        // 服务端告知自己的 sv。房间为空 = 我是第一份内容，用本地 value 播种；
        // 房间已有内容 = 服务端为准，绝不把本地同文本再插一遍（否则同文不同 id，正文翻倍）
        var sv = msg.sv || {};
        var roomEmpty = Object.keys(sv).length === 0;
        var maySeed = msg.first !== false;          // 老服务端不带 first 时按房间空判断
        if (roomEmpty && maySeed && this._seed != null) {
          this._suppress = (this._suppress || 0) + 1;
          this.doc.replaceAll(this._seed);
          this._suppress--;
          this._seed = null;
          this._lastSv = {};
          this._flush();
        } else {
          this._seed = null;
          var d0 = this.doc.diff(sv);
          if (d0.blocks.length) {
            this._send({ t: 'update', update: d0 });
            if (this.store && this.store.appendUpdate) {
              try { this.store.appendUpdate(this.noteId, d0, this.doc.stateVector()); } catch (e) {}
            }
          }
          this._lastSv = this.doc.stateVector();
        }
        if (this._cbs.synced) this._cbs.synced();
        break;
      }
      case 'update':
        this._suppress = (this._suppress || 0) + 1;
        try { this.doc.merge(msg.update); }
        catch (e) {
          this._suppress--;
          if (console.error) console.error('[RuisiEditor] update rejected: ' + e.message);
          return;
        }
        this._suppress--;
        this._lastSv = this.doc.stateVector();
        this._send({ t: 'ack', sv: this._lastSv });
        break;
      case 'diff':
        this._send({ t: 'update', update: this.doc.diff(msg.sv || {}) });
        break;
      case 'ack':
        if (msg.sv) {
          this._lastSv = msg.sv;
          if (this.store && this.store.ack) { try { this.store.ack(this.noteId, msg.sv); } catch (e) {} }
          if (this._cbs.ack) this._cbs.ack(msg.sv);
        }
        break;
      case 'protocol-mismatch':
        this._fatal = true;
        this._closed = true;
        clearTimeout(this._reopenT);
        if (this._cbs.protocol) this._cbs.protocol(msg);
        try { if (this._ws) this._ws.close(); } catch (e) {}
        break;
      case 'error':
        if (console.warn) console.warn('[RuisiEditor] server:', msg.message);
        if (this._cbs.error) this._cbs.error(new Error(msg.message || 'server error'));
        break;
      case 'peer':
        if (msg.site) {
          this._peers.set(msg.site, { name: msg.name || '', color: msg.color || '', cursor: null });
          this._emitPeers();
        }
        break;
      case 'cursor':
        if (msg.site) {
          var p = this._peers.get(msg.site) || { name: msg.name || '', color: msg.color || '' };
          p.cursor = msg.cursor || null;
          p.name = msg.name || p.name;
          p.color = msg.color || p.color;
          this._peers.set(msg.site, p);
          this._emitPeers();
        }
        break;
      case 'bye':
        if (msg.site && this._peers.has(msg.site)) { this._peers.delete(msg.site); this._emitPeers(); }
        break;
    }
  };
  // cursor 用 Anchor（{ blockId, left, idx }），不是数字 offset
  SyncClient.prototype.sendCursor = function (cursor) {
    this._send({ t: 'cursor', site: this.doc.site, name: this.name, color: this.color, cursor: cursor || null });
  };
  SyncClient.prototype.getPeers = function () {
    var out = [];
    this._peers.forEach(function (p, site) { out.push({ site: site, name: p.name, color: p.color, cursor: p.cursor }); });
    return out;
  };
  SyncClient.prototype.status = function () {
    if (this._fatal) return 'fatal';
    if (!this._ws) return 'off';
    if (this._ws.readyState === 1) return 'ok';
    return 'busy';
  };

  /* ═══════════════════════════════════════════════════════════════════════
   * RuisiEditor：视图装配（v2 构造方式不变）
   * ═══════════════════════════════════════════════════════════════════════ */
  function selfTest() {
    var failures = [];
    function assert(cond, name) { if (!cond) failures.push(name); }
    var rnd = prng(0x9e3779b9);
    function ri(n) { return Math.floor(rnd() * n); }
    function pick(arr) { return arr[ri(arr.length)]; }
    var CHS = 'abcAB ' .split('');
    function randStr(n) { var s = ''; for (var i = 0; i < n; i++) s += pick(CHS); return s; }

    // 1. 随机编辑收敛 + 幂等 + 撤销
    for (var round = 0; round < 8; round++) {
      var a = docFromMarkdown(randStr(6) + '\n\n' + randStr(4), 'A' + round);
      var b = new Doc('B' + round);
      b.merge(a.diff({}));
      for (var step = 0; step < 12; step++) {
        var da = ri(2) === 0 ? a : b;
        var roots = da.rootBlocks();
        var blk = roots.length ? roots[ri(roots.length)] : da.ensureParagraph();
        var len = da.aliveItems(blk).length;
        var op = ri(4);
        da.transact(function () {
          if (op === 0 && len) da.remove(blk, ri(len), ri(len) + 1);
          else if (op === 1) da.insertString(blk, ri(len + 1), randStr(ri(4) + 1));
          else if (op === 2) { da.setProp(blk.id, 'type', pick(['p', 'heading', 'quote', 'li'])); if (rnd() < 0.5) da.setProp(blk.id, 'level', ri(3) + 1); }
          else if (op === 3 && roots.length > 1) { var from = roots[ri(roots.length)]; var to = roots[ri(roots.length)]; da.moveAfter(from.id, to.id); }
        });
        a.merge(b.diff(a.stateVector()));
        b.merge(a.diff(b.stateVector()));
      }
      a.merge(b.diff(a.stateVector())); b.merge(a.diff(b.stateVector()));
      assert(a.toMarkdown() === b.toMarkdown(), 'converge r' + round);
      assert(a.hash() === b.hash(), 'hash r' + round);
      // 幂等
      a.merge(b.diff(a.stateVector()));
      assert(a.hash() === b.hash(), 'idempotent r' + round);
    }
    // 2. Markdown 往返
    var samples = [
      '# H1\n\np **b** *i* `c` ~~d~~ [l](u) ![img](i.png)\n\n- a\n  - b\n- [x] c\n\n> q\n\n```js\nx\n```\n\n| a | b |\n| --- | :-: |\n| 1 \\| 2 | 3 |\n\n---\n',
      'text\nmore text\n',
      '$x^2$ [[wl]] @someone\n'
    ];
    for (var s = 0; s < samples.length; s++) {
      var d1 = docFromMarkdown(samples[s], 'S' + s);
      var out = docToMarkdown(d1);
      var out2 = docToMarkdown(docFromMarkdown(out, 'T' + s));
      assert(out === out2, 'roundtrip s' + s + ' got ' + JSON.stringify(out.slice(0, 40)));
    }
    // 3. 撤销链
    var u = docFromMarkdown('abc', 'U');
    var um = new UndoManager(u, { captureTimeout: 0 });
    var ub = u.rootBlocks()[0];
    u.transact(function () { u.insertString(ub, 0, 'X'); });
    um.capture();
    u.transact(function () { u.insertString(ub, 3, 'Y'); });
    um.capture();
    var before = u.toMarkdown();
    um.undo();
    assert(u.toMarkdown() !== before, 'undo changed');
    um.redo();
    assert(u.toMarkdown() === before, 'redo restored');
    // 4. 环裁决一致性
    var c1 = new Doc('C1'), c2 = new Doc('C2');
    var n1 = c1.insertBlock(null, null, 'p', {}, []);
    var n2 = c1.insertBlock(n1.id, null, 'p', {}, []);
    var n3 = c1.insertBlock(n2.id, null, 'p', {}, []);
    c1.transact(function () { c1.moveAfter(n1.id, n3.id); }); // 环 n1→n2→n3→n1
    c2.merge(c1.diff({}));
    assert(JSON.stringify(c1.rootBlocks().map(function (x) { return keyOf(x.id); })) ===
           JSON.stringify(c2.rootBlocks().map(function (x) { return keyOf(x.id); })), 'cycle consistent');
    assert(c1.rootBlocks().length === 3, 'cycle no loss');
    // 5. 快照回收后 tombstone 仍保持顺序
    var k = docFromMarkdown('kk', 'K');
    var kb = k.rootBlocks()[0];
    k.transact(function () { k.remove(kb, 0, 2); });
    var snap = k.snapshot();
    var k2 = new Doc('K2');
    k2.merge(snap);
    assert(k2.textOf(k2.rootBlocks()[0]) === '', 'snapshot tombstone');
    // 6. 并发同位插入次序一致
    var p1 = docFromMarkdown('m', 'P1'), p2 = new Doc('P2');
    p2.merge(p1.diff({}));
    var pb1 = p1.rootBlocks()[0], pb2 = p2.rootBlocks()[0];
    p1.transact(function () { p1.insertString(pb1, 0, 'aaa'); });
    p2.transact(function () { p2.insertString(pb2, 0, 'bbb'); });
    var u1 = p1.diff(p2.stateVector()), u2 = p2.diff(p1.stateVector());
    p1.merge(u2); p2.merge(u1);
    assert(p1.toMarkdown() === p2.toMarkdown(), 'concurrent insert order');

    return { ok: failures.length === 0, failures: failures };
  }

  /* ================= 会话装配：freshDoc / makeSession 共用逻辑 ================= */
  // 从 localStorage 恢复 site/clock，避免刷新后换 site 产生分叉
  function freshDoc(storageKey) {
    var d = new Doc();
    try {
      if (typeof localStorage !== 'undefined' && storageKey) {
        var id = JSON.parse(localStorage.getItem(storageKey) || 'null');
        if (id && id.site) { d.site = id.site; if (id.clock > d.clock) d.clock = id.clock; }
      }
    } catch (e) {}
    return d;
  }
  // 创建一个协作会话：Doc + SyncClient + UndoManager + 统一事件接线
  // opts: { url, noteId, name, color, token, store, onSession, onEvent, hooks, storageKey }
  //   hooks 形如 window.RuisiSheetCollab / RuisiMindmapCollab：{ token, store, onSession }
  function createCollabSession(opts) {
    opts = opts || {};
    var hooks = opts.hooks || {};
    var d = opts.doc || freshDoc(opts.storageKey);
    var scOpts = {
      url: opts.url, noteId: opts.noteId || 'default',
      name: opts.name, color: opts.color, autoConnect: !!opts.autoConnect
    };
    if (hooks.token && !scOpts.token) scOpts.token = hooks.token;
    if (opts.token) scOpts.token = opts.token;
    var sc = new SyncClient(d, scOpts);
    if (hooks.store && typeof sc.attachStore === 'function') {
      try { sc.attachStore(hooks.store, scOpts.noteId); } catch (e) {}
    }
    var um = new UndoManager(d);
    var sess = { doc: d, sync: sc, um: um, noteId: scOpts.noteId };
    if (hooks.onSession) { try { hooks.onSession(sess); } catch (e) {} }
    return sess;
  }

  /* ================= 出口 ================= */
  return {
    freshDoc: freshDoc,
    createCollabSession: createCollabSession,
    Doc: Doc,
    UndoManager: UndoManager,
    SyncClient: SyncClient,
    MemoryStore: MemoryStore,
    MemoryJournal: MemoryStore,
    IndexedDBJournal: IndexedDBJournal,
    IndexedDBStore: IndexedDBStore,
    NodeFileStore: NodeFileStore,
    minVector: minVector,
    vecCovers: vecCovers,
    mergeUpdates: mergeUpdates,
    fromMarkdown: function (md, site) { return docFromMarkdown(md, site); },
    toMarkdown: function (doc) { return docToMarkdown(doc); },
    selfTest: selfTest,
    PROTOCOL: PROTOCOL,
    VERSION: VERSION,
    // 内部工具（编辑器 UI 共用；不属于稳定公共契约，仅供同仓库复用）
    kernel: {
      esc: esc,
      bidSel: bidSel,
      cssEsc: cssEsc,
      safeUrl: safeUrl,
      decodeEntities: decodeEntities,
      randomSite: randomSite,
      prng: prng,
      stableStringify: stableStringify,
      keyOf: keyOf,
      gid: gid,
      itemText: itemText,
      itemVis: itemVis,
      itemsVis: itemsVis,
      isAtomItem: isAtomItem,
      hasMark: hasMark,
      atomSpanClass: atomSpanClass,
      itemMd: itemMd,
      markSig: markSig,
      blockMd: blockMd,
      inlineMd: inlineMd,
      registerInlineKind: registerInlineKind,
      INLINE_KINDS: INLINE_KINDS
    }
  };
}));
