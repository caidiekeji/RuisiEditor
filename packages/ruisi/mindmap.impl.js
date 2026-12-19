/*!
 * ruisi-mindmap.js — Ruisi 独立在线思维导图（UI 层）
 *
 * 分层与现有项目一致：
 *   - 协作内核复用 ruisiedito.JS 的 Doc（CRDT）/ SyncClient / UndoManager；
 *   - 颜色白名单复用 ruisi-sheet.core.js 的 safeColor；
 *   - 本文件只负责 CRDT 接线、SVG 渲染与交互编排（Page/Composite 层）。
 *
 * 数据模型（节点全部是 CRDT 实体，多人实时同步）：
 *   节点 = type:'mind' 块，根节点 parent=null，子节点 parent=父节点；
 *     props: depth(层级 LWW)  color(节点色)  collapsed(折叠)
 *     节点文本存块内文本序列（insertString 写入，blockText 读取）；
 *     兄弟顺序 = 块在父级下的线性序（insertBlock after 指定），CRDT 自动合并并发插入。
 *   视图（平移/缩放）按房间存 localStorage（本地记忆，不进协作）；
 *   选中态/编辑态只在本页内存。
 *   房间 = 独立会话：切房间会重建 doc/sync/um，不同房间数据互相隔离。
 *
 * 交互（对齐主流思维导图产品习惯）：
 *   单击选中 / 双击或 F2 编辑 / Tab 加子节点 / Enter 加同级 /
 *   方向键导航（↑↓ 兄弟、←→ 父/首子）/ Delete 删子树 / 空格 折叠展开 /
 *   拖拽节点改父级（自动拒绝成环）/ 拖空白平移、滚轮缩放（锚定光标）/
 *   Ctrl+Z/Y 撤销重做 / 折叠计数徽标 / 大纲导出 Markdown /
 *   房间按 ?room= 或协作面板切换，noteId = mind-<房间>，与表格应用同服务器协作。
 *
 * 宿主协作接口（与表格应用同约定）：window.RuisiMindmapCollab
 *   token / canEdit(room) / onSession({room, noteId, doc, sync, um})
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.__ruisiMindmapBoot = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  function _boot() {

  var svg = document.getElementById('mm-svg');
  if (!svg) return;   // 非页面环境不启动

  var RE = window.RuisiEditor;
  var RC = window.RuisiCore || (RE && RE.Doc ? RE : null);
  if (!RE || !RE.Doc || !RE.SyncClient || !RE.UndoManager) throw new Error('缺少依赖：ruisiedito.JS');

  /* ═══════════ 常量 ═══════════ */
  var NODE_H = 32, NODE_VGAP = 14, NODE_HGAP = 60;   // 节点高/兄弟间距/左右间距
  var ROOT_W = 150;                                   // 根节点基础宽度
  var MIN_ZOOM = 0.35, MAX_ZOOM = 2.6;
  var MAX_DEPTH = 24;                                 // 深度上限（防异常数据递归过深）
  var LINE_COLORS = ['#8FA6BF', '#9BB8A2', '#C4A484', '#A99BC8', '#C98FA6', '#7FB2C0'];

  /* ═══════════ 自绘 SVG 图标（Primitive: Icon，与表格应用统一线性规范） ═══════════ */
  /* 16×16 网格 / 1.5 描边 / 圆头圆角 / 安全区 2.5~13.5 */
  var ICONS = {
    undo: '<path d="M6 3.8L2.8 7 6 10.2"/><path d="M2.8 7h6.1a3 3 0 0 1 0 6H6.3"/>',
    redo: '<path d="M10 3.8L13.2 7 10 10.2"/><path d="M13.2 7H7.1a3 3 0 0 0 0 6h2.6"/>',
    zoomin: '<circle cx="7" cy="7" r="4.2"/><path d="M10.1 10.1l3.5 3.5"/><path d="M7 5.2v3.6M5.2 7h3.6"/>',
    zoomout: '<circle cx="7" cy="7" r="4.2"/><path d="M10.1 10.1l3.5 3.5"/><path d="M5.2 7h3.6"/>',
    fit: '<path d="M2.8 6V3.6a.8.8 0 0 1 .8-.8H6M10 2.8h2.4a.8.8 0 0 1 .8.8V6M13.2 10v2.4a.8.8 0 0 1-.8.8H10M6 13.2H3.6a.8.8 0 0 1-.8-.8V10"/>',
    plus: '<path d="M8 3.4v9.2M3.4 8h9.2"/>',
    child: '<path d="M3.2 8h3.6"/><path d="M6.8 8c2.6 0 2.6-4 5.2-4"/><path d="M6.8 8h5.2"/><path d="M6.8 8c2.6 0 2.6 4 5.2 4"/>',
    del: '<path d="M4 5.4h8"/><path d="M6.2 5.4V4a.8.8 0 0 1 .8-.8h2a.8.8 0 0 1 .8.8v1.4"/><path d="M5 5.4l.6 7a.9.9 0 0 0 .9.8h3a.9.9 0 0 0 .9-.8l.6-7"/>',
    collapse: '<path d="M3 8h10"/><path d="M8 3v3.6M6.3 5.1L8 6.8l1.7-1.7"/>',
    expand: '<path d="M3 8h10"/><path d="M8 5.6V2.6M6.3 4.3L8 2.6l1.7 1.7M8 10.4v3M6.3 11.7L8 13.4l1.7-1.7"/>',
    download: '<path d="M8 3.2v7M5.4 7.8L8 10.2l2.6-2.4"/><path d="M3 10.2v1.8a1.6 1.6 0 0 0 1.6 1.6h6.8a1.6 1.6 0 0 0 1.6-1.6v-1.8"/>',
    upload: '<path d="M8 10.2V3.2M5.4 5.6L8 3l2.6 2.6"/><path d="M3 10.2v1.8a1.6 1.6 0 0 0 1.6 1.6h6.8a1.6 1.6 0 0 0 1.6-1.6v-1.8"/>',
    palette: '<path d="M8 2.6a5.4 5.4 0 1 0 0 10.8c.9 0 1.4-.6 1.4-1.3 0-.7-.5-1.1-.5-1.7 0-.6.5-1.1 1.2-1.1h1.5a1.8 1.8 0 0 0 1.8-1.9C13.4 4.6 11 2.6 8 2.6z"/><circle cx="5.4" cy="6.2" r=".8" fill="currentColor" stroke="none"/><circle cx="8" cy="5.2" r=".8" fill="currentColor" stroke="none"/><circle cx="10.6" cy="6.2" r=".8" fill="currentColor" stroke="none"/>'
  };
  function icon(name) {
    return '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
  }

  /* ═══════════ 配置 / 身份 ═══════════ */
  var LS_CFG = 'ruisi-mindmap-cfg';
  function readCfg() {
    var base = { url: 'ws://localhost:8787/ws', room: 'demo', name: '', color: '#3E7BC4' };
    try { Object.assign(base, (typeof window !== 'undefined' && window.__RUISI_MM_OPTIONS__) || {}); } catch (e) {}
    try { Object.assign(base, JSON.parse(localStorage.getItem(LS_CFG) || '{}')); } catch (e) {}
    var q = new URLSearchParams(location.search);
    if (q.get('url')) base.url = q.get('url');
    if (q.get('room')) base.room = q.get('room');
    if (q.get('name')) base.name = q.get('name');
    if (q.get('color')) base.color = q.get('color');
    if (!base.name) base.name = '用户' + Math.floor(Math.random() * 90 + 10);
    return base;
  }
  var cfg = readCfg();
  function collabHooks() { return (typeof window !== 'undefined' && window.RuisiMindmapCollab) || {}; }
  function isReadOnly() {
    var h = collabHooks();
    try { return !!(h.canEdit && h.canEdit(cfg.room) === false); } catch (e) { return false; }
  }
  function guardEdit() {
    if (isReadOnly()) { toast('当前为只读权限，无法编辑'); return false; }
    return true;
  }

  /* 颜色白名单：复用表格 core 的 safeColor；未加载 core 时退化为严格 hex 校验 */
  var Core = window.RuiSheetCore || null;
  function cssColor(v) {
    if (Core && Core.safeColor) return Core.safeColor(v);
    return /^#[0-9a-fA-F]{6}$/.test(String(v || '')) ? v : '';
  }

  /* ═══════════ 房间会话（每房间 = 独立 CRDT 文档 + 同步 + 撤销栈） ═══════════ */
  /* 切房间必须换 doc：表格应用的会话按 noteId 隔离，这里同样。
   * 共用一个 doc 会把房间 A 的节点 merge 进房间 B，数据串房间。 */
  var LS_ID = 'ruisi-mindmap-id';
  var doc = null, sync = null, um = null;
  var connected = false;
  var renderPending = false;   // 渲染被合并到下一帧（scheduleRender 定义在文件末尾，提升可用）
  function freshDoc() {
    if (RC && typeof RC.freshDoc === 'function') return RC.freshDoc(LS_ID);
    var d = new RE.Doc();
    try {
      var sid = JSON.parse(localStorage.getItem(LS_ID) || 'null');
      if (sid && sid.site) { d.site = sid.site; if (sid.clock > d.clock) d.clock = sid.clock; }
    } catch (e) {}
    return d;
  }
  function saveId() {
    if (!doc) return;
    try { localStorage.setItem(LS_ID, JSON.stringify({ site: doc.site, clock: doc.clock })); } catch (e) {}
  }
  var saveT = null;
  function saveIdThrottled() { if (!saveT) saveT = setTimeout(function () { saveT = null; saveId(); }, 1500); }
  function makeSession(room) {
    var noteId = 'mind-' + room;
    var hooks = collabHooks();
    var d, sc, u;
    var viaCore = RC && typeof RC.createCollabSession === 'function';
    if (viaCore) {
      // 共用装配层（ruisi-core）：Doc + SyncClient + UndoManager + 钩子注入
      var sess = RC.createCollabSession({
        doc: freshDoc(), url: cfg.url, noteId: noteId,
        name: cfg.name, color: cfg.color, autoConnect: false,
        hooks: { token: hooks.token, store: hooks.store }
      });
      d = sess.doc; sc = sess.sync; u = sess.um;
    } else {
      d = freshDoc();
      var scOpts = { url: cfg.url, noteId: noteId, name: cfg.name, color: cfg.color, autoConnect: false };
      if (hooks.token) scOpts.token = hooks.token;
      sc = new RE.SyncClient(d, scOpts);
      if (hooks.store && typeof sc.attachStore === 'function') {
        try { sc.attachStore(hooks.store, noteId); } catch (e) {}
      }
      u = new RE.UndoManager(d);
    }
    sc.on('synced', function () { connUI('ok'); statusText.textContent = '已连接'; scheduleRender(); });
    sc.on('close', function () { connUI(sc._closed ? 'off' : 'busy'); statusText.textContent = sc._closed ? '未连接' : '重连中…'; });
    sc.on('error', function () { connUI('busy'); });
    sc.on('protocol', function (m) { connUI('fatal'); alert('协议不匹配：请升级客户端（服务端需要 ' + (m && m.need) + '）'); });
    sc.on('peers', function (list) { peers = list || []; renderPeers(); });
    d.on('change', function () { scheduleRender(); });
    if (hooks.onSession) { try { hooks.onSession({ room: room, noteId: noteId, doc: d, sync: sc, um: u }); } catch (e) {} }
    return { doc: d, sync: sc, um: u };
  }
  /* 换房间：断开旧同步、清空旧树/选区/编辑态/视图，建新会话（不自动连接） */
  function switchRoom(room, autoConnect) {
    if (sync) { try { sync.disconnect(); } catch (e) {} }
    closeEditor();       // 只清 DOM 与 editingId，不触发旧文档的 render
    var s = makeSession(room);
    doc = s.doc; sync = s.sync; um = s.um;
    nodes = new Map(); roots = []; layout = new Map(); wCache.clear();
    selected = null; editingId = null;
    gRoot.innerHTML = '';
    view.x = 0; view.y = 0; view.zoom = 1;
    restoreView();       // 读该房间记忆的视图；没有就 fitView（fitView 内部会 render）
    render();
    if (autoConnect) { sync.connect(); statusText.textContent = '连接中…'; }
    else { connUI('off'); statusText.textContent = '未连接'; }
  }

  /* ═══════════ 树模型（从 CRDT 派生，每次渲染重建） ═══════════ */
  /* 节点 = { id, text, depth, color, collapsed, parent, kids[] } */
  var nodes = new Map();       // id(string) → node
  var roots = [];              // 根节点数组（通常一个）
  var selected = null;         // 选中节点 id
  var editingId = null;        // 正在编辑的节点 id

  /* 节点文本 = 块内文本序列（与表格 rawOf 同款：跳过对象字符） */
  function blockText(d, b) {
    var items = d.aliveItems(b), s = '';
    for (var i = 0; i < items.length; i++) {
      var ch = items[i].ch;
      s += (ch && typeof ch === 'object') ? '' : String(ch == null ? '' : ch);
    }
    return s;
  }
  /* Doc 的块 id 是 {c,s} 对象（不是字符串）；跨块引用统一用 "c:s" 键，
   * 直接 String(id) 会得到 "[object Object]" 导致父子匹配全部失败 */
  function idKey(id) { return id ? id.c + ':' + id.s : null; }
  function rebuildTree() {
    nodes = new Map();
    roots = [];
    doc.blocks.forEach(function (b) {
      if (doc.prop(b, 'type', '') !== 'mind' || !doc.alive(b)) return;
      var n = {
        id: idKey(b.id), block: b,
        text: blockText(doc, b),
        depth: 0,   // 以父链重算为准，不信任持久化值
        color: doc.prop(b, 'color', ''),
        collapsed: !!doc.prop(b, 'collapsed', 0),
        parent: null, kids: []
      };
      nodes.set(n.id, n);
    });
    doc.blocks.forEach(function (b) {
      if (doc.prop(b, 'type', '') !== 'mind' || !doc.alive(b)) return;
      var myId = idKey(b.id);
      var pid = b.parent.id ? idKey(b.parent.id) : null;
      // 父级是自己 = 自环，按根处理（防御 CRDT 异常数据导致渲染死递归）
      if (pid && pid !== myId && nodes.has(pid)) {
        var pn = nodes.get(pid);
        pn.kids.push(nodes.get(myId));
        nodes.get(myId).parent = pn;
      } else {
        roots.push(nodes.get(myId));
      }
    });
    // 深度沿父链重算并 clamp 到 [0, MAX_DEPTH]；环在进入时截断（不再下钻）
    (function fixDepths() {
      var done = new Set();
      function depthOf(n, running) {
        if (done.has(n.id)) return n.depth;
        if (running.has(n.id)) return 0;   // 环：按父链截断，按根处理
        if (!n.parent) { n.depth = 0; done.add(n.id); return 0; }
        running.add(n.id);
        var d = Math.min(MAX_DEPTH, depthOf(n.parent, running) + 1);
        running.delete(n.id);
        done.add(n.id);
        n.depth = d;
        return d;
      }
      nodes.forEach(function (n) { depthOf(n, new Set()); });
    })();
    // 子节点/根排序 = CRDT 线性序（order 每父级各算一次）
    var orderCache = new Map();
    function ordOf(parentId) {
      var pk = parentId || null;
      if (!orderCache.has(pk)) orderCache.set(pk, doc.order(pk));
      return orderCache.get(pk);
    }
    nodes.forEach(function (n) {
      var pid = n.parent ? idKey(n.parent.id) : null;
      var ao = ordOf(pid);
      n.kids.sort(function (a, b2) { return ao.indexOf(a.block) - ao.indexOf(b2.block); });
    });
    var rootOrd = ordOf(null);
    roots.sort(function (a, b2) { return rootOrd.indexOf(a.block) - rootOrd.indexOf(b2.block); });
    if (selected && !nodes.has(selected)) selected = null;
    if (!selected && roots.length) selected = roots[0].id;
    if (editingId && !nodes.has(editingId)) editingId = null;
  }

  /* ═══════════ 布局：水平树（根居中，一级子节点按兄弟序奇偶分摊左右侧，子树同侧展开） ═══════════ */
  /* 先测宽（canvas 度量 + 缓存），再自底向上算子树高，最后自顶向下定坐标 */
  var measureCtx = null;
  function ctx2d() {
    if (!measureCtx) {
      var cv = document.createElement('canvas');
      measureCtx = cv.getContext('2d');
    }
    return measureCtx;
  }
  /* key 含内容维度：节点文本变了 key 才失效，普通重渲染直接命中缓存 */
  var wCache = new Map();
  function nodeW(n) {
    var key = n.id + '|' + n.text + '|' + n.depth;
    if (wCache.has(key)) return wCache.get(key);
    ctx2d().font = (n.depth === 0 ? '600 15px ' : '13.5px ') + '-apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
    var w = Math.ceil(ctx2d().measureText(n.text || ' ').width) + 30;
    w = Math.max(n.depth === 0 ? ROOT_W : 60, Math.min(320, w));
    if (wCache.size > 4000) wCache.clear();   // 防止长会话无限增长
    wCache.set(key, w);
    return w;
  }
  var layout = new Map();   // id → { x, y, w, side }（x,y 为节点左上角，世界坐标）

  function subtreeH(n) {
    if (n.collapsed || !n.kids.length) return NODE_H;
    var h = 0;
    n.kids.forEach(function (k) { h += subtreeH(k) + NODE_VGAP; });
    return Math.max(NODE_H, h - NODE_VGAP);
  }
  function layoutTree() {
    layout = new Map();
    if (!roots.length) return;
    var r0 = roots[0];
    var w0 = nodeW(r0);
    var cy = 0;
    layout.set(r0.id, { x: -w0 / 2, y: cy - NODE_H / 2, w: w0, side: 0 });
    // 一级子节点按兄弟序奇偶分摊左右（index 0/2/4 → 右，1/3/5 → 左）
    var rightSide = [], leftSide = [];
    r0.kids.forEach(function (k, idx) {
      (idx % 2 === 0 ? rightSide : leftSide).push(k);
    });
    stackChildren(rightSide, w0 / 2, 1, cy);
    stackChildren(leftSide, -w0 / 2, -1, cy);
    // 其余根（并发/异常数据产生的多根）：各自向右展开
    for (var i = 1; i < roots.length; i++) {
      var r = roots[i], wr = nodeW(r), ry = i * 160;
      layout.set(r.id, { x: -wr / 2, y: ry - NODE_H / 2, w: wr, side: 0 });
      stackChildren(r.kids, wr / 2, 1, ry);
    }
  }
  /* 把给定子节点列表围绕 (anchorX, cy) 垂直居中排布并递归 */
  function stackChildren(kids, anchorX, side, cy) {
    if (!kids.length) return;
    var total = 0;
    kids.forEach(function (k) { total += subtreeH(k) + NODE_VGAP; });
    total -= NODE_VGAP;
    var y = cy - total / 2;
    kids.forEach(function (k) {
      var kh = subtreeH(k);
      placeAt(k, anchorX, y + kh / 2, side);
      y += kh + NODE_VGAP;
    });
  }
  function placeAt(n, anchorX, cy, side) {
    var w = nodeW(n);
    var x = side > 0 ? anchorX + NODE_HGAP : anchorX - NODE_HGAP - w;
    layout.set(n.id, { x: x, y: cy - NODE_H / 2, w: w, side: side });
    if (n.collapsed || !n.kids.length) return;
    var kidAnchor = side > 0 ? x + w : x;
    stackChildren(n.kids, kidAnchor, side, cy);
  }

  /* ═══════════ 渲染 ═══════════ */
  var gRoot = svg.querySelector('#mm-root');
  var view = { x: 0, y: 0, zoom: 1 };   // 视图变换（就地修改字段，引用恒定）
  var peers = [];
  /* 祖先折叠的子树不渲染（也不参与键盘导航/折叠徽标） */
  function hiddenByCollapse(n) {
    var p = n.parent;
    while (p) { if (p.collapsed) return true; p = p.parent; }
    return false;
  }
  /* render 永远用当前 view（拖拽/缩放后不会被 localStorage 旧值覆盖）；
   * 只有启动 / 切房间时显式调 restoreView() 读回该房间记忆的视图 */
  function render() {
    rebuildTree();
    layoutTree();
    gRoot.setAttribute('transform', 'translate(' + view.x + ',' + view.y + ') scale(' + view.zoom + ')');
    var parts = [];
    // 连接线（贝塞尔，从父缘到子缘）
    nodes.forEach(function (n) {
      var L = layout.get(n.id);
      if (!L || !n.parent || n.parent.collapsed) return;
      var P = layout.get(n.parent.id);
      if (!P) return;
      var color = n.depth === 1 ? (cssColor(n.color) || LINE_COLORS[(n.parent.kids.indexOf(n)) % LINE_COLORS.length]) : (cssColor(n.color) || '');
      var x1 = P.side < 0 ? P.x : P.x + P.w;
      var x2 = L.side < 0 ? L.x + L.w : L.x;
      var y1 = P.y + NODE_H / 2, y2 = L.y + NODE_H / 2;
      var mx = (x1 + x2) / 2;
      var sel = selected && (selected === n.id || selected === n.parent.id);
      parts.push('<path d="M' + x1 + ' ' + y1 + 'C' + mx + ' ' + y1 + ',' + mx + ' ' + y2 + ',' + x2 + ' ' + y2 + '" fill="none" stroke="' +
        (color || (sel ? '#3E7BC4' : '#C6CDD6')) + '" stroke-width="' + (sel ? 2 : 1.5) + '" stroke-linecap="round"/>');
    });
    nodes.forEach(function (n) {
      var L = layout.get(n.id);
      if (!L || hiddenByCollapse(n)) return;
      var col = cssColor(n.color);
      var isRoot = n.depth === 0;
      var fill = col ? (isRoot ? col : '#FFFFFF') : (isRoot ? '#3E7BC4' : '#FFFFFF');
      var stroke = col || (isRoot ? '#3E7BC4' : (n.depth === 1 ? LINE_COLORS[n.parent ? n.parent.kids.indexOf(n) % LINE_COLORS.length : 0] : '#D5DBE3'));
      var textFill = isRoot && !col ? '#FFFFFF' : (col && !isRoot ? col : '#24292E');
      var sel2 = selected === n.id;
      var g = '<g class="mm-node' + (sel2 ? ' sel' : '') + '" data-id="' + esc(n.id) + '" transform="translate(' + L.x + ',' + L.y + ')" cursor="move">';
      g += '<rect width="' + L.w + '" height="' + NODE_H + '" rx="' + (isRoot ? 16 : 8) + '" fill="' + fill + '" stroke="' +
        (sel2 ? '#3E7BC4' : stroke) + '" stroke-width="' + (sel2 ? 2.4 : 1.4) + '"/>';
      if (editingId === n.id) {
        g += '</g>';   // 编辑态由 HTML 输入框覆盖
      } else {
        g += '<text x="' + (L.w / 2) + '" y="' + (NODE_H / 2 + 1) + '" text-anchor="middle" dominant-baseline="middle" font-size="' +
          (isRoot ? 15 : 13.5) + '" font-weight="' + (isRoot ? 600 : 400) + '" fill="' + textFill + '">' + esc(n.text || '') + '</text>';
        g += '</g>';
      }
      // 折叠徽标
      if (n.kids.length) {
        var bx = L.side < 0 ? L.x - 10 : L.x + L.w + 10;
        var by = L.y + NODE_H / 2;
        g += '<g class="mm-toggle" data-id="' + esc(n.id) + '" transform="translate(' + bx + ',' + by + ')" cursor="pointer">' +
          '<circle r="8" fill="#FFFFFF" stroke="' + (sel2 ? '#3E7BC4' : '#B9C2CD') + '" stroke-width="1.2"/>';
        if (n.collapsed) {
          g += '<text text-anchor="middle" dominant-baseline="middle" font-size="9" fill="#5A6472">' + countLeaves(n) + '</text>';
        } else {
          g += '<path d="M-3.2 0h6.4" stroke="#5A6472" stroke-width="1.4" stroke-linecap="round"/>';
        }
        g += '</g>';
      }
      parts.push(g);
    });
    gRoot.innerHTML = parts.join('');
    if (editingId) showEditor();
    renderPeers();
    if (statEl) statEl.textContent = visibleCount() + ' 个节点 · 缩放 ' + Math.round(view.zoom * 100) + '%' +
      (connected ? '' : ' · 未连接');
  }
  /* 折叠徽标计数 = 该子树全部节点数（折叠时显示被收起的总量） */
  function countLeaves(n) {
    var c = 0;
    (function walk(x) {
      c++;
      x.kids.forEach(walk);
    })(n);
    return c;
  }
  function visibleCount() {
    var c = 0;
    nodes.forEach(function (n) {
      var p = n.parent, hidden = false;
      while (p) { if (p.collapsed) { hidden = true; break; } p = p.parent; }
      if (!hidden) c++;
    });
    return c;
  }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* ═══════════ 视图：平移 / 缩放 / 居中 ═══════════ */
  /* 视图只改 view 字段再 render，不再从 localStorage 回读（回读会覆盖用户刚拖的位置） */
  function screenToWorld(sx, sy) {
    var rect = svg.getBoundingClientRect();
    return { x: (sx - rect.left - view.x) / view.zoom, y: (sy - rect.top - view.y) / view.zoom };
  }
  function centerOn(id) {
    var L = layout.get(id);
    if (!L) return;
    var rect = svg.getBoundingClientRect();
    view.x = rect.width / 2 - (L.x + L.w / 2) * view.zoom;
    view.y = rect.height / 2 - (L.y + NODE_H / 2) * view.zoom;
    render();
    saveView();
  }
  function fitView() {
    if (!nodes.size) { view.x = 0; view.y = 0; view.zoom = 1; render(); saveView(); return; }
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    layout.forEach(function (L) {
      minX = Math.min(minX, L.x); minY = Math.min(minY, L.y);
      maxX = Math.max(maxX, L.x + L.w); maxY = Math.max(maxY, L.y + NODE_H);
    });
    var rect = svg.getBoundingClientRect();
    var dw = Math.max(1, maxX - minX), dh = Math.max(1, maxY - minY);
    var z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.min((rect.width - 120) / dw, (rect.height - 120) / dh)));
    view.zoom = z;
    view.x = rect.width / 2 - (minX + maxX) / 2 * z;
    view.y = rect.height / 2 - (minY + maxY) / 2 * z;
    render();
    saveView();
  }
  function zoomAt(sx, sy, factor) {
    var before = screenToWorld(sx, sy);
    view.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, view.zoom * factor));
    var after = screenToWorld(sx, sy);
    view.x += (after.x - before.x) * view.zoom;
    view.y += (after.y - before.y) * view.zoom;
    render();
    saveView();
  }
  var LS_VIEW = 'ruisi-mindmap-view';
  function saveView() {
    try { localStorage.setItem(LS_VIEW + ':' + cfg.room, JSON.stringify(view)); } catch (e) {}
  }
  function restoreView() {
    try {
      var v = JSON.parse(localStorage.getItem(LS_VIEW + ':' + cfg.room) || 'null');
      if (v && isFinite(v.x)) { view.x = v.x; view.y = v.y; view.zoom = v.zoom; }
      else fitView();
    } catch (e) { fitView(); }
  }

  /* ═══════════ CRDT 操作（全部走 transact，一个操作 = 一个撤销单元） ═══════════ */
  /* insertBlock 的 text 参数是 [{ch}] 项数组（传字符串会被逐字符拆坏），
   * 统一走「空块 + insertString」写入文本 —— 与表格应用 setCellText 同款写法 */
  function insertMind(after, parentId, depth, text) {
    var b = doc.insertBlock(after, parentId, 'mind', { type: 'mind', depth: depth }, []);
    if (text) doc.insertString(b, 0, text);
    return b;
  }
  /* 每个操作 = 一个 transact（一个撤销单元），之后统一 scheduleRender 合并到下一帧 */
  function afterMutation() {
    saveIdThrottled();
    scheduleRender();
  }
  function addSibling(id) {
    if (!guardEdit()) return;
    var n = nodes.get(id);
    if (!n || !n.parent) { addChild(id); return; }   // 根节点上 Enter = 加子节点
    var nb = null;
    doc.transact(function () {
      var p = n.parent;
      var after = p.kids.length ? p.kids[p.kids.length - 1].block : p.block;
      nb = insertMind(after, p.block, p.depth + 1, '');
    });
    if (nb) { selected = idKey(nb.id); editingId = idKey(nb.id); afterMutation(); }
  }
  function addChild(id) {
    if (!guardEdit()) return;
    var n = nodes.get(id);
    if (!n) {
      // 空画布：根 + 子节点放在同一个事务里，撤销一次整体回退
      var root = null, sub = null;
      doc.transact(function () {
        root = insertMind(null, null, 0, '中心主题');
        sub = insertMind(root, root, 1, '');
      });
      selected = idKey(sub.id); editingId = idKey(sub.id);
      afterMutation();
      return;
    }
    var nb = null;
    doc.transact(function () {
      if (n.collapsed) doc.setProp(n.block, 'collapsed', 0);
      var after = n.kids.length ? n.kids[n.kids.length - 1].block : n.block;
      nb = insertMind(after, n.block, n.depth + 1, '');
    });
    if (nb) { selected = idKey(nb.id); editingId = idKey(nb.id); afterMutation(); }
  }
  function removeNode(id) {
    if (!guardEdit()) return;
    var n = nodes.get(id);
    if (!n) return;
    if (!n.parent && roots.length <= 1) { toast('至少保留中心主题（可选中后清空文本）'); return; }
    var kill = [];
    (function walk(x) { kill.push(x); x.kids.forEach(walk); })(n);
    doc.transact(function () {
      kill.forEach(function (x) {
        var cnt = x.block.text.filter(function (it) { return !it.del; }).length;
        if (cnt) doc.remove(x.block, 0, cnt);
        doc.setDel(x.block.id, 1);
      });
    });
    selected = n.parent ? n.parent.id : null;   // 多根删根：留空让 rebuildTree 选新根
    afterMutation();
    toast(kill.length > 1 ? '已删除节点及其 ' + (kill.length - 1) + ' 个子节点' : '已删除节点');
  }
  function setText(id, text) {
    var n = nodes.get(id);
    if (!n) return;
    doc.transact(function () {
      var cnt = n.block.text.filter(function (it) { return !it.del; }).length;
      if (cnt) doc.remove(n.block, 0, cnt);
      if (text) doc.insertString(n.block, 0, text);
    });
    afterMutation();
  }
  function setNodeColor(id, color) {
    if (!guardEdit()) return;
    var n = nodes.get(id);
    if (!n) return;
    doc.transact(function () { doc.setProp(n.block, 'color', color || ''); });
    afterMutation();
  }
  function toggleCollapse(id) {
    /* 折叠写 CRDT（其他人也看到折叠态），只读用户不允许改 */
    if (!guardEdit()) return;
    var n = nodes.get(id);
    if (!n || !n.kids.length) return;
    doc.transact(function () { doc.setProp(n.block, 'collapsed', n.collapsed ? 0 : 1); });
    afterMutation();
  }
  /* 拖拽换父：拒绝挂到自身或后代下（doc.moveBlock 也自带成环保护） */
  function reparent(dragId, newParentId) {
    if (!guardEdit()) return false;
    var n = nodes.get(dragId), p = nodes.get(newParentId);
    if (!n || !p || !n.parent) return false;
    if (dragId === newParentId || isAncestor(dragId, newParentId)) {
      toast('不能把节点移动到它自己的子树下');
      return false;
    }
    doc.transact(function () {
      // 挂到目标父级最后一个子节点之后；目标折叠时也挂到最后一个隐藏子节点后，
      // 展开后顺序稳定（不做"插到折叠节点中间"的魔法）
      var after = p.kids.length ? p.kids[p.kids.length - 1].block : p.block;
      doc.moveBlock(n.block, p.block, after);
      var d = p.depth + 1;
      (function walk(x) { doc.setProp(x.block, 'depth', d); x.kids.forEach(walk); })(n);
      if (p.collapsed) doc.setProp(p.block, 'collapsed', 0);   // 展开目标，让用户看到移动结果
    });
    afterMutation();
    toast('已移动节点');
    return true;
  }
  /* nodeId 是否是 ancestorId 的后代（父链上能找到 ancestorId） */
  function isAncestor(ancestorId, nodeId) {
    var n = nodes.get(nodeId);
    while (n && n.parent) { if (idKey(n.parent.id) === String(ancestorId)) return true; n = n.parent; }
    return false;
  }

  /* ═══════════ 编辑输入框（HTML overlay，覆盖在节点上） ═══════════ */
  var editInput = null;
  function startEdit(id) {
    editingId = id;
    render();   // render 内部已同步调用 showEditor
  }
  function showEditor() {
    // 只移除旧输入框 DOM，不清 editingId：editingId 要一直活到 finish()
    if (editInput) { editInput.remove(); editInput = null; }
    var id = editingId;
    var n = nodes.get(id);
    var L = layout.get(id);
    if (!n || !L) return;
    var rect = svg.getBoundingClientRect();
    editInput = document.createElement('input');
    editInput.className = 'mm-edit';
    editInput.value = n.text || '';
    editInput.maxLength = 200;
    var w = Math.max(120, L.w * view.zoom + 20);
    editInput.style.left = (rect.left + (L.x + L.w / 2) * view.zoom - w / 2) + 'px';
    editInput.style.top = (rect.top + L.y * view.zoom + (NODE_H * view.zoom - 28) / 2) + 'px';
    editInput.style.width = w + 'px';
    document.body.appendChild(editInput);
    editInput.focus();
    editInput.select();
    var done = false;
    var finish = function (save) {
      if (done) return;
      done = true;
      var v = editInput.value.trim();
      // 先清状态再处理数据：closeEditor 会移除输入框并置空 editingId
      closeEditor();
      if (save) {
        var wasEmpty = !n.text;
        setText(n.id, v);
        // 新节点留空 → 删除占位
        if (wasEmpty && !v && n.parent) removeNode(n.id);
      }
    };
    editInput.addEventListener('keydown', function (ev) {
      ev.stopPropagation();
      if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
      else if (ev.key === 'Escape') { finish(false); }
      else if (ev.key === 'Tab') {
        ev.preventDefault();
        var nid = editingId;   // finish 会清空 editingId，先捕获
        finish(true);
        if (nid) addChild(nid);
      }
    });
    editInput.addEventListener('blur', function () { finish(true); });
    editInput.addEventListener('mousedown', function (ev) { ev.stopPropagation(); });
  }
  /* 只清 DOM 与 editingId，不触发渲染（调用方自己决定何时 render） */
  function closeEditor() {
    if (editInput) {
      var inp = editInput;
      editInput = null;
      inp.remove();
    }
    editingId = null;
  }

  /* ═══════════ 鼠标交互 ═══════════ */
  var drag = null;   // { mode:'pan'|'node', ... }
  svg.addEventListener('mousedown', function (e) {
    if (e.button !== 0) return;
    var t = e.target.closest ? e.target.closest('.mm-toggle') : null;
    if (t) { toggleCollapse(t.dataset.id); e.preventDefault(); return; }
    var g = e.target.closest ? e.target.closest('.mm-node') : null;
    if (g) {
      var id = g.dataset.id;
      if (selected !== id) { selected = id; render(); }
      var n = nodes.get(id);
      if (n && n.parent) {
        drag = { mode: 'node', id: id, sx: e.clientX, sy: e.clientY, moved: false };
      } else {
        drag = { mode: 'pan', sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y, moved: false };
      }
      e.preventDefault();
      return;
    }
    drag = { mode: 'pan', sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y, moved: false };
    e.preventDefault();
  });
  window.addEventListener('mousemove', function (e) {
    if (!drag) return;
    var dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (drag.mode === 'pan' && drag.moved) {
      view.x = drag.ox + dx; view.y = drag.oy + dy;
      render();
    } else if (drag.mode === 'node' && drag.moved) {
      // 用指针位置实时高亮目标父节点
      var el = document.elementFromPoint(e.clientX, e.clientY);
      var g = el && el.closest ? el.closest('.mm-node') : null;
      svg.querySelectorAll('.mm-node.drop-ok').forEach(function (x) { x.classList.remove('drop-ok'); });
      if (g && g.dataset.id !== drag.id) {
        var pn = nodes.get(g.dataset.id);
        if (pn && !isAncestor(drag.id, g.dataset.id)) g.classList.add('drop-ok');
      }
    }
  });
  window.addEventListener('mouseup', function (e) {
    if (!drag) return;
    var d = drag; drag = null;
    svg.querySelectorAll('.mm-node.drop-ok').forEach(function (x) { x.classList.remove('drop-ok'); });
    if (d.mode === 'pan') {
      if (d.moved) saveView();
      return;
    }
    if (d.mode === 'node' && d.moved) {
      var el = document.elementFromPoint(e.clientX, e.clientY);
      var g = el && el.closest ? el.closest('.mm-node') : null;
      if (g) reparent(d.id, g.dataset.id);
    }
  });
  svg.addEventListener('dblclick', function (e) {
    var g = e.target.closest ? e.target.closest('.mm-node') : null;
    if (!g) return;
    if (guardEdit()) startEdit(g.dataset.id);
  });
  svg.addEventListener('wheel', function (e) {
    e.preventDefault();
    zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.12 : 1 / 1.12);
  }, { passive: false });

  /* ═══════════ 键盘 ═══════════ */
  document.addEventListener('keydown', function (e) {
    if (editInput) return;   // 编辑态由输入框自己处理
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName)) return;
    var id = selected;
    var n = id ? nodes.get(id) : null;
    var mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault();
      um.undo(); afterMutation();
      return;
    }
    if (mod && (e.key === 'y' || (e.key === 'Z' && e.shiftKey))) {
      e.preventDefault();
      um.redo(); afterMutation();
      return;
    }
    if (!id || !n) return;
    switch (e.key) {
      case 'Tab': e.preventDefault(); addChild(id); break;
      case 'Enter': e.preventDefault(); addSibling(id); break;
      case 'F2': e.preventDefault(); if (guardEdit()) startEdit(id); break;
      case 'Delete': case 'Backspace':
        e.preventDefault();
        if (confirm('删除节点「' + (n.text || '(空)') + '」及其全部子节点？')) removeNode(id);
        break;
      case 'ArrowUp': e.preventDefault(); moveSel(-1); break;
      case 'ArrowDown': e.preventDefault(); moveSel(1); break;
      case 'ArrowLeft': e.preventDefault(); moveSel('parent'); break;
      case 'ArrowRight': e.preventDefault(); moveSel('child'); break;
      case 'Home': e.preventDefault(); if (roots.length) { selected = roots[0].id; render(); centerOn(selected); } break;
      case ' ': e.preventDefault(); toggleCollapse(id); break;
      default:
        // 直接输入字符（含空格以外的可打印字符）→ 开始编辑并带入首字符
        if (e.key.length === 1 && !mod && !e.altKey && guardEdit()) {
          e.preventDefault();
          editingId = id;
          render();
          if (editInput) { editInput.value = e.key; editInput.focus(); }
        }
    }
  });
  /* 键盘导航只在"可见节点"间移动（折叠隐藏的子树不参与） */
  function moveSel(dir) {
    var n = nodes.get(selected);
    if (!n) return;
    var target = null;
    if (dir === 'parent') target = n.parent;
    else if (dir === 'child') target = (n.collapsed ? null : n.kids[0]);
    else {
      var sibs = n.parent ? n.parent.kids : roots;
      var i = sibs.indexOf(n) + dir;
      while (i >= 0 && i < sibs.length) {
        if (!hiddenByCollapse(sibs[i])) { target = sibs[i]; break; }
        i += dir;
      }
    }
    if (target) {
      selected = target.id;
      render();
      centerOnIfNeeded(target.id);
    }
  }
  function centerOnIfNeeded(id) {
    var L = layout.get(id);
    if (!L) return;
    var rect = svg.getBoundingClientRect();
    var sx = L.x * view.zoom + view.x, sy = L.y * view.zoom + view.y;
    var m = 80;
    if (sx < m || sy < m || sx + L.w * view.zoom > rect.width - m || sy + NODE_H * view.zoom > rect.height - m) {
      view.x = rect.width / 2 - (L.x + L.w / 2) * view.zoom;
      view.y = rect.height / 2 - (L.y + NODE_H / 2) * view.zoom;
      render();
      saveView();
    }
  }

  /* ═══════════ 工具栏 ═══════════ */
  var statEl = document.getElementById('mm-stat');
  document.getElementById('t-undo').innerHTML = icon('undo');
  document.getElementById('t-redo').innerHTML = icon('redo');
  document.getElementById('t-zin').innerHTML = icon('zoomin');
  document.getElementById('t-zout').innerHTML = icon('zoomout');
  document.getElementById('t-fit').innerHTML = icon('fit');
  document.getElementById('t-child').innerHTML = icon('child');
  document.getElementById('t-sib').innerHTML = icon('plus');
  document.getElementById('t-del').innerHTML = icon('del');
  document.getElementById('t-collapse').innerHTML = icon('collapse');
  document.getElementById('t-expand').innerHTML = icon('expand');
  document.getElementById('t-export').innerHTML = icon('download');

  function $(id) { return document.getElementById(id); }
  $('t-undo').addEventListener('click', function () { um.undo(); afterMutation(); });
  $('t-redo').addEventListener('click', function () { um.redo(); afterMutation(); });
  $('t-zin').addEventListener('click', function () { var r = svg.getBoundingClientRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1.2); });
  $('t-zout').addEventListener('click', function () { var r = svg.getBoundingClientRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1 / 1.2); });
  $('t-fit').addEventListener('click', fitView);
  $('t-child').addEventListener('click', function () { addChild(selected); });
  $('t-sib').addEventListener('click', function () { if (selected) addSibling(selected); });
  $('t-del').addEventListener('click', function () { if (selected) removeNode(selected); });
  $('t-collapse').addEventListener('click', function () { if (selected) toggleCollapse(selected); });
  $('t-expand').addEventListener('click', function () {
    if (!guardEdit()) return;
    doc.transact(function () {
      nodes.forEach(function (n) { if (n.kids.length) doc.setProp(n.block, 'collapsed', 0); });
    });
    afterMutation();
    toast('已展开全部节点');
  });

  /* 节点颜色弹层（白名单 hex，复用表格色板规范；定位收敛到视口内） */
  var PAL = ['#3E7BC4', '#4C8A4F', '#B4543F', '#C87E4F', '#B8912A', '#2E7C8F', '#7A4FB8', '#C2447E', ''];
  var colorPop = null;
  function closeColorPop() { if (colorPop) { colorPop.remove(); colorPop = null; } }
  $('t-color').addEventListener('click', function () {
    if (!selected) { toast('先选中一个节点'); return; }
    closeColorPop();
    colorPop = document.createElement('div');
    colorPop.className = 'mm-pop';
    var h = '';
    PAL.forEach(function (hex) {
      h += '<button type="button" data-c="' + hex + '" title="' + (hex ? hex.toUpperCase() : '恢复默认') + '" ' +
        'style="background:' + (hex || '#FFFFFF') + ';border:1px solid rgba(15,23,34,.18)"></button>';
    });
    colorPop.innerHTML = h;
    document.body.appendChild(colorPop);
    var r = $('t-color').getBoundingClientRect();
    colorPop.style.left = Math.max(4, Math.min(r.left, window.innerWidth - colorPop.offsetWidth - 4)) + 'px';
    colorPop.style.top = Math.min(r.bottom + 6, window.innerHeight - colorPop.offsetHeight - 4) + 'px';
    colorPop.addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      setNodeColor(selected, b.dataset.c);
      closeColorPop();
    });
  });
  document.addEventListener('mousedown', function (e) {
    if (colorPop && !colorPop.contains(e.target) && !$('t-color').contains(e.target)) closeColorPop();
  });

  /* ═══════════ 大纲导出 / 导入 ═══════════ */
  /* 多根（并发/异常数据）时按根序全部导出，不静默丢 */
  function toOutline() {
    var lines = [];
    roots.forEach(function (r) {
      (function walk(n, d) {
        lines.push(new Array(d + 1).join('  ') + '- ' + (n.text || '(空)'));
        n.kids.forEach(function (k) { walk(k, d + 1); });
      })(r, 0);
    });
    return lines.join('\n');
  }
  $('t-export').addEventListener('click', function () {
    if (!roots.length) { toast('暂无节点'); return; }
    var blob = new Blob([toOutline()], { type: 'text/markdown;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '思维导图_' + cfg.room + '.md';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    toast('已导出大纲（Markdown）');
  });
  $('t-import').addEventListener('click', function () { $('mm-file').click(); });
  $('mm-file').addEventListener('change', function () {
    var f = this.files && this.files[0];
    this.value = '';
    if (!f) return;
    if (!guardEdit()) return;
    var fr = new FileReader();
    fr.onload = function () {
      try {
        var lines = String(fr.result).split(/\r?\n/);
        var stack = [];   // { ind, node }
        var count = 0;
        doc.transact(function () {
          var r = ensureRootTx();
          stack = [{ ind: -1, node: r }];
          lines.forEach(function (ln) {
            if (!ln.trim()) return;
            var m = /^(\s*)(?:[-*+]\s+|#\s*|-\s\[.\]\s+)?(.*)$/.exec(ln);
            var ind = Math.floor(m[1].replace(/\t/g, '  ').length / 2);
            var text = m[2].trim();
            if (!text) return;
            while (stack.length > 1 && stack[stack.length - 1].ind >= ind) stack.pop();
            var parent = stack[stack.length - 1].node;
            var after = parent.kids.length ? parent.kids[parent.kids.length - 1].block : parent.block;
            var nb = insertMind(after, parent.block, parent.depth + 1, text);
            stack.push({ ind: ind, node: { id: idKey(nb.id), block: nb, depth: parent.depth + 1, kids: parent.kids } });
            parent.kids.push({ id: idKey(nb.id), block: nb, depth: parent.depth + 1, kids: [] });
            count++;
          });
        });
        afterMutation();
        toast('已导入 ' + count + ' 个节点');
        requestAnimationFrame(fitView);
      } catch (e2) { alert('导入失败：' + e2.message); }
    };
    fr.readAsText(f, 'utf-8');
  });
  function ensureRootTx() {
    if (roots.length) return { id: roots[0].id, block: roots[0].block, depth: 0, kids: [] };
    var b = insertMind(null, null, 0, '中心主题');
    return { id: idKey(b.id), block: b, depth: 0, kids: [] };
  }

  /* ═══════════ 轻提示（与表格应用一致） ═══════════ */
  var toastT = null;
  function toast(msg) {
    var el = document.getElementById('mm-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'mm-toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.className = 'show';
    clearTimeout(toastT);
    toastT = setTimeout(function () { el.className = ''; }, 1800);
  }

  /* ═══════════ 协作面板 ═══════════ */
  var iRoom = $('i-room'), iName = $('i-name'), iColor = $('i-color'), iUrl = $('i-url'),
      btnConn = $('btn-conn'), dot = $('dot'), statusText = $('status-text'), peersEl = $('peers');
  iRoom.value = cfg.room; iName.value = cfg.name; iColor.value = cfg.color; iUrl.value = cfg.url;
  var LS_CONN = 'ruisi-mindmap-conn';
  /* 把面板里的配置写回 cfg；返回是否换了房间（换房间必须建新会话，旧房间数据不能混进来） */
  function readPanelCfg() {
    var prevRoom = cfg.room;
    cfg = {
      url: iUrl.value.trim() || 'ws://localhost:8787/ws',
      room: iRoom.value.trim() || 'demo',
      name: iName.value.trim() || '匿名',
      color: iColor.value
    };
    try { localStorage.setItem(LS_CFG, JSON.stringify(cfg)); } catch (e) {}
    return cfg.room !== prevRoom;
  }
  btnConn.addEventListener('click', function () {
    if (btnConn.dataset.on !== '1') {
      var roomChanged = readPanelCfg();
      try { localStorage.setItem(LS_CONN, '1'); } catch (e) {}
      if (roomChanged) {
        switchRoom(cfg.room, true);   // 换房间 = 换 CRDT 文档，再连接
      } else {
        sync.url = cfg.url; sync.name = cfg.name; sync.color = cfg.color;
        sync.connect();
        statusText.textContent = '连接中…';
      }
    } else {
      sync.disconnect();
      try { localStorage.removeItem(LS_CONN); } catch (e) {}
      connUI('off');
    }
  });
  function connUI(st) {
    dot.className = 'dot ' + st;
    connected = st === 'ok' || st === 'busy';
    btnConn.dataset.on = connected ? '1' : '0';
    btnConn.textContent = connected ? '断开' : '连接';
    ['i-room', 'i-name', 'i-color', 'i-url'].forEach(function (id) {
      var el = $(id);
      if (el) el.disabled = connected;
    });
  }
  function renderPeers() {
    var h = '';
    peers.forEach(function (p) {
      h += '<span class="peer" style="background:' + (cssColor(p.color) || '#5F6672') + '">' + esc(p.name || p.site.slice(0, 6)) + '</span>';
    });
    peersEl.innerHTML = h;
  }

  /* ═══════════ 启动 ═══════════ */
  /* 渲染合并到下一帧：change 可能连续触发（事务嵌套/同步回灌），避免重复全量渲染。
   * 所有数据变更（本地操作/撤销/远端合并）都走 scheduleRender，渲染入口唯一。 */
  function scheduleRender() {
    if (renderPending) return;
    renderPending = true;
    requestAnimationFrame(function () {
      renderPending = false;
      render();
    });
  }
  var startRoom = cfg.room;
  switchRoom(startRoom, false);   // 内部已 restoreView + render
  try {
    if (localStorage.getItem(LS_CONN) === '1') {
      sync.connect();
      statusText.textContent = '连接中…';
    }
  } catch (e) {}
  window.addEventListener('resize', function () { render(); });
  window.addEventListener('beforeunload', function () { saveView(); saveId(); });

  /* 暴露给宿主（部署时挂载权限/审计等钩子用） */
  window.RuisiMindmap = {
    getDoc: function () { return doc; },
    getSync: function () { return sync; },
    getUndo: function () { return um; },
    fit: fitView,
    exportOutline: toOutline
  };
    return window.RuisiMindmap;
  }
  return _boot;
}));
