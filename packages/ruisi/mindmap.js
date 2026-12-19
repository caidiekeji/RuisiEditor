/*!
 * RuiMindmap — 思维导图组件（传入容器即可，无需外部 HTML）
 *
 *   import { RuiMindmap } from 'ruisi'
 *   const mm = RuiMindmap('#my-div', { room: 'demo', name: '张三', url: 'ws://.../ws' })
 *   mm.getDoc() / mm.fit() / mm.exportOutline() / mm.destroy()
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./editor.js'), require('./sheet.core.js'), require('./mindmap.impl.js'));
  } else {
    root.RuiMindmap = factory(root.RuisiEditor, root.RuiSheetCore, root.__ruisiMindmapBoot);
  }
}(typeof self !== 'undefined' ? self : this, function (Editor, SheetCore, boot) {
  'use strict';

  var VERSION = '1.0.0';
  var STYLE_ID = 'ruisi-mindmap-style';
  var CSS = "/* ═══ 设计 token（与表格/编辑器应用同一套冷静克制风格） ═══ */\n  :root {\n    --bg: #F5F7FA; --panel: #FFFFFF; --line: #E3E8EF; --line2: #D5DBE3;\n    --ink: #24292E; --ink2: #5A6472; --ink3: #8A93A0;\n    --accent: #3E7BC4; --accent-soft: #EAF1FA;\n    --ok: #4C8A4F; --warn: #D4A85E; --bad: #B4543F;\n    --radius: 8px; --shadow: 0 4px 16px rgba(15,23,34,.08);\n    font-size: 14px;\n  }\n  * { box-sizing: border-box; }\n  html, body { height: 100%; }\n  body {\n    margin: 0; display: flex; flex-direction: column;\n    font: 14px/1.5 -apple-system, \"PingFang SC\", \"Microsoft YaHei\", sans-serif;\n    color: var(--ink); background: var(--bg); overflow: hidden;\n  }\n\n  /* ═══ 顶栏 ═══ */\n  header {\n    display: flex; align-items: center; gap: 10px;\n    padding: 0 14px; height: 48px; flex: none;\n    background: var(--panel); border-bottom: 1px solid var(--line);\n  }\n  .logo { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 14.5px; }\n  .logo svg { width: 20px; height: 20px; color: var(--accent); }\n  .vsep { width: 1px; height: 22px; background: var(--line); flex: none; }\n  .grow { flex: 1; }\n\n  /* 工具栏按钮（Primitive: ToolButton，线性图标 16×16 / 1.5 描边） */\n  .tbtn {\n    display: inline-flex; align-items: center; justify-content: center;\n    width: 30px; height: 30px; border: 1px solid transparent; border-radius: 6px;\n    background: transparent; color: var(--ink2); cursor: pointer; padding: 0;\n  }\n  .tbtn svg { width: 16px; height: 16px; }\n  .tbtn:hover { background: var(--accent-soft); color: var(--accent); }\n  .tbtn:active { transform: translateY(.5px); }\n  .tbtn.danger:hover { background: #FBEDEA; color: var(--bad); }\n\n  /* 协作面板 */\n  .collab { display: flex; align-items: center; gap: 6px; }\n  .collab input {\n    height: 28px; border: 1px solid var(--line2); border-radius: 6px;\n    padding: 0 8px; font: inherit; font-size: 12.5px; color: var(--ink); background: #fff;\n  }\n  .collab input:focus { outline: none; border-color: var(--accent); }\n  .collab input[type=color] { width: 28px; padding: 2px; cursor: pointer; }\n  #i-room { width: 90px; } #i-name { width: 80px; } #i-url { width: 170px; }\n  .btn {\n    height: 28px; padding: 0 12px; border: 1px solid var(--accent); border-radius: 6px;\n    background: var(--accent); color: #fff; font: inherit; font-size: 12.5px; cursor: pointer;\n  }\n  .btn:hover { opacity: .9; }\n  .dot { width: 9px; height: 9px; border-radius: 50%; background: #B0B8C4; flex: none; }\n  .dot.ok { background: var(--ok); } .dot.busy { background: var(--warn); } .dot.fatal { background: var(--bad); }\n  #status-text { font-size: 12px; color: var(--ink2); white-space: nowrap; }\n  .peers { display: flex; gap: 4px; flex-wrap: nowrap; max-width: 220px; overflow: hidden; }\n  .peer { font-size: 11.5px; padding: 1px 8px; border-radius: 999px; color: #fff; white-space: nowrap; }\n\n  /* ═══ 画布 ═══ */\n  main { position: relative; flex: 1; overflow: hidden; }\n  #mm-svg { width: 100%; height: 100%; display: block; cursor: grab; background:\n    radial-gradient(circle, #E9EDF3 1px, transparent 1px) 0 0 / 22px 22px, var(--bg); }\n  #mm-svg:active { cursor: grabbing; }\n  .mm-node rect { transition: filter .12s; }\n  .mm-node:hover rect { filter: brightness(.97); }\n  .mm-node.sel rect { filter: drop-shadow(0 1px 4px rgba(62,123,196,.35)); }\n  .mm-node.drop-ok rect { stroke: var(--accent) !important; stroke-width: 2.6 !important; stroke-dasharray: 5 3; }\n  .mm-node text { user-select: none; pointer-events: none; }\n\n  /* 状态栏 */\n  #mm-stat {\n    position: absolute; left: 12px; bottom: 10px;\n    font-size: 12px; color: var(--ink2);\n    background: rgba(255,255,255,.85); border: 1px solid var(--line);\n    border-radius: 999px; padding: 3px 12px; pointer-events: none;\n  }\n  /* 快捷键提示 */\n  .hints {\n    position: absolute; right: 12px; bottom: 10px;\n    font-size: 11.5px; color: var(--ink3);\n    background: rgba(255,255,255,.85); border: 1px solid var(--line);\n    border-radius: 8px; padding: 4px 10px; pointer-events: none; max-width: 60vw;\n  }\n  .hints kbd {\n    font: 11px ui-monospace, Menlo, Consolas, monospace;\n    background: #F0F3F7; border: 1px solid var(--line2); border-bottom-width: 2px;\n    border-radius: 4px; padding: 0 4px; color: var(--ink2);\n  }\n\n  /* 节点编辑输入框（覆盖在节点上） */\n  .mm-edit {\n    position: fixed; z-index: 60; height: 28px;\n    border: 1.5px solid var(--accent); border-radius: 6px;\n    padding: 0 8px; font: inherit; font-size: 13.5px; color: var(--ink);\n    background: #fff; box-shadow: var(--shadow); outline: none;\n  }\n\n  /* 颜色弹层 */\n  .mm-pop {\n    position: fixed; z-index: 80; background: #fff; border: 1px solid var(--line2);\n    border-radius: 8px; padding: 8px; box-shadow: var(--shadow);\n    display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px;\n  }\n  .mm-pop button { width: 24px; height: 24px; border-radius: 5px; cursor: pointer; padding: 0; }\n  .mm-pop button:hover { outline: 2px solid var(--accent); outline-offset: 1px; }\n\n  /* 轻提示 */\n  #mm-toast {\n    position: fixed; left: 50%; bottom: 56px; transform: translateX(-50%);\n    z-index: 99; background: #24292E; color: #fff; font-size: 12.5px;\n    padding: 6px 16px; border-radius: 999px; opacity: 0; pointer-events: none;\n    transition: opacity .18s;\n  }\n  #mm-toast.show { opacity: .92; }\n\n  @media (max-width: 900px) {\n    #i-url { width: 110px; }\n    .hints { display: none; }\n  }";

  /* ------------------------------------------------------------------
   * 作用域化：原页面 CSS 的选择器大多是全局的（body / * / .btn / .dot …），
   * 作为库挂载到宿主页面会污染宿主。这里把它们统一收进组件根 .rzh。
   * 例外：:root 变量与浮层（.mm-edit/.mm-pop/#mm-toast）保持全局——
   * 浮层挂在 document.body，需要读到变量且自身类名已足够独特。
   * ------------------------------------------------------------------ */
  var FLOATING = /^\s*(\.mm-edit|\.mm-pop|#mm-toast)/;
  function scopeOneSelector(sel) {
    sel = sel.trim();
    if (!sel) return '';
    if (sel === ':root') return sel;                       // 变量供 body 浮层读取
    if (sel === '*') return '.rzh, .rzh *';
    if (sel === 'body' || sel === 'html, body' || sel.indexOf('body') === 0) return null; // 页面级规则丢弃
    if (FLOATING.test(sel)) return sel;                    // 浮层挂 body，保持全局
    if (sel.indexOf('.rzh') === 0) return sel;
    return '.rzh ' + sel;
  }
  function scopeBlock(src) {
    var out = '', i = 0, n = src.length;
    while (i < n) {
      var brace = src.indexOf('{', i);
      if (brace < 0) { out += src.slice(i); break; }
      var end = src.indexOf('}', brace);
      if (end < 0) { out += src.slice(i); break; }
      var head = src.slice(i, brace), body = src.slice(brace + 1, end);
      var cm = '', selStr = head;
      var ci = head.indexOf('/*');
      if (ci >= 0) {
        var ce = head.indexOf('*/', ci);
        if (ce >= 0) { cm = head.slice(0, ce + 2); selStr = head.slice(ce + 2); }
      }
      var trimmed = selStr.trim();
      if (trimmed.charAt(0) === '@') {
        out += cm + trimmed + '{' + scopeBlock(body) + '}';
      } else {
        var parts = trimmed.split(',').map(scopeOneSelector).filter(function (x) { return x; });
        if (parts.length) out += cm + parts.join(',') + '{' + body + '}';
      }
      i = end + 1;
    }
    return out;
  }
  var SCOPED_CSS = scopeBlock(CSS);

  function injectCSS() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    var st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = SCOPED_CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  /* ---------- 主题定制：theme 走 CSS 变量写到实例根，css 用 :self 绑定该实例 ---------- */
  var THEME_MAP = {
    bg: '--bg', panel: '--panel', line: '--line', line2: '--line2',
    ink: '--ink', ink2: '--ink2', ink3: '--ink3', muted: '--ink2',
    accent: '--accent', primary: '--accent', accentSoft: '--accent-soft',
    ok: '--ok', warn: '--warn', bad: '--bad', radius: '--radius', shadow: '--shadow'
  };
  function applyTheme(el, theme) {
    if (!theme || typeof theme !== 'object') return;
    Object.keys(theme).forEach(function (k) {
      var v = theme[k];
      if (v == null) return;
      var prop = k.charAt(0) === '-' ? k : THEME_MAP[k];
      if (!prop) return;
      if (prop.charAt(0) !== '-') prop = '--' + prop;
      el.style.setProperty(prop, String(v));
    });
  }
  var customSeq = 0;
  function applyCustomCSS(rootSelector, css) {
    if (!css || typeof css !== 'string') return null;
    var st = document.createElement('style');
    st.id = 'ruisi-custom-' + (++customSeq);
    st.textContent = css.replace(/:self/g, rootSelector);
    (document.head || document.documentElement).appendChild(st);
    return st;
  }

  function skeleton() {
    return '<div class="rzh" style="height:100%;display:flex;flex-direction:column;overflow:hidden">' +
      '<div class="collab" style="height:48px;flex:none;display:flex;align-items:center;gap:8px;padding:0 12px;background:var(--panel,#fff);border-bottom:1px solid var(--line,#E3E8EF);font:14px/1.5 -apple-system,\'PingFang SC\',\'Microsoft YaHei\',sans-serif;color:var(--ink,#24292E)">' +
      '<span class="dot" id="dot" style="width:9px;height:9px;border-radius:50%;background:#B0B8C4;flex:none"></span>' +
      '<span id="status-text" style="font-size:12px;color:var(--ink2,#5A6472);white-space:nowrap">离线</span>' +
      '<span class="peers" id="peers" style="display:flex;gap:4px;max-width:160px;overflow:hidden"></span>' +
      '<span style="flex:1"></span>' +
      '<input id="i-room" placeholder="房间" title="房间" style="width:90px;height:28px;border:1px solid var(--line2,#D5DBE3);border-radius:6px;padding:0 8px;font:inherit;font-size:12.5px">' +
      '<input id="i-name" placeholder="名字" title="名字" style="width:80px;height:28px;border:1px solid var(--line2,#D5DBE3);border-radius:6px;padding:0 8px;font:inherit;font-size:12.5px">' +
      '<input id="i-color" type="color" title="颜色" value="#3E7BC4" style="width:28px;height:28px;border:1px solid var(--line2,#D5DBE3);border-radius:6px;padding:2px">' +
      '<input id="i-url" placeholder="ws://host:8787/ws" title="同步地址" style="width:170px;height:28px;border:1px solid var(--line2,#D5DBE3);border-radius:6px;padding:0 8px;font:inherit;font-size:12.5px">' +
      '<button id="btn-conn" style="height:28px;padding:0 12px;border:1px solid var(--accent,#3E7BC4);border-radius:6px;background:var(--accent,#3E7BC4);color:#fff;font:inherit;font-size:12.5px;cursor:pointer">连接</button>' +
      '</div>' +
      '<div style="height:40px;flex:none;display:flex;align-items:center;gap:6px;padding:0 12px;background:var(--panel,#fff);border-bottom:1px solid var(--line,#E3E8EF)">' +
      '<button class="tbtn" id="t-undo" title="撤销" style="width:30px;height:30px;border:1px solid transparent;border-radius:6px;background:transparent;cursor:pointer;padding:0"></button>' +
      '<button class="tbtn" id="t-redo" title="重做" style="width:30px;height:30px;border:1px solid transparent;border-radius:6px;background:transparent;cursor:pointer;padding:0"></button>' +
      '<span style="width:1px;height:22px;background:var(--line,#E3E8EF)"></span>' +
      '<button class="tbtn" id="t-child" title="子节点" style="width:30px;height:30px;border:1px solid transparent;border-radius:6px;background:transparent;cursor:pointer;padding:0"></button>' +
      '<button class="tbtn" id="t-sib" title="同级节点" style="width:30px;height:30px;border:1px solid transparent;border-radius:6px;background:transparent;cursor:pointer;padding:0"></button>' +
      '<button class="tbtn" id="t-del" title="删除" style="width:30px;height:30px;border:1px solid transparent;border-radius:6px;background:transparent;cursor:pointer;padding:0"></button>' +
      '<span style="width:1px;height:22px;background:var(--line,#E3E8EF)"></span>' +
      '<button class="tbtn" id="t-collapse" title="折叠" style="width:30px;height:30px;border:1px solid transparent;border-radius:6px;background:transparent;cursor:pointer;padding:0"></button>' +
      '<button class="tbtn" id="t-expand" title="展开全部" style="width:30px;height:30px;border:1px solid transparent;border-radius:6px;background:transparent;cursor:pointer;padding:0"></button>' +
      '<span style="width:1px;height:22px;background:var(--line,#E3E8EF)"></span>' +
      '<button class="tbtn" id="t-zout" title="缩小" style="width:30px;height:30px;border:1px solid transparent;border-radius:6px;background:transparent;cursor:pointer;padding:0"></button>' +
      '<button class="tbtn" id="t-zin" title="放大" style="width:30px;height:30px;border:1px solid transparent;border-radius:6px;background:transparent;cursor:pointer;padding:0"></button>' +
      '<button class="tbtn" id="t-fit" title="适应窗口" style="width:30px;height:30px;border:1px solid transparent;border-radius:6px;background:transparent;cursor:pointer;padding:0"></button>' +
      '<span style="width:1px;height:22px;background:var(--line,#E3E8EF)"></span>' +
      '<button class="tbtn" id="t-color" title="节点颜色" style="width:30px;height:30px;border:1px solid transparent;border-radius:6px;background:transparent;cursor:pointer;padding:0"></button>' +
      '<span style="width:1px;height:22px;background:var(--line,#E3E8EF)"></span>' +
      '<button class="tbtn" id="t-import" title="导入大纲" style="width:30px;height:30px;border:1px solid transparent;border-radius:6px;background:transparent;cursor:pointer;padding:0"></button>' +
      '<button class="tbtn" id="t-export" title="导出" style="width:30px;height:30px;border:1px solid transparent;border-radius:6px;background:transparent;cursor:pointer;padding:0"></button>' +
      '</div>' +
      '<div style="position:relative;flex:1;min-height:0">' +
      '<svg id="mm-svg" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:100%;display:block;cursor:grab;background:radial-gradient(circle, #E9EDF3 1px, transparent 1px) 0 0 / 22px 22px, var(--bg,#F5F7FA)"><g id="mm-root"></g></svg>' +
      '<div id="mm-stat" style="position:absolute;left:12px;bottom:10px;font-size:12px;color:var(--ink2,#5A6472);background:rgba(255,255,255,.85);border:1px solid var(--line,#E3E8EF);border-radius:999px;padding:3px 12px;pointer-events:none"></div>' +
      '</div>' +
      '<div id="mm-toast" style="display:none"></div>' +
      '<input type="file" id="mm-file" accept=".md,.markdown,.txt,.opml" style="display:none">' +
      '</div>';
  }

  var seq = 0;
  function RuiMindmap(container, options) {
    options = options || {};
    if (typeof document === 'undefined') throw new Error('RuiMindmap 仅可在浏览器环境使用');
    var el = typeof container === 'string' ? document.querySelector(container) : container;
    if (!el) throw new Error('RuiMindmap: 未找到挂载容器 ' + container);
    var instClass = 'rzh-' + (++seq);
    el.className = (el.className ? el.className + ' ' : '') + instClass;
    el.innerHTML = skeleton();
    injectCSS();
    var customStyle = applyCustomCSS('.' + instClass, options.css);
    // theme 写到内部根 .rzh 上（变量默认值定义在 :root，内联优先级更高）
    var inner = el.querySelector('.rzh') || el;
    applyTheme(inner, options.theme);

    var prevOpt = window.__RUISI_MM_OPTIONS__;
    window.__RUISI_MM_OPTIONS__ = Object.assign({
      url: options.url || ((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'),
      room: options.room || 'demo',
      name: options.name || '',
      color: options.color || '#3E7BC4'
    }, options);
    var prevHooks = window.RuisiMindmapCollab;
    if (options.hooks) window.RuisiMindmapCollab = options.hooks;

    var handle = null;
    try { handle = boot(); }
    finally {
      if (prevOpt === undefined) delete window.__RUISI_MM_OPTIONS__;
      else window.__RUISI_MM_OPTIONS__ = prevOpt;
      if (prevHooks === undefined) delete window.RuisiMindmapCollab;
      else window.RuisiMindmapCollab = prevHooks;
    }
    return {
      el: el,
      getDoc: handle && handle.getDoc,
      getSync: handle && handle.getSync,
      getUndo: handle && handle.getUndo,
      fit: handle && handle.fit,
      exportOutline: handle && handle.exportOutline,
      destroy: function () {
        if (customStyle && customStyle.parentNode) customStyle.parentNode.removeChild(customStyle);
        el.innerHTML = '';
      }
    };
  }
  RuiMindmap.version = VERSION;
  return RuiMindmap;
}));
