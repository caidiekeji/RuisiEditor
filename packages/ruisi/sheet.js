/*!
 * RuiSheet — 表格组件（传入容器即可，无需外部 HTML）
 *
 *   import { RuiSheet } from 'ruisi'
 *   const sheet = RuiSheet('#my-div', { room: 'demo', name: '张三', url: 'ws://.../ws' })
 *   sheet.getDoc()   // CRDT 文档；sheet.destroy() 清理
 *
 * 组件会往容器注入所需的 DOM 骨架与样式；一个容器一个实例。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./editor.js'), require('./sheet.core.js'), require('./sheet.impl.js'));
  } else {
    root.RuiSheet = factory(root.RuisiEditor, root.RuiSheetCore, root.__ruisiSheetBoot);
  }
}(typeof self !== 'undefined' ? self : this, function (Editor, SheetCore, boot) {
  'use strict';

  var VERSION = '1.0.0';
  var STYLE_ID = 'ruisi-sheet-style';
  var CSS = [
    '.rsh{--bd:#E3E8EF;--ink:#24292E;--ink2:#5A6472;--accent:#3E7BC4;display:flex;flex-direction:column;height:100%;min-height:300px;font:13px/1.4 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--ink);background:#fff;overflow:hidden}',
    '.rsh *{box-sizing:border-box}',
    '.rsh .bar{height:36px;flex:none;display:flex;align-items:center;gap:6px;padding:0 10px;border-bottom:1px solid var(--bd)}',
    '.rsh .bar input{height:25px;border:1px solid var(--bd);border-radius:5px;padding:0 7px;font:inherit;font-size:12px;min-width:0}',
    '.rsh .bar input[type=color]{width:26px;padding:2px}',
    '.rsh .bar #i-room{width:82px}.rsh .bar #i-name{width:74px}.rsh .bar #i-url{width:180px}',
    '.rsh .bar button{height:25px;padding:0 10px;border:1px solid var(--accent);border-radius:5px;background:var(--accent);color:#fff;font:inherit;font-size:12px;cursor:pointer}',
    '.rsh .grow{flex:1}',
    '.rsh .dot{width:9px;height:9px;border-radius:50%;background:#B0B8C4;flex:none}',
    '.rsh .dot.ok{background:#4C8A4F}.rsh .dot.busy{background:#D4A85E}.rsh .dot.fatal{background:#B4543F}',
    '.rsh .peers{display:flex;gap:4px;max-width:180px;overflow:hidden}',
    '.rsh .peer{font-size:11px;padding:1px 7px;border-radius:999px;color:#fff;white-space:nowrap}',
    '.rsh .tb{min-height:32px;flex:none;display:flex;align-items:center;gap:2px;padding:3px 8px;border-bottom:1px solid var(--bd);background:#FAFBFC;overflow-x:auto}',
    '.rsh .tb .tool{height:24px;min-width:26px;border:1px solid transparent;background:transparent;border-radius:4px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;color:var(--ink2);padding:0 5px;font-size:12px}',
    '.rsh .tb .tool:hover{background:#EAF1FA;color:var(--accent)}',
    '.rsh .tb .tool svg{width:15px;height:15px}',
    '.rsh .tb .sep{width:1px;height:18px;background:var(--bd);margin:0 4px}',
    '.rsh .fb{height:30px;flex:none;display:flex;align-items:center;border-bottom:1px solid var(--bd)}',
    '.rsh .fb #cellref{width:72px;height:100%;border:0;border-right:1px solid var(--bd);padding:0 8px;font-size:12px;color:var(--ink2);outline:none}',
    '.rsh .fb #fbar{flex:1;height:100%;border:0;padding:0 10px;font:inherit;font-size:13px;outline:none}',
    '.rsh .grid{flex:1;overflow:auto;position:relative;background:#fff}',
    '.rsh .grid table.sheet{border-collapse:separate;border-spacing:0;table-layout:fixed;width:max-content;min-width:100%}',
    '.rsh .grid table.sheet th,.rsh .grid table.sheet td{border-right:1px solid var(--bd);border-bottom:1px solid var(--bd);height:24px;padding:0 5px;text-align:left;vertical-align:middle;white-space:nowrap;overflow:hidden;font-weight:400;position:relative;background:#fff}',
    '.rsh .grid table.sheet thead th{position:sticky;top:0;z-index:3;background:#F5F7FA;color:var(--ink2);font-size:11.5px;text-align:center}',
    '.rsh .grid table.sheet th.rn{position:sticky;left:0;z-index:2;background:#F5F7FA;color:var(--ink2);text-align:center;width:46px;font-size:11px}',
    '.rsh .grid table.sheet th.corner{position:sticky;left:0;top:0;z-index:4}',
    '.rsh .grid table.sheet td.cell{cursor:cell;font-size:12.5px}',
    '.rsh .grid table.sheet tfoot td{background:#FAFBFC;color:var(--ink2);font-size:11px}',
    '.rsh .grid .rz{position:absolute}',
    '.rsh .grid .rz-col{right:-3px;top:0;width:6px;height:100%;cursor:col-resize;z-index:5}',
    '.rsh .grid .rz-row{bottom:-3px;left:0;height:6px;width:100%;cursor:row-resize;z-index:5}',
    '.rsh .grid .sel-box{position:absolute;border:2px solid var(--accent);background:rgba(62,123,196,.08);pointer-events:none;z-index:6}',
    '.rsh .grid .fill-handle{position:absolute;width:7px;height:7px;right:-4px;bottom:-4px;background:var(--accent);border:1px solid #fff;cursor:crosshair;z-index:7}',
    '.rsh .grid .cell-input{position:absolute;border:2px solid var(--accent);padding:0 4px;font:inherit;font-size:12.5px;z-index:8;background:#fff;outline:none}',
    '.rsh .grid .c-hid{display:none}',
    '.rsh .find{height:34px;flex:none;display:none;align-items:center;gap:6px;padding:0 10px;border-top:1px solid var(--bd);background:#FAFBFC}',
    '.rsh .find input{height:24px;border:1px solid var(--bd);border-radius:4px;padding:0 7px;font-size:12px}',
    '.rsh .find button{height:24px;border:1px solid var(--bd);background:#fff;border-radius:4px;cursor:pointer;font-size:12px;padding:0 8px}',
    '.rsh .find span{font-size:11.5px;color:var(--ink2);min-width:60px}',
    '.rsh .st{height:24px;flex:none;display:flex;align-items:center;gap:14px;padding:0 10px;border-top:1px solid var(--bd);background:#FAFBFC;color:var(--ink2);font-size:11.5px}',
    '.rsh .tabs{height:28px;flex:none;display:flex;align-items:center;gap:2px;padding:0 8px;border-top:1px solid var(--bd);background:#F5F7FA;overflow-x:auto}',
    '.rsh .tabs .tab{padding:3px 10px;border-radius:5px 5px 0 0;cursor:pointer;font-size:12px;white-space:nowrap}',
    '.rsh .tabs .tab.on{background:#fff;color:var(--accent);box-shadow:0 -1px 0 var(--accent) inset}',
    '.rsh .toast{position:fixed;left:50%;bottom:30px;transform:translateX(-50%);z-index:9999;background:#24292E;color:#fff;font-size:12.5px;padding:6px 15px;border-radius:999px;opacity:0;pointer-events:none;transition:opacity .18s}',
    '.rsh .toast.show{opacity:.92}',
    '.rsh .fltpanel{position:fixed;z-index:9000;background:#fff;border:1px solid var(--bd);border-radius:8px;padding:10px;box-shadow:0 6px 22px rgba(15,23,34,.14);font-size:12.5px}',
    '.rsh .cell-img{max-width:100%;max-height:80px;object-fit:contain}',
    '.rsh .tag{display:inline-block;padding:0 7px;border-radius:999px;font-size:11px}',
    '.rsh .progress{display:flex;align-items:center;gap:6px}',
    '.rsh .progress-bar{width:60px;height:6px;background:#EDF1F6;border-radius:3px;overflow:hidden}',
    '.rsh .progress-fill{height:100%;background:var(--accent)}',
    '.rsh .cell-link{color:var(--accent);text-decoration:underline}'
  ].join('');

  function injectCSS() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    var st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  function skeleton() {
    return [
      '<div class="bar">',
      '<span class="dot" id="dot"></span><span id="status-text" style="font-size:12px;color:var(--ink2)">离线</span>',
      '<span class="peers" id="peers"></span><span class="grow"></span>',
      '<input id="i-room" title="房间" placeholder="房间">',
      '<input id="i-name" title="名字" placeholder="名字">',
      '<input id="i-color" type="color" title="颜色" value="#3E7BC4">',
      '<input id="i-url" title="同步地址" placeholder="ws://.../ws">',
      '<button id="btn-conn">连接</button>',
      '</div>',
      '<div class="tb" id="toolbar"></div>',
      '<div class="fb"><input id="cellref" readonly value="A1"><input id="fbar" placeholder="内容或 =公式"></div>',
      '<div class="grid" id="grid"></div>',
      '<div class="find" id="findbar">',
      '<input id="f-find" placeholder="查找"><input id="f-repl" placeholder="替换为">',
      '<button id="f-next">下一个</button><button id="f-one">替换</button><button id="f-all">全部</button><button id="f-close">关闭</button>',
      '<span id="f-count"></span>',
      '</div>',
      '<div class="tabs" id="sheettabs"></div>',
      '<div class="st" id="statusbar"></div>',
      '<div class="toast" id="rs-toast"></div>',
      '<div class="fltpanel" id="ctxmenu" style="display:none"></div>',
      '<div class="fltpanel" id="vs-name" style="display:none"></div>',
      '<button id="vs-ok" style="display:none"></button><button id="vs-cancel" style="display:none"></button>',
      '</div>'
    ].join('');
  }

  /* ---------- 主题定制：theme 走 CSS 变量写到实例根，css 用 :self 绑定该实例 ---------- */
  // 语义名 → 组件 CSS 变量。也允许直接传 '--accent' 这样的原生变量名。
  var THEME_MAP = {
    border: '--bd', line: '--bd', ink: '--ink', ink2: '--ink2', muted: '--ink2',
    accent: '--accent', primary: '--accent'
  };
  function applyTheme(el, theme) {
    if (!theme || typeof theme !== 'object') return;
    Object.keys(theme).forEach(function (k) {
      var v = theme[k];
      if (v == null) return;
      var prop = k.charAt(0) === '-' ? k : THEME_MAP[k];
      if (!prop) return;                       // 未知语义键忽略，避免污染 DOM
      if (prop.charAt(0) !== '-') prop = '--' + prop;
      el.style.setProperty(prop, String(v));
    });
  }
  var customSeq = 0;
  function applyCustomCSS(rootClass, css) {
    if (!css || typeof css !== 'string') return null;
    var st = document.createElement('style');
    st.id = 'ruisi-custom-' + (++customSeq);
    st.textContent = css.replace(/:self/g, '.' + rootClass);
    (document.head || document.documentElement).appendChild(st);
    return st;
  }

  var seq = 0;
  function RuiSheet(container, options) {
    options = options || {};
    if (typeof document === 'undefined') throw new Error('RuiSheet 仅可在浏览器环境使用');
    var el = typeof container === 'string' ? document.querySelector(container) : container;
    if (!el) throw new Error('RuiSheet: 未找到挂载容器 ' + container);
    var cls = 'rsh rsh-' + (++seq);
    el.className = (el.className ? el.className + ' ' : '') + cls;
    el.innerHTML = skeleton();
    injectCSS();
    var customStyle = applyCustomCSS('rsh-' + seq, options.css);
    applyTheme(el, options.theme);

    // 把配置交给内部实现（不依赖 location / 外部 HTML）
    var prevOpt = window.__RUISI_SHEET_OPTIONS__;
    window.__RUISI_SHEET_OPTIONS__ = Object.assign({
      url: options.url || ((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'),
      room: options.room || 'demo',
      name: options.name || '',
      color: options.color || '#3E7BC4'
    }, options);

    var prevHooks = window.RuisiSheetCollab;
    if (options.hooks) window.RuisiSheetCollab = options.hooks;

    var handle = null;
    try {
      handle = boot();
    } finally {
      if (prevOpt === undefined) delete window.__RUISI_SHEET_OPTIONS__;
      else window.__RUISI_SHEET_OPTIONS__ = prevOpt;
      if (prevHooks === undefined) delete window.RuisiSheetCollab;
      else window.RuisiSheetCollab = prevHooks;
    }

    return {
      el: el,
      getDoc: handle && handle.getDoc,
      getSync: handle && handle.getSync,
      getUndo: handle && handle.getUndo,
      switchSheet: handle && handle.switchSheet,
      destroy: function () {
        if (customStyle && customStyle.parentNode) customStyle.parentNode.removeChild(customStyle);
        el.innerHTML = '';
      }
    };
  }
  RuiSheet.version = VERSION;
  return RuiSheet;
}));
