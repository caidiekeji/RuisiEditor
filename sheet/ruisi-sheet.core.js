/*!
 * ruisi-sheet.core.js — Ruisi Sheet 领域核心（Pattern 层，零 DOM 依赖，可独立单测）
 *
 * 职责边界：
 *   - 公式求值：createFormulaEngine({ rows, cols, getRaw }) → 求值器
 *     getRaw(r, c) 由宿主注入（UI 里读 CRDT 块文本，测试里读二维数组），
 *     引擎本身不感知数据存储方式 —— 这是它可被单测的原因。
 *   - 数字格式化：fmtNumber / thousands
 *   - 引用改写：rewriteFormulaRefs(f, dr, dc)（填充/粘贴时的相对引用偏移）
 *   - 坐标/词法工具：colName / colIdx / parseCriteria
 * 禁止出现：document / window / CRDT 类型 —— 违反即职责越界（DOMParser 仅用于 xlsx 导入，属已知例外）。
 */
(function (root) {
  'use strict';

  /* ═══════════ 基础常量与坐标工具 ═══════════ */
  var NUM_RE = /^-?\d+(\.\d+)?$/;
  var CMP_OPS = ['=', '<>', '<=', '>=', '<', '>'];

  function colName(c) {   // 支持 AA..ZZ（超过 26 列）
    var s = '', n = c + 1;
    while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
    return s;
  }
  function colIdx(letters) {
    var n = 0;
    for (var i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
    return n - 1;
  }
  function coordName(r, c) { return colName(c) + (r + 1); }

  /* ═══════════ 数字格式化 ═══════════ */
  function fmtNum(v) {
    if (!isFinite(v)) return '#NUM!';
    if (Number.isInteger(v) || Math.abs(v) >= 1e15) return String(v);
    return String(parseFloat(v.toPrecision(12)));
  }
  function thousands(s) {
    var neg = s.charAt(0) === '-';
    if (neg) s = s.slice(1);
    var i = s.indexOf('.');
    var ip = i < 0 ? s : s.slice(0, i), fp = i < 0 ? '' : s.slice(i);
    ip = ip.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + ip + fp;
  }
  /* 自定义格式码（Excel/WPS 常用子集）：0.00 / #,##0 / 0.0% / ¥#,##0.00 / yyyy-mm-dd / hh:mm 等。
   * 含 0 或 # 按数字格式处理，否则含日期时间字母按日期格式处理；支持 ; 分隔正/负/零节与引号字面量。 */
  function fmtPattern(v, pat) {
    if (v === true || v === false) v = v ? 1 : 0;
    var s = String(pat == null ? '' : pat);
    if (!s) return fmtNum(v);
    if (/[0#]/.test(s)) {
      if (typeof v !== 'number') {
        if (v === '' || v == null) return '';
        if (!NUM_RE.test(String(v).trim())) return String(v);
        v = parseFloat(v);
      }
      if (!isFinite(v)) return '#NUM!';
      var secs = s.split(';');
      var sec = secs[0], negSec = secs.length > 1 ? secs[1] : null;
      var isNeg = v < 0, num = Math.abs(v);
      if (isNeg && negSec != null) sec = negSec;
      var lits = [];
      sec = sec.replace(/"([^"]*)"|'([^']*)'/g, function (_, a, b) { lits.push(a != null ? a : b); return '\u0001' + (lits.length - 1) + '\u0001'; });
      sec = sec.replace(/\\(.)/g, function (_, c) { lits.push(c); return '\u0001' + (lits.length - 1) + '\u0001'; });
      if (sec.indexOf('%') >= 0) num *= 100;
      var m = /[0#][0#,]*(\.[0#]+)?/.exec(sec);
      if (!m) return String(v);
      var ph = m[0], intPh = ph.split('.')[0];
      var decPh = ph.indexOf('.') >= 0 ? ph.split('.')[1] : '';
      var dec = decPh.length;
      var group = intPh.indexOf(',') >= 0;
      var minInt = (intPh.match(/0/g) || []).length;
      var fixed = num.toFixed(dec), parts = fixed.split('.');
      var ip = parts[0], fp = parts[1] || '';
      if (group) ip = ip.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      if (minInt === 0 && ip === '0') ip = '';
      var text = ip + (dec > 0 ? '.' + fp : '');
      function restore(x) { return x.replace(/\u0001(\d+)\u0001/g, function (_, i) { return lits[+i]; }); }
      var pre = restore(sec.slice(0, m.index)), post = restore(sec.slice(m.index + ph.length));
      var body = pre + text + post;
      if (isNeg && negSec == null) body = '-' + body;
      return body;
    }
    if (/[ymdhs]/i.test(s)) return fmtDate(Number(v), s);
    return fmtNum(v);
  }
  function fmtNumber(v, f) {
    if (typeof f === 'string') return fmtPattern(v, f);
    if (!f || typeof f !== 'object') {
      if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
      return fmtNum(v);
    }
    var dec = typeof f.dec === 'number' ? Math.max(0, Math.min(10, f.dec)) : null;
    if (f.mode === 'custom') return fmtPattern(v, f.pat);
    if (f.mode === 'date') return fmtDate(v, f.pat);
    if (f.mode === 'pct') return thousands((v * 100).toFixed(dec == null ? 0 : dec)) + '%';
    if (f.mode === 'cur') return '¥' + thousands(v.toFixed(dec == null ? 2 : dec));
    if (dec != null) return thousands(v.toFixed(dec));
    return fmtNum(v);
  }

  /* ═══════════ 日期时间（Excel 1900 序列号体系） ═══════════
   * 序列号 = 距 1899-12-30 的天数；61 以上与 Excel 完全一致，
   * 61 以下按 Excel 的虚构闰日（序列 60 = 1900-02-29）对齐。
   * NOW()/TODAY() 产出的就是序列号，再用 fmt.mode='date' 显示。 */
  var DATE_EPOCH = Date.UTC(1899, 11, 30);
  /* Excel 1900 日期系统对齐：序列号 60 是虚构的 1900-02-29，1 = 1900-01-01。
   * 因此 61 以下序列号按真实日历换算时整体 +1 天（序列 1 → 1900-01-01）。 */
  function serialToDate(n) {
    var days = n < 61 ? n + 1 : n;
    return new Date(DATE_EPOCH + Math.round(days * 86400000));
  }
  function dateToSerial(d) {
    var days = (d.getTime() - DATE_EPOCH) / 86400000;
    return days < 61 ? days - 1 : days;
  }
  function fmtDate(v, pat) {
    if (!isFinite(v)) return '#NUM!';
    var y, mo, da, hh, mi, ss;
    if (Math.floor(v) === 60) {           // Excel 虚构的 1900-02-29
      y = 1900; mo = 2; da = 29;
      var sec60 = Math.round((v - 60) * 86400);
      hh = Math.floor(sec60 / 3600) % 24; mi = Math.floor(sec60 / 60) % 60; ss = sec60 % 60;
    } else {
      var d = serialToDate(v);
      y = d.getUTCFullYear(); mo = d.getUTCMonth() + 1; da = d.getUTCDate();
      hh = d.getUTCHours(); mi = d.getUTCMinutes(); ss = d.getUTCSeconds();
    }
    function z(x, w) { x = String(x); while (x.length < w) x = '0' + x; return x; }
    var P = String(pat || 'yyyy-mm-dd'), out = '', i = 0, lastType = '';
    while (i < P.length) {
      var ch = P.charAt(i), low = P.slice(i, i + 4).toLowerCase();
      var two = P.slice(i, i + 2).toLowerCase();
      if (ch === '"' || ch === "'") {     // 字面量
        var j = P.indexOf(ch, i + 1);
        if (j < 0) j = P.length;
        out += P.slice(i + 1, j); i = j + 1; continue;
      }
      if (low.indexOf('yyyy') === 0) { out += String(y); i += 4; lastType = 'y'; continue; }
      if (two === 'yy') { out += z(y % 100, 2); i += 2; lastType = 'y'; continue; }
      if (two === 'mm') {
        // 紧跟小时之后或 : 之后视作分钟（h:mm），否则为月份
        var isMin = lastType === 'h';
        out += z(isMin ? mi : mo, 2); i += 2; lastType = isMin ? 'n' : 'm'; continue;
      }
      if (ch.toLowerCase() === 'm') {
        var isMin2 = lastType === 'h';
        out += String(isMin2 ? mi : mo); i += 1; lastType = isMin2 ? 'n' : 'm'; continue;
      }
      if (two === 'dd') { out += z(da, 2); i += 2; lastType = 'd'; continue; }
      if (ch.toLowerCase() === 'd') { out += String(da); i += 1; lastType = 'd'; continue; }
      if (two === 'hh') { out += z(hh, 2); i += 2; lastType = 'h'; continue; }
      if (ch.toLowerCase() === 'h') { out += String(hh); i += 1; lastType = 'h'; continue; }
      if (two === 'nn') { out += z(mi, 2); i += 2; lastType = 'n'; continue; }
      if (ch.toLowerCase() === 'n') { out += String(mi); i += 1; lastType = 'n'; continue; }
      if (two === 'ss') { out += z(ss, 2); i += 2; lastType = 's'; continue; }
      if (ch.toLowerCase() === 's') { out += String(ss); i += 1; lastType = 's'; continue; }
      out += ch; i++;
      if (ch !== ':' && ch !== ' ') lastType = '';   // 冒号/空格不打断 h:mm 的分钟识别
    }
    return out;
  }

  /* ═══════════ 公式引擎工厂 ═══════════
   * opts.rows / opts.cols : 网格边界（越界引用 → #REF!）
   * opts.getRaw(r, c)     : 单元格原始内容（'' 表示空）
   * 返回 { evalCell, evalFormula, tokenize, rewriteRefs }
   * memo 由宿主持有（每轮渲染重建）；引擎内部只做求值与缓存查询。 */
  function createFormulaEngine(opts) {
    var ROWS = opts.rows, COLS = opts.cols;
    var getRaw = opts.getRaw;
    var resolveSheet = opts.resolveSheet || null;   // 跨表引用：name → { rows, cols, getRaw }
    var ctxCache = {};                              // 表名（小写）→ 上下文字缓存
    var curCell = { r: -1, c: -1 };                 // 当前求值格（ROW()/COLUMN() 用）

    function isErrVal(v) {
      return typeof v === 'string' && /^#(DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|循环!|错误!|NULL!)$/.test(v);
    }
    function throwIfErr(v) { if (isErrVal(v)) throw new Error(v); return v; }
    function toNum(v) {
      if (typeof v === 'number') return v;
      if (typeof v === 'boolean') return v ? 1 : 0;
      if (v === '' || v == null) return 0;
      if (typeof v === 'string') {
        if (/^#/.test(v)) throw new Error(v);
        if (NUM_RE.test(v.trim())) return parseFloat(v);
      }
      throw new Error('#VALUE!');
    }
    function nums(arr) {
      var out = [];
      arr.forEach(function (x) {
        if (typeof x === 'number') out.push(x);
        else if (typeof x === 'string' && NUM_RE.test(x.trim())) out.push(parseFloat(x));
      });
      return out;
    }
    function truthy(v) {
      if (typeof v === 'boolean') return v;
      if (typeof v === 'number') return v !== 0;
      if (isErrVal(v)) throw new Error(v);
      return !!v;
    }

    /* —— 词法分析（支持 $ 锁定、TRUE/FALSE、跨表引用 Sheet!A1、'表名'!A1） —— */
    function tokenize(s) {
      var toks = [], i = 0;
      while (i < s.length) {
        var ch = s.charAt(i);
        if (/\s/.test(ch)) { i++; continue; }
        if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(s.charAt(i + 1) || ''))) {
          var m = /^[0-9]*\.?[0-9]+/.exec(s.slice(i))[0];
          toks.push({ t: 'num', v: parseFloat(m) }); i += m.length; continue;
        }
        if (ch === '"') {
          var j = s.indexOf('"', i + 1);
          if (j < 0) throw new Error('#VALUE!');
          toks.push({ t: 'str', v: s.slice(i + 1, j) }); i = j + 1; continue;
        }
        if (ch === "'") {   // 带引号的表名：'Sheet name'!A1
          var jq = s.indexOf("'", i + 1);
          if (jq < 0 || s.charAt(jq + 1) !== '!') throw new Error('#REF!');
          var shq = s.slice(i + 1, jq);
          i = jq + 2;
          var rq = /^(\$?)([A-Za-z]{1,2})(\$?)([0-9]{1,4})/.exec(s.slice(i));
          if (!rq) throw new Error('#REF!');
          i += rq[0].length;
          toks.push({ t: 'ref', v: [colIdx(rq[2].toUpperCase()), parseInt(rq[4], 10) - 1], ca: !!rq[1], ra: !!rq[3], sheet: shq });
          continue;
        }
        if (/[A-Za-z_$]/.test(ch)) {
          var w = /^[A-Za-z_$][A-Za-z0-9_$.]*/.exec(s.slice(i))[0];
          i += w.length;
          if (s.charAt(i) === '(') {
            toks.push({ t: 'fn', v: w.replace(/\$/g, '').replace(/^_xlfn\./i, '').toUpperCase() });
            continue;
          }
          if (s.charAt(i) === '!') {   // 跨表引用
            i++;
            var rs = /^(\$?)([A-Za-z]{1,2})(\$?)([0-9]{1,4})/.exec(s.slice(i));
            if (!rs) throw new Error('#REF!');
            i += rs[0].length;
            toks.push({ t: 'ref', v: [colIdx(rs[2].toUpperCase()), parseInt(rs[4], 10) - 1], ca: !!rs[1], ra: !!rs[3], sheet: w });
            continue;
          }
          if (/^(TRUE|FALSE)$/i.test(w)) { toks.push({ t: 'bool', v: w.toUpperCase() === 'TRUE' }); continue; }
          var rm = /^(\$?)([A-Za-z]{1,2})(\$?)([0-9]{1,4})$/.exec(w);
          if (!rm) throw new Error('#NAME?');
          toks.push({ t: 'ref', v: [colIdx(rm[2].toUpperCase()), parseInt(rm[4], 10) - 1], ca: !!rm[1], ra: !!rm[3] });
          continue;
        }
        if (s.startsWith('<>', i) || s.startsWith('<=', i) || s.startsWith('>=', i)) {
          toks.push({ t: 'op', v: s.substr(i, 2) }); i += 2; continue;
        }
        if ('+-*/^%(),=<>:'.indexOf(ch) >= 0) { toks.push({ t: 'op', v: ch }); i++; continue; }
        throw new Error('#VALUE!');
      }
      return toks;
    }

    /* —— 引用改写 ——
     * rewriteRefs(f, dr, dc)：相对引用整体平移（填充/粘贴），$ 锁定的行/列不动。
     * rewriteRefsWhere(f, fn)：按回调条件改写，fn([c, r]) 返回新引用或 null（保持不变）。
     * rewriteRefsSorted(f, rowMap, cMin, cMax)：排序时区域内引用随行重映射。 */
    function rawRefText(tok) {
      return (tok.ca ? '$' : '') + colName(tok.v[0]) + (tok.ra ? '$' : '') + (tok.v[1] + 1);
    }
    function refToText(tok) {
      return (tok.sheet ? tok.sheet + '!' : '') + rawRefText(tok);
    }
    function applyRefFn(tok, fn) {
      var nv = fn(tok.v) || tok.v;
      return {
        v: [tok.ca ? tok.v[0] : nv[0], tok.ra ? tok.v[1] : nv[1]],
        ca: tok.ca, ra: tok.ra, sheet: tok.sheet
      };
    }
    function rangeRefText(t1, t2, fn) {
      var a = applyRefFn(t1, fn), b = applyRefFn(t2, fn);
      var sh = a.sheet || b.sheet || '';
      var prefix = sh ? sh + '!' : '';
      if (b.sheet && a.sheet && b.sheet !== a.sheet) return refToText(a) + ':' + refToText(b);
      return prefix + rawRefText(a) + ':' + rawRefText(b);
    }
    function rewriteRefsWhere(f, fn) {
      try {
        var toks = tokenize(f);
        var out = [];
        for (var i = 0; i < toks.length; i++) {
          var t = toks[i];
          if (t.t === 'ref') {
            if (toks[i + 1] && toks[i + 1].t === 'op' && toks[i + 1].v === ':') {
              var t2 = toks[i + 2];
              if (!t2 || t2.t !== 'ref') return null;
              out.push(rangeRefText(t, t2, fn));
              i += 2;
            } else {
              out.push(refToText(applyRefFn(t, fn)));
            }
          } else if (t.t === 'num') out.push(String(t.v));
          else if (t.t === 'str') out.push('"' + t.v + '"');
          else if (t.t === 'bool') out.push(t.v ? 'TRUE' : 'FALSE');
          else out.push(String(t.v));
        }
        return out.join('');
      } catch (e) { return null; }
    }
    function rewriteRefs(f, dr, dc) {
      return rewriteRefsWhere(f, function (ref) { return [ref[0] + dc, ref[1] + dr]; });
    }
    /* 排序专用重映射：行按 rowMap（旧行→新行）移动；带 $ 行锁的引用不随排序移动。
     * 区间：端点 + 区间内每一行都映射后取 [min,max] 作为新区间，避免丢中间行。 */
    function rewriteRefsSorted(f, rowMap, cMin, cMax) {
      try {
        var toks = tokenize(f), out = [];
        function mapRow(r) { return rowMap[r] != null ? rowMap[r] : r; }
        for (var i = 0; i < toks.length; i++) {
          var t = toks[i];
          if (t.t === 'ref') {
            if (t.sheet) { out.push(refToText(t)); continue; }   // 跨表引用不动
            if (toks[i + 1] && toks[i + 1].t === 'op' && toks[i + 1].v === ':') {
              var t2 = toks[i + 2];
              if (!t2 || t2.t !== 'ref') return null;
              var c1 = t.v[0], c2 = t2.v[0];
              var r1 = t.ra ? t.v[1] : mapRow(t.v[1]), r2 = t2.ra ? t2.v[1] : mapRow(t2.v[1]);
              var lo = Math.min(t.v[1], t2.v[1]), hi = Math.max(t.v[1], t2.v[1]);
              var inCols = c1 >= cMin && c1 <= cMax && c2 >= cMin && c2 <= cMax;
              var outR1 = t.ra ? t.v[1] : r1, outR2 = t2.ra ? t2.v[1] : r2;
              if (inCols && !(t.ra && t2.ra)) {
                var minR = Math.min(r1, r2), maxR = Math.max(r1, r2);
                for (var rr = lo; rr <= hi; rr++) {
                  if (t.ra && rr === t.v[1]) continue;
                  if (t2.ra && rr === t2.v[1]) continue;
                  var m = mapRow(rr);
                  if (m < minR) minR = m;
                  if (m > maxR) maxR = m;
                }
                outR1 = minR; outR2 = maxR;
              }
              out.push(refToText({ v: [c1, outR1], ca: t.ca, ra: t.ra }) + ':' +
                refToText({ v: [c2, outR2], ca: t2.ca, ra: t2.ra }));
              i += 2;
            } else {
              var inC = t.v[0] >= cMin && t.v[0] <= cMax;
              var nr = (inC && !t.ra) ? mapRow(t.v[1]) : t.v[1];
              out.push(refToText({ v: [t.v[0], nr], ca: t.ca, ra: t.ra }));
            }
          } else if (t.t === 'num') out.push(String(t.v));
          else if (t.t === 'str') out.push('"' + t.v + '"');
          else if (t.t === 'bool') out.push(t.v ? 'TRUE' : 'FALSE');
          else out.push(String(t.v));
        }
        return out.join('');
      } catch (e) { return null; }
    }

    /* —— 条件匹配（COUNTIF/SUMIF/条件格式共用）：">5" / ">=10" / "<>x" / "=abc" / 通配符 * ? / 纯值 —— */
    function wildMatch(text, pat) {
      var re = '^' + String(pat).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$';
      try { return new RegExp(re, 'i').test(text); } catch (e) { return false; }
    }
    function matchCriteria(v, cri) {
      if (isErrVal(v)) return false;
      var op = '=', val = cri;
      var m = /^(<>|<=|>=|=|<|>)([\s\S]+)$/.exec(String(cri));
      if (m) { op = m[1]; val = m[2]; }
      var vStr = String(v == null ? '' : v), cStr = String(val);
      var vNum = typeof v === 'number' || (v !== '' && NUM_RE.test(vStr.trim()));
      var cNum = NUM_RE.test(cStr.trim());
      var a, b;
      if (vNum && cNum) { a = +v; b = +val; }
      else {
        a = vStr.toLowerCase(); b = cStr.toLowerCase();
        if ((op === '=' || op === '<>') && /[*?]/.test(cStr)) {
          var hit = wildMatch(vStr, cStr);
          return op === '=' ? hit : !hit;
        }
      }
      switch (op) {
        case '=': return a === b;
        case '<>': return a !== b;
        case '<': return a < b;
        case '>': return a > b;
        case '<=': return a <= b;
        case '>=': return a >= b;
      }
      return false;
    }

    /* —— 表上下文与单格求值 —— */
    var selfCtx = { name: '', rows: ROWS, cols: COLS, getRaw: getRaw };
    function ctxForSheet(name) {
      var k = String(name || '').toLowerCase();
      if (ctxCache[k]) return ctxCache[k];
      if (!resolveSheet) throw new Error('#REF!');
      var def = resolveSheet(name);
      if (!def || !def.getRaw) throw new Error('#REF!');
      var c = { name: String(name), rows: def.rows, cols: def.cols, getRaw: def.getRaw };
      ctxCache[k] = c;
      return c;
    }
    function memoKey(ctx, r, c) { return (ctx.name ? ctx.name + '!' : '') + r + ',' + c; }
    function evalCellIn(ctx, r, c, stack, memo) {
      var key = memoKey(ctx, r, c);
      if (memo.has(key)) return memo.get(key);
      var raw = ctx.getRaw(r, c), v;
      if (raw == null) raw = '';
      if (raw === '') v = '';
      else if (raw.charAt(0) === '=') {
        if (stack.indexOf(key) >= 0) v = '#循环!';
        // 深依赖链递归会爆栈，按错误值返回，而不是让整张表求值崩塌
        if (stack.length > 800) { v = '#错误!'; }
        else {
          var oldR = curCell.r, oldC = curCell.c;
          curCell.r = r; curCell.c = c;
          stack.push(key);
          try { v = evalExpr(raw.slice(1), stack, memo, ctx); }
          catch (e) { v = /^#/.test(e && e.message || '') ? e.message : '#错误!'; }
          stack.pop();
          curCell.r = oldR; curCell.c = oldC;
        }
      } else v = (NUM_RE.test(String(raw).trim()) ? parseFloat(raw) : raw);
      memo.set(key, v);
      return v;
    }

    /* —— 递归下降求值 —— */
    function evalExpr(src, stack, memo, ctx) {
      ctx = ctx || selfCtx;
      var toks = tokenize(src), pos = 0;
      function peek() { return toks[pos]; }
      function eat(v) { if (toks[pos] && toks[pos].v === v) { pos++; return true; } return false; }
      function cmp() {
        var left = add();
        while (peek() && peek().t === 'op' && CMP_OPS.indexOf(peek().v) >= 0) {
          var op = toks[pos++].v, right = add();
          throwIfErr(left); throwIfErr(right);
          var lNum = typeof left === 'number' || typeof left === 'boolean' || (left !== '' && NUM_RE.test(String(left).trim()));
          var rNum = typeof right === 'number' || typeof right === 'boolean' || (right !== '' && NUM_RE.test(String(right).trim()));
          var a, b;
          if (lNum && rNum) { a = +left; b = +right; }
          else { a = String(left == null ? '' : left).toLowerCase(); b = String(right == null ? '' : right).toLowerCase(); }
          left = op === '=' ? a === b : op === '<>' ? a !== b : op === '<' ? a < b : op === '>' ? a > b : op === '<=' ? a <= b : a >= b;
        }
        return left;
      }
      function add() {
        var v = term();
        while (peek() && peek().t === 'op' && (peek().v === '+' || peek().v === '-')) {
          var op = toks[pos++].v; var r = term();
          v = op === '+' ? toNum(v) + toNum(r) : toNum(v) - toNum(r);
        }
        return v;
      }
      function term() {
        var v = power();
        while (peek() && peek().t === 'op' && (peek().v === '*' || peek().v === '/')) {
          var op = toks[pos++].v; var r = power();
          if (op === '*') v = toNum(v) * toNum(r);
          else { var d = toNum(r); if (d === 0) throw new Error('#DIV/0!'); v = toNum(v) / d; }
        }
        return v;
      }
      function power() {
        var v = unary();
        if (peek() && peek().t === 'op' && peek().v === '^') { pos++; v = Math.pow(toNum(v), toNum(power())); }
        return v;
      }
      function unary() {
        if (peek() && peek().t === 'op' && (peek().v === '-' || peek().v === '+')) {
          var op = toks[pos++].v; var v = unary();
          return op === '-' ? -toNum(v) : toNum(v);
        }
        return postfix();
      }
      function postfix() {
        var v = primary();
        if (peek() && peek().t === 'op' && peek().v === '%') { pos++; v = toNum(v) / 100; }
        return v;
      }
      function cellAt(c2, r, c, st) {
        if (r < 0 || r >= c2.rows || c < 0 || c >= c2.cols) throw new Error('#REF!');
        return evalCellIn(c2, r, c, st, memo);
      }
      function primary() {
        var tk = peek();
        if (!tk) throw new Error('#VALUE!');
        if (tk.t === 'num') { pos++; return tk.v; }
        if (tk.t === 'str') { pos++; return tk.v; }
        if (tk.t === 'bool') { pos++; return tk.v; }
        if (tk.t === 'ref') {
          pos++;
          var rctx = tk.sheet ? ctxForSheet(tk.sheet) : ctx;
          if (peek() && peek().t === 'op' && peek().v === ':') {
            pos++;
            var tk2 = peek();
            if (!tk2 || tk2.t !== 'ref') throw new Error('#REF!');
            pos++;
            return rangeVals(tk, tk2, stack, ctx);
          }
          return cellAt(rctx, tk.v[1], tk.v[0], stack);
        }
        if (tk.t === 'fn') { pos++; return callFn(tk.v); }
        if (tk.t === 'op' && tk.v === '(') { pos++; var v = cmp(); if (!eat(')')) throw new Error('#VALUE!'); return v; }
        throw new Error('#VALUE!');
      }
      function rangeVals(aTok, bTok, st, curCtx) {
        var sh = aTok.sheet || bTok.sheet;
        if (aTok.sheet && bTok.sheet && aTok.sheet.toLowerCase() !== bTok.sheet.toLowerCase()) throw new Error('#REF!');
        var sctx = sh ? ctxForSheet(sh) : curCtx;
        var a = aTok.v, b = bTok.v;
        var r1 = Math.min(a[1], b[1]), r2 = Math.max(a[1], b[1]);
        var c1 = Math.min(a[0], b[0]), c2 = Math.max(a[0], b[0]);
        if (c2 >= sctx.cols || r2 >= sctx.rows || r1 < 0 || c1 < 0) throw new Error('#REF!');
        var out = [], mat = [];
        out.r1 = r1; out.c1 = c1; out.nrows = r2 - r1 + 1; out.ncols = c2 - c1 + 1; out.mat = mat;
        for (var r = r1; r <= r2; r++) {
          var rowArr = [];
          for (var c = c1; c <= c2; c++) { var v = cellAt(sctx, r, c, st); rowArr.push(v); out.push(v); }
          mat.push(rowArr);
        }
        return out;
      }
      // 顶层深度感知：跳到当前参数结束（顶层 ',' 或 ')' 停住）
      function skipArg() {
        var depth = 0;
        for (;;) {
          var tk = toks[pos];
          if (!tk) throw new Error('#VALUE!');
          if (tk.t === 'op') {
            if (tk.v === '(') depth++;
            else if (tk.v === ')') { if (depth === 0) return; depth--; }
            else if (tk.v === ',' && depth === 0) return;
          }
          pos++;
        }
      }
      function callIfError() {
        var v0, threw = false;
        try { v0 = cmp(); } catch (e) { threw = true; }
        var isErr = threw || isErrVal(v0);
        if (!isErr) {
          if (eat(',')) skipArg();          // 第二个参数跳过不求值
          if (!eat(')')) throw new Error('#VALUE!');
          return v0;
        }
        skipArg();                           // 跳过出错的第一参数剩余部分
        if (toks[pos] && toks[pos].t === 'op' && toks[pos].v === ',') {
          pos++;
          var v1 = cmp();
          if (!eat(')')) throw new Error('#VALUE!');
          return v1;
        }
        if (eat(')')) return '';
        throw new Error('#VALUE!');
      }
      function callIfNa() {
        var v0, threw = false, msg = '';
        try { v0 = cmp(); } catch (e) { threw = true; msg = e.message || ''; }
        if (threw && msg !== '#N/A') throw new Error(msg);
        var isNa = threw || v0 === '#N/A';
        if (!isNa) {
          if (eat(',')) skipArg();
          if (!eat(')')) throw new Error('#VALUE!');
          return v0;
        }
        skipArg();
        if (toks[pos] && toks[pos].t === 'op' && toks[pos].v === ',') {
          pos++;
          var v1 = cmp();
          if (!eat(')')) throw new Error('#VALUE!');
          return v1;
        }
        if (eat(')')) return '#N/A';
        throw new Error('#VALUE!');
      }
      // IF 惰性求值：只计算命中的分支（与 Excel 一致）
      function callIf() {
        var cond = cmp();
        throwIfErr(cond);
        if (!eat(',')) {
          if (!eat(')')) throw new Error('#VALUE!');
          return truthy(cond);
        }
        if (truthy(cond)) {
          var a = cmp();
          if (eat(',')) skipArg();
          if (!eat(')')) throw new Error('#VALUE!');
          return a;
        }
        skipArg();
        if (toks[pos] && toks[pos].t === 'op' && toks[pos].v === ',') {
          pos++;
          var b = cmp();
          if (!eat(')')) throw new Error('#VALUE!');
          return b;
        }
        if (eat(')')) return false;
        throw new Error('#VALUE!');
      }
      function callIsErr(kind) {
        var v0, threw = false;
        try { v0 = cmp(); } catch (e) { threw = true; v0 = e.message || ''; }
        while (toks[pos] && toks[pos].t === 'op' && toks[pos].v === ',') { pos++; skipArg(); }
        if (!eat(')')) throw new Error('#VALUE!');
        var isE = threw || isErrVal(v0);
        if (kind === 'ISERROR') return isE;
        if (kind === 'ISERR') return isE && v0 !== '#N/A';
        return isE && v0 === '#N/A';
      }
      function callFn(name) {
        if (!eat('(')) throw new Error('#VALUE!');
        if (name === 'IFERROR') return callIfError();   // 惰性求值：第一个参数的错误要能被捕获
        if (name === 'IFNA') return callIfNa();
        if (name === 'IF') return callIf();
        if (name === 'ISERROR' || name === 'ISERR' || name === 'ISNA') return callIsErr(name);
        var args = [];
        if (!eat(')')) {
          for (;;) {
            args.push(cmp());
            if (eat(',')) continue;
            if (eat(')')) break;
            throw new Error('#VALUE!');
          }
        }
        function flat(i) { return Array.isArray(args[i]) ? args[i] : [args[i]]; }
        var all = [];
        args.forEach(function (a) { Array.isArray(a) ? all = all.concat(a) : all.push(a); });
        // 错误传播：任一实参（含区域展开）为错误值 → 抛出该错误
        var allowErr = /^(COUNT|COUNTA|COUNTBLANK|COUNTIF|COUNTIFS)$/.test(name);
        if (!allowErr) {
          for (var ei = 0; ei < all.length; ei++) {
            if (isErrVal(all[ei])) throw new Error(all[ei]);
          }
        }
        function a0() { return args.length ? args[0] : ''; }
        function a1() { return args.length > 1 ? args[1] : ''; }
        function sAt(i) { return args[i] == null ? '' : String(args[i]); }
        function nAt(i, d) {
          if (i >= args.length || args[i] === '' || args[i] == null) return d === undefined ? 0 : d;
          return toNum(args[i]);
        }
        function numArr(xs) {
          var o = [];
          for (var i = 0; i < xs.length; i++) {
            var x = xs[i];
            if (typeof x === 'number') o.push(x);
            else if (typeof x === 'string' && x !== '' && NUM_RE.test(x.trim())) o.push(parseFloat(x));
          }
          return o;
        }
        function eqLoose(x, y) {
          var xn = typeof x === 'number' || (x !== '' && NUM_RE.test(String(x).trim()));
          var yn = typeof y === 'number' || (y !== '' && NUM_RE.test(String(y).trim()));
          if (xn && yn) return +x === +y;
          return String(x == null ? '' : x).toLowerCase() === String(y == null ? '' : y).toLowerCase();
        }
        switch (name) {
          case 'SUM': { var s = 0; all.forEach(function (x) { if (typeof x === 'number') s += x; else if (typeof x === 'string' && x !== '' && NUM_RE.test(x.trim())) s += parseFloat(x); }); return s; }
          case 'AVERAGE': case 'AVG': { var ns = numArr(all); if (!ns.length) throw new Error('#DIV/0!'); return ns.reduce(function (a, b) { return a + b; }, 0) / ns.length; }
          case 'MIN': { var n2 = numArr(all); return n2.length ? Math.min.apply(null, n2) : 0; }
          case 'MAX': { var n3 = numArr(all); return n3.length ? Math.max.apply(null, n3) : 0; }
          case 'COUNT': return numArr(all).length;
          case 'COUNTA': return all.filter(function (x) { return x !== '' && x != null; }).length;
          case 'COUNTBLANK': return all.filter(function (x) { return x === '' || x == null; }).length;
          case 'COUNTIF': { var n4 = 0; flat(0).forEach(function (x) { if (x !== '' && matchCriteria(x, args[1])) n4++; }); return n4; }
          case 'SUMIF': { var cri2 = args[1], s2 = 0, src = flat(0), sum = args.length > 2 ? flat(2) : src; for (var si = 0; si < src.length; si++) if (matchCriteria(src[si], cri2)) { var sv = sum[si]; if (typeof sv === 'number') s2 += sv; else if (typeof sv === 'string' && NUM_RE.test(sv.trim())) s2 += parseFloat(sv); } return s2; }
          case 'COUNTIFS': {
            var rr = [], cc = [], minL = Infinity;
            for (var ci = 0; ci + 1 < args.length; ci += 2) {
              var fci = flat(ci); rr.push(fci); cc.push(args[ci + 1]);
              if (fci.length < minL) minL = fci.length;
            }
            if (!rr.length) return 0;
            var c4 = 0;
            for (var i4 = 0; i4 < minL; i4++) {
              var ok4 = true;
              for (var k4 = 0; k4 < rr.length; k4++) if (!matchCriteria(rr[k4][i4], cc[k4])) { ok4 = false; break; }
              if (ok4) c4++;
            }
            return c4;
          }
          case 'SUMIFS': {
            var sr = flat(0), rr2 = [], cc2 = [], minL2 = sr.length;
            for (var cj = 1; cj + 1 < args.length; cj += 2) {
              var fcj = flat(cj); rr2.push(fcj); cc2.push(args[cj + 1]);
              if (fcj.length < minL2) minL2 = fcj.length;
            }
            var s4 = 0;
            for (var i5 = 0; i5 < minL2; i5++) {
              var ok5 = true;
              for (var k5 = 0; k5 < rr2.length; k5++) if (!matchCriteria(rr2[k5][i5], cc2[k5])) { ok5 = false; break; }
              if (ok5) { var x5 = sr[i5]; if (typeof x5 === 'number') s4 += x5; else if (typeof x5 === 'string' && NUM_RE.test(x5.trim())) s4 += parseFloat(x5); }
            }
            return s4;
          }
          case 'AVERAGEIF': {
            var srcA = flat(0), avgR = args.length > 2 ? flat(2) : srcA, sumA = 0, cntA = 0;
            for (var ia = 0; ia < srcA.length; ia++) {
              if (!matchCriteria(srcA[ia], args[1])) continue;
              var va = avgR[ia];
              if (typeof va === 'number') { sumA += va; cntA++; }
              else if (typeof va === 'string' && NUM_RE.test(va.trim())) { sumA += parseFloat(va); cntA++; }
            }
            if (!cntA) throw new Error('#DIV/0!');
            return sumA / cntA;
          }
          case 'AVERAGEIFS': {
            var av0 = flat(0), rra = [], cca = [], minLa = av0.length;
            for (var ca = 1; ca + 1 < args.length; ca += 2) {
              var fca = flat(ca); rra.push(fca); cca.push(args[ca + 1]);
              if (fca.length < minLa) minLa = fca.length;
            }
            var suma = 0, cnta = 0;
            for (var i6 = 0; i6 < minLa; i6++) {
              var oka = true;
              for (var k6 = 0; k6 < rra.length; k6++) if (!matchCriteria(rra[k6][i6], cca[k6])) { oka = false; break; }
              if (!oka) continue;
              var xa = av0[i6];
              if (typeof xa === 'number') { suma += xa; cnta++; }
              else if (typeof xa === 'string' && NUM_RE.test(xa.trim())) { suma += parseFloat(xa); cnta++; }
            }
            if (!cnta) throw new Error('#DIV/0!');
            return suma / cnta;
          }
          case 'MAXIFS': case 'MINIFS': {
            var mr = flat(0), rrm = [], ccm = [], minLm = mr.length;
            for (var cm = 1; cm + 1 < args.length; cm += 2) {
              var fcm = flat(cm); rrm.push(fcm); ccm.push(args[cm + 1]);
              if (fcm.length < minLm) minLm = fcm.length;
            }
            var best = null;
            for (var i7 = 0; i7 < minLm; i7++) {
              var okm = true;
              for (var k7 = 0; k7 < rrm.length; k7++) if (!matchCriteria(rrm[k7][i7], ccm[k7])) { okm = false; break; }
              if (!okm) continue;
              var xm = mr[i7];
              if (typeof xm === 'string' && NUM_RE.test(xm.trim())) xm = parseFloat(xm);
              if (typeof xm === 'number' && (best === null || (name === 'MAXIFS' ? xm > best : xm < best))) best = xm;
            }
            return best === null ? 0 : best;
          }
          case 'SUMPRODUCT': {
            var arrays = args.filter(function (a) { return Array.isArray(a); });
            var sc = args.filter(function (a) { return !Array.isArray(a); });
            if (!arrays.length) return sc.reduce(function (p, x) { return p * toNum(x); }, 1);
            var len = arrays[0].length;
            arrays.forEach(function (a) { if (a.length < len) len = a.length; });
            var sumP = 0;
            for (var ip = 0; ip < len; ip++) {
              var prod = 1;
              for (var ai = 0; ai < arrays.length; ai++) {
                var pv = arrays[ai][ip];
                if (typeof pv === 'string' && NUM_RE.test(pv.trim())) pv = parseFloat(pv);
                prod *= (typeof pv === 'number' ? pv : 0);
              }
              for (var sj = 0; sj < sc.length; sj++) prod *= toNum(sc[sj]);
              sumP += prod;
            }
            return sumP;
          }
          case 'IFERROR': return isErrVal(a0()) ? (args.length > 1 ? args[1] : '') : a0();
          case 'IF': return truthy(args[0]) ? (args.length > 1 ? args[1] : true) : (args.length > 2 ? args[2] : false);
          case 'IFS': {
            for (var ii = 0; ii + 1 < args.length; ii += 2) {
              if (truthy(args[ii])) return args[ii + 1];
            }
            throw new Error('#N/A');
          }
          case 'AND': { for (var ia2 = 0; ia2 < all.length; ia2++) if (!truthy(all[ia2])) return false; return true; }
          case 'OR': { for (var io = 0; io < all.length; io++) if (truthy(all[io])) return true; return false; }
          case 'XOR': { var xc = 0; all.forEach(function (x) { if (truthy(x)) xc++; }); return xc % 2 === 1; }
          case 'NOT': return !truthy(a0());
          case 'TRUE': return true;
          case 'FALSE': return false;
          case 'CHOOSE': { var idxc = Math.floor(nAt(0)); if (idxc < 1 || idxc >= args.length) throw new Error('#VALUE!'); return args[idxc]; }
          case 'SWITCH': {
            var sw = a0(), sfound = false, sval;
            for (var isw = 1; isw + 1 < args.length; isw += 2) {
              if (eqLoose(sw, args[isw])) { sval = args[isw + 1]; sfound = true; break; }
            }
            if (sfound) return sval;
            if (args.length % 2 === 0) return args[args.length - 1];
            throw new Error('#N/A');
          }
          case 'MEDIAN': { var n5 = numArr(all); if (!n5.length) throw new Error('#NUM!'); n5.sort(function (a, b) { return a - b; }); var mid = n5.length >> 1; return n5.length % 2 ? n5[mid] : (n5[mid - 1] + n5[mid]) / 2; }
          case 'PRODUCT': {
            var p = 1, has = false;
            all.forEach(function (x) {
              var xv = typeof x === 'number' ? x : (typeof x === 'string' && NUM_RE.test(x.trim()) ? parseFloat(x) : null);
              if (xv !== null) { p *= xv; has = true; }
            });
            return has ? p : 0;
          }
          case 'MOD': { var md1 = nAt(0), md2 = nAt(1); if (md2 === 0) throw new Error('#DIV/0!'); return md1 - md2 * Math.floor(md1 / md2); }
          case 'ROUND': { var d = nAt(1, 0); var rf = Math.pow(10, d); var rx = nAt(0); return (rx < 0 ? -1 : 1) * Math.round(Math.abs(rx) * rf) / rf; }
          case 'ROUNDUP': { var du = nAt(1, 0), fu = Math.pow(10, du), xu = nAt(0); return (xu < 0 ? -1 : 1) * Math.ceil(Math.abs(xu) * fu) / fu; }
          case 'ROUNDDOWN': { var dd2 = nAt(1, 0), fd = Math.pow(10, dd2), xd = nAt(0); return (xd < 0 ? -1 : 1) * Math.floor(Math.abs(xd) * fd) / fd; }
          case 'TRUNC': { var dt2 = nAt(1, 0), ft = Math.pow(10, dt2), xt = nAt(0); return (xt < 0 ? Math.ceil : Math.floor)(xt * ft) / ft; }
          case 'ABS': return Math.abs(nAt(0));
          case 'SQRT': { var x = nAt(0); if (x < 0) throw new Error('#NUM!'); return Math.sqrt(x); }
          case 'INT': return Math.floor(nAt(0));
          case 'SIGN': { var sg = nAt(0); return sg > 0 ? 1 : sg < 0 ? -1 : 0; }
          case 'CEILING': { var cg = nAt(1, 1); if (cg === 0) return 0; return Math.ceil(nAt(0) / cg) * cg; }
          case 'FLOOR': { var flg = nAt(1, 1); if (flg === 0) throw new Error('#DIV/0!'); return Math.floor(nAt(0) / flg) * flg; }
          case 'POWER': return Math.pow(nAt(0), nAt(1));
          case 'EXP': return Math.exp(nAt(0));
          case 'LN': { var lnv = nAt(0); if (lnv <= 0) throw new Error('#NUM!'); return Math.log(lnv); }
          case 'LOG': { var lgv = nAt(0), lgb = nAt(1, 10); if (lgv <= 0) throw new Error('#NUM!'); return Math.log(lgv) / Math.log(lgb); }
          case 'LOG10': { var l10 = nAt(0); if (l10 <= 0) throw new Error('#NUM!'); return Math.log(l10) / Math.LN10; }
          case 'PI': return Math.PI;
          case 'RAND': return Math.random();
          case 'RANDBETWEEN': { var lo = Math.ceil(nAt(0)), hi = Math.floor(nAt(1)); if (lo > hi) throw new Error('#NUM!'); return lo + Math.floor(Math.random() * (hi - lo + 1)); }
          case 'LARGE': case 'SMALL': {
            var ra = numArr(flat(0)), kk = Math.floor(nAt(1));
            ra.sort(function (a, b) { return name === 'LARGE' ? b - a : a - b; });
            if (kk < 1 || kk > ra.length) throw new Error('#NUM!');
            return ra[kk - 1];
          }
          case 'RANK': case 'RANK.EQ': {
            var rv = nAt(0), rref = numArr(flat(1)), rord = nAt(2, 0);
            rref.sort(function (a, b) { return rord ? a - b : b - a; });
            var rk2 = rref.indexOf(rv);
            if (rk2 < 0) throw new Error('#N/A');
            return rk2 + 1;
          }
          case 'STDEV': case 'STDEV.S': case 'VAR': case 'VAR.S': {
            var vs = numArr(all); if (vs.length < 2) throw new Error('#DIV/0!');
            var mean = vs.reduce(function (a, b) { return a + b; }, 0) / vs.length;
            var sq = vs.reduce(function (a, b) { return a + (b - mean) * (b - mean); }, 0);
            return /^STDEV/.test(name) ? Math.sqrt(sq / (vs.length - 1)) : sq / (vs.length - 1);
          }
          case 'STDEVP': case 'STDEV.P': case 'VARP': case 'VAR.P': {
            var vp = numArr(all); if (!vp.length) throw new Error('#DIV/0!');
            var meanp = vp.reduce(function (a, b) { return a + b; }, 0) / vp.length;
            var sqp = vp.reduce(function (a, b) { return a + (b - meanp) * (b - meanp); }, 0);
            return /^STDEV/.test(name) ? Math.sqrt(sqp / vp.length) : sqp / vp.length;
          }
          case 'LEN': return String(a0() == null ? '' : a0()).length;
          case 'UPPER': return String(a0() == null ? '' : a0()).toUpperCase();
          case 'LOWER': return String(a0() == null ? '' : a0()).toLowerCase();
          case 'PROPER': return String(a0() == null ? '' : a0()).replace(/\b\w/g, function (ch) { return ch.toUpperCase(); });
          case 'TRIM': return String(a0() == null ? '' : a0()).replace(/^\s+|\s+$/g, '').replace(/\s+/g, ' ');
          case 'LEFT': { var ls = String(a0() == null ? '' : a0()), ln = Math.floor(nAt(1, 1)); return ls.slice(0, Math.max(0, ln)); }
          case 'RIGHT': { var rs2 = String(a0() == null ? '' : a0()), rn = Math.floor(nAt(1, 1)); return rn <= 0 ? '' : rs2.slice(Math.max(0, rs2.length - rn)); }
          case 'MID': { var ms = String(a0() == null ? '' : a0()), st2 = Math.floor(nAt(1)) - 1, ml = Math.floor(nAt(2)); if (st2 < 0) throw new Error('#VALUE!'); return ms.slice(st2, st2 + Math.max(0, ml)); }
          case 'CONCAT': case 'CONCATENATE': return all.map(function (x) { return x == null ? '' : String(x); }).join('');
          case 'TEXTJOIN': {
            var del = sAt(0), ign = truthy(a1()), parts = [];
            for (var tj = 2; tj < args.length; tj++) {
              flat(tj).forEach(function (x) { if (ign && (x === '' || x == null)) return; parts.push(x == null ? '' : String(x)); });
            }
            return parts.join(del);
          }
          case 'SUBSTITUTE': {
            var tx = sAt(0), oldS = sAt(1), newS = sAt(2);
            if (oldS === '') return tx;
            if (args.length > 3) {
              var inst = Math.floor(nAt(3)), seenN = 0, from = 0, foundAt;
              while ((foundAt = tx.indexOf(oldS, from)) >= 0) {
                seenN++;
                if (seenN === inst) return tx.slice(0, foundAt) + newS + tx.slice(foundAt + oldS.length);
                from = foundAt + oldS.length;
              }
              return tx;
            }
            return tx.split(oldS).join(newS);
          }
          case 'REPLACE': {
            var rtx = sAt(0), rst = Math.floor(nAt(1)) - 1, rln = Math.floor(nAt(2)), rnew = sAt(3);
            if (rst < 0) throw new Error('#VALUE!');
            return rtx.slice(0, rst) + rnew + rtx.slice(rst + rln);
          }
          case 'FIND': case 'SEARCH': {
            var fs1 = sAt(0), fs2 = sAt(1), fstart = Math.max(0, Math.floor(nAt(2, 1)) - 1);
            var hay = fs2, needle = fs1;
            if (name === 'SEARCH') { hay = hay.toLowerCase(); needle = needle.toLowerCase(); }
            var fi2 = hay.indexOf(needle, fstart);
            if (fi2 < 0) throw new Error('#VALUE!');
            return fi2 + 1;
          }
          case 'EXACT': return String(a0() == null ? '' : a0()) === String(a1() == null ? '' : a1());
          case 'REPT': { var rpt = Math.max(0, Math.floor(nAt(1))); return new Array(rpt + 1).join(sAt(0)); }
          case 'CHAR': return String.fromCharCode(Math.floor(nAt(0)));
          case 'CODE': { var cs = sAt(0); return cs ? cs.charCodeAt(0) : 0; }
          case 'VALUE': {
            var vv = a0();
            if (typeof vv === 'number') return vv;
            var vstr = String(vv == null ? '' : vv).replace(/[,\s¥$￥]/g, '');
            if (NUM_RE.test(vstr)) return parseFloat(vstr);
            throw new Error('#VALUE!');
          }
          case 'TEXT': {
            var tv = a0(), tf = sAt(1);
            if (/[0#]/.test(tf) && typeof tv !== 'number' && NUM_RE.test(String(tv).trim())) tv = parseFloat(tv);
            return fmtPattern(tv, tf);
          }
          case 'TODAY': return Math.floor((Date.now() - DATE_EPOCH) / 86400000);
          case 'NOW': return (Date.now() - DATE_EPOCH) / 86400000;
          case 'DATE': { var dy = Math.floor(nAt(0)), dm = Math.floor(nAt(1)), dd3 = Math.floor(nAt(2)); return dateToSerial(new Date(Date.UTC(dy, dm - 1, dd3))); }
          case 'TIME': return (nAt(0) * 3600 + nAt(1) * 60 + nAt(2)) / 86400;
          case 'YEAR': return serialToDate(nAt(0)).getUTCFullYear();
          case 'MONTH': return serialToDate(nAt(0)).getUTCMonth() + 1;
          case 'DAY': return serialToDate(nAt(0)).getUTCDate();
          case 'HOUR': return serialToDate(nAt(0)).getUTCHours();
          case 'MINUTE': return serialToDate(nAt(0)).getUTCMinutes();
          case 'SECOND': return serialToDate(nAt(0)).getUTCSeconds();
          case 'WEEKDAY': {
            var wd = serialToDate(nAt(0)).getUTCDay(), wt = Math.floor(nAt(1, 1));
            if (wt === 2) return (wd + 6) % 7 + 1;
            if (wt === 3) return (wd + 6) % 7;
            return wd + 1;
          }
          case 'EDATE': case 'EOMONTH': {
            var es = nAt(0), em = Math.floor(nAt(1)), ed = serialToDate(es);
            var ey = ed.getUTCFullYear(), tmi = ed.getUTCMonth() + em, eday = ed.getUTCDate();
            if (name === 'EOMONTH') return dateToSerial(new Date(Date.UTC(ey, tmi + 1, 0)));
            var lastDay = new Date(Date.UTC(ey, tmi + 1, 0)).getUTCDate();
            return dateToSerial(new Date(Date.UTC(ey, tmi, Math.min(eday, lastDay))));
          }
          case 'DAYS': return Math.floor(nAt(0)) - Math.floor(nAt(1));
          case 'DATEDIF': {
            var ds1 = serialToDate(nAt(0)), de1 = serialToDate(nAt(1)), unit = sAt(2).toUpperCase();
            if (de1 < ds1) throw new Error('#NUM!');
            if (unit === 'D') return Math.floor((de1 - ds1) / 86400000);
            var dyy = de1.getUTCFullYear() - ds1.getUTCFullYear(), dmm = de1.getUTCMonth() - ds1.getUTCMonth(), ddd = de1.getUTCDate() - ds1.getUTCDate();
            if (unit === 'M') return dyy * 12 + dmm - (ddd < 0 ? 1 : 0);
            if (unit === 'Y') return dyy - (dmm < 0 || (dmm === 0 && ddd < 0) ? 1 : 0);
            if (unit === 'YM') return (dyy * 12 + dmm - (ddd < 0 ? 1 : 0)) % 12;
            if (unit === 'MD') {
              if (ddd >= 0) return ddd;
              var prevLast = new Date(Date.UTC(de1.getUTCFullYear(), de1.getUTCMonth(), 0)).getUTCDate();
              return prevLast - ds1.getUTCDate() + de1.getUTCDate();
            }
            if (unit === 'YD') {
              var ybase = Date.UTC(de1.getUTCFullYear(), ds1.getUTCMonth(), ds1.getUTCDate());
              if (ybase > de1.getTime()) ybase = Date.UTC(de1.getUTCFullYear() - 1, ds1.getUTCMonth(), ds1.getUTCDate());
              return Math.floor((de1.getTime() - ybase) / 86400000);
            }
            throw new Error('#NUM!');
          }
          case 'ROW': return curCell.r + 1;
          case 'COLUMN': return curCell.c + 1;
          case 'ROWS': { var ra0 = args[0]; return Array.isArray(ra0) ? (ra0.nrows || 1) : 1; }
          case 'COLUMNS': { var ca0 = args[0]; return Array.isArray(ca0) ? (ca0.ncols || 1) : 1; }
          case 'INDEX': {
            var arr0 = args[0], rn2 = Math.floor(nAt(1)), cn2 = args.length > 2 ? Math.floor(nAt(2)) : 1;
            if (!Array.isArray(arr0)) { if (rn2 === 1 && cn2 === 1) return arr0; throw new Error('#REF!'); }
            if (!arr0.mat) { if (rn2 < 1 || rn2 > arr0.length) throw new Error('#REF!'); return arr0[rn2 - 1]; }
            if (arr0.nrows === 1 && args.length === 2) { if (rn2 < 1 || rn2 > arr0.ncols) throw new Error('#REF!'); return arr0.mat[0][rn2 - 1]; }
            if (arr0.ncols === 1 && args.length === 2) { if (rn2 < 1 || rn2 > arr0.nrows) throw new Error('#REF!'); return arr0.mat[rn2 - 1][0]; }
            if (rn2 < 1 || rn2 > arr0.nrows || cn2 < 1 || cn2 > arr0.ncols) throw new Error('#REF!');
            return arr0.mat[rn2 - 1][cn2 - 1];
          }
          case 'MATCH': {
            var mv = a0(), marr = flat(1), mtype = Math.floor(nAt(2, 1)), mres = -1;
            if (mtype === 0) {
              for (var im = 0; im < marr.length; im++) if (eqLoose(marr[im], mv)) { mres = im; break; }
            } else {
              for (var im2 = 0; im2 < marr.length; im2++) {
                if (mtype > 0 ? (marr[im2] <= mv) : (marr[im2] >= mv)) mres = im2;
              }
            }
            if (mres < 0) throw new Error('#N/A');
            return mres + 1;
          }
          case 'VLOOKUP': {
            var lv2 = a0(), tbl = args[1], colI = Math.floor(nAt(2)), approx = args.length > 3 ? truthy(args[3]) : true;
            if (!tbl || !tbl.mat) throw new Error('#VALUE!');
            if (colI < 1 || colI > tbl.ncols) throw new Error('#REF!');
            var vres = null;
            if (!approx) {
              for (var iv = 0; iv < tbl.nrows; iv++) if (eqLoose(tbl.mat[iv][0], lv2)) { vres = tbl.mat[iv][colI - 1]; break; }
            } else {
              for (var iv2 = 0; iv2 < tbl.nrows; iv2++) if (tbl.mat[iv2][0] <= lv2) vres = tbl.mat[iv2][colI - 1];
            }
            if (vres === null) throw new Error('#N/A');
            return vres;
          }
          case 'HLOOKUP': {
            var hl = a0(), htbl = args[1], rowI = Math.floor(nAt(2)), happrox = args.length > 3 ? truthy(args[3]) : true;
            if (!htbl || !htbl.mat) throw new Error('#VALUE!');
            if (rowI < 1 || rowI > htbl.nrows) throw new Error('#REF!');
            var hres = null;
            if (!happrox) {
              for (var ih = 0; ih < htbl.ncols; ih++) if (eqLoose(htbl.mat[0][ih], hl)) { hres = htbl.mat[rowI - 1][ih]; break; }
            } else {
              for (var ih2 = 0; ih2 < htbl.ncols; ih2++) if (htbl.mat[0][ih2] <= hl) hres = htbl.mat[rowI - 1][ih2];
            }
            if (hres === null) throw new Error('#N/A');
            return hres;
          }
          case 'XLOOKUP': {
            var xl = a0(), xla = flat(1), xra = flat(2), xhit = -1;
            for (var ix = 0; ix < xla.length; ix++) if (eqLoose(xla[ix], xl)) { xhit = ix; break; }
            if (xhit < 0) {
              if (args.length > 3) return args[3];
              throw new Error('#N/A');
            }
            return xra[xhit];
          }
          case 'PMT': {
            var pr = nAt(0), pn = nAt(1), ppv = nAt(2), pfv = nAt(3, 0), pty = nAt(4, 0);
            if (pn === 0) throw new Error('#DIV/0!');
            if (pr === 0) return -(ppv + pfv) / pn;
            var p1 = Math.pow(1 + pr, pn);
            return -(pr * (ppv * p1 + pfv)) / ((1 + pr * pty) * (p1 - 1));
          }
          case 'FV': {
            var fr = nAt(0), fn = nAt(1), fpmt = nAt(2), fpv = nAt(3, 0), fty = nAt(4, 0);
            if (fr === 0) return -(fpv + fpmt * fn);
            var f1 = Math.pow(1 + fr, fn);
            return -(fpv * f1 + fpmt * (1 + fr * fty) * ((f1 - 1) / fr));
          }
          case 'PV': {
            var vrate = nAt(0), vn = nAt(1), vpmt = nAt(2), vfv = nAt(3, 0), vty = nAt(4, 0);
            if (vrate === 0) return -(vfv + vpmt * vn);
            var v1 = Math.pow(1 + vrate, vn);
            return -(vfv + vpmt * (1 + vrate * vty) * ((v1 - 1) / vrate)) / v1;
          }
          case 'NPV': {
            var nr = nAt(0), total = 0, pi2 = 0;
            for (var inpv = 1; inpv < args.length; inpv++) {
              flat(inpv).forEach(function (x) {
                var xn = typeof x === 'number' ? x : (NUM_RE.test(String(x).trim()) ? parseFloat(x) : 0);
                pi2++; total += xn / Math.pow(1 + nr, pi2);
              });
            }
            return total;
          }
          case 'ISBLANK': return a0() === '' || a0() == null;
          case 'ISNUMBER': return typeof a0() === 'number';
          case 'ISTEXT': { var itv = a0(); return typeof itv === 'string' && itv !== ''; }
          case 'ISLOGICAL': return typeof a0() === 'boolean';
          case 'N': { var nv0 = a0(); if (typeof nv0 === 'number') return nv0; if (typeof nv0 === 'boolean') return nv0 ? 1 : 0; return 0; }
          case 'NA': throw new Error('#N/A');
          default: throw new Error('#NAME?');
        }
      }
      var v = cmp();
      if (pos !== toks.length) throw new Error('#VALUE!');
      return v === true ? 'TRUE' : v === false ? 'FALSE' : v;
    }

    /* —— 引用提取（供宿主构建依赖图 / 脏区传播） ——
     * 返回本表内全部引用，区间展开为逐格坐标，裁剪到网格边界；
     * 坐标格式 [c, r]；跨表引用不进入本地依赖图（由宿主整表刷新）。 */
    function refsOf(src) {
      try {
        var toks = tokenize(src), out = [];
        for (var i = 0; i < toks.length; i++) {
          var t = toks[i];
          if (t.t !== 'ref') continue;
          if (t.sheet) {   // 跨表引用：跳过整个区间记号，不计入本地依赖
            if (toks[i + 1] && toks[i + 1].t === 'op' && toks[i + 1].v === ':' && toks[i + 2] && toks[i + 2].t === 'ref') i += 2;
            continue;
          }
          var t2 = toks[i + 1];
          if (t2 && t2.t === 'op' && t2.v === ':' && toks[i + 2] && toks[i + 2].t === 'ref') {
            if (toks[i + 2].sheet) { i += 2; continue; }
            var c1 = Math.min(t.v[0], toks[i + 2].v[0]), c2 = Math.max(t.v[0], toks[i + 2].v[0]);
            var r1 = Math.min(t.v[1], toks[i + 2].v[1]), r2 = Math.max(t.v[1], toks[i + 2].v[1]);
            for (var r = Math.max(0, r1); r <= Math.min(ROWS - 1, r2); r++)
              for (var c = Math.max(0, c1); c <= Math.min(COLS - 1, c2); c++) out.push([c, r]);
            i += 2;
          } else {
            if (t.v[0] >= 0 && t.v[0] < COLS && t.v[1] >= 0 && t.v[1] < ROWS) out.push(t.v);
          }
        }
        return out;
      } catch (e) { return []; }
    }

    return {
      evalCell: function (r, c, memo, stack) { return evalCellIn(selfCtx, r, c, stack || [], memo); },
      evalFormula: function (src, memo) { return evalExpr(src, [], memo || new Map(), selfCtx); },
      tokenize: tokenize,
      rewriteRefs: rewriteRefs,
      rewriteRefsWhere: rewriteRefsWhere,
      rewriteRefsSorted: rewriteRefsSorted,
      matchCriteria: matchCriteria,
      refsOf: refsOf
    };
  }

  /* ═══════════ 数据验证 / 条件格式（纯逻辑，UI 只做存储与对话框） ═══════════ */
  function numOr(v, d) { var n = parseFloat(v); return isNaN(n) ? d : n; }
  /* 数据验证：raw 为待提交的原始内容，rule {type:'num'|'len'|'list', op, v1, v2, list}
   * 返回 null（通过）或错误描述字符串；空值默认放行（对应 Excel"忽略空值"）。 */
  function dvCheck(raw, rule) {
    if (!rule || !rule.type || raw === '' || raw == null) return null;
    var s = String(raw);
    if (rule.type === 'list') {
      var opts = String(rule.list || '').split(',').map(function (x) { return x.trim(); })
        .filter(function (x) { return x !== ''; });
      if (!opts.length) return null;
      var lv = s.trim().toLowerCase();
      for (var i = 0; i < opts.length; i++) {
        if (opts[i].toLowerCase() === lv) return null;
      }
      return '值不在允许的列表中';
    }
    function cmp(a, x, y, unit) {
      switch (rule.op) {
        case 'between': return (a >= Math.min(x, y) && a <= Math.max(x, y)) ? null : unit + '需介于 ' + Math.min(x, y) + ' ~ ' + Math.max(x, y);
        case 'notBetween': return (a < Math.min(x, y) || a > Math.max(x, y)) ? null : unit + '不能介于 ' + Math.min(x, y) + ' ~ ' + Math.max(x, y);
        case 'eq': return a === x ? null : unit + '需等于 ' + x;
        case 'gt': return a > x ? null : unit + '需大于 ' + x;
        case 'lt': return a < x ? null : unit + '需小于 ' + x;
        case 'ge': return a >= x ? null : unit + '需大于等于 ' + x;
        case 'le': return a <= x ? null : unit + '需小于等于 ' + x;
      }
      return null;
    }
    if (rule.type === 'num') {
      if (!NUM_RE.test(s.trim())) return '需要输入数字';
      return cmp(parseFloat(s), numOr(rule.v1, 0), numOr(rule.v2, numOr(rule.v1, 0)), '');
    }
    if (rule.type === 'len') {
      return cmp(s.length, numOr(rule.v1, 0), numOr(rule.v2, numOr(rule.v1, 0)), '长度');
    }
    return null;
  }
  /* 条件格式：value 为单元格求值结果（数字或字符串），rule {op, v1, v2}
   * op: gt/lt/ge/le/eq/ne/between/notBetween/contains/notContains/begins/ends/empty/notEmpty；
   * 数值优先，文本比较忽略大小写。kind = 'bar'|'scale'|'icon' 的规则仅作视觉呈现，不参与条件判定。 */
  function cfMatch(value, rule) {
    if (!rule || !rule.op) return false;
    var sv = String(value == null ? '' : value);
    var op = rule.op;
    if (op === 'empty') return sv === '';
    if (op === 'notEmpty') return sv !== '';
    var needle = String(rule.v1 == null ? '' : rule.v1).toLowerCase();
    if (op === 'contains') return sv.toLowerCase().indexOf(needle) >= 0;
    if (op === 'notContains') return sv.toLowerCase().indexOf(needle) < 0;
    if (op === 'begins') return sv.toLowerCase().indexOf(needle) === 0;
    if (op === 'ends') { var sl = sv.toLowerCase(); return sl.length >= needle.length && sl.slice(sl.length - needle.length) === needle; }
    var vNum = typeof value === 'number' || (sv !== '' && NUM_RE.test(sv.trim()));
    var cNum = NUM_RE.test(String(rule.v1).trim());
    if (!(vNum && cNum)) {
      var sa = sv.trim().toLowerCase(), sb = String(rule.v1 == null ? '' : rule.v1).trim().toLowerCase();
      return (op === 'eq' && sa === sb) || (op === 'ne' && sa !== sb);
    }
    var a = +sv, x = numOr(rule.v1, 0), y = numOr(rule.v2, x);
    switch (op) {
      case 'gt': return a > x;
      case 'lt': return a < x;
      case 'ge': return a >= x;
      case 'le': return a <= x;
      case 'ne': return a !== x;
      case 'eq': return a === x;
      case 'between': return a >= Math.min(x, y) && a <= Math.max(x, y);
      case 'notBetween': return a < Math.min(x, y) || a > Math.max(x, y);
    }
    return false;
  }

  /* ═══════════ 图表（数据提取 + SVG 生成，零 DOM 可单测） ═══════════ */
  var CHART_COLORS = ['#3E7BC4', '#4C8A4F', '#D4A85E', '#8A5A5A', '#5F7BA6', '#7A7A52'];
  function isNumV(v) { return typeof v === 'number' || (v !== '' && v != null && NUM_RE.test(String(v).trim())); }
  function numV(v) { return typeof v === 'number' ? v : parseFloat(v); }
  function escXml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  /* 从二维数据网格提取图表数据（Excel 的"自动"习惯）：
   * 第一行全文本 → 系列名；第一列全文本（不止一列）→ 类目；
   * 其余按数值取，文本按 0 计；无表头时用序号/系列N 兜底。 */
  function pickChartData(rows) {
    rows = rows || [];
    var nr = rows.length, nc = 0;
    rows.forEach(function (r) { nc = Math.max(nc, r.length); });
    if (!nr || !nc) return { cats: [], series: [] };
    function rowKind(ri) {
      var t = false, n = false;
      for (var c = 0; c < nc; c++) {
        var v = rows[ri][c];
        if (v === '' || v == null) continue;
        if (isNumV(v)) n = true; else t = true;
      }
      return t && !n;
    }
    var headRow = nr > 1 && rowKind(0);
    var headCol = false;
    if (nc > 1) {   // 第一列全文本（表头行不计入判断，因首列可能同为文本）
      var t = false, n = false;
      for (var r = headRow ? 1 : 0; r < nr; r++) {
        var v2 = rows[r][0];
        if (v2 === '' || v2 == null) continue;
        if (isNumV(v2)) n = true; else t = true;
      }
      headCol = t && !n;
    }
    var r0 = headRow ? 1 : 0, c0 = headCol ? 1 : 0;
    var cats = [];
    for (var r2 = r0; r2 < nr; r2++) {
      var lab = headCol ? rows[r2][0] : '';
      cats.push(lab === '' || lab == null ? String(r2 - r0 + 1) : String(lab));
    }
    var series = [];
    for (var c3 = c0; c3 < nc; c3++) {
      var name = headRow ? String(rows[0][c3] === '' || rows[0][c3] == null ? '系列' + (c3 - c0 + 1) : rows[0][c3]) : '系列' + (c3 - c0 + 1);
      var data = [];
      for (var r3 = r0; r3 < nr; r3++) data.push(isNumV(rows[r3][c3]) ? numV(rows[r3][c3]) : 0);
      series.push({ name: name, data: data });
    }
    return { cats: cats, series: series };
  }
  function xmlText(out, x, y, s, o) {
    o = o || {};
    out.push('<text x="' + x + '" y="' + y + '" font-size="' + (o.fs || 11) + '" fill="' + (o.fill || '#5F6672') + '"' +
      (o.anchor ? ' text-anchor="' + o.anchor + '"' : '') +
      (o.weight ? ' font-weight="' + o.weight + '"' : '') + '>' + escXml(s) + '</text>');
  }
  function truncLabel(s, n) { s = String(s); return s.length > n ? s.slice(0, n) + '…' : s; }
  function chartFrame(w, h, out) {
    out.unshift('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + h + '" font-family="sans-serif">');
    out.push('</svg>');
    return out.join('');
  }
  function axesAndTicks(out, w, h, min, max) {
    var padL = 46, padR = 12, padT = 16, padB = 36;
    var iw = w - padL - padR, ih = h - padT - padB;
    out.push('<line x1="' + padL + '" y1="' + padT + '" x2="' + padL + '" y2="' + (padT + ih) + '" stroke="#C9CDD4"/>');
    out.push('<line x1="' + padL + '" y1="' + (padT + ih) + '" x2="' + (w - padR) + '" y2="' + (padT + ih) + '" stroke="#C9CDD4"/>');
    for (var g = 0; g <= 4; g++) {
      var val = min + (max - min) * g / 4;
      var y = padT + ih - (val - min) / (max - min) * ih;
      out.push('<line x1="' + padL + '" y1="' + y + '" x2="' + (w - padR) + '" y2="' + y + '" stroke="#E0E3E7"/>');
      xmlText(out, padL - 6, y + 4, fmtNum(+val.toFixed(6)), { anchor: 'end', fs: 10 });
    }
    return { padL: padL, padT: padT, iw: iw, ih: ih };
  }
  function chartLegend(out, series, w, y) {
    var n = series.length, slot = (w - 24) / n;
    series.forEach(function (s, i) {
      var x = 12 + slot * i;
      out.push('<rect x="' + x + '" y="' + y + '" width="9" height="9" rx="2" fill="' + CHART_COLORS[i % CHART_COLORS.length] + '"/>');
      xmlText(out, x + 13, y + 9, truncLabel(s.name, 8), { fs: 10.5 });
    });
  }
  function chartBarSVG(cd, w, h) {
    var cats = cd.cats, series = cd.series;
    var out = [];
    var max = -Infinity, min = 0;
    series.forEach(function (s) { s.data.forEach(function (v) { if (v > max) max = v; if (v < min) min = v; }); });
    if (max === -Infinity) max = 1;
    if (max === min) max = min + 1;
    var ax = axesAndTicks(out, w, h, min, max);
    var catW = ax.iw / Math.max(1, cats.length);
    var barW = Math.max(2, Math.min(catW * 0.72 / Math.max(1, series.length), 42));
    var y0v = ax.padT + ax.ih - (0 - min) / (max - min) * ax.ih;
    var skip = Math.ceil(cats.length / 12);
    cats.forEach(function (cat, i) {
      var cx = ax.padL + catW * i;
      series.forEach(function (s, j) {
        var v = s.data[i] || 0;
        var yv = ax.padT + ax.ih - (v - min) / (max - min) * ax.ih;
        var bh = Math.max(1, Math.abs(y0v - yv));
        out.push('<rect x="' + (cx + catW * 0.14 + j * barW).toFixed(1) + '" y="' + Math.min(yv, y0v).toFixed(1) +
          '" width="' + Math.max(1, barW - 1.5).toFixed(1) + '" height="' + bh.toFixed(1) +
          '" rx="1.5" fill="' + CHART_COLORS[j % CHART_COLORS.length] + '"/>');
      });
      if (i % skip === 0) xmlText(out, cx + catW / 2, ax.padT + ax.ih + 14, truncLabel(cat, 6), { anchor: 'middle', fs: 10.5 });
    });
    if (series.length > 1) chartLegend(out, series, w, h - 12);
    return chartFrame(w, h, out);
  }
  function chartLineSVG(cd, w, h, area) {
    var cats = cd.cats, series = cd.series;
    var out = [];
    var max = -Infinity, min = 0;
    series.forEach(function (s) { s.data.forEach(function (v) { if (v > max) max = v; if (v < min) min = v; }); });
    if (max === -Infinity) max = 1;
    if (max === min) max = min + 1;
    var ax = axesAndTicks(out, w, h, min, max);
    var catW = ax.iw / Math.max(1, cats.length);
    var skip = Math.ceil(cats.length / 12);
    cats.forEach(function (cat, i) {
      if (i % skip === 0) xmlText(out, ax.padL + catW * (i + 0.5), ax.padT + ax.ih + 14, truncLabel(cat, 6), { anchor: 'middle', fs: 10.5 });
    });
    var baseY = ax.padT + ax.ih - (0 - min) / (max - min) * ax.ih;
    series.forEach(function (s, j) {
      var col = CHART_COLORS[j % CHART_COLORS.length];
      var ptsArr = s.data.map(function (v, i) {
        return (ax.padL + catW * (i + 0.5)).toFixed(1) + ',' + (ax.padT + ax.ih - (v - min) / (max - min) * ax.ih).toFixed(1);
      });
      if (area && ptsArr.length) {
        var poly = (ax.padL + catW * 0.5).toFixed(1) + ',' + baseY.toFixed(1) + ' ' + ptsArr.join(' ') + ' ' +
          (ax.padL + catW * (ptsArr.length - 0.5)).toFixed(1) + ',' + baseY.toFixed(1);
        out.push('<polygon points="' + poly + '" fill="' + col + '" fill-opacity="0.22" stroke="none"/>');
      }
      out.push('<polyline points="' + ptsArr.join(' ') + '" fill="none" stroke="' + col + '" stroke-width="2" stroke-linejoin="round"/>');
      s.data.forEach(function (v, i) {
        out.push('<circle cx="' + (ax.padL + catW * (i + 0.5)).toFixed(1) + '" cy="' +
          (ax.padT + ax.ih - (v - min) / (max - min) * ax.ih).toFixed(1) + '" r="2.5" fill="' + col + '"/>');
      });
    });
    if (series.length > 1) chartLegend(out, series, w, h - 12);
    return chartFrame(w, h, out);
  }
  function chartScatterSVG(cd, w, h) {
    var cats = cd.cats, series = cd.series;
    var out = [];
    var max = -Infinity, min = 0;
    series.forEach(function (s) { s.data.forEach(function (v) { if (v > max) max = v; if (v < min) min = v; }); });
    if (max === -Infinity) max = 1;
    if (max === min) max = min + 1;
    var ax = axesAndTicks(out, w, h, min, max);
    var catW = ax.iw / Math.max(1, cats.length);
    var skip = Math.ceil(cats.length / 12);
    cats.forEach(function (cat, i) {
      if (i % skip === 0) xmlText(out, ax.padL + catW * (i + 0.5), ax.padT + ax.ih + 14, truncLabel(cat, 6), { anchor: 'middle', fs: 10.5 });
    });
    series.forEach(function (s, j) {
      var col = CHART_COLORS[j % CHART_COLORS.length];
      s.data.forEach(function (v, i) {
        var cx = ax.padL + catW * (i + 0.5);
        var cy = ax.padT + ax.ih - (v - min) / (max - min) * ax.ih;
        out.push('<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="4" fill="' + col + '" fill-opacity="0.75" stroke="#fff" stroke-width="1"/>');
      });
    });
    if (series.length > 1) chartLegend(out, series, w, h - 12);
    return chartFrame(w, h, out);
  }
  function chartPieSVG(cd, w, h, doughnut) {
    var cats = cd.cats, data = (cd.series[0] || { data: [] }).data;
    var out = [];
    var total = 0;
    data.forEach(function (v) { total += Math.max(0, v); });
    if (total <= 0) {
      xmlText(out, w / 2, h / 2, '选区没有正数数据', { anchor: 'middle' });
      return chartFrame(w, h, out);
    }
    var cx = w * 0.34, cy = h / 2, r = Math.min(w * 0.30, h / 2 - 24);
    var ang = -Math.PI / 2;
    data.forEach(function (v, i) {
      if (v <= 0) return;
      var frac = Math.max(0, v) / total;
      var a2 = ang + frac * Math.PI * 2;
      var large = frac > 0.5 ? 1 : 0;
      out.push('<path d="M' + cx + ' ' + cy +
        ' L' + (cx + r * Math.cos(ang)).toFixed(2) + ' ' + (cy + r * Math.sin(ang)).toFixed(2) +
        ' A' + r.toFixed(2) + ' ' + r.toFixed(2) + ' 0 ' + large + ' 1 ' +
        (cx + r * Math.cos(a2)).toFixed(2) + ' ' + (cy + r * Math.sin(a2)).toFixed(2) +
        ' Z" fill="' + CHART_COLORS[i % CHART_COLORS.length] + '" stroke="#fff" stroke-width="1"/>');
      ang = a2;
    });
    if (doughnut) out.push('<circle cx="' + cx + '" cy="' + cy + '" r="' + (r * 0.55).toFixed(2) + '" fill="#fff"/>');
    var ly = Math.max(24, (h - cats.length * 20) / 2);
    cats.forEach(function (cat, i) {
      var v = Math.max(0, data[i] || 0);
      out.push('<rect x="' + (w * 0.62) + '" y="' + ly + '" width="9" height="9" rx="2" fill="' + CHART_COLORS[i % CHART_COLORS.length] + '"/>');
      xmlText(out, w * 0.62 + 14, ly + 9, truncLabel(cat, 8) + ' ' + Math.round(v / total * 100) + '%', { fs: 11 });
      ly += 20;
    });
    return chartFrame(w, h, out);
  }
  function chartSVG(kind, cd, w, h) {
    w = w || 470; h = h || 300;
    if (kind === 'pie') return chartPieSVG(cd, w, h, false);
    if (kind === 'doughnut') return chartPieSVG(cd, w, h, true);
    if (kind === 'line') return chartLineSVG(cd, w, h, false);
    if (kind === 'area') return chartLineSVG(cd, w, h, true);
    if (kind === 'scatter') return chartScatterSVG(cd, w, h);
    return chartBarSVG(cd, w, h);
  }

  /* ═══════════ 数据透视表（纯逻辑：行/列维度交叉聚合 + 行列总计） ═══════════
   * rows: 数据行（不含表头）；fields: 字段名（与列对齐）；
   * opt: { row: 行字段列号, col: 列字段列号（-1 = 不设列维度）,
   *        val: 值字段列号, agg: 'sum'|'count'|'avg'|'max'|'min' }
   * 返回 grid（含表头行 + 总计行）与 rowLabels/colLabels；
   * 空组值记 0；avg 的总计用 Σs/Σn 重算而非均值平方平均。 */
  function pivotData(rows, fields, opt) {
    rows = rows || []; fields = fields || [];
    opt = opt || {};
    var ri = opt.row != null ? opt.row : 0;
    var ci = opt.col != null ? opt.col : -1;
    var vi = opt.val != null ? opt.val : (fields.length - 1);
    var agg = opt.agg || 'sum';
    function newA() { return { s: 0, n: 0, max: -Infinity, min: Infinity }; }
    function mix(a, v) {
      if (v == null || v === '') return;
      var x = isNumV(v) ? numV(v) : 0;
      a.s += x; a.n++;
      if (x > a.max) a.max = x;
      if (x < a.min) a.min = x;
    }
    var rowLabels = [], colLabels = [], seenR = {}, seenC = {};
    var acc = {}, rowA = {}, colA = {}, grand = newA();
    function gkey(rk, ck) { return rk + '\u0001' + ck; }
    rows.forEach(function (row) {
      var rk = String(row[ri] == null ? '' : row[ri]);
      var ck = ci >= 0 ? String(row[ci] == null ? '' : row[ci]) : '';
      if (!seenR[rk]) { seenR[rk] = 1; rowLabels.push(rk); rowA[rk] = newA(); }
      if (ci >= 0 && !seenC[ck]) { seenC[ck] = 1; colLabels.push(ck); colA[ck] = newA(); }
      var v = row[vi];
      mix(acc[gkey(rk, ck)] || (acc[gkey(rk, ck)] = newA()), v);
      mix(rowA[rk], v);
      if (ci >= 0) mix(colA[ck], v);
      mix(grand, v);
    });
    function aggOf(a) {
      if (!a || !a.n) return 0;
      switch (agg) {
        case 'count': return a.n;
        case 'avg': return a.s / a.n;
        case 'max': return a.max;
        case 'min': return a.min;
        default: return a.s;
      }
    }
    var grid = [];
    var head = [(fields[ri] || '行')];
    if (ci >= 0) colLabels.forEach(function (cl) { head.push(cl === '' ? '(空白)' : cl); });
    else head.push(fields[vi] || '值');
    head.push('总计');
    grid.push(head);
    rowLabels.forEach(function (rk) {
      var line = [rk === '' ? '(空白)' : rk];
      if (ci >= 0) colLabels.forEach(function (ck) { line.push(aggOf(acc[gkey(rk, ck)])); });
      else line.push(aggOf(acc[gkey(rk, '')]));
      line.push(aggOf(rowA[rk]));
      grid.push(line);
    });
    var foot = ['总计'];
    if (ci >= 0) colLabels.forEach(function (ck) { foot.push(aggOf(colA[ck])); });
    else foot.push(aggOf(colA['']));
    foot.push(aggOf(grand));
    grid.push(foot);
    return { rowLabels: rowLabels, colLabels: colLabels, grid: grid };
  }

  /* ═══════════ 外部粘贴样式映射（WPS / Excel 的剪贴板 HTML） ═══════════ */
  /* CSS 声明串 → 属性表（全部转小写："background:#FFF;Color:red" → {background:'#fff', color:'red'}） */
  function parseStyleDecl(s) {
    var out = {};
    String(s || '').split(';').forEach(function (d) {
      var i = d.indexOf(':');
      if (i <= 0) return;
      var k = d.slice(0, i).trim().toLowerCase(), v = d.slice(i + 1).trim().toLowerCase();
      if (k) out[k] = v;
    });
    return out;
  }
  /* 颜色白名单：只放行 hex / rgb() / rgba() / 常见 CSS 色名 / transparent。
   * 外部粘贴与远端协作同步的颜色值一律先过这里，杜绝 CSS 注入。 */
  var CSS_NAMED_COLORS = ['black', 'white', 'red', 'green', 'blue', 'yellow', 'orange', 'purple', 'gray', 'grey',
    'silver', 'maroon', 'olive', 'lime', 'aqua', 'cyan', 'magenta', 'fuchsia', 'navy', 'teal', 'pink', 'brown'];
  function safeColor(c) {
    var s = String(c == null ? '' : c).trim().toLowerCase();
    if (!s) return '';
    if (/^#[0-9a-f]{3,8}$/.test(s)) return s;
    if (/^rgba?\([\d\s,%.]+\)$/.test(s)) return s;
    if (s === 'transparent') return s;
    if (CSS_NAMED_COLORS.indexOf(s) >= 0) return s;
    return '';
  }
  /* 剪贴板 HTML 的单元格样式 → 表格属性；
   * 忽略 WPS/Excel 的系统色占位（windowtext/window）与 none/transparent。 */
  function pasteStyleToProps(st) {
    if (!st) return null;
    var COLOR_RE = /(?:#\w+|rgba?\([^)]*\)|\b[a-z]+\b)/;
    var SKIP = ['none', 'transparent', 'window', 'auto', 'windowtext'];
    var o = {};
    var bg = COLOR_RE.exec(st['background-color'] || st['background'] || '');
    if (bg && SKIP.indexOf(bg[0]) < 0) { var b = safeColor(bg[0]); if (b) o.bg = b; }
    var fg = COLOR_RE.exec(st.color || '');
    if (fg && SKIP.indexOf(fg[0]) < 0) { var f = safeColor(fg[0]); if (f) o.color = f; }
    var fw = st['font-weight'] || '';
    o.bold = fw === 'bold' || fw === 'bolder' || (parseFloat(fw) >= 600);
    o.italic = st['font-style'] === 'italic';
    o.underline = /underline/.test(st['text-decoration'] || '');
    if (st['text-align'] === 'center' || st['text-align'] === 'right') o.align = st['text-align'];
    var fs = /([\d.]+)\s*(pt|px)?/.exec(st['font-size'] || '');
    if (fs) o.fs = Math.round(parseFloat(fs[1]) * (fs[2] === 'px' ? 1 : 4 / 3));
    return o;
  }

  /* ═══════════ 列类型辅助（纯函数） ═══════════ */
  /* 选项色块文字色：背景亮度 > 0.6 用深字，否则白字 */
  function tagInk(bg) {
    var m = /^#([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})$/.exec(bg);
    if (!m) return '#24292E';
    var lum = (0.2126 * parseInt(m[1], 16) + 0.7152 * parseInt(m[2], 16) + 0.0722 * parseInt(m[3], 16)) / 255;
    return lum > 0.6 ? '#24292E' : '#fff';
  }
  /* 进度值：0~1 视为比例，>1 视为百分比数值；非数值返回 -1 */
  function progressPct(v) {
    var n = typeof v === 'number' ? v : (NUM_RE.test(String(v).trim()) ? parseFloat(v) : NaN);
    if (isNaN(n)) return -1;
    var p = n <= 1 ? n * 100 : n;
    return Math.max(0, Math.min(100, Math.round(p)));
  }

  /* ═══════════ CSV / TSV 导入导出（纯函数） ═══════════ */
  /* 解析 CSV/TSV：自动识别分隔符（tab 多于逗号按 TSV）、双引号字段（"" 转义、内含逗号/换行）、BOM。 */
  function parseCSV(text) {
    var s = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    var head = s.slice(0, 2000);
    var delim = ((head.match(/\t/g) || []).length > (head.match(/,/g) || []).length) ? '\t' : ',';
    var rows = [], row = [], cur = '', i = 0, inQ = false;
    if (s.charAt(0) === '\ufeff') i = 1;
    while (i < s.length) {
      var ch = s.charAt(i);
      if (inQ) {
        if (ch === '"') {
          if (s.charAt(i + 1) === '"') { cur += '"'; i += 2; continue; }
          inQ = false; i++; continue;
        }
        cur += ch; i++; continue;
      }
      if (ch === '"' && cur === '') { inQ = true; i++; continue; }
      if (ch === delim) { row.push(cur); cur = ''; i++; continue; }
      if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; i++; continue; }
      cur += ch; i++;
    }
    row.push(cur); rows.push(row);
    while (rows.length && rows[rows.length - 1].every(function (v) { return v === ''; })) rows.pop();
    return { rows: rows, delim: delim };
  }
  function csvCell(v) {
    v = String(v == null ? '' : v);
    // 防 CSV 公式注入：以 = + - @ 开头的非纯数字文本前置单引号（Excel/WPS 惯例）
    if (/^[=+\-@]/.test(v) && !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(v)) v = "'" + v;
    if (/[",\n\t]/.test(v)) return '"' + v.replace(/"/g, '""') + '"';
    return v;
  }
  function toCSV(rows) {
    return '\ufeff' + rows.map(function (r) { return r.map(csvCell).join(','); }).join('\n');
  }

  /* ═══════════ XLSX（OOXML）读写 —— 零依赖：写入用 STORE zip，读取用 DecompressionStream ═══════════ */
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  /* files: [{name, data:Uint8Array}] → zip 字节（全部 STORE 无压缩） */
  function zipStore(files) {
    var enc = new TextEncoder();
    var parts = [], central = [], offset = 0;
    files.forEach(function (f) {
      var nameB = enc.encode(f.name);
      var data = f.data, crc = crc32(data), sz = data.length;
      var lh = new Uint8Array(30 + nameB.length);
      var dv = new DataView(lh.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, 0, true);            // general purpose flags
      dv.setUint16(8, 0, true);            // method: store
      dv.setUint16(10, 0, true);           // mod time
      dv.setUint16(12, 0x2100, true);      // mod date（1980-02-01，与中央目录一致）
      dv.setUint32(14, crc, true);         // CRC32 @ 14（APPNOTE：sig0 ver4 flag6 meth8 time10 date12 crc14 csize18 usize22 nlen26）
      dv.setUint32(18, sz, true);          // 压缩尺寸 @ 18
      dv.setUint32(22, sz, true);          // 原始尺寸 @ 22
      dv.setUint16(26, nameB.length, true);
      lh.set(nameB, 30);
      parts.push(lh, data);
      var ch = new Uint8Array(46 + nameB.length);
      var cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
      cv.setUint16(12, 0, true); cv.setUint16(14, 0x2100, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, sz, true); cv.setUint32(24, sz, true);
      cv.setUint16(28, nameB.length, true);
      cv.setUint32(42, offset, true);
      ch.set(nameB, 46);
      central.push(ch);
      offset += lh.length + sz;
    });
    var cdSize = central.reduce(function (s, c) { return s + c.length; }, 0);
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    var out = new Uint8Array(offset + cdSize + 22), pos = 0;
    parts.concat(central).forEach(function (p) { out.set(p, pos); pos += p.length; });
    out.set(eocd, pos);
    return out;
  }
  /* ZIP 读取：扫 central directory → { 文件名: {method, data} }（解压由调用方异步做） */
  function parseZip(bytes) {
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var i = bytes.length - 22;
    while (i >= 0 && dv.getUint32(i, true) !== 0x06054b50) i--;
    if (i < 0) {
      // 按文件头魔数分类诊断：加密 xlsx / 旧版 xls 是 OLE 容器（D0 CF 11 E0），不是 zip
      var head = bytes.length >= 4 ? dv.getUint32(0, true) : 0;
      if (head === 0xe011cfd0) throw new Error('该文件是加密的 XLSX 或旧版 .xls 格式，请先用 Excel/WPS 另存为普通 .xlsx（不带密码）再导入');
      if ((head & 0xffff) === 0x4b50) throw new Error('zip 目录损坏或文件不完整（下载/传输被截断），请重新导出后再试');
      throw new Error('不是有效的 XLSX 文件（缺少 zip 特征，请确认扩展名与实际格式一致）');
    }
    var n = dv.getUint16(i + 10, true);
    var p = dv.getUint32(i + 16, true);
    var dec = new TextDecoder();
    var entries = {};
    for (var e = 0; e < n; e++) {
      if (p + 46 > bytes.length) break;          // 中央目录项越界（截断/伪造的 zip）
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      var method = dv.getUint16(p + 10, true);
      var csize = dv.getUint32(p + 20, true);
      var nameLen = dv.getUint16(p + 28, true);
      var extraLen = dv.getUint16(p + 30, true);
      var cmtLen = dv.getUint16(p + 32, true);
      var lho = dv.getUint32(p + 42, true);
      if (lho + 30 > bytes.length) break;        // 本地头越界
      var name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
      var lnLen = dv.getUint16(lho + 26, true);
      var leLen = dv.getUint16(lho + 28, true);
      var dataOff = lho + 30 + lnLen + leLen;
      if (dataOff + csize > bytes.length) csize = Math.max(0, bytes.length - dataOff);  // 钳制到文件末尾
      entries[name] = { method: method, data: bytes.subarray(dataOff, dataOff + csize) };
      p += 46 + nameLen + extraLen + cmtLen;
    }
    return entries;
  }
  async function inflateEntry(raw, method) {
    if (method === 0) return raw;
    if (method !== 8 || typeof DecompressionStream === 'undefined') throw new Error('不支持的压缩方式');
    var ds = new DecompressionStream('deflate-raw');
    var stream = new Blob([raw]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  function xmlEsc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  /* 0-based 列号 → 列字母（支持 AA+，超出 colName 的 26 列限制） */
  function colLetters(n) {
    var s = '';
    n++;
    while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
    return s;
  }
  function lettersToIdx(s) {
    var n = 0;
    for (var i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64);
    return n - 1;
  }
  function cssToArgb(c) {
    var s = String(c || '').trim().toLowerCase();
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
    if (!m) return '';
    var h = m[1];
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    if (h.length === 8) return (h.slice(6, 8) + h.slice(0, 6)).toUpperCase();
    return 'FF' + h.toUpperCase();
  }
  function fmtOoxml(f) {
    if (!f) return null;
    if (typeof f === 'string') return { code: f.replace(/nn/g, 'mm') };
    if (f.mode === 'date') return { code: String(f.pat || 'yyyy-mm-dd').replace(/nn/g, 'mm') };
    if (f.mode === 'custom') return { code: String(f.pat || 'General').replace(/nn/g, 'mm') };
    if (f.mode === 'pct') {
      var d = typeof f.dec === 'number' ? f.dec : 0;
      return { code: '0' + (d > 0 ? '.' + new Array(d + 1).join('0') : '') + '%' };
    }
    if (f.mode === 'cur') {
      var d2 = typeof f.dec === 'number' ? f.dec : 2;
      return { code: '"¥"#,##0' + (d2 > 0 ? '.' + new Array(d2 + 1).join('0') : '') };
    }
    if (typeof f.dec === 'number' && f.dec > 0) return { code: '0' + '.' + new Array(f.dec + 1).join('0') };
    return null;
  }
  /* 工作簿样式表：把单元格样式去重成 fonts/fills/borders/numFmts/cellXfs */
  function xlsxStyleBook() {
    var fonts = [{ st: {} }];
    var fills = [{ t: 'none' }, { t: 'gray125' }];
    var borders = [{}, null];
    var xfs = [{ font: 0, fill: 0, border: 0, numFmt: 0, align: '', wrap: 0 }];
    var fontIdx = {}, fillIdx = {}, borderIdx = { thin: 2 }, xfIdx = {};
    var numFmts = [], numFmtIdx = {}, nextNumFmt = 164;
    function isDefault(st) {
      return !(st.bold || st.italic || st.underline || st.strike || cssToArgb(st.color) || cssToArgb(st.bg) ||
        (st.fs && st.fs !== 11) || st.align || st.wrap || st.border);
    }
    function numFmtId(code) {
      if (!code) return 0;
      if (numFmtIdx[code] != null) return numFmtIdx[code];
      var id = nextNumFmt++;
      numFmtIdx[code] = id; numFmts.push({ id: id, code: code });
      return id;
    }
    function font(st) {
      var key = [st.bold ? 1 : 0, st.italic ? 1 : 0, st.underline ? 1 : 0, st.strike ? 1 : 0,
        cssToArgb(st.color) || 'FF000000', st.fs || 11].join('|');
      if (key === '0|0|0|0|FF000000|11') return 0;
      if (fontIdx[key] != null) return fontIdx[key];
      var id = fonts.length; fontIdx[key] = id; fonts.push({ st: st }); return id;
    }
    function fillIdFor(st) {
      var argb = cssToArgb(st.bg);
      if (!argb) return 0;
      if (fillIdx[argb] != null) return fillIdx[argb];
      var id = fills.length; fillIdx[argb] = id; fills.push({ t: 'solid', argb: argb }); return id;
    }
    function borderIdFor(st) {
      if (!st.border) return 0;
      if (!borders[2]) borders[2] = { t: 'thin' };
      return 2;
    }
    function xf(st, fmt) {
      st = st || {};
      if (!fmt && isDefault(st)) return 0;
      var st0 = { bold: st.bold, italic: st.italic, underline: st.underline, strike: st.strike,
        color: st.color, bg: st.bg, fs: st.fs, align: st.align, wrap: st.wrap, border: st.border };
      var fid = font(st0), flid = fillIdFor(st0), bdid = borderIdFor(st0);
      var nf = numFmtId(fmt ? fmt.code : null);
      var key = [fid, flid, bdid, nf, st0.align || '', st0.wrap ? 1 : 0].join('|');
      if (xfIdx[key] != null) return xfIdx[key];
      var id = xfs.length; xfIdx[key] = id;
      xfs.push({ font: fid, fill: flid, border: bdid, numFmt: nf, align: st0.align || '', wrap: st0.wrap ? 1 : 0 });
      return id;
    }
    function xml() {
      var out = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">';
      if (numFmts.length) {
        out += '<numFmts count="' + numFmts.length + '">' + numFmts.map(function (n) {
          return '<numFmt numFmtId="' + n.id + '" formatCode="' + xmlEsc(n.code) + '"/>';
        }).join('') + '</numFmts>';
      }
      out += '<fonts count="' + fonts.length + '">';
      fonts.forEach(function (f) {
        var s = f.st;
        out += '<font>' + (s.bold ? '<b/>' : '') + (s.italic ? '<i/>' : '') + (s.underline ? '<u/>' : '') + (s.strike ? '<strike/>' : '') +
          '<sz val="' + (s.fs || 11) + '"/><color rgb="' + (cssToArgb(s.color) || 'FF000000') + '"/><name val="Calibri"/></font>';
      });
      out += '</fonts><fills count="' + fills.length + '">';
      fills.forEach(function (f) {
        if (f.t === 'none') out += '<fill><patternFill patternType="none"/></fill>';
        else if (f.t === 'gray125') out += '<fill><patternFill patternType="gray125"/></fill>';
        else out += '<fill><patternFill patternType="solid"><fgColor rgb="' + f.argb + '"/><bgColor indexed="64"/></patternFill></fill>';
      });
      out += '</fills><borders count="' + borders.length + '">';
      borders.forEach(function (b) {
        if (b && b.t === 'thin') out += '<border><left style="thin"><color rgb="FF000000"/></left><right style="thin"><color rgb="FF000000"/></right><top style="thin"><color rgb="FF000000"/></top><bottom style="thin"><color rgb="FF000000"/></bottom><diagonal/></border>';
        else out += '<border><left/><right/><top/><bottom/><diagonal/></border>';
      });
      out += '</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>';
      out += '<cellXfs count="' + xfs.length + '">';
      xfs.forEach(function (x) {
        var h = x.align === 'center' ? 'center' : x.align === 'right' ? 'right' : x.align === 'left' ? 'left' : 'general';
        out += '<xf numFmtId="' + x.numFmt + '" fontId="' + x.font + '" fillId="' + x.fill + '" borderId="' + x.border + '" xfId="0"' +
          ' applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">' +
          '<alignment horizontal="' + h + '"' + (x.wrap ? ' wrapText="1"' : '') + '/></xf>';
      });
      out += '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
      return out;
    }
    return { xf: xf, xml: xml };
  }
  /* sheet 支持两种形态：
   *   旧：数组 rows（纯值）；
   *   新：{ rows?, cells:[{r,c,raw,display,fmt,style}], merges:[[r,c,rs,cs]], colWidths, rowHeights, freezeRows, freezeCols }。 */
  function sheetXml(sheet, styleBook) {
    if (Array.isArray(sheet)) sheet = { rows: sheet };
    var cells = sheet.cells;
    var out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'];
    var fzr = sheet.freezeRows || 0, fzc = sheet.freezeCols || 0;
    if (fzr || fzc) {
      out.push('<sheetViews><sheetView workbookViewId="0"><pane' +
        (fzc ? ' xSplit="' + fzc + '"' : '') + (fzr ? ' ySplit="' + fzr + '"' : '') +
        ' topLeftCell="' + colLetters(fzc) + (fzr + 1) + '" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>');
    }
    var cw = sheet.colWidths || {};
    var colKeys = Object.keys(cw).filter(function (k) { return cw[k] != null; }).map(Number);
    if (colKeys.length) {
      out.push('<cols>');
      colKeys.sort(function (a, b) { return a - b; }).forEach(function (c) {
        out.push('<col min="' + (c + 1) + '" max="' + (c + 1) + '" width="' + Math.max(4.5, (+cw[c] / 7)).toFixed(2) + '" customWidth="1"/>');
      });
      out.push('</cols>');
    }
    out.push('<sheetData>');
    if (cells) {
      var rowsMap = {};
      cells.forEach(function (cell) {
        (rowsMap[cell.r] || (rowsMap[cell.r] = [])).push(cell);
      });
      Object.keys(rowsMap).map(Number).sort(function (a, b) { return a - b; }).forEach(function (r) {
        var line = rowsMap[r].sort(function (a, b) { return a.c - b.c; });
        var rh = sheet.rowHeights && sheet.rowHeights[r];
        out.push('<row r="' + (r + 1) + '"' + (rh ? ' ht="' + (rh * 0.75).toFixed(2) + '" customHeight="1"' : '') + '>');
        line.forEach(function (cell) {
          var ref = colLetters(cell.c) + (r + 1);
          var raw = cell.raw == null ? '' : String(cell.raw);
          var fmt = fmtOoxml(cell.fmt);
          var sIdx = styleBook ? styleBook.xf(cell.style, fmt) : 0;
          var sAttr = sIdx ? ' s="' + sIdx + '"' : '';
          if (raw.charAt(0) === '=') {
            var disp = cell.display == null ? '' : String(cell.display);
            var isNumeric = /^-?\d+(\.\d+)?$/.test(disp.trim());
            out.push('<c r="' + ref + '"' + sAttr + (isNumeric ? '' : ' t="str"') + '><f>' + xmlEsc(raw.slice(1)) + '</f><v>' + xmlEsc(disp) + '</v></c>');
          } else if (raw !== '') {
            if (NUM_RE.test(raw.trim())) out.push('<c r="' + ref + '"' + sAttr + '><v>' + raw.trim() + '</v></c>');
            else out.push('<c r="' + ref + '"' + sAttr + ' t="inlineStr"><is><t xml:space="preserve">' + xmlEsc(raw) + '</t></is></c>');
          } else if (sIdx) out.push('<c r="' + ref + '"' + sAttr + '/>');
        });
        out.push('</row>');
      });
    } else {
      var rows = sheet.rows || [];
      rows.forEach(function (row, r) {
        var rh2 = sheet.rowHeights && sheet.rowHeights[r];
        out.push('<row r="' + (r + 1) + '"' + (rh2 ? ' ht="' + (rh2 * 0.75).toFixed(2) + '" customHeight="1"' : '') + '>');
        row.forEach(function (v, c) {
          if (v === '' || v == null) return;
          var ref = colLetters(c) + (r + 1);
          var s = String(v);
          if (/^-?\d+(\.\d+)?$/.test(s.trim())) out.push('<c r="' + ref + '"><v>' + s.trim() + '</v></c>');
          else out.push('<c r="' + ref + '" t="inlineStr"><is><t xml:space="preserve">' + xmlEsc(s) + '</t></is></c>');
        });
        out.push('</row>');
      });
    }
    out.push('</sheetData>');
    if (sheet.merges && sheet.merges.length) {
      out.push('<mergeCells count="' + sheet.merges.length + '">');
      sheet.merges.forEach(function (m) {
        var r1 = m[0], c1 = m[1], r2 = m[0] + m[2] - 1, c2 = m[1] + m[3] - 1;
        out.push('<mergeCell ref="' + colLetters(c1) + (r1 + 1) + ':' + colLetters(c2) + (r2 + 1) + '"/>');
      });
      out.push('</mergeCells>');
    }
    out.push('</worksheet>');
    return out.join('');
  }
  /* sheets: [{name, rows:[[...]]} | {name, cells, merges, colWidths, rowHeights, freezeRows, freezeCols}] → xlsx 字节 */
  function buildXlsx(sheets) {
    var styleBook = xlsxStyleBook();
    var sheetXmls = sheets.map(function (s) { return sheetXml(s, styleBook); });
    var styleXml = styleBook.xml();
    var ct = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets.map(function (_, i) {
        return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
      }).join('') + '</Types>';
    var rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
    var wb = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      sheets.map(function (s, i) {
        return '<sheet name="' + xmlEsc(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>';
      }).join('') + '</sheets></workbook>';
    var wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets.map(function (_, i) {
        return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>';
      }).join('') +
      '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>';
    var enc = new TextEncoder();
    var files = [
      { name: '[Content_Types].xml', data: enc.encode(ct) },
      { name: '_rels/.rels', data: enc.encode(rels) },
      { name: 'xl/workbook.xml', data: enc.encode(wb) },
      { name: 'xl/_rels/workbook.xml.rels', data: enc.encode(wbRels) },
      { name: 'xl/styles.xml', data: enc.encode(styleXml) }
    ];
    sheets.forEach(function (s, i) {
      files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: enc.encode(sheetXmls[i]) });
    });
    return zipStore(files);
  }
  /* worksheet XML → 行数组（数值 / inlineStr / 共享字符串；公式取缓存值 v） */
  function worksheetRows(xml, shared) {
    if (typeof DOMParser !== 'function') {
      throw new Error('worksheetRows 需要 DOMParser（仅在浏览器/带 DOM 环境可用）');
    }
    var doc2 = new DOMParser().parseFromString(xml, 'application/xml');
    var rows = [];
    var rs = doc2.getElementsByTagName('row');
    for (var i = 0; i < rs.length; i++) {
      var rN = parseInt(rs[i].getAttribute('r') || (i + 1), 10) - 1;
      while (rows.length <= rN) rows.push([]);
      var line = rows[rN];
      var cs = rs[i].getElementsByTagName('c');
      for (var j = 0; j < cs.length; j++) {
        var m = /^([A-Z]+)(\d+)$/.exec(cs[j].getAttribute('r') || '');
        var cN = m ? lettersToIdx(m[1]) : j;
        var t = cs[j].getAttribute('t');
        var v = '';
        if (t === 'inlineStr') {
          var is = cs[j].querySelector('is');
          v = is ? is.textContent : '';
        } else {
          var ve = cs[j].querySelector('v');
          if (ve) {
            v = ve.textContent;
            if (t === 's') v = shared[parseInt(v, 10)] || '';
          }
        }
        // 公式优先还原为 '=...'（若公式文本缺失，如共享公式从属格，则退回缓存值）
        var fe = cs[j].getElementsByTagName('f')[0];
        if (fe && fe.textContent) v = '=' + fe.textContent;
        while (line.length <= cN) line.push('');
        line[cN] = v;
      }
    }
    return rows;
  }
  /* xlsx 字节 → [{name, rows}]（依赖浏览器 DecompressionStream） */
  async function xlsxToSheets(bytes) {
    var zip = parseZip(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    var dec = new TextDecoder();
    async function textOf(name) {
      var e = zip[name];
      if (!e) return '';
      return dec.decode(await inflateEntry(e.data, e.method));
    }
    var relDoc = new DOMParser().parseFromString(await textOf('xl/_rels/workbook.xml.rels'), 'application/xml');
    var relMap = {};
    Array.prototype.forEach.call(relDoc.getElementsByTagName('Relationship'), function (r) {
      relMap[r.getAttribute('Id')] = r.getAttribute('Target');
    });
    var wbDoc = new DOMParser().parseFromString(await textOf('xl/workbook.xml'), 'application/xml');
    var sheetRefs = [];
    Array.prototype.forEach.call(wbDoc.getElementsByTagName('sheet'), function (s) {
      sheetRefs.push({ name: s.getAttribute('name'), rid: s.getAttribute('r:id') });
    });
    var shared = [];
    if (zip['xl/sharedStrings.xml']) {
      var sdoc = new DOMParser().parseFromString(await textOf('xl/sharedStrings.xml'), 'application/xml');
      Array.prototype.forEach.call(sdoc.getElementsByTagName('si'), function (si) {
        shared.push(si.textContent);
      });
    }
    var out = [];
    for (var i = 0; i < sheetRefs.length; i++) {
      var t = (relMap[sheetRefs[i].rid] || '').replace(/^\//, '');
      if (t && !/^xl\//.test(t)) t = 'xl/' + t;
      out.push({ name: sheetRefs[i].name, rows: worksheetRows(await textOf(t), shared) });
    }
    return out;
  }

  /* ═══════════ 出口 ═══════════ */
  var RuiSheetCore = {
    NUM_RE: NUM_RE,
    colName: colName,
    colIdx: colIdx,
    coordName: coordName,
    fmtNum: fmtNum,
    thousands: thousands,
    fmtNumber: fmtNumber,
    serialToDate: serialToDate,
    dateToSerial: dateToSerial,
    fmtDate: fmtDate,
    dvCheck: dvCheck,
    cfMatch: cfMatch,
    pickChartData: pickChartData,
    chartSVG: chartSVG,
    pivotData: pivotData,
    parseStyleDecl: parseStyleDecl,
    pasteStyleToProps: pasteStyleToProps,
    safeColor: safeColor,
    parseCSV: parseCSV,
    toCSV: toCSV,
    tagInk: tagInk,
    progressPct: progressPct,
    crc32: crc32,
    zipStore: zipStore,
    parseZip: parseZip,
    inflateEntry: inflateEntry,
    colLetters: colLetters,
    buildXlsx: buildXlsx,
    worksheetRows: worksheetRows,
    xlsxToSheets: xlsxToSheets,
    createFormulaEngine: createFormulaEngine
  };
  root.RuiSheetCore = RuiSheetCore;
  if (typeof module === 'object' && module.exports) module.exports = RuiSheetCore;
})(typeof self !== 'undefined' ? self : this);
