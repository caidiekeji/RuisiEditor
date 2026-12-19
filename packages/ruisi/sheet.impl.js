/*!
 * ruisi-sheet.js — Ruisi 独立在线表格应用（UI 层）
 *
 * 分层：领域逻辑在 ruisi-sheet.core.js（纯函数，可单测）；
 *       本文件只负责 CRDT 接线、DOM 渲染与交互编排（Page/Composite 层）。
 *
 * 数据模型（全部 CRDT 实体，多人实时同步）：
 *   单元格 = type:'cell' 块：文本=原始内容(=开头为公式)；
 *            marks: strong/em/u/del；props: r,c + align/color/bg/fs/fmt/bd/span
 *   网格元 = type:'sheetmeta' 块：props 'cw<列>'(列宽) 'rh<行>'(行高) freeze(冻结窗格)
 *            —— 每列/每行一个 LWW 寄存器，两人同时拖不同行高互不覆盖。
 *
 * Excel 习惯交互：范围选择、批量样式、合并、行列增删、数字/日期格式、
 *   排序、筛选（模式开关 + 列头漏斗）、查找替换(Ctrl+F/H)、冻结窗格、行高列宽拖拽、
 *   自动换行、批注（角标+悬停气泡）、选择性粘贴（仅值/仅格式）、
 *   数据验证（数字/序列列表/文本长度 + 列表下拉 + 出错拦截）、
 *   条件格式（大于/小于/等于/介于/包含 + 填充/文字/加粗）、
 *   简易图表（选区 → SVG 柱状/折线/饼图浮层，可拖拽）、
 *   数据透视表（行/列维度交叉聚合，预览后插入新工作表）、
 *   单元格图片（嵌入格内随块走：排序/行列操作跟随，压缩存储）、
 *   多工作表标签（每页独立 CRDT 文档）、TSV 复制粘贴、
 *   填充柄（公式相对引用自动偏移）、撤销重做、右键菜单、状态栏统计。
 * 性能：依赖图（deps/rdeps）+ 脏区传播 —— values 求值缓存跨渲染持久化，
 *   只有内容变化的格及其下游公式才重算（增量求值），其余直接复用缓存。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.__ruisiSheetBoot = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  function _boot() {

  var gridEl0 = document.getElementById('grid');
  if (!gridEl0) return;   // 非 UI 环境（如测试页）只加载 core，不启动应用

  var RE = window.RuisiEditor;
  var Core = window.RuiSheetCore;
  var RC = window.RuisiCore || (RE && RE.Doc ? RE : null);
  if (!RE || !RE.Doc || !RE.SyncClient || !RE.UndoManager || !Core) throw new Error('缺少依赖：ruisiedito.JS / ruisi-sheet.core.js');

  /* ═══════════ 常量 ═══════════ */
  var ROWS = 100, COLS = 26;   // 当前工作表尺寸（按工作表 meta nrows/ncols 持久化，可扩展）
  var DEF_ROWS = 100, DEF_COLS = 26, MAX_ROWS = 1000, MAX_COLS = 52;
  var DEF_COL_W = 96, DEF_ROW_H = 24, MIN_COL_W = 40, MAX_COL_W = 420;
  var MIN_ROW_H = 18, MAX_ROW_H = 120;
  var ROWHEAD_W = 46, HEADER_H = 24;   // 与 index.html 的 token 保持一致
  var PAGE_STEP = 20;   // PageUp/PageDown 移动选区的行数（约一屏）

  /* ═══════════ 自绘 SVG 图标（Primitive: Icon） ═══════════ */
  /* 全量线性图标：16×16 网格 / 1.5 描边 / 圆头圆角 / 安全区 2.5~13.5，统一光学重心（对标 WPS 简洁线性风格） */
  var ICONS = {
    undo: '<path d="M6 3.8L2.8 7 6 10.2"/><path d="M2.8 7h6.1a3 3 0 0 1 0 6H6.3"/>',
    redo: '<path d="M10 3.8L13.2 7 10 10.2"/><path d="M13.2 7H7.1a3 3 0 0 0 0 6h2.6"/>',
    bold: '<path d="M5.2 3.4v9.2"/><path d="M5.2 3.4h3a2.3 2.3 0 0 1 0 4.6h-3"/><path d="M5.2 8h3.5a2.3 2.3 0 0 1 0 4.6H5.2"/>',
    italic: '<path d="M6.4 3.4h4.2M5.4 12.6h4.2M9.5 3.4L6.5 12.6"/>',
    underline: '<path d="M4.6 2.8v5.3a3.4 3.4 0 0 0 6.8 0V2.8"/><path d="M3.2 13.4h9.6"/>',
    strike: '<path d="M10.8 4.6c-.6-.9-1.7-1.4-2.9-1.4-1.7 0-2.9.9-2.9 2.1 0 1.2 1 1.8 2.9 2.3 2 .5 3.1 1.1 3.1 2.4 0 1.4-1.4 2.3-3.1 2.3-1.4 0-2.6-.5-3.3-1.5"/><path d="M2.8 8h10.4"/>',
    fontcolor: '<path d="M4 11.6L7.5 3.5h1L12 11.6"/><path d="M5.4 8.8h5.2"/><path d="M3.2 13.6h9.6"/>',
    fillcolor: '<path d="M3 9.2l4.4-4.4 3.6 3.6-3.5 3.5a1 1 0 0 1-1.4 0L3 9.2z"/><path d="M12 8.2c-.7 1-2.1 2-2.1 3.2a2.1 2.1 0 0 0 4.2 0c0-1.2-1.4-2.2-2.1-3.2z"/>',
    alignL: '<path d="M3 4.4h10M3 8h6M3 11.6h8.2"/>',
    alignC: '<path d="M3 4.4h10M5 8h6M3.9 11.6h8.2"/>',
    alignR: '<path d="M3 4.4h10M7 8h6M4.8 11.6h8.2"/>',
    pct: '<circle cx="5.2" cy="5.4" r="1.9"/><circle cx="10.8" cy="10.6" r="1.9"/><path d="M12.4 3.6L3.6 12.4"/>',
    cur: '<path d="M4.4 3.4L8 8.1l3.6-4.7"/><path d="M8 8.1v5.3"/><path d="M5.2 9.2h5.6M5.2 11.6h5.6"/>',
    decp: '<circle cx="3.1" cy="12.2" r=".75" fill="currentColor" stroke="none"/><ellipse cx="6.8" cy="11.1" rx="1.9" ry="2.4"/><path d="M12.4 8V3.6M10.9 5.1l1.5-1.5 1.5 1.5"/>',
    decm: '<circle cx="3.1" cy="12.2" r=".75" fill="currentColor" stroke="none"/><ellipse cx="6.8" cy="11.1" rx="1.9" ry="2.4"/><path d="M12.4 3.6V8M10.9 6.5l1.5 1.5 1.5-1.5"/>',
    border: '<rect x="2.6" y="2.6" width="10.8" height="10.8" rx="1.4"/><path d="M8 2.6v10.8M2.6 8h10.8"/>',
    merge: '<rect x="2.6" y="3.6" width="10.8" height="8.8" rx="1.4"/><path d="M5 8h2.2M6 6.9L7.2 8 6 9.1M11 8H8.8M10 6.9L8.8 8 10 9.1"/>',
    sortasc: '<path d="M3 4.4h5.6M3 8h3.8M3 11.6h2.2"/><path d="M11.4 3.6v8.8"/><path d="M9.2 10.2l2.2 2.2 2.2-2.2"/>',
    sortdesc: '<path d="M3 4.4h2.2M3 8h3.8M3 11.6h5.6"/><path d="M11.4 12.4V3.6"/><path d="M9.2 5.8l2.2-2.2 2.2 2.2"/>',
    find: '<circle cx="7" cy="7" r="4.2"/><path d="M10.1 10.1l3.5 3.5"/>',
    irow: '<path d="M3 10.2h10M3 13.4h10"/><path d="M8 2.6v4.6M5.7 4.9h4.6"/>',
    drow: '<path d="M3 10.2h10M3 13.4h10"/><path d="M6.1 3l3.8 3.8M9.9 3L6.1 6.8"/>',
    icol: '<path d="M9.4 3v10M12.8 3v10"/><path d="M2.4 8h4.4M4.6 5.8v4.4"/>',
    dcol: '<path d="M9.4 3v10M12.8 3v10"/><path d="M2.6 6.1l3.8 3.8M6.4 6.1L2.6 9.9"/>',
    clear: '<path d="M9.5 3.4l3.1 3.1-5.5 5.5H4.3L2.8 10.5z"/><path d="M5.8 5.9l3.1 3.1"/><path d="M6.4 13.4h6.6"/>',
    copy: '<path d="M6 10.2H4.2a1.4 1.4 0 0 1-1.4-1.4V4.2a1.4 1.4 0 0 1 1.4-1.4h4.6a1.4 1.4 0 0 1 1.4 1.4V6"/><rect x="6" y="6" width="7.2" height="7.2" rx="1.4"/>',
    cut: '<circle cx="4.7" cy="5" r="1.8"/><circle cx="4.7" cy="11" r="1.8"/><path d="M6.1 6.1l6.7 5.8M6.1 9.9l6.7-5.8"/>',
    paste: '<path d="M11.2 4h.6A1.5 1.5 0 0 1 13.3 5.5v6.8a1.5 1.5 0 0 1-1.5 1.5H4.2a1.5 1.5 0 0 1-1.5-1.5V5.5A1.5 1.5 0 0 1 4.2 4h.6"/><rect x="5.6" y="2.4" width="4.8" height="3.2" rx="1.2"/>',
    view: '<path d="M8 2.4l5.4 2.7L8 7.8 2.6 5.1z"/><path d="M2.6 8L8 10.8l5.4-2.8"/><path d="M2.6 10.9L8 13.6l5.4-2.7"/>',
    upload: '<path d="M8 10.2V3.2M5.4 5.6L8 3l2.6 2.6"/><path d="M3 10.2v1.8a1.6 1.6 0 0 0 1.6 1.6h6.8a1.6 1.6 0 0 0 1.6-1.6v-1.8"/>',
    download: '<path d="M8 3.2v7M5.4 7.8L8 10.2l2.6-2.4"/><path d="M3 10.2v1.8a1.6 1.6 0 0 0 1.6 1.6h6.8a1.6 1.6 0 0 0 1.6-1.6v-1.8"/>',
    ok: '<path d="M3.4 8.3l3 3 6.2-6.6"/>',
    camera: '<path d="M4.3 5.2h1.3l.9-1.6h3l.9 1.6h1.3A1.7 1.7 0 0 1 13.4 6.9v4.6a1.7 1.7 0 0 1-1.7 1.7H4.3a1.7 1.7 0 0 1-1.7-1.7V6.9a1.7 1.7 0 0 1 1.7-1.7z"/><circle cx="8" cy="9.1" r="2.3"/>',
    kanban: '<rect x="2.6" y="3" width="3.1" height="9.6" rx="1"/><rect x="6.45" y="3" width="3.1" height="6.4" rx="1"/><rect x="10.3" y="3" width="3.1" height="4.2" rx="1"/>',
    wrap: '<path d="M3 4.4h10"/><path d="M3 7.8h6.8a2.1 2.1 0 0 1 0 4.2H6.3"/><path d="M7.9 10.3L6.2 12l1.7 1.7"/>',
    date: '<rect x="2.6" y="3.4" width="10.8" height="10" rx="1.5"/><path d="M2.6 6.9h10.8M5.4 2.1v2.6M10.6 2.1v2.6"/>',
    filter: '<path d="M2.7 3.6h10.6L9.4 8.3v4.3l-2.8-1.4V8.3z"/>',
    comment: '<path d="M3 4.5A1.8 1.8 0 0 1 4.8 2.7h6.4A1.8 1.8 0 0 1 13 4.5v4.9a1.8 1.8 0 0 1-1.8 1.8H8.2L5 13.7v-2.5H4.8A1.8 1.8 0 0 1 3 9.4z"/>',
    dv: '<path d="M8 2.2l4.9 1.8v3.7c0 2.9-1.9 5.2-4.9 6.3-3-1.1-4.9-3.4-4.9-6.3V4z"/><path d="M5.8 8l1.6 1.6 3-3.2"/>',
    cf: '<path d="M6.6 6.6h6.8v6.8H6.6z" fill="currentColor" stroke="none" opacity=".22"/><rect x="2.6" y="2.6" width="10.8" height="10.8" rx="1.4"/><path d="M2.6 6.6h10.8M6.6 2.6v10.8"/>',
    down: '<path d="M4 6.4l4 4 4-4"/>',
    chart: '<path d="M3 3v10h10"/><rect x="5.4" y="7.8" width="2.3" height="4.6" rx=".7" fill="currentColor" stroke="none"/><rect x="9.1" y="5" width="2.3" height="7.4" rx=".7" fill="currentColor" stroke="none"/>',
    pivot: '<path d="M6.6 6.6h6.8v6.8H6.6z" fill="currentColor" stroke="none" opacity=".22"/><rect x="2.6" y="2.6" width="10.8" height="10.8" rx="1.4"/><path d="M2.6 6.6h10.8M6.6 2.6v10.8"/>',
    img: '<rect x="2.4" y="3.2" width="11.2" height="9.6" rx="1.5"/><circle cx="5.7" cy="6.3" r="1.2"/><path d="M3.2 11.8l3.1-3.4 2.5 2.6 1.9-2 3 3"/>'
  };
  function icon(name) {
    return '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
  }

  /* ═══════════ 配置 / 身份 / CRDT / 同步 ═══════════ */
  var LS_CFG = 'ruisi-sheet-cfg', LS_ID = 'ruisi-sheet-id';
  function readCfg() {
    var base = { url: 'ws://localhost:8787/ws', room: 'demo', name: '', color: '#3E7BC4' };
    try { Object.assign(base, (typeof window !== 'undefined' && window.__RUISI_SHEET_OPTIONS__) || {}); } catch (e) {}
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

  /* ═══════════ 协作扩展接口（留给宿主/开发者对接权限、离线存储、版本历史、评论等） ═══════════
   * 宿主可挂载 window.RuisiSheetCollab：
   *   token: string                     服务端 RS_TOKEN 对应令牌（握手子协议 rs.<token>）
   *   store: { loadSnapshot, saveSnapshot, loadMeta, saveMeta, appendUpdate, ack, pending }
   *                                     离线日志存储（与 SyncClient.attachStore 兼容，如 IndexedDBJournal）
   *   canEdit(room): boolean            返回 false 进入只读模式（写操作统一拦截）
   *   onSession({room, noteId, doc, sync, um})  每个工作表会话创建后回调（挂载权限/历史/审计）
   *   onRender({room, sheetName, doc})  每次渲染后回调
   * 未挂载时行为与原来完全一致。 */
  function collabHooks() { return (typeof window !== 'undefined' && window.RuisiSheetCollab) || {}; }
  function isReadOnly() {
    var h = collabHooks();
    try { return !!(h.canEdit && h.canEdit(cfg.room) === false); } catch (e) { return false; }
  }
  function guardEdit() {
    if (isReadOnly()) { toast('当前为只读权限，无法编辑'); return false; }
    return true;
  }

  /* 当前工作表会话（doc/sync/um 由 openSheet 切换，多工作表 = 多个独立 CRDT 文档） */
  var doc = null, sync = null, um = null;
  function freshDoc() {
    if (RC && typeof RC.freshDoc === 'function') return RC.freshDoc(LS_ID);
    var d = new RE.Doc();
    try {
      var id = JSON.parse(localStorage.getItem(LS_ID) || 'null');
      if (id && id.site) { d.site = id.site; if (id.clock > d.clock) d.clock = id.clock; }
    } catch (e) {}
    return d;
  }
  function saveId() {
    try { localStorage.setItem(LS_ID, JSON.stringify({ site: doc.site, clock: doc.clock })); } catch (e) {}
  }

  /* ═══════════ 应用状态 ═══════════ */
  var selA = { r: 0, c: 0 }, selF = { r: 0, c: 0 };
  var editing = null, dragSel = false, fillDrag = null, resizeDrag = null;
  var cellBlocks = new Map(), values = new Map();
  var mergeMap = new Map(), coveredMap = new Map();
  var filters = new Map(), hiddenRows = new Set();   // 筛选：列→允许值集合/条件；隐藏行（本地态）
  var rowFilters = new Map();                        // 行筛选：行→允许值集合/条件；隐藏列（本地态）
  var fltHiddenCols = new Set();                     // 行筛选导致的隐藏列（与手动 hiddenCols 并集生效）
  var filterMode = false;   // 数据筛选开关（Excel：开启后列头才出现漏斗）
  var peers = [];
  var lastSig = null, lastHtml = new Map(), lastCls = new Map(), lastCss = new Map();
  var tdCache = new Map(), colEls = [], trEls = [];

  function rect() {
    return {
      r1: Math.min(selA.r, selF.r), c1: Math.min(selA.c, selF.c),
      r2: Math.max(selA.r, selF.r), c2: Math.max(selA.c, selF.c)
    };
  }
  function inRect(r, c, rc) { return r >= rc.r1 && r <= rc.r2 && c >= rc.c1 && c <= rc.c2; }
  function clampR(r) { return Math.max(0, Math.min(ROWS - 1, r)); }
  function clampC(c) { return Math.max(0, Math.min(COLS - 1, c)); }

  /* ═══════════ 网格元数据（meta 块：列宽/行高/冻结，逐项 LWW 寄存器） ═══════════ */
  var metaBlock = null;
  function ensureMeta() {
    if (metaBlock && doc.alive(metaBlock)) return metaBlock;
    doc.blocks.forEach(function (b) {
      if (!metaBlock && doc.alive(b) && doc.type(b) === 'sheetmeta') metaBlock = b;
    });
    if (!metaBlock) metaBlock = doc.insertBlock(null, null, 'sheetmeta', {}, []);
    return metaBlock;
  }
  function setMeta(k, v) {
    um.capture();
    doc.transact(function () { doc.setProp(ensureMeta().id, k, v); });
  }
  function getColW(c) { return metaBlock ? doc.prop(metaBlock, 'cw' + c, DEF_COL_W) : DEF_COL_W; }
  function getRowH(r) { return metaBlock ? doc.prop(metaBlock, 'rh' + r, DEF_ROW_H) : DEF_ROW_H; }
  function getFreeze() { return metaBlock ? doc.prop(metaBlock, 'freeze', '') : ''; }
  /* 冻结前 N 行 / N 列（meta fzr/fzc，兼容旧 freeze='r'|'c'|'rc'） */
  function freezeParams() {
    if (!metaBlock) return { rows: 0, cols: 0 };
    var fzr = doc.prop(metaBlock, 'fzr', null), fzc = doc.prop(metaBlock, 'fzc', null);
    if (fzr != null || fzc != null) {
      return {
        rows: Math.max(0, Math.min(ROWS, Math.floor(fzr || 0))),
        cols: Math.max(0, Math.min(COLS, Math.floor(fzc || 0)))
      };
    }
    var legacy = doc.prop(metaBlock, 'freeze', '');
    return { rows: (legacy === 'r' || legacy === 'rc') ? 1 : 0, cols: (legacy === 'c' || legacy === 'rc') ? 1 : 0 };
  }
  function freezeKey() { var f = freezeParams(); return f.rows + ',' + f.cols; }
  var fzRows = 0, fzCols = 0, fzTopOffs = [0], fzLeftOffs = [0];

  /* ═══════════ 列类型系统（腾讯文档智能表格式：列 = 有类型的字段） ═══════════ */
  /* 存 meta prop 'ct<列>' = { type, label, options }，逐列 LWW，协作同步。 */
  var CT_TYPES = { text: '文本', num: '数字', single: '单选', multi: '多选', member: '成员', date: '日期', progress: '进度', link: '超链接' };
  var TAG_COLORS = ['#E8F0FA', '#E6F4EA', '#FDF2E9', '#F3E8FD', '#E0F5F5', '#FDEAEA'];
  var hiddenCols = new Set();   // 隐藏列（本地视图态，不进协作文档）
  var zebraOn = false;          // 斑马纹（本地视图态）
  try { zebraOn = localStorage.getItem('ruisi-sheet-zebra') === '1'; } catch (e) {}
  var rowHlOn = false;          // 高亮选中行（本地视图态）
  try { rowHlOn = localStorage.getItem('ruisi-sheet-rowhl') === '1'; } catch (e) {}
  function colTypeOf(c) { return metaBlock ? doc.prop(metaBlock, 'ct' + c, null) : null; }
  function colLabel(c) { var ct = colTypeOf(c); return ct && ct.label ? ct.label : Core.colName(c); }
  function findTag(ct, text) {
    if (!ct || !ct.options) return null;
    for (var i = 0; i < ct.options.length; i++) {
      // 选项色可能来自远端协作同步，写入 CSS 前必须过白名单
      if (ct.options[i].t === text) {
        var oc = ct.options[i];
        var safe = cssColor(oc.c);
        return safe ? { t: oc.t, c: safe } : null;
      }
    }
    return null;
  }
  /* 选项色块文字色与进度换算：纯函数下沉 core（可单测） */
  var tagInk = Core.tagInk, progressPct = Core.progressPct;
  var URL_RE = /^(https?:\/\/|www\.)[^\s]+$/i;
  function openColProps(c) {
    closeCtxMenu();
    commitEdit();
    var cur = colTypeOf(c) || { type: 'text', label: '', options: [] };
    var opts = (cur.options || []).map(function (o) { return o.t; }).join(',');
    var body =
      '<div class="mrow"><label>列名称</label><input id="ct-label" value="' + esc(cur.label || '') + '" placeholder="' + Core.colName(c) + '"></div>' +
      '<div class="mrow"><label>列类型</label><select id="ct-type">' +
      Object.keys(CT_TYPES).map(function (k) {
        return '<option value="' + k + '"' + (cur.type === k ? ' selected' : '') + '>' + CT_TYPES[k] + '</option>';
      }).join('') + '</select></div>' +
      '<div class="mrow" id="ct-optsrow"><label>选项</label><input id="ct-opts" placeholder="逗号分隔，如：待办,进行中,已完成" value="' + esc(opts) + '"></div>' +
      '<div class="mbtns"><button class="btn" id="ct-cancel">取消</button><button class="btn primary" id="ct-ok">保存</button></div>';
    openModal('列设置 · ' + Core.colName(c) + ' 列', body, function (mask, close) {
      var $ = function (id) { return mask.querySelector('#' + id); };
      function refresh() {
        var t = $('ct-type').value;
        $('ct-optsrow').style.display = (t === 'single' || t === 'multi' || t === 'member') ? '' : 'none';
        if (t === 'member' && !$('ct-opts').value) $('ct-opts').value = cfg.name;   // 成员列默认含自己
      }
      $('ct-type').addEventListener('change', refresh);
      refresh();
      $('ct-cancel').addEventListener('click', close);
      $('ct-ok').addEventListener('click', function () {
        var type = $('ct-type').value;
        var label = $('ct-label').value.trim();
        var options = [];
        if (type === 'single' || type === 'multi' || type === 'member') {
          $('ct-opts').value.split(/[,，]/).forEach(function (t, i) {
            t = t.trim();
            if (t && t !== '__proto__' && t !== 'constructor' && t !== 'prototype') options.push({ t: t, c: TAG_COLORS[i % TAG_COLORS.length] });
          });
        }
        setMeta('ct' + c, { type: type, label: label, options: options });
        buildGrid();
        render();
        close();
        toast('已更新 ' + Core.colName(c) + ' 列设置');
      });
    });
  }
  function hideCol(c) {
    closeCtxMenu();
    hiddenCols.add(c);
    buildGrid();
    render();
    touchActiveView();   // 视图记忆隐藏列：手动改动后同步回当前视图
    toast('已隐藏 ' + Core.colName(c) + ' 列（本地视图态，不影响协作者）');
  }
  function showHiddenCols() {
    closeCtxMenu();
    if (!hiddenCols.size) { toast('当前没有隐藏列'); return; }
    hiddenCols = new Set();
    buildGrid();
    render();
    touchActiveView();
    toast('已显示全部列');
  }
  /* 手动改动隐藏列/斑马纹/统计行后，若处于命名视图则把新状态写回该视图（视图 = 完整视图配置） */
  function touchActiveView() {
    if (!activeViewId) return;
    var list = sheetViews();
    list.forEach(function (v) {
      if (v.id !== activeViewId) return;
      v.hiddenCols = Array.from(hiddenCols);
      v.zebra = zebraOn;
      v.statRow = statRowOn;
      v.rowhl = rowHlOn;
      var rf = [];
      rowFilters.forEach(function (val, row) { rf.push([row, val instanceof Set ? Array.from(val) : val]); });
      v.rf = rf;
    });
    writeViews(list);
  }
  function colMenuItems(c) {
    var items = [{ icon: 'border', label: '列设置（名称 / 类型）…', fn: function () { openColProps(c); } }];
    Object.keys(CT_TYPES).forEach(function (k) {
      if (k === 'text') return;
      items.push({
        icon: 'ok',
        label: '类型：' + CT_TYPES[k] + (colTypeOf(c) && colTypeOf(c).type === k ? '（当前）' : ''),
        fn: function () {
          var cur = colTypeOf(c) || {};
          if ((k === 'single' || k === 'multi' || k === 'member') && !(cur.options || []).length) { openColProps(c); return; }   // 需先配选项
          setMeta('ct' + c, { type: k, label: cur.label || '', options: cur.options || [] });
          buildGrid();
          render();
          toast(Core.colName(c) + ' 列已设为' + CT_TYPES[k] + '类型');
        }
      });
    });
    items.push({ sep: 1 });
    items.push({ icon: 'filter', label: '筛选当前列（' + Core.colName(c) + ' 列）…', fn: function () { openFilter(c); } });
    items.push({ icon: 'clear', label: '隐藏此列', fn: function () { hideCol(c); } });
    if (hiddenCols.size) items.push({ icon: 'view', label: '取消隐藏全部列', fn: showHiddenCols });
    return items;
  }

  /* meta 块里"文档内容类"键：布局/规则/图表/网格尺寸（快照备份与协作状态判断共用） */
  function isMetaKeyName(k) {
    return /^(cw|rh|ct|dv|cf|ch)\d+$/.test(k) || /^(freeze|fzr|fzc|nrows|ncols|pvdata)$/.test(k);
  }
  /* ═══════════ 数据验证 / 条件格式规则（meta 块 prop：dv<id> / cf<id>，逐规则 LWW） ═══════════ */
  function metaRuleEntries(prefix) {
    if (!metaBlock || !metaBlock.props) return [];
    var out = [];
    Object.keys(metaBlock.props).forEach(function (k) {
      if (k.slice(0, prefix.length) !== prefix) return;
      var v = metaBlock.props[k] && metaBlock.props[k].v;
      if (v && typeof v === 'object') out.push({ k: k, u: v });   // 图片用 r/c，验证/条件格式用 r1/c1，不做字段强校验
    });
    return out;
  }
  function metaRules(prefix) { return metaRuleEntries(prefix).map(function (e) { return e.u; }); }
  // 规则坐标来自协作同步的任意值，读取前夹到当前网格范围；非法规则返回 null
  function ruleBox(u) {
    if (!u || typeof u !== 'object') return null;
    var r1 = Math.max(0, Math.min(ROWS - 1, Math.floor(Number(u.r1))));
    var r2 = Math.max(0, Math.min(ROWS - 1, Math.floor(Number(u.r2))));
    var c1 = Math.max(0, Math.min(COLS - 1, Math.floor(Number(u.c1))));
    var c2 = Math.max(0, Math.min(COLS - 1, Math.floor(Number(u.c2))));
    if (!isFinite(r1) || !isFinite(r2) || !isFinite(c1) || !isFinite(c2)) return null;
    if (r1 > r2 || c1 > c2) return null;
    return { r1: r1, r2: r2, c1: c1, c2: c2 };
  }
  function dvFor(r, c) {
    var rules = metaRules('dv');
    for (var i = 0; i < rules.length; i++) {
      var u = rules[i], bx = ruleBox(u);
      if (bx && r >= bx.r1 && r <= bx.r2 && c >= bx.c1 && c <= bx.c2) return u;
    }
    return null;
  }
  var cfList = [];   // 条件格式规则，每轮渲染刷新（displayOf 使用）
  function hexToRgb(c) {
    var m = /^#([0-9a-f]{6})$/i.exec(c);
    if (m) { var h = m[1]; return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]; }
    var m3 = /^#([0-9a-f]{3})$/i.exec(c);
    if (m3) { var h3 = m3[1]; return [parseInt(h3[0] + h3[0], 16), parseInt(h3[1] + h3[1], 16), parseInt(h3[2] + h3[2], 16)]; }
    return null;
  }
  function cfNumeric(r, c) {
    var raw = rawOf(r, c);
    if (raw === '') return null;
    if (raw.charAt(0) === '=') { var v = evalKey(r + ',' + c, []); return typeof v === 'number' ? v : null; }
    return Core.NUM_RE.test(raw.trim()) ? parseFloat(raw) : null;
  }
  /* 视觉类条件格式（数据条/色阶/图标集）的取值范围统计，渲染前刷新 */
  function computeCfStats() {
    for (var i = 0; i < cfList.length; i++) {
      var u = cfList[i];
      if (!u || !u.kind || u.kind === 'fmt') continue;
      var bx = ruleBox(u);
      if (!bx) { u._min = 0; u._max = 1; continue; }
      var min = Infinity, max = -Infinity;
      for (var r = bx.r1; r <= bx.r2; r++) {
        for (var c = bx.c1; c <= bx.c2; c++) {
          var n = cfNumeric(r, c);
          if (n == null) continue;
          if (n < min) min = n;
          if (n > max) max = n;
        }
      }
      u._min = min === Infinity ? 0 : min;
      u._max = max === -Infinity ? (u._min + 1) : max;
    }
  }
  function newRuleId(prefix) { return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }
  /* 行/列增删时同步平移规则矩形；fn(r, c) 返回新坐标或 null（规则失效删除） */
  function remapMetaRules(fn) {
    if (!metaBlock || !metaBlock.props) return;
    Object.keys(metaBlock.props).forEach(function (k) {
      var pre = k.slice(0, 2);
      if (pre !== 'dv' && pre !== 'cf' && pre !== 'ch') return;   // 图表数据源范围也随行列增删平移
      var u = metaBlock.props[k] && metaBlock.props[k].v;
      if (!u || typeof u !== 'object' || u.r1 == null) return;
      var a = fn(u.r1, u.c1), b = fn(u.r2, u.c2);
      if (!a || !b) { doc.setProp(metaBlock.id, k, null); return; }
      doc.setProp(metaBlock.id, k, Object.assign({}, u, {
        r1: Math.min(a[0], b[0]), r2: Math.max(a[0], b[0]),
        c1: Math.min(a[1], b[1]), c2: Math.max(a[1], b[1])
      }));
    });
  }

  /* ═══════════ 筛选锚点平移（本地视图态：filters 键=列、rowFilters 键=行、fltHiddenCols） ═══════════
   * remap：旧索引 → 新索引（增删/排序后调用）；被删/被合并的锚点直接丢弃 */
  function remapFilterIndex(map, remap) {
    if (!map.size) return;
    var next = new Map();
    map.forEach(function (val, idx) {
      var ni = remap(idx);
      if (ni != null && ni >= 0) next.set(ni, val);
    });
    map.clear();
    next.forEach(function (val, idx) { map.set(idx, val); });
  }
  function remapHiddenIndex(set, remap) {
    if (!set.size) return;
    var next = new Set();
    set.forEach(function (idx) { var ni = remap(idx); if (ni != null && ni >= 0) next.add(ni); });
    set.clear();
    next.forEach(function (idx) { set.add(idx); });
  }
  /* 行插入 at：>=at 的行/列下标 +1 */
  function shiftFiltersRowInsert(at) {
    remapFilterIndex(filters, function (c) { return c >= at ? c + 1 : c; });
    remapFilterIndex(rowFilters, function (r) { return r >= at ? r + 1 : r; });
    remapHiddenIndex(fltHiddenCols, function (c) { return c >= at ? c + 1 : c; });
    remapHiddenIndex(hiddenRows, function (r) { return r >= at ? r + 1 : r; });
  }
  function shiftFiltersColInsert(at) {
    remapFilterIndex(filters, function (c) { return c >= at ? c + 1 : c; });
    remapHiddenIndex(fltHiddenCols, function (c) { return c >= at ? c + 1 : c; });
  }
  /* 行删除 [r1,r2]：区间内锚点丢弃，右侧左移 */
  function shiftFiltersRowDelete(a1, a2) {
    var n = a2 - a1 + 1;
    remapFilterIndex(filters, function (c) { return c > a2 ? c - n : (c >= a1 ? null : c); });
    remapFilterIndex(rowFilters, function (r) { return r > a2 ? r - n : (r >= a1 ? null : r); });
    remapHiddenIndex(fltHiddenCols, function (c) { return c > a2 ? c - n : (c >= a1 ? null : c); });
    remapHiddenIndex(hiddenRows, function (r) { return r > a2 ? r - n : (r >= a1 ? null : r); });
  }
  function shiftFiltersColDelete(a1, a2) {
    var n = a2 - a1 + 1;
    remapFilterIndex(filters, function (c) { return c > a2 ? c - n : (c >= a1 ? null : c); });
    remapHiddenIndex(fltHiddenCols, function (c) { return c > a2 ? c - n : (c >= a1 ? null : c); });
  }


  /* ═══════════ 单元格索引与原始内容 ═══════════ */
  function rebuildIndex() {
    var m = new Map();
    metaBlock = null;
    doc.blocks.forEach(function (b) {
      if (!doc.alive(b)) return;
      var t = doc.type(b);
      if (t === 'sheetmeta') { metaBlock = metaBlock || b; return; }
      if (t !== 'cell') return;
      var r = doc.prop(b, 'r', -1), c = doc.prop(b, 'c', -1);
      if (r >= 0 && r < ROWS && c >= 0 && c < COLS) m.set(r + ',' + c, b);
    });
    cellBlocks = m;
  }
  function rawOf(r, c) {
    var b = cellBlocks.get(r + ',' + c);
    if (!b) return '';
    var items = doc.aliveItems(b), s = '';
    for (var i = 0; i < items.length; i++) {
      var ch = items[i].ch;
      s += (ch && typeof ch === 'object') ? '' : String(ch == null ? '' : ch);
    }
    return s;
  }
  function blockProp(r, c, k, d) {
    var b = cellBlocks.get(r + ',' + c);
    return b ? doc.prop(b, k, d) : d;
  }

  /* ═══════════ 公式引擎（来自 core，注入 getRaw + 跨表解析器） ═══════════ */
  function otherSheetRaw(d, r, c) {
    if (!d._cellMap) {
      var m = new Map();
      d.blocks.forEach(function (b) {
        if (!d.alive(b) || d.type(b) !== 'cell') return;
        var rr = d.prop(b, 'r', -1), cc = d.prop(b, 'c', -1);
        if (rr < 0 || cc < 0) return;
        var items = d.aliveItems(b), s = '';
        for (var i = 0; i < items.length; i++) {
          var ch = items[i].ch;
          if (!(ch && typeof ch === 'object')) s += ch == null ? '' : String(ch);
        }
        m.set(rr + ',' + cc, s);
      });
      d._cellMap = m;
    }
    return d._cellMap.get(r + ',' + c) || '';
  }
  function sheetDimsOf(d) {
    var nr = DEF_ROWS, nc = DEF_COLS;
    d.blocks.forEach(function (b) {
      if (!d.alive(b) || d.type(b) !== 'sheetmeta') return;
      nr = d.prop(b, 'nrows', DEF_ROWS) || DEF_ROWS;
      nc = d.prop(b, 'ncols', DEF_COLS) || DEF_COLS;
    });
    return {
      rows: Math.max(DEF_ROWS, Math.min(MAX_ROWS, Math.floor(nr))),
      cols: Math.max(DEF_COLS, Math.min(MAX_COLS, Math.floor(nc)))
    };
  }
  function resolveSheetByName(name) {
    if (!tabs || !tabDocs) return null;
    var key = String(name || '').toLowerCase();
    for (var i = 0; i < tabs.list.length; i++) {
      var s = tabs.list[i];
      if (String(s.name || '').toLowerCase() !== key) continue;
      var sess = tabDocs.get(sheetNoteId(cfg.room, s));
      if (!sess) return null;
      var d = sess.doc;
      if (d === doc) return { rows: ROWS, cols: COLS, getRaw: rawOf };
      var dims = sheetDimsOf(d);
      return { rows: dims.rows, cols: dims.cols, getRaw: function (r, c) { return otherSheetRaw(d, r, c); } };
    }
    return null;
  }
  function makeEngine() {
    return Core.createFormulaEngine({ rows: ROWS, cols: COLS, getRaw: rawOf, resolveSheet: resolveSheetByName });
  }
  var engine = makeEngine();
  /* 工作表尺寸：meta nrows/ncols 持久化（协作同步）；渲染前同步为当前表尺寸 */
  function syncGridSize() {
    var nr = DEF_ROWS, nc = DEF_COLS;
    if (metaBlock && doc.alive(metaBlock)) {
      nr = doc.prop(metaBlock, 'nrows', DEF_ROWS) || DEF_ROWS;
      nc = doc.prop(metaBlock, 'ncols', DEF_COLS) || DEF_COLS;
    }
    nr = Math.max(DEF_ROWS, Math.min(MAX_ROWS, Math.floor(nr)));
    nc = Math.max(DEF_COLS, Math.min(MAX_COLS, Math.floor(nc)));
    if (nr !== ROWS || nc !== COLS) {
      ROWS = nr; COLS = nc;
      engine = makeEngine();
      values = new Map(); lastRaw = new Map(); deps = new Map(); rdeps = new Map();
      lastSig = null;
      rebuildIndex();   // 网格变大后把之前越界被滤掉的单元格重新纳入索引
    }
  }
  function growGrid(needRows, needCols) {
    if (!guardEdit()) return false;
    var nr = Math.max(ROWS, Math.min(MAX_ROWS, Math.ceil(needRows || 0)));
    var nc = Math.max(COLS, Math.min(MAX_COLS, Math.ceil(needCols || 0)));
    if (nr === ROWS && nc === COLS) return false;
    um.capture();
    doc.transact(function () {
      var m = ensureMeta();
      doc.setProp(m.id, 'nrows', nr);
      doc.setProp(m.id, 'ncols', nc);
    });
    ROWS = nr; COLS = nc;
    engine = makeEngine();
    values = new Map(); lastRaw = new Map(); deps = new Map(); rdeps = new Map();
    lastSig = null;
    buildGrid();
    render();
    return true;
  }
  function evalKey(key, stack) {
    if (values.has(key)) return values.get(key);
    var p = key.split(',');
    return engine.evalCell(+p[0], +p[1], values, stack || []);
  }
  /* 单元格纯文本显示值（筛选/状态栏用：数字与公式走格式化，文本取原始串） */
  function plainText(r, c) {
    var raw = rawOf(r, c);
    if (raw.charAt(0) === '=') {
      var v = evalKey(r + ',' + c, []);
      if (typeof v === 'number') return Core.fmtNumber(v, blockProp(r, c, 'fmt', null));
      return String(v == null ? '' : v);
    }
    if (Core.NUM_RE.test(raw.trim())) return Core.fmtNumber(parseFloat(raw), blockProp(r, c, 'fmt', null));
    return raw;
  }

  /* ═══════════ 依赖图 + 增量求值（脏区传播） ═══════════
   * values 缓存跨渲染持久化：仅当某格原始内容变化时，才沿反向引用边
   * 把"它 + 所有直接/间接引用它的公式"从缓存中剔除，下轮按需重算。
   * deps: 公式格 → 引用坐标列表；rdeps: 被引用格 → 引用它的公式格集合。 */
  var lastRaw = new Map(), deps = new Map(), rdeps = new Map();
  function graphRemove(key) {
    var ds = deps.get(key);
    if (!ds) return;
    ds.forEach(function (ref) {
      var up = rdeps.get(ref[1] + ',' + ref[0]);   // ref = [c, r]
      if (up) { up.delete(key); if (!up.size) rdeps.delete(ref[1] + ',' + ref[0]); }
    });
    deps.delete(key);
  }
  function graphAdd(key, raw) {
    var ds = [];
    engine.refsOf(raw.slice(1)).forEach(function (ref) {
      var rk = ref[1] + ',' + ref[0];
      if (rk === key) return;   // 自引用交给循环检测，不入图
      ds.push(ref);
      var up = rdeps.get(rk);
      if (!up) { up = new Set(); rdeps.set(rk, up); }
      up.add(key);
    });
    deps.set(key, ds);
  }
  function invalidateValues(changed) {
    var seen = new Set(), stack = changed.slice();
    while (stack.length) {
      var k = stack.pop();
      if (seen.has(k)) continue;
      seen.add(k);
      values.delete(k);
      var up = rdeps.get(k);
      if (up) up.forEach(function (nk) { if (!seen.has(nk)) stack.push(nk); });
    }
  }
  function detectDirty() {
    var changed = [];
    for (var r = 0; r < ROWS; r++) {
      for (var c = 0; c < COLS; c++) {
        var key = r + ',' + c;
        var raw = rawOf(r, c);
        // 首次见到的空格不算变化（新工作表/切换页时避免全网格误报）
        var isNew = !lastRaw.has(key);
        if (isNew ? raw !== '' : lastRaw.get(key) !== raw) {
          changed.push(key);
          graphRemove(key);
          if (raw.charAt(0) === '=') graphAdd(key, raw);
          lastRaw.set(key, raw);
        }
      }
    }
    if (changed.length) invalidateValues(changed);
  }

  /* ═══════════ 合并布局 ═══════════ */
  function buildMerges() {
    var mm = new Map(), cv = new Map();
    cellBlocks.forEach(function (b, key) {
      var sp = doc.prop(b, 'span', null);
      if (!sp || !Array.isArray(sp) || (sp[0] <= 1 && sp[1] <= 1)) return;
      var rs = Math.max(1, Math.min(sp[0] | 0, ROWS)), cs = Math.max(1, Math.min(sp[1] | 0, COLS));
      if (rs <= 1 && cs <= 1) return;
      mm.set(key, [rs, cs]);
      var p = key.split(','), r0 = +p[0], c0 = +p[1];
      for (var r = r0; r < Math.min(r0 + rs, ROWS); r++)
        for (var c = c0; c < Math.min(c0 + cs, COLS); c++)
          if (r !== r0 || c !== c0) cv.set(r + ',' + c, key);
    });
    mergeMap = mm; coveredMap = cv;
  }
  function mergeSig() {
    var out = [];
    mergeMap.forEach(function (v, k) { out.push(k + ':' + v[0] + 'x' + v[1]); });
    return out.sort().join('|');
  }

  /* ═══════════ 单元格写入（CRDT 事务） ═══════════ */
  function ensureBlock(r, c) {
    var key = r + ',' + c;
    var b = cellBlocks.get(key);
    if (!b || !doc.alive(b)) {
      b = doc.insertBlock(null, null, 'cell', { r: r, c: c }, []);
      cellBlocks.set(key, b);
    }
    return b;
  }
  /* 数据验证拒绝提示：批量粘贴/填充可能连续拒绝多格，用防抖合并成一条 toast */
  var dvToastN = 0, dvToastT = null, dvToastFirst = '';
  function queueDvToast(msg) {
    if (!dvToastN) dvToastFirst = msg;
    dvToastN++;
    clearTimeout(dvToastT);
    dvToastT = setTimeout(function () {
      toast(dvToastN > 1 ? dvToastFirst + ' 等 ' + dvToastN + ' 格因数据验证被拒绝' : dvToastFirst);
      dvToastN = 0; dvToastFirst = '';
    }, 300);
  }
  function setCell(r, c, raw) {
    if (!guardEdit()) return;
    raw = raw == null ? '' : String(raw);
    // 数据验证门：列表/数字/长度规则不满足时拒绝写入（公式取求值结果判定，空值放行）
    var rule = dvFor(r, c);
    if (rule && raw !== '') {
      var dvErr;
      if (raw.charAt(0) === '=') {
        try { dvErr = Core.dvCheck(engine.evalFormula(raw.slice(1), new Map()), rule); } catch (e2) { dvErr = null; }
      } else dvErr = Core.dvCheck(raw, rule);
      if (dvErr) {
        queueDvToast(Core.coordName(r, c) + '：' + dvErr + (rule.msg ? '（' + rule.msg + '）' : '') + '，已拒绝输入');
        return;
      }
    }
    var b = cellBlocks.get(r + ',' + c);
    if (raw === '') { if (b) doc.setDel(b.id, 1); return; }
    doc.transact(function () {
      b = ensureBlock(r, c);
      var n = doc.aliveItems(b).length;
      if (n) doc.remove(b, 0, n);
      doc.insertString(b, 0, raw);
    });
  }

  /* ═══════════ 单元格显示状态（内容 + 样式 + 类名） ═══════════ */
  function cellFullyMarked(r, c, mark) {
    var b = cellBlocks.get(r + ',' + c);
    if (!b) return false;
    var items = doc.aliveItems(b);
    if (!items.length) return false;
    for (var i = 0; i < items.length; i++) {
      var m = items[i].marks && items[i].marks[mark];
      if (!(m && m.v)) return false;
    }
    return true;
  }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  /* 颜色白名单过滤：协作同步的 color/bg 是任意字符串，写进 CSS 前必须过滤（Core 已导出 safeColor） */
  function cssColor(v) { return Core.safeColor ? Core.safeColor(v) : ''; }
  function displayOf(r, c) {
    var key = r + ',' + c;
    var raw = rawOf(r, c);
    var st = {
      align: blockProp(r, c, 'align', ''),
      color: blockProp(r, c, 'color', ''),
      bg: blockProp(r, c, 'bg', ''),
      fs: blockProp(r, c, 'fs', 0),
      bd: blockProp(r, c, 'bd', 0),
      wrap: blockProp(r, c, 'wrap', 0),
      fmt: blockProp(r, c, 'fmt', null),
      img: blockProp(r, c, 'img', '')
    };
    var stickyRow = r < fzRows;
    var stickyCol = c < fzCols;
    // 整值 marks（数字/公式单元格：整格生效）
    var cB = cellFullyMarked(r, c, 'strong'), cI = cellFullyMarked(r, c, 'em'),
        cU = cellFullyMarked(r, c, 'u'), cS = cellFullyMarked(r, c, 'del');
    function dress(t) {
      var s = esc(t);
      if (cB) s = '<b>' + s + '</b>';
      if (cI) s = '<i>' + s + '</i>';
      if (cU) s = '<u>' + s + '</u>';
      if (cS) s = '<s>' + s + '</s>';
      return s;
    }
    var html = '', num = false, err = false;
    var cfv = raw;   // 条件格式判定值（公式取求值结果，数字取数值）
    var ct = colTypeOf(c);   // 列类型（腾讯文档智能表格式）
    if (st.img) {
      // 嵌入单元格的图片：作为格内容显示，随块走（排序/行列操作自动跟随）
      html = '<img class="cell-img" src="' + esc(st.img) + '" alt="图片">';
      if (Core.NUM_RE.test(raw.trim())) { num = true; cfv = parseFloat(raw); }
    } else if (ct && (ct.type === 'single' || ct.type === 'multi' || ct.type === 'member') && raw.trim() !== '') {
      // 单选/多选/成员列：渲染色块 pill；多选按逗号拆多枚
      var mkPill = function (txt) {
        var tg = findTag(ct, txt);
        if (!tg) return esc(txt);
        var avatar = ct.type === 'member' ? '<i class="ava" style="background:' + tagInk(tg.c) + '">' + esc(txt.charAt(0)) + '</i>' : '';
        return '<span class="tag" style="background:' + tg.c + ';color:' + tagInk(tg.c) + '">' + avatar + esc(txt) + '</span>';
      };
      if (ct.type === 'multi') {
        html = raw.split(/[,，]/).filter(function (s) { return s.trim(); })
          .map(function (s) { return mkPill(s.trim()); }).join(' ');
      } else {
        html = mkPill(raw);
      }
      cfv = raw;
    } else if (ct && ct.type === 'progress' && progressPct(raw) >= 0) {
      // 进度列：0~1 视为比例，条形图 + 百分比
      var pct = progressPct(raw);
      num = true;
      cfv = pct / 100;
      html = '<div class="progress"><div class="progress-bar"><div class="progress-fill" style="width:' + pct + '%"></div></div><span>' + pct + '%</span></div>';
    } else if (ct && ct.type === 'link' && URL_RE.test(raw.trim())) {
      // 超链接列：可点击打开
      var href = /^www\./i.test(raw.trim()) ? 'https://' + raw.trim() : raw.trim();
      html = '<a class="cell-link" href="' + esc(href) + '" target="_blank" rel="noopener">' + esc(raw) + '</a>';
    } else if (raw.charAt(0) === '=') {
      var v = evalKey(key, []);   // 求值并写入 values 缓存（statusbar/其他公式复用）
      cfv = v;
      var text;
      if (typeof v === 'number') { text = Core.fmtNumber(v, st.fmt); num = true; }
      else if (typeof v === 'string' && /^#/.test(v)) { text = v; err = true; }
      else text = v === true ? 'TRUE' : v === false ? 'FALSE' : String(v == null ? '' : v);
      html = dress(text);
    } else if (Core.NUM_RE.test(raw.trim())) {
      num = true;
      cfv = parseFloat(raw);
      html = dress(Core.fmtNumber(parseFloat(raw), st.fmt));
    } else {
      var b = cellBlocks.get(key);
      if (b) {
        var items = doc.aliveItems(b), s = '';
        for (var i = 0; i < items.length; i++) {
          var it = items[i], ch = it.ch;
          if (ch && typeof ch === 'object') continue;
          var t = esc(String(ch == null ? '' : ch));
          var mk = it.marks || {};
          if (mk.strong && mk.strong.v) t = '<b>' + t + '</b>';
          if (mk.em && mk.em.v) t = '<i>' + t + '</i>';
          if (mk.u && mk.u.v) t = '<u>' + t + '</u>';
          if (mk.del && mk.del.v) t = '<s>' + t + '</s>';
          s += t;
        }
        html = s;
      }
    }
    var css = '';
    if (stickyRow || stickyCol) css += 'position:sticky;z-index:2;background:' + (cssColor(st.bg) || '#fff') + ';';
    if (stickyRow) css += 'top:' + (HEADER_H + (fzTopOffs[r] || 0)) + 'px;';
    if (stickyCol) css += 'left:' + (ROWHEAD_W + (fzLeftOffs[c] || 0)) + 'px;';
    if (stickyRow && stickyCol) css = css.replace('z-index:2', 'z-index:3');
    if (st.align === 'center') css += 'text-align:center;';
    else if (st.align === 'right') css += 'text-align:right;';
    else if (st.align === 'left') css += 'text-align:left;';
    if (cssColor(st.color)) css += 'color:' + cssColor(st.color) + ';';
    if (cssColor(st.bg)) css += 'background:' + cssColor(st.bg) + ';';
    // fs 来自协作 props，必须是有限数值并在合理字号范围内，否则丢弃
    if (typeof st.fs === 'number' && isFinite(st.fs) && st.fs >= 6 && st.fs <= 72) css += 'font-size:' + st.fs + 'px;';
    // 边框：网格线由"左格的右边框 / 上格的下边框"唯一拥有（1px）。
    // 有边框的格把自己和相邻（右/下）格的边界线染黑，而不是再加 border-left/top，
    // 这样相邻边框不会叠加成 2px、外沿与内缝粗细完全一致。
    var bdR = st.bd || (c < COLS - 1 && blockProp(r, c + 1, 'bd', 0));
    var bdD = st.bd || (r < ROWS - 1 && blockProp(r + 1, c, 'bd', 0));
    if (bdR) css += 'border-right:1px solid var(--ink);';
    if (bdD) css += 'border-bottom:1px solid var(--ink);';
    if (st.wrap) css += 'white-space:pre-wrap;word-break:break-word;text-overflow:clip;';
    // 条件格式：命中规则的格式追加在后，覆盖用户手工样式（后写的属性生效）
    for (var i = 0; i < cfList.length; i++) {
      var u = cfList[i], cbx = ruleBox(u);
      if (!cbx || r < cbx.r1 || r > cbx.r2 || c < cbx.c1 || c > cbx.c2) continue;
      var ckind = u.kind || 'fmt';
      if (ckind === 'fmt') {
        if (Core.cfMatch(cfv, u)) {
          if (cssColor(u.bg)) css += 'background:' + cssColor(u.bg) + ';';
          if (cssColor(u.color)) css += 'color:' + cssColor(u.color) + ';';
          if (u.bold) css += 'font-weight:700;';
        }
        continue;
      }
      var cnum = typeof cfv === 'number' ? cfv : (Core.NUM_RE.test(String(cfv).trim()) ? parseFloat(cfv) : null);
      if (cnum == null) continue;
      var cmin = u._min == null ? 0 : u._min, cmax = u._max == null ? 1 : u._max;
      var cspan = (cmax - cmin) || 1;
      var cpct = Math.max(0, Math.min(1, (cnum - cmin) / cspan));
      if (ckind === 'bar') {
        var barCol = cssColor(u.bg) || '#7FA7D9';
        var barPct = Math.round(cpct * 100);
        css += 'background:linear-gradient(90deg,' + barCol + ' ' + barPct + '%,transparent ' + barPct + '%);';
        if (cssColor(u.color)) css += 'color:' + cssColor(u.color) + ';';
      } else if (ckind === 'scale') {
        var sc1 = hexToRgb(cssColor(u.bg) || '#FBE3C8'), sc2 = hexToRgb(cssColor(u.bg2) || '#C9E3F5');
        if (sc1 && sc2) {
          var mix = [0, 1, 2].map(function (k) { return Math.round(sc1[k] + (sc2[k] - sc1[k]) * cpct); });
          css += 'background:rgb(' + mix.join(',') + ');';
        }
        if (cssColor(u.color)) css += 'color:' + cssColor(u.color) + ';';
      } else if (ckind === 'icon') {
        var ico = cpct >= 0.66 ? '▲' : cpct >= 0.33 ? '●' : '▼';
        html = '<span style="margin-right:3px">' + ico + '</span>' + html;
        css += 'color:' + (cpct >= 0.66 ? '#4C8A4F' : cpct >= 0.33 ? '#B7791F' : '#5F6672') + ';';
      }
    }
    var cls = 'cell';
    if ((num || (ct && ct.type === 'num' && Core.NUM_RE.test(raw.trim()))) && !st.align) cls += ' num';
    if (err) cls += ' err';
    if (blockProp(r, c, 'cmt', '')) cls += ' has-cmt';
    return { html: html, cls: cls, css: css };
  }

  /* ═══════════ 网格构建（布局变化时整表重建） ═══════════ */
  var gridEl = gridEl0;
  function layoutKey() {
    var cw = [], rh = [];
    for (var c = 0; c < COLS; c++) cw.push(getColW(c));
    for (var r = 0; r < ROWS; r++) rh.push(getRowH(r));
    return ROWS + 'x' + COLS + '#' + mergeSig() + '#' + cw.join(',') + '#' + rh.join(',') + '#' + freezeKey();
  }
  function buildGrid() {
    // 表格第一列是行号列，colgroup 必须先给它一个 col（fixed 布局按序对应），
    // 否则 col[0] 会错位施加到行号列、col[c] 施加到前一数据列 —— 拖列宽整体偏一列
    var h = ['<table class="sheet' + (zebraOn ? ' zebra' : '') + '"><colgroup><col style="width:' + ROWHEAD_W + 'px">'];
    for (var c = 0; c < COLS; c++) h.push('<col data-c="' + c + '" style="width:' + getColW(c) + 'px"' + (hiddenCols.has(c) ? ' class="c-hid"' : '') + '>');
    h.push('</colgroup><thead><tr><th class="corner" title="全选"></th>');
    for (var c2 = 0; c2 < COLS; c2++) h.push('<th data-c="' + c2 + '"' + (hiddenCols.has(c2) ? ' class="c-hid"' : '') + ' title="' + esc(colLabel(c2) + '（右键设置列类型）') + '">' + esc(colLabel(c2)) +
      '<span class="flt" data-c="' + c2 + '" title="筛选当前列">' + icon('filter') + '</span>' +
      '<span class="rz rz-col" data-c="' + c2 + '"></span></th>');
    h.push('</tr></thead><tbody>');
    for (var r = 0; r < ROWS; r++) {
      var rh0 = getRowH(r);
      h.push('<tr' + (rh0 !== DEF_ROW_H ? ' style="height:' + rh0 + 'px"' : '') + '><th class="rn" data-r="' + r + '">' + (r + 1) + '<span class="rz rz-row" data-r="' + r + '"></span></th>');
      for (var c3 = 0; c3 < COLS; c3++) {
        var key = r + ',' + c3;
        if (coveredMap.has(key)) continue;
        var sp = mergeMap.get(key);
        var attr = ' data-r="' + r + '" data-c="' + c3 + '"';
        if (sp && sp[0] > 1) attr += ' rowspan="' + sp[0] + '"';
        if (sp && sp[1] > 1) attr += ' colspan="' + sp[1] + '"';
        h.push('<td class="cell' + (hiddenCols.has(c3) ? ' c-hid' : '') + '"' + attr + '></td>');
      }
      h.push('</tr>');
    }
    h.push('</tbody>');
    if (statRowOn) {
      h.push('<tfoot><tr class="statrow"><th class="rn" title="统计行">Σ</th>');
      statEls = [];
      for (var c4 = 0; c4 < COLS; c4++) {
        h.push('<td data-sc="' + c4 + '"' + (hiddenCols.has(c4) ? ' class="c-hid"' : '') + '></td>');
      }
      h.push('</tr></tfoot>');
    } else statEls = [];
    h.push('</table>');
    gridEl.innerHTML = h.join('');
    colEls = Array.prototype.slice.call(gridEl.querySelectorAll('colgroup col[data-c]'));
    trEls = Array.prototype.slice.call(gridEl.querySelectorAll('tbody tr'));
    statEls = Array.prototype.slice.call(gridEl.querySelectorAll('tfoot td[data-sc]')).sort(function (a, b) {
      return +a.dataset.sc - +b.dataset.sc;
    });
  }
  function tdOf(r, c) {
    if (coveredMap.has(r + ',' + c)) return null;
    var key = r + ',' + c;
    var t = tdCache.get(key);
    if (!t || !t.isConnected) {
      t = gridEl.querySelector('td[data-r="' + r + '"][data-c="' + c + '"]');
      tdCache.set(key, t);
    }
    return t;
  }
  function thOfRow(r) { return gridEl.querySelector('th.rn[data-r="' + r + '"]'); }
  function thOfCol(c) { return gridEl.querySelector('thead th[data-c="' + c + '"]'); }

  /* ═══════════ 渲染 ═══════════ */
  var renderQueued = false;
  function scheduleRender() { if (!renderQueued) { renderQueued = true; requestAnimationFrame(render); } }
  function render() {
    renderQueued = false;
    rebuildIndex();
    syncGridSize();
    detectDirty();   // 增量求值：只失效内容真正变化的格及其下游公式
    buildMerges();
    cfList = metaRules('cf');
    computeCfStats();
    var fzp = freezeParams();
    fzRows = fzp.rows; fzCols = fzp.cols;
    fzTopOffs = [0]; for (var fr = 0; fr < fzRows; fr++) fzTopOffs.push(fzTopOffs[fr] + getRowH(fr));
    fzLeftOffs = [0]; for (var fc = 0; fc < fzCols; fc++) fzLeftOffs.push(fzLeftOffs[fc] + getColW(fc));
    var sig = layoutKey();
    if (sig !== lastSig) {
      if (editing) commitEdit();
      buildGrid();
      lastSig = sig;
      tdCache = new Map(); lastHtml = new Map(); lastCls = new Map(); lastCss = new Map();
    }
    var rc = rect();
    for (var r = 0; r < ROWS; r++) {
      for (var c = 0; c < COLS; c++) {
        var td = tdOf(r, c);
        if (!td) continue;
        var isEditing = editing && editing.r === r && editing.c === c;
        var d = displayOf(r, c);
        var key = r + ',' + c;
        if (lastHtml.get(key) !== d.html) { lastHtml.set(key, d.html); td.innerHTML = d.html; }
        var css = d.css;
        var pc = peerAt(r, c);
        if (pc) css += '--peer-color:' + (cssColor(pc.color) || '#5F6672') + ';';
        if (lastCss.get(key) !== css) { lastCss.set(key, css); td.style.cssText = css; }
        var cls = d.cls;
        var singleSel = rc.r1 === rc.r2 && rc.c1 === rc.c2;
        if (inRect(r, c, rc) && !isEditing) cls += ' inrange';
        if (r === selA.r && c === selA.c && !isEditing) cls += singleSel ? ' sel' : ' sel-active';
        if (isEditing) cls += ' editing';
        if (pc) cls += ' peer-cur';
        if (fillDrag && fillDrag.preview && inRect(r, c, fillDrag.preview)) cls += ' fill-target';
        if (lastCls.get(key) !== cls) { lastCls.set(key, cls); td.className = cls; }
      }
    }
    applyFilters();
    for (var rc2 = 0; rc2 < ROWS; rc2++) {
      var rth = trEls[rc2] && trEls[rc2].querySelector('th.rn');
      if (rth) {
        var rcm = rowComments(rc2);
        rth.classList.toggle('has-rc', !!(rcm && rcm.length));
      }
    }
    updateStatRow();
    updateHeaders(rc);
    updateSelectionBox(rc);
    updateFillHandle(rc);
    updateDvList();
    updateToolbar(rc);
    updateStatusbar(rc);
    updateFbar();
    var tblEl = gridEl.querySelector('table.sheet');
    if (tblEl) tblEl.classList.toggle('filter-mode', filterMode);
    renderCharts();
    var hooks = collabHooks();
    if (hooks.onRender) { try { hooks.onRender({ room: cfg.room, sheetName: tabs && tabs.list[curSheet] ? tabs.list[curSheet].name : '', doc: doc }); } catch (e) {} }
  }

  function updateHeaders(rc) {
    var i;
    var tbl = gridEl.querySelector('table.sheet');
    if (tbl) tbl.classList.toggle('hl-row', rowHlOn);
    for (i = 0; i < ROWS; i++) {
      var th = thOfRow(i);
      if (th) {
        th.classList.toggle('sel', i >= rc.r1 && i <= rc.r2);
        th.classList.toggle('bd-l', !!blockProp(i, 0, 'bd', 0));   // A 列有边框 → 行号列右线染黑
      }
      if (trEls[i]) trEls[i].classList.toggle('hl-row', rowHlOn && i >= rc.r1 && i <= rc.r2);
    }
    for (i = 0; i < COLS; i++) {
      var th2 = thOfCol(i);
      if (th2) {
        th2.classList.toggle('sel', i >= rc.c1 && i <= rc.c2);
        th2.classList.toggle('bd-t', !!blockProp(0, i, 'bd', 0));   // 首行有边框 → 列头下边线染黑
      }
    }
  }
  /* 框选范围外边框：覆盖层按表格布局坐标定位（不受滚动/冻结影响，offset 系相对 layout 位置） */
  function offsetInGrid(el) {
    var x = 0, y = 0, n = el;
    while (n && n !== gridEl) { x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent; }
    return { x: x, y: y };
  }
  function updateSelectionBox(rc) {
    var box = document.getElementById('sel-box');
    if (!box || !box.isConnected) {
      box = document.createElement('div');
      box.id = 'sel-box'; box.className = 'sel-box';
      gridEl.appendChild(box);
    }
    var single = rc.r1 === rc.r2 && rc.c1 === rc.c2;
    var tl = tdOf(rc.r1, rc.c1), br = tdOf(rc.r2, rc.c2);
    if (editing || single || !tl || !br || !br.offsetWidth || !br.offsetHeight) { box.style.display = 'none'; return; }
    var a = offsetInGrid(tl), b = offsetInGrid(br);
    box.style.display = 'block';
    box.style.left = a.x + 'px';
    box.style.top = a.y + 'px';
    box.style.width = (b.x + br.offsetWidth - a.x) + 'px';
    box.style.height = (b.y + br.offsetHeight - a.y) + 'px';
  }
  function updateFillHandle(rc) {
    var old = gridEl.querySelector('.fill-handle');
    if (old) old.remove();
    if (editing) return;
    var td = tdOf(rc.r2, rc.c2);
    if (td) {
      var h = document.createElement('div');
      h.className = 'fill-handle';
      h.title = '拖动填充（公式相对引用自动偏移）';
      td.appendChild(h);
    }
  }
  function peerAt(r, c) {
    for (var i = 0; i < peers.length; i++) {
      var cur = peers[i].cursor;
      if (!cur) continue;
      var pr = cur.r, pc = cur.c;
      if (coveredMap.has(pr + ',' + pc)) {
        var a = coveredMap.get(pr + ',' + pc).split(',');
        pr = +a[0]; pc = +a[1];
      }
      if (pr === r && pc === c) return peers[i];
    }
    return null;
  }

  /* ═══════════ 工具栏（ToolButton 编排） ═══════════ */
  var toolbarEl = document.getElementById('toolbar');
  var TOOLS = [
    { id: 'undo', icon: 'undo', title: '撤销 (Ctrl+Z)' },
    { id: 'redo', icon: 'redo', title: '重做 (Ctrl+Y)' },
    { sep: 1 },
    { id: 'bold', icon: 'bold', title: '加粗 (Ctrl+B)' },
    { id: 'italic', icon: 'italic', title: '斜体 (Ctrl+I)' },
    { id: 'underline', icon: 'underline', title: '下划线 (Ctrl+U)' },
    { id: 'strike', icon: 'strike', title: '删除线' },
    { id: 'wrap', icon: 'wrap', title: '自动换行' },
    { sep: 1 },
    { id: 'color', icon: 'fontcolor', title: '字体颜色', color: '#24292E' },
    { id: 'bg', icon: 'fillcolor', title: '填充颜色', color: '#FFF3C4' },
    { select: 1, id: 'fs', title: '字号', opts: ['默认', '11', '12', '14', '16', '18', '20', '24'] },
    { sep: 1 },
    { id: 'al', icon: 'alignL', title: '左对齐' },
    { id: 'ac', icon: 'alignC', title: '居中' },
    { id: 'ar', icon: 'alignR', title: '右对齐' },
    { sep: 1 },
    { id: 'pct', icon: 'pct', title: '百分比格式' },
    { id: 'cur', icon: 'cur', title: '货币格式 ¥' },
    { id: 'date', icon: 'date', title: '日期格式 (yyyy-mm-dd)' },
    { id: 'decp', icon: 'decp', title: '增加小数位' },
    { id: 'decm', icon: 'decm', title: '减少小数位' },
    { id: 'fmtcustom', icon: 'filter', title: '自定义数字格式（如 #,##0.00 / ¥#,##0 / 0.0%）', text: '格式…' },
    { sep: 1 },
    { id: 'bd', icon: 'border', title: '边框' },
    { id: 'merge', icon: 'merge', title: '合并/取消合并单元格' },
    { id: 'sorta', icon: 'sortasc', title: '按锚点列升序' },
    { id: 'sortd', icon: 'sortdesc', title: '按锚点列降序' },
    { sep: 1 },
    { id: 'find', icon: 'find', title: '查找替换 (Ctrl+F)' },
    { id: 'filter', icon: 'filter', title: '筛选（筛选当前列 / 筛选当前行 / 列头漏斗）' },
    { id: 'view', icon: 'view', title: '独立视图：保存/切换筛选组合（仅本机生效，不影响协作者）' },
    { id: 'snap', icon: 'camera', title: '版本快照：本地保存/恢复当前工作表' },
    { id: 'kanban', icon: 'kanban', title: '看板视图（按单选/成员列分组展示）' },
    { sep: 1 },
    { id: 'import', icon: 'upload', title: '导入文件（CSV / TSV / XLSX，作为新工作表）' },
    { id: 'export', icon: 'download', title: '导出（当前表 CSV / 全部工作表 XLSX）' },
    { id: 'chart', icon: 'chart', title: '插入图表（按当前选区）' },
    { id: 'pivot', icon: 'pivot', title: '数据透视表（按当前选区）' },
    { id: 'img', icon: 'img', title: '插入图片到当前单元格' },
    { select: 1, id: 'fz', title: '冻结窗格', opts: ['不冻结', '冻结首行', '冻结首列', '冻结首行首列'] },
    { sep: 1 },
    { id: 'irow', icon: 'irow', title: '上方插入行' },
    { id: 'drow', icon: 'drow', title: '删除行' },
    { id: 'icol', icon: 'icol', title: '左侧插入列' },
    { id: 'dcol', icon: 'dcol', title: '删除列' },
    { sep: 1 },
    { id: 'clear', icon: 'clear', title: '清空选区内容 (Delete)' },
    { id: 'clearfmt', icon: 'strike', title: '清除选区格式' },
    { id: 'sample', icon: 'paste', title: '插入示例数据', text: '示例' }
  ];
  var toolBtns = {};
  TOOLS.forEach(function (t) {
    if (t.sep) { var s = document.createElement('span'); s.className = 'sep'; toolbarEl.appendChild(s); return; }
    if (t.select) {
      var sel = document.createElement('select');
      sel.title = t.title;
      sel.style.marginLeft = '4px';
      t.opts.forEach(function (o) {
        var op = document.createElement('option');
        op.value = o;
        op.textContent = o;
        sel.appendChild(op);
      });
      sel.addEventListener('change', function () {
        if (t.id === 'fs') cmdFontSize(sel.value === '默认' ? '' : sel.value);
        else if (t.id === 'fz') setFreeze(sel.value);
        sel.blur();
      });
      toolbarEl.appendChild(sel);
      toolBtns[t.id] = sel;
      return;
    }
    var btn = document.createElement('button');
    btn.className = 'tool' + (t.text ? ' tool-text' : '');
    btn.title = t.title;
    btn.innerHTML = icon(t.icon);
    if (t.text) btn.insertAdjacentHTML('beforeend', '<span style="margin-left:4px">' + t.text + '</span>');
    if (t.color) {
      var sw = document.createElement('span');
      sw.className = 'swatch';
      sw.style.background = t.color;
      btn.appendChild(sw);
      var inp = document.createElement('input');
      inp.type = 'color'; inp.value = t.color; inp.style.display = 'none';
      btn.appendChild(inp);
      btn.addEventListener('click', function () {
        // 点击按钮 → 弹常用色板；「更多颜色…」才进系统取色器（WPS/Excel 习惯）
        if (colorPopBtn === btn) closeColorPop();
        else openColorPop(btn, t.id === 'color' ? PAL_FG : PAL_BG, function (v) {
          applyCellColor(t.id === 'color' ? 'color' : 'bg', v);
          if (v && !(t.id === 'color' && /^#fff/i.test(v))) sw.style.background = v;   // 白=清除语义，指示色还原默认
        });
      });
      inp.addEventListener('input', function () { sw.style.background = inp.value; });
      inp.addEventListener('change', function () {
        applyCellColor(t.id === 'color' ? 'color' : 'bg', inp.value);
      });
      toolbarEl.appendChild(btn);
      toolBtns[t.id] = btn;
      return;
    }
    btn.addEventListener('click', function () { runTool(t.id); });
    toolbarEl.appendChild(btn);
    toolBtns[t.id] = btn;
  });
  toolbarEl.insertAdjacentHTML('beforeend',
    '<span class="hint">拖拽选区 · 双击编辑 · 填充柄拖动复制（公式自动偏移） · 右键更多操作</span>');

  function updateToolbar(rc) {
    function set(id, on) {
      var b = toolBtns[id];
      if (b && b.tagName === 'BUTTON') b.classList.toggle('on', !!on);
    }
    set('bold', cellFullyMarked(selA.r, selA.c, 'strong'));
    set('italic', cellFullyMarked(selA.r, selA.c, 'em'));
    set('underline', cellFullyMarked(selA.r, selA.c, 'u'));
    set('strike', cellFullyMarked(selA.r, selA.c, 'del'));
    set('al', blockProp(selA.r, selA.c, 'align', '') === 'left');
    set('ac', blockProp(selA.r, selA.c, 'align', '') === 'center');
    set('ar', blockProp(selA.r, selA.c, 'align', '') === 'right');
    set('bd', !!blockProp(selA.r, selA.c, 'bd', 0));
    set('wrap', !!blockProp(selA.r, selA.c, 'wrap', 0));
    if (toolBtns.filter) toolBtns.filter.classList.toggle('on-blue', !!filterMode);
    set('merge', mergeMap.has(selA.r + ',' + selA.c));
    if (toolBtns.undo) toolBtns.undo.disabled = !um.canUndo();
    if (toolBtns.redo) toolBtns.redo.disabled = !um.canRedo();
    if (toolBtns.fs) toolBtns.fs.value = String(blockProp(selA.r, selA.c, 'fs', 0) || '默认');
    if (toolBtns.fz) {
      var fzp = freezeParams(), fzVal;
      if (!fzp.rows && !fzp.cols) fzVal = '不冻结';
      else if (fzp.rows === 1 && !fzp.cols) fzVal = '冻结首行';
      else if (!fzp.rows && fzp.cols === 1) fzVal = '冻结首列';
      else if (fzp.rows === 1 && fzp.cols === 1) fzVal = '冻结首行首列';
      else {
        fzVal = '冻结前 ' + fzp.rows + ' 行 / ' + fzp.cols + ' 列';
        var opt = toolBtns.fz.querySelector('option[value="custom"]');
        if (!opt) { opt = document.createElement('option'); opt.value = 'custom'; toolBtns.fz.appendChild(opt); }
        opt.textContent = fzVal;
        toolBtns.fz.value = 'custom';
        return;
      }
      toolBtns.fz.value = fzVal;
    }
  }
  function runTool(id) {
    commitEdit();
    switch (id) {
      case 'undo': um.undo(); return;
      case 'redo': um.redo(); return;
      case 'bold': return toggleMark('strong');
      case 'italic': return toggleMark('em');
      case 'underline': return toggleMark('u');
      case 'strike': return toggleMark('del');
      case 'wrap': return cmdWrap();
      case 'al': return cmdAlign('left');
      case 'ac': return cmdAlign('center');
      case 'ar': return cmdAlign('right');
      case 'pct': return cmdFmt('pct');
      case 'cur': return cmdFmt('cur');
      case 'date': return cmdFmt('date');
      case 'decp': return cmdDec(1);
      case 'decm': return cmdDec(-1);
      case 'fmtcustom': return openCustomFormat();
      case 'bd': return cmdBorder();
      case 'merge': return cmdMerge();
      case 'sorta': return sortRange(false);
      case 'sortd': return sortRange(true);
      case 'find': return openFind();
      case 'filter': return openFilterMenu();
      case 'view': return openViewMenu();
      case 'snap': return openSnapMenu();
      case 'kanban': return openKanban();
      case 'import': return importCsv();
      case 'export': return openExportMenu();
      case 'chart': return openChart();
      case 'pivot': return openPivotDialog();
      case 'img': return openImagePicker();
      case 'irow': return insertRow(rect().r1);
      case 'drow': return deleteRows();
      case 'icol': return insertCol(rect().c1);
      case 'dcol': return deleteCols();
      case 'clear': return clearContent();
      case 'clearfmt': return clearFormat();
      case 'fitrow': case 'fitcol': return fitSize(id);
      case 'sample': return insertSample();
    }
  }

  /* ═══════════ 冻结窗格 ═══════════ */
  function setFreezeCounts(rows, cols) {
    if (!guardEdit()) return;
    um.capture();
    doc.transact(function () {
      var m = ensureMeta();
      doc.setProp(m.id, 'freeze', null);   // 清除旧格式标记，统一用 fzr/fzc
      doc.setProp(m.id, 'fzr', rows ? Math.min(ROWS - 1, rows) : null);
      doc.setProp(m.id, 'fzc', cols ? Math.min(COLS - 1, cols) : null);
    });
  }
  function setFreeze(label) {
    if (label === 'custom') return;
    if (label === '冻结首行') setFreezeCounts(1, 0);
    else if (label === '冻结首列') setFreezeCounts(0, 1);
    else if (label === '冻结首行首列') setFreezeCounts(1, 1);
    else setFreezeCounts(0, 0);
  }

  /* ═══════════ 范围命令（全部一个撤销单元） ═══════════ */
  function eachRectCell(fn) {
    if (!guardEdit()) return;
    var rc = rect();
    var seen = new Set();
    doc.transact(function () {
      for (var r = rc.r1; r <= rc.r2; r++) {
        for (var c = rc.c1; c <= rc.c2; c++) {
          var key = r + ',' + c;
          if (coveredMap.has(key)) key = coveredMap.get(key);
          if (seen.has(key)) continue;
          seen.add(key);
          var p = key.split(',');
          fn(+p[0], +p[1]);
        }
      }
    });
  }
  function toggleMark(mark) {
    if (!guardEdit()) return;
    var rc = rect(), all = true, any = false;
    for (var r = rc.r1; r <= rc.r2; r++) for (var c = rc.c1; c <= rc.c2; c++) {
      if (coveredMap.has(r + ',' + c)) continue;
      if (cellBlocks.has(r + ',' + c)) { any = true; if (!cellFullyMarked(r, c, mark)) all = false; }
    }
    if (!any) { toast('选区没有内容'); return; }
    var target = all ? null : 1;
    um.capture();
    doc.transact(function () {
      for (var r = rc.r1; r <= rc.r2; r++) for (var c = rc.c1; c <= rc.c2; c++) {
        var b = cellBlocks.get(r + ',' + c);
        if (!b) continue;
        var n = doc.aliveItems(b).length;
        if (n) doc.format(b, 0, n, mark, target);
      }
    });
  }
  function cmdAlign(v) {
    if (!guardEdit()) return;
    var cur = blockProp(selA.r, selA.c, 'align', '');
    var target = cur === v ? '' : v;
    um.capture();
    eachRectCell(function (r, c) {
      doc.setProp(ensureBlock(r, c).id, 'align', target || null);
    });
  }
  /* ═══════════ 常用色板（字体色/填充色下拉，对标 WPS：主题色 + 更多颜色） ═══════════ */
  // 字体色：深墨系列 + 强调色（全部为 6 位 hex，safeColor 白名单直通）；首格 = 恢复默认
  var PAL_FG = ['#24292E', '#5A6B7B', '#B4543F', '#C87E4F', '#B8912A', '#4C8A4F', '#2E7C8F', '#3E6BC4', '#7A4FB8', '#C2447E', '#8A6E5A', '#FFFFFF'];
  // 填充色：低饱和淡底（正文仍可读）；首格 = 清除填充
  var PAL_BG = ['#FFFFFF', '#F6F8FA', '#FFF3C4', '#FDEBD3', '#F9DCC4', '#E8F1DC', '#DDEEF3', '#DCE6F8', '#EAE2F5', '#F7DEEB', '#F0E7DF', '#D8E4DA'];
  var colorPop = null, colorPopBtn = null;
  function closeColorPop() {
    if (colorPop) { colorPop.remove(); colorPop = null; colorPopBtn = null; }
  }
  function openColorPop(btn, palette, onPick) {
    closeColorPop();
    colorPopBtn = btn;
    colorPop = document.createElement('div');
    colorPop.style.cssText = 'position:fixed;z-index:120;background:#fff;border:1px solid #C9D1D9;border-radius:8px;' +
      'padding:10px;box-shadow:0 8px 28px rgba(15,23,34,.18);width:176px';
    var grid = document.createElement('div');
    grid.style.cssText = 'display:grid;grid-template-columns:repeat(6,1fr);gap:6px';
    palette.forEach(function (hex, idx) {
      var c = document.createElement('button');
      c.type = 'button';
      c.title = idx === 0 ? (palette === PAL_FG ? '恢复默认字体颜色' : '清除填充') : hex.toUpperCase();
      c.style.cssText = 'width:22px;height:22px;border-radius:4px;cursor:pointer;' +
        'border:1px solid rgba(15,23,34,.18);background:' + hex + ';padding:0';
      if (hex === '#FFFFFF') c.style.border = '1px solid #C9D1D9';   // 白色块在白底面板上需要描边
      c.addEventListener('click', function () { closeColorPop(); onPick(hex); });
      grid.appendChild(c);
    });
    colorPop.appendChild(grid);
    var more = document.createElement('button');
    more.type = 'button';
    more.textContent = '更多颜色…';
    more.style.cssText = 'margin-top:8px;width:100%;padding:4px 0;border:1px solid #C9D1D9;border-radius:6px;' +
      'background:#F6F8FA;font:12px system-ui,sans-serif;color:#24292E;cursor:pointer';
    more.addEventListener('click', function () {
      var hidden = btn.querySelector('input[type="color"]');
      if (hidden) hidden.click();   // 系统取色器；change 事件里已有写格逻辑
      closeColorPop();
    });
    colorPop.appendChild(more);
    document.body.appendChild(colorPop);
    var r = btn.getBoundingClientRect();
    colorPop.style.left = Math.min(r.left, window.innerWidth - 190) + 'px';
    colorPop.style.top = Math.min(r.bottom + 4, window.innerHeight - colorPop.offsetHeight - 8) + 'px';
  }
  /* 色板/取色器统一写入口：再次点同色 = 清除（与原按钮行为一致） */
  function applyCellColor(kind, v) {
    if (!guardEdit()) return;
    um.capture();
    eachRectCell(function (r, c) {
      var b = ensureBlock(r, c);
      doc.setProp(b.id, kind, doc.prop(b, kind, '') === v ? null : v);
    });
    if (v) toast(kind === 'color' ? '已设置字体颜色' : '已设置填充颜色');
    else toast(kind === 'color' ? '已恢复默认字体颜色' : '已清除填充颜色');
  }
  function cmdColor(v) { applyCellColor('color', v); }
  function cmdBg(v) { applyCellColor('bg', v); }
  function cmdFontSize(v) {
    if (!guardEdit()) return;
    um.capture();
    var n = v ? parseInt(v, 10) : 0;
    eachRectCell(function (r, c) {
      doc.setProp(ensureBlock(r, c).id, 'fs', n || null);
    });
  }
  function cmdFmt(mode) {
    if (!guardEdit()) return;
    um.capture();
    eachRectCell(function (r, c) {
      var b = ensureBlock(r, c);
      var f = doc.prop(b, 'fmt', null);
      if (f && f.mode === mode) doc.setProp(b.id, 'fmt', null);
      else doc.setProp(b.id, 'fmt', mode === 'date'
        ? { mode: 'date', pat: 'yyyy-mm-dd' }
        : { mode: mode, dec: mode === 'cur' ? 2 : 0 });
    });
  }
  function cmdWrap() {
    if (!guardEdit()) return;
    var cur = !!blockProp(selA.r, selA.c, 'wrap', 0);
    um.capture();
    eachRectCell(function (r, c) {
      doc.setProp(ensureBlock(r, c).id, 'wrap', cur ? null : 1);
    });
  }
  /* 自定义数字格式对话框：输入 Excel 风格格式码，写入 fmt={mode:'custom',pat} */
  function openCustomFormat() {
    if (!guardEdit()) return;
    var cur = blockProp(selA.r, selA.c, 'fmt', null);
    var curPat = cur && cur.mode === 'custom' ? (cur.pat || '') : '';
    var presets = ['#,##0.00', '#,##0', '0.00', '0.0%', '¥#,##0.00', 'yyyy-mm-dd', 'yyyy-mm-dd hh:mm', 'hh:mm:ss'];
    var body = '<div class="mrow"><label>格式码</label><input id="fmt-pat" value="' + esc(curPat) + '" placeholder="如 #,##0.00 或 ¥#,##0"></div>' +
      '<div class="mrow"><label>常用</label><div class="cflist">' + presets.map(function (p) {
        return '<button class="btn fmt-preset" data-p="' + esc(p) + '">' + esc(p) + '</button>';
      }).join(' ') + '</div></div>' +
      '<div class="mrow"><label>预览</label><span id="fmt-prev">' + esc('') + '</span></div>' +
      '<div class="mbtns"><button class="btn" id="fmt-clear">清除格式</button><button class="btn" id="fmt-cancel">取消</button><button class="btn primary" id="fmt-ok">应用</button></div>';
    openModal('自定义数字格式', body, function (mask, close) {
      var inp = mask.querySelector('#fmt-pat'), prev = mask.querySelector('#fmt-prev');
      function showPrev() { prev.textContent = Core.fmtNumber(1234.567, { mode: 'custom', pat: inp.value }) || '(空)'; }
      inp.addEventListener('input', showPrev);
      showPrev();
      inp.addEventListener('keydown', function (ev) { ev.stopPropagation(); if (ev.key === 'Enter') mask.querySelector('#fmt-ok').click(); });
      mask.addEventListener('click', function (e) {
        var b = e.target.closest ? e.target.closest('.fmt-preset') : null;
        if (b) { inp.value = b.getAttribute('data-p'); showPrev(); }
      });
      mask.querySelector('#fmt-cancel').addEventListener('click', close);
      mask.querySelector('#fmt-clear').addEventListener('click', function () {
        um.capture();
        eachRectCell(function (r, c) { var bb = cellBlocks.get(r + ',' + c); if (bb) doc.setProp(bb.id, 'fmt', null); });
        close(); render(); toast('已清除数字格式');
      });
      mask.querySelector('#fmt-ok').addEventListener('click', function () {
        var pat = inp.value.trim();
        um.capture();
        eachRectCell(function (r, c) {
          var bb = ensureBlock(r, c);
          doc.setProp(bb.id, 'fmt', pat ? { mode: 'custom', pat: pat } : null);
        });
        close(); render();
        toast(pat ? '已应用格式 ' + pat : '已清除格式');
      });
    });
  }
  function cmdDec(dir) {
    if (!guardEdit()) return;
    um.capture();
    eachRectCell(function (r, c) {
      var b = ensureBlock(r, c);
      var f = doc.prop(b, 'fmt', null) || {};
      var dec = (typeof f.dec === 'number' ? f.dec : 2) + dir;
      doc.setProp(b.id, 'fmt', dec <= 0 ? null : { mode: f.mode || 'plain', dec: Math.min(10, dec) });
    });
  }
  function cmdBorder() {
    if (!guardEdit()) return;
    um.capture();
    eachRectCell(function (r, c) {
      var b = ensureBlock(r, c);
      doc.setProp(b.id, 'bd', doc.prop(b, 'bd', 0) ? null : 1);
    });
  }
  function cmdMerge() {
    if (!guardEdit()) return;
    var rc = rect();
    var key = selA.r + ',' + selA.c;
    if (mergeMap.has(key)) {
      um.capture();
      doc.transact(function () { doc.setProp(cellBlocks.get(key).id, 'span', null); });
      return;
    }
    if (rc.r1 === rc.r2 && rc.c1 === rc.c2) { toast('选中一片区域再合并'); return; }
    for (var r = rc.r1; r <= rc.r2; r++) for (var c = rc.c1; c <= rc.c2; c++) {
      var k = r + ',' + c;
      if (!coveredMap.has(k)) continue;
      var ak = coveredMap.get(k);
      var a = ak.split(','), sp = mergeMap.get(ak);
      if (+a[0] < rc.r1 || +a[0] + sp[0] - 1 > rc.r2 || +a[1] < rc.c1 || +a[1] + sp[1] - 1 > rc.c2) {
        toast('选区与已有合并单元格重叠'); return;
      }
    }
    um.capture();
    doc.transact(function () {
      for (var r = rc.r1; r <= rc.r2; r++) for (var c = rc.c1; c <= rc.c2; c++) {
        var k2 = r + ',' + c;
        if (mergeMap.has(k2)) doc.setProp(cellBlocks.get(k2).id, 'span', null);
        if (!(r === rc.r1 && c === rc.c1)) {
          var b = cellBlocks.get(k2);
          if (b) { var n = doc.aliveItems(b).length; if (n) doc.remove(b, 0, n); }
        }
      }
      doc.setProp(ensureBlock(rc.r1, rc.c1).id, 'span', [rc.r2 - rc.r1 + 1, rc.c2 - rc.c1 + 1]);
    });
  }

  /* ═══════════ 排序（选区按锚点列升/降序，块级换位：文本+样式+marks 随块走） ═══════════ */
  function sortRange(desc, keys) {
    if (!guardEdit()) return;
    var rc = rect();
    // 单格/单行选区 → 自动扩展为锚点列的连续数据块（Excel"扩展选定区域"习惯）
    if (rc.r1 === rc.r2) {
      var rUp = rc.r1, rDown = rc.r1;
      while (rUp - 1 >= 0 && rawOf(rUp - 1, rc.c1) !== '') rUp--;
      while (rDown + 1 < ROWS && rawOf(rDown + 1, rc.c1) !== '') rDown++;
      rc.r1 = rUp;
      rc.r2 = rDown;
    }
    // 单列选区 → 自动扩展到该行跨度内有内容的所有列（Excel 的"扩展选定区域"习惯），
    // 否则只排一列会导致整行数据错位
    if (rc.c1 === rc.c2) {
      var maxC = rc.c1;
      cellBlocks.forEach(function (b) {
        if (!doc.alive(b)) return;
        var br = doc.prop(b, 'r', -1), bc = doc.prop(b, 'c', -1);
        if (br >= rc.r1 && br <= rc.r2 && bc > maxC && bc < COLS) maxC = bc;
      });
      rc.c2 = maxC;
    }
      // 表头识别：顶部行不含任何数值格、而其余行有 → 视为标题行并排除（Excel 的"包含标题"）。
      // 单列选区跳过启发式：单列排序时第一行是数据更常见，误判代价高于收益。
      if (rc.r2 > rc.r1 && rc.c2 > rc.c1) {
        function numsInRow(r) {
          var n = 0;
          for (var c = rc.c1; c <= rc.c2; c++) if (Core.NUM_RE.test(rawOf(r, c).trim())) n++;
          return n;
        }
        if (numsInRow(rc.r1) === 0) {
          var hasNumBelow = false;
          for (var rr = rc.r1 + 1; rr <= rc.r2 && !hasNumBelow; rr++) {
            if (numsInRow(rr) > 0) hasNumBelow = true;
          }
          if (hasNumBelow) rc.r1++;
        }
      }
    for (var r = rc.r1; r <= rc.r2; r++) for (var c = rc.c1; c <= rc.c2; c++) {
      var k = r + ',' + c;
      if (mergeMap.has(k) || coveredMap.has(k)) { toast('排序区域不能包含合并单元格'); return; }
    }
    var rowBlocks = [];
    for (var r2 = rc.r1; r2 <= rc.r2; r2++) {
      var bs = [];
      cellBlocks.forEach(function (b) {
        if (!doc.alive(b)) return;
        var br = doc.prop(b, 'r', -1), bc = doc.prop(b, 'c', -1);
        if (br === r2 && bc >= rc.c1 && bc <= rc.c2) bs.push(b);
      });
      rowBlocks.push({ r: r2, val: evalKey(r2 + ',' + rc.c1, []), blocks: bs, vals: null, _bs: bs });
    }
    var sortKeys = (keys && keys.length) ? keys : [{ c: rc.c1, dir: desc ? -1 : 1 }];
    rowBlocks.forEach(function (rb) {
      rb.vals = sortKeys.map(function (k) { return evalKey(rb.r + ',' + k.c, []); });
    });
    function cmpVal(a, b) {
      var ea = a === '' || a == null, eb = b === '' || b == null;
      if (ea && eb) return 0;
      if (ea) return 1;
      if (eb) return -1;
      var na = typeof a === 'number' || (a !== '' && Core.NUM_RE.test(String(a).trim()));
      var nb = typeof b === 'number' || (b !== '' && Core.NUM_RE.test(String(b).trim()));
      if (na && nb) return (+a) - (+b);
      if (na) return -1;
      if (nb) return 1;
      var sa = String(a).toLowerCase(), sb = String(b).toLowerCase();
      return sa < sb ? -1 : sa > sb ? 1 : 0;
    }
    rowBlocks.sort(function (x, y) {
      for (var ki = 0; ki < sortKeys.length; ki++) {
        var d = cmpVal(x.vals[ki], y.vals[ki]);
        if (d) return sortKeys[ki].dir === -1 ? -d : d;
      }
      return 0;
    });
    // 旧行 → 新行映射
    var rowMap = {};
    for (var i = 0; i < rowBlocks.length; i++) rowMap[rowBlocks[i].r] = rc.r1 + i;
    // 行筛选锚点跟随行移动（排序区间内的行号按 rowMap 重映射；区间外不动）
    if (rowFilters.size) {
      remapFilterIndex(rowFilters, function (r) {
        return (r >= rc.r1 && r <= rc.r2 && rowMap[r] != null) ? rowMap[r] : r;
      });
    }
    function blockText(b) {
      var items = doc.aliveItems(b), s = '';
      for (var t = 0; t < items.length; t++) {
        var ch = items[t].ch;
        if (!(ch && typeof ch === 'object')) s += ch == null ? '' : String(ch);
      }
      return s;
    }
    um.capture();
    doc.transact(function () {
      // 第一遍：把所有指向排序区域的公式引用按行映射重写（区间取映射后 span，不丢中间行）
      cellBlocks.forEach(function (b) {
        if (!doc.alive(b)) return;
        var text = blockText(b);
        if (text.charAt(0) !== '=') return;
        var rw = engine.rewriteRefsSorted(text.slice(1), rowMap, rc.c1, rc.c2);
        if (rw == null || rw === text.slice(1)) return;
        var n = doc.aliveItems(b).length;
        if (n) doc.remove(b, 0, n);
        doc.insertString(b, 0, '=' + rw);
      });
      // 第二遍：整行移动（文本/样式/marks 随块走，只改行号）
      for (var i = 0; i < rowBlocks.length; i++) {
        var nr = rc.r1 + i;
        rowBlocks[i].blocks.forEach(function (b) {
          if (doc.prop(b, 'r', -1) !== nr) doc.setProp(b.id, 'r', nr);
        });
      }
    });
    var k0 = sortKeys[0];
    toast('已按 ' + Core.colName(k0.c) + ' 列' + (k0.dir === -1 ? '降序' : '升序') + (sortKeys.length > 1 ? '（共 ' + sortKeys.length + ' 个关键字）' : '') + '排序');
  }
  /* 多关键字段排序对话框：最多 3 级关键字 */
  function openSortDialog() {
    commitEdit();
    var rc = rect();
    var cols = [];
    for (var c = rc.c1; c <= rc.c2; c++) cols.push(['' + c, Core.colName(c) + ' 列']);
    function sel(id, defCol, defDir) {
      return '<select id="' + id + '-c"><option value="">（无）</option>' +
        cols.map(function (p) { return '<option value="' + p[0] + '"' + (String(defCol) === p[0] ? ' selected' : '') + '>' + p[1] + '</option>'; }).join('') + '</select>' +
        '<select id="' + id + '-d"><option value="1"' + (defDir !== -1 ? ' selected' : '') + '>升序</option><option value="-1"' + (defDir === -1 ? ' selected' : '') + '>降序</option></select>';
    }
    var body =
      '<div class="mrow"><label>范围</label><input readonly value="' + esc(Core.coordName(rc.r1, rc.c1) + ':' + Core.coordName(rc.r2, rc.c2)) + '"></div>' +
      '<div class="mrow"><label>主关键字</label><div class="sksel">' + sel('sk1', rc.c1, 1) + '</div></div>' +
      '<div class="mrow"><label>次关键字</label><div class="sksel">' + sel('sk2', '', 1) + '</div></div>' +
      '<div class="mrow"><label>第三关键字</label><div class="sksel">' + sel('sk3', '', 1) + '</div></div>' +
      '<div class="mbtns"><button class="btn" id="sk-cancel">取消</button><button class="btn primary" id="sk-ok">排序</button></div>';
    openModal('多列排序', body, function (mask, close) {
      mask.querySelector('#sk-cancel').addEventListener('click', close);
      mask.querySelector('#sk-ok').addEventListener('click', function () {
        var keys = [];
        ['sk1', 'sk2', 'sk3'].forEach(function (id) {
          var cv = mask.querySelector('#' + id + '-c').value;
          if (cv === '') return;
          keys.push({ c: parseInt(cv, 10), dir: parseInt(mask.querySelector('#' + id + '-d').value, 10) });
        });
        if (!keys.length) { toast('请至少选择一个关键字'); return; }
        close();
        sortRange(false, keys);
      });
    });
  }
  /* 追加行/列（扩展工作表网格，meta nrows/ncols 持久化） */
  function appendRows() {
    if (!growGrid(ROWS + 50, COLS)) { toast('已达最大行数 ' + MAX_ROWS); return; }
    toast('已追加行，当前共 ' + ROWS + ' 行');
  }
  function appendCols() {
    if (!growGrid(ROWS, COLS + 5)) { toast('已达最大列数 ' + MAX_COLS); return; }
    toast('已追加列，当前共 ' + COLS + ' 列');
  }

  /* ═══════════ 行 / 列操作 ═══════════ */
  /* 行列增删时同步平移 meta 块的行高/列宽/列类型（rh<n>/cw<n>/ct<n>），让这些属性跟着行/列走。
   * 必须在 doc.transact 内调用（与单元格平移同一撤销单元）；null 表示清除（回默认值）。 */
  function shiftMetaRowInsert(at) {
    var m = ensureMeta();
    for (var r = ROWS - 1; r > at; r--) doc.setProp(m.id, 'rh' + r, doc.prop(m, 'rh' + (r - 1), null));
    doc.setProp(m.id, 'rh' + at, null);
  }
  function shiftMetaRowDelete(r1, r2) {
    var m = ensureMeta(), n = r2 - r1 + 1;
    for (var r = r1; r < ROWS - n; r++) doc.setProp(m.id, 'rh' + r, doc.prop(m, 'rh' + (r + n), null));
    for (var t = ROWS - n; t < ROWS; t++) doc.setProp(m.id, 'rh' + t, null);
  }
  function shiftMetaColInsert(at) {
    var m = ensureMeta();
    for (var c = COLS - 1; c > at; c--) {
      doc.setProp(m.id, 'cw' + c, doc.prop(m, 'cw' + (c - 1), null));
      doc.setProp(m.id, 'ct' + c, doc.prop(m, 'ct' + (c - 1), null));
    }
    doc.setProp(m.id, 'cw' + at, null);
    doc.setProp(m.id, 'ct' + at, null);
  }
  function shiftMetaColDelete(c1, c2) {
    var m = ensureMeta(), n = c2 - c1 + 1;
    for (var c = c1; c < COLS - n; c++) {
      doc.setProp(m.id, 'cw' + c, doc.prop(m, 'cw' + (c + n), null));
      doc.setProp(m.id, 'ct' + c, doc.prop(m, 'ct' + (c + n), null));
    }
    for (var t = COLS - n; t < COLS; t++) {
      doc.setProp(m.id, 'cw' + t, null);
      doc.setProp(m.id, 'ct' + t, null);
    }
  }
  function insertRow(at) {
    if (!guardEdit()) return;
    um.capture();
    doc.transact(function () {
      remapMetaRules(function (r, c) { return [r >= at ? r + 1 : r, c]; });
      cellBlocks.forEach(function (b) {
        var r = doc.prop(b, 'r', -1);
        if (r < 0) return;
        var sp = doc.prop(b, 'span', null);
        if (sp && Array.isArray(sp) && r < at && r + sp[0] > at) doc.setProp(b.id, 'span', [sp[0] + 1, sp[1]]);
        if (r >= at) doc.setProp(b.id, 'r', r + 1);
      });
      shiftMetaRowInsert(at);
    });
    shiftFiltersRowInsert(at);   // 筛选/隐藏行锚点随行平移（本地态，不进事务）
    select(Math.min(at + 1, ROWS - 1), selA.c);
  }
  function deleteRows() {
    if (!guardEdit()) return;
    var rc = rect();
    if (rc.r2 - rc.r1 + 1 >= ROWS) { toast('不能删除所有行'); return; }
    um.capture();
    doc.transact(function () {
      var n = rc.r2 - rc.r1 + 1;
      remapMetaRules(function (r, c) {
        if (r > rc.r2) return [r - n, c];
        if (r >= rc.r1) return [rc.r1, c];
        return [r, c];
      });
      cellBlocks.forEach(function (b) {
        var r = doc.prop(b, 'r', -1);
        if (r < 0) return;
        var sp = doc.prop(b, 'span', null);
        if (sp && Array.isArray(sp) && r <= rc.r1 && r + sp[0] - 1 >= rc.r2) {
          doc.setProp(b.id, 'span', [Math.max(1, sp[0] - (rc.r2 - rc.r1 + 1)), sp[1]]);
        } else if (sp && Array.isArray(sp) && r < rc.r1 && r + sp[0] - 1 >= rc.r1) {
          doc.setProp(b.id, 'span', null);
        }
        if (r >= rc.r1 && r <= rc.r2) doc.setDel(b.id, 1);
        else if (r > rc.r2) doc.setProp(b.id, 'r', r - (rc.r2 - rc.r1 + 1));
      });
      shiftMetaRowDelete(rc.r1, rc.r2);
    });
    shiftFiltersRowDelete(rc.r1, rc.r2);   // 被删区间内的筛选/隐藏行锚点丢弃，右侧左移
    select(rc.r1, selA.c);
  }
  function insertCol(at) {
    if (!guardEdit()) return;
    um.capture();
    doc.transact(function () {
      remapMetaRules(function (r, c) { return [r, c >= at ? c + 1 : c]; });
      cellBlocks.forEach(function (b) {
        var c = doc.prop(b, 'c', -1);
        if (c < 0) return;
        var sp = doc.prop(b, 'span', null);
        if (sp && Array.isArray(sp) && c < at && c + sp[1] > at) doc.setProp(b.id, 'span', [sp[0], sp[1] + 1]);
        if (c >= at) doc.setProp(b.id, 'c', c + 1);
      });
      shiftMetaColInsert(at);
    });
    // 隐藏列是本地视图态，也要跟着列走
    if (hiddenCols.size) {
      var hs1 = new Set();
      hiddenCols.forEach(function (hc) { hs1.add(hc >= at ? hc + 1 : hc); });
      hiddenCols = hs1;
    }
    shiftFiltersColInsert(at);   // 列筛选/行筛选/行筛选隐藏列锚点随列平移
    select(selA.r, Math.min(at + 1, COLS - 1));
  }
  function deleteCols() {
    if (!guardEdit()) return;
    var rc = rect();
    if (rc.c2 - rc.c1 + 1 >= COLS) { toast('不能删除所有列'); return; }
    um.capture();
    doc.transact(function () {
      var n = rc.c2 - rc.c1 + 1;
      remapMetaRules(function (r, c) {
        if (c > rc.c2) return [r, c - n];
        if (c >= rc.c1) return [r, rc.c1];
        return [r, c];
      });
      cellBlocks.forEach(function (b) {
        var c = doc.prop(b, 'c', -1);
        if (c < 0) return;
        var sp = doc.prop(b, 'span', null);
        if (sp && Array.isArray(sp) && c <= rc.c1 && c + sp[1] - 1 >= rc.c2) {
          doc.setProp(b.id, 'span', [sp[0], Math.max(1, sp[1] - (rc.c2 - rc.c1 + 1))]);
        } else if (sp && Array.isArray(sp) && c < rc.c1 && c + sp[1] - 1 >= rc.c1) {
          doc.setProp(b.id, 'span', null);
        }
        if (c >= rc.c1 && c <= rc.c2) doc.setDel(b.id, 1);
        else if (c > rc.c2) doc.setProp(b.id, 'c', c - (rc.c2 - rc.c1 + 1));
      });
      shiftMetaColDelete(rc.c1, rc.c2);
    });
    // 隐藏列是本地视图态：删除区间内的丢弃，右侧列左移
    if (hiddenCols.size) {
      var dn = rc.c2 - rc.c1 + 1;
      var hs2 = new Set();
      hiddenCols.forEach(function (hc) {
        if (hc >= rc.c1 && hc <= rc.c2) return;
        hs2.add(hc > rc.c2 ? hc - dn : hc);
      });
      hiddenCols = hs2;
    }
    shiftFiltersColDelete(rc.c1, rc.c2);   // 被删区间内的筛选锚点丢弃，右侧左移
    select(selA.r, rc.c1);
  }
  function clearContent() {
    if (!guardEdit()) return;
    um.capture();
    eachRectCell(function (r, c) {
      var b = cellBlocks.get(r + ',' + c);
      if (!b) return;
      var n = doc.aliveItems(b).length;
      if (n) doc.remove(b, 0, n);
      doc.setProp(b.id, 'img', null);   // 图片属于内容，一并清除
    });
  }
  function clearFormat() {
    if (!guardEdit()) return;
    um.capture();
    eachRectCell(function (r, c) {
      var b = cellBlocks.get(r + ',' + c);
      if (!b) return;
      ['align', 'color', 'bg', 'fs', 'fmt', 'bd', 'wrap'].forEach(function (k) { doc.setProp(b.id, k, null); });
      var items = doc.aliveItems(b);
      if (items.length) doc.format(b, 0, items.length, 'strong', null);
    });
  }

  /* ═══════════ 复制 / 剪切 / 粘贴（TSV + 公式相对引用偏移） ═══════════ */
  function selectionTSV() {
    var rc = rect(), rows = [];
    for (var r = rc.r1; r <= rc.r2; r++) {
      var row = [];
      for (var c = rc.c1; c <= rc.c2; c++) {
        if (coveredMap.has(r + ',' + c)) continue;
        row.push(rawOf(r, c));
      }
      rows.push(row);
    }
    return rows;
  }
  var lastCopied = null;   // { rows, src:{r1,c1} }
  function doCopy(cut) {
    if (editing) return;
    var rc = rect();
    var rows = selectionTSV();
    lastCopied = { rows: rows, src: { r1: rc.r1, c1: rc.c1 } };
    var text = rows.map(function (row) { return row.join('\t'); }).join('\n');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(function () {});
    }
    if (cut) clearContent();
    toast(cut ? '已剪切 ' + rows.length + ' 行' : '已复制 ' + rows.length + ' 行');
  }
  function pasteRows(rows, srcOrigin) {
    if (!rows || !rows.length) return;
    var rc = rect();
    // 公式相对引用偏移量：目标区左上角 − 源区左上角（i/j 在两边相消，是常量）
    var dr = srcOrigin ? rc.r1 - srcOrigin.r1 : 0;
    var dc = srcOrigin ? rc.c1 - srcOrigin.c1 : 0;
    um.capture();
    doc.transact(function () {
      for (var i = 0; i < rows.length; i++) {
        for (var j = 0; j < rows[i].length; j++) {
          var r = rc.r1 + i, c = rc.c1 + j;
          if (r >= ROWS || c >= COLS) continue;
          var v = rows[i][j];
          if ((dr || dc) && v.charAt(0) === '=') v = shiftFormula(v, dr, dc);
          setCell(r, c, v);
        }
      }
    });
    selF = { r: Math.min(rc.r1 + rows.length - 1, ROWS - 1), c: Math.min(rc.c1 + (rows[0] ? rows[0].length : 1) - 1, COLS - 1) };
    render();
  }
  function shiftFormula(raw, dr, dc) {   // 供填充柄使用：'=...' → 偏移后的公式
    if (raw.charAt(0) !== '=') return raw;
    var rw = engine.rewriteRefs(raw.slice(1), dr, dc);
    return rw == null ? raw : '=' + rw;
  }
  /* 填充序列识别：纵向拖 1~2 个纯数字单元格 → 等差序列（首两格差为步长；单个数字步长 1）。
   * 返回 { cols: { 0: {start, step}, ... } }（按选区列下标偏移），非数字序列返回 null。 */
  function fillSeriesInfo(s, rowsN) {
    var cols = {};
    for (var c = s.c1; c <= s.c2; c++) {
      var raws = [];
      for (var r = s.r1; r <= s.r2; r++) raws.push(rawOf(r, c));
      var ok = true;
      for (var k = 0; k < raws.length; k++) if (!Core.NUM_RE.test(raws[k].trim())) { ok = false; break; }
      if (!ok) return null;   // 任一列不是纯数字 → 退回普通复制
      var start = parseFloat(raws[0]);
      var step = rowsN > 1 ? parseFloat(raws[1]) - start : 1;
      cols[c - s.c1] = { start: start, step: step };
    }
    return { cols: cols };
  }
  /* Ctrl+D / Ctrl+R 向下/向右填充（Excel 习惯）：
   *   多行选区 → 首行向下复制到剩余行（公式相对偏移）；
   *   单行选区 → 把上一行同列复制下来（选中下方空白格 Ctrl+D 的常见用法）。向右同理。 */
  function fillDirection(dirRight) {
    if (!guardEdit()) return;
    commitEdit();
    var rc = rect(), did = false;
    um.capture();
    doc.transact(function () {
      if (dirRight) {
        if (rc.c1 === rc.c2) {
          if (rc.c1 === 0) return;
          for (var r = rc.r1; r <= rc.r2; r++) { setCell(r, rc.c1, shiftFormula(rawOf(r, rc.c1 - 1), 0, 1)); did = true; }
        } else {
          for (var r2 = rc.r1; r2 <= rc.r2; r2++) for (var c = rc.c1 + 1; c <= rc.c2; c++) {
            setCell(r2, c, shiftFormula(rawOf(r2, rc.c1), 0, c - rc.c1)); did = true;
          }
        }
      } else {
        if (rc.r1 === rc.r2) {
          if (rc.r1 === 0) return;
          for (var c2 = rc.c1; c2 <= rc.c2; c2++) { setCell(rc.r1, c2, shiftFormula(rawOf(rc.r1 - 1, c2), 1, 0)); did = true; }
        } else {
          for (var c3 = rc.c1; c3 <= rc.c2; c3++) for (var r3 = rc.r1 + 1; r3 <= rc.r2; r3++) {
            setCell(r3, c3, shiftFormula(rawOf(rc.r1, c3), r3 - rc.r1, 0)); did = true;
          }
        }
      }
    });
    if (!did) { toast(dirRight ? '已在最左列，无法向右填充' : '已在首行，无法向下填充'); return; }
    render();
    toast(dirRight ? '已向右填充' : '已向下填充');
  }
  /* —— 选择性粘贴 —— */
  function pasteValuesOnly() {
    if (!lastCopied) { toast('请先复制（Ctrl+C）'); return; }
    if (!guardEdit()) return;
    commitEdit();
    var rc = rect();
    um.capture();
    doc.transact(function () {
      for (var i = 0; i < lastCopied.rows.length; i++) {
        for (var j = 0; j < lastCopied.rows[i].length; j++) {
          var r = rc.r1 + i, c = rc.c1 + j;
          if (r >= ROWS || c >= COLS) continue;
          var raw = lastCopied.rows[i][j];
          var v = raw;
          if (raw.charAt(0) === '=') {   // 公式 → 粘贴源格的求值结果
            var sr = lastCopied.src.r1 + i, sc = lastCopied.src.c1 + j;
            v = evalKey(sr + ',' + sc, []);
            v = typeof v === 'number' ? Core.fmtNum(v) : String(v == null ? '' : v);
          }
          setCell(r, c, v);
        }
      }
    });
    render();
    toast('已粘贴数值');
  }
  /* 转置粘贴：行列互换写入（公式同样按新位置重映射） */
  function pasteTranspose() {
    if (!lastCopied) { toast('请先复制（Ctrl+C）'); return; }
    if (!guardEdit()) return;
    commitEdit();
    var rc = rect(), src = lastCopied.src;
    um.capture();
    doc.transact(function () {
      for (var i = 0; i < lastCopied.rows.length; i++) {
        for (var j = 0; j < lastCopied.rows[i].length; j++) {
          var r = rc.r1 + j, c = rc.c1 + i;
          if (r >= ROWS || c >= COLS) continue;
          var v = lastCopied.rows[i][j];
          if (v.charAt(0) === '=') v = shiftFormula(v, (rc.r1 + j) - (src.r1 + i), (rc.c1 + i) - (src.c1 + j));
          setCell(r, c, v);
        }
      }
    });
    selF = { r: Math.min(rc.r1 + (lastCopied.rows[0] ? lastCopied.rows[0].length : 1) - 1, ROWS - 1),
      c: Math.min(rc.c1 + lastCopied.rows.length - 1, COLS - 1) };
    render();
    toast('已转置粘贴');
  }
  function pasteFormatOnly() {
    if (!lastCopied) { toast('请先复制（Ctrl+C）'); return; }
    commitEdit();
    var rc = rect();
    var props = ['align', 'color', 'bg', 'fs', 'fmt', 'bd', 'wrap'];
    um.capture();
    doc.transact(function () {
      for (var i = 0; i < lastCopied.rows.length; i++) {
        for (var j = 0; j < lastCopied.rows[i].length; j++) {
          var r = rc.r1 + i, c = rc.c1 + j;
          if (r >= ROWS || c >= COLS) continue;
          var sb = cellBlocks.get((lastCopied.src.r1 + i) + ',' + (lastCopied.src.c1 + j));
          var tb = ensureBlock(r, c);
          props.forEach(function (k) {
            doc.setProp(tb.id, k, sb ? doc.prop(sb, k, null) : null);
          });
        }
      }
    });
    render();
    toast('已粘贴格式');
  }
  document.addEventListener('copy', function (e) {
    if (editing || !gridFocused()) return;
    var rows = selectionTSV();
    e.clipboardData.setData('text/plain', rows.map(function (row) { return row.join('\t'); }).join('\n'));
    lastCopied = { rows: rows, src: { r1: rect().r1, c1: rect().c1 } };
    e.preventDefault();
  });
  document.addEventListener('cut', function (e) {
    if (editing || !gridFocused()) return;
    var rows = selectionTSV();
    e.clipboardData.setData('text/plain', rows.map(function (row) { return row.join('\t'); }).join('\n'));
    lastCopied = { rows: rows, src: { r1: rect().r1, c1: rect().c1 } };
    e.preventDefault();
    clearContent();
  });
  document.addEventListener('paste', function (e) {
    if (!gridFocused()) return;
    // 优先 text/html：WPS / Excel 复制时背景色等样式在此通道
    var html = '';
    try { html = (e.clipboardData || window.clipboardData).getData('text/html') || ''; } catch (err) {}
    if (html && /<table[\s>]/i.test(html)) {
      e.preventDefault();
      var parsed = parseClipboardTable(html);
      if (parsed && parsed.cells.length) { pasteHTMLTable(parsed); return; }
    }
    var text = (e.clipboardData || window.clipboardData).getData('text/plain');
    if (!text) return;
    e.preventDefault();
    var rows = text.replace(/\r/g, '').split('\n').map(function (l) { return l.split('\t'); });
    if (rows.length && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') rows.pop();
    // 内部复制 → 带源位置做公式偏移；外部文本 → 原样粘贴
    pasteRows(rows, lastCopied && sameRows(lastCopied.rows, rows) ? lastCopied.src : null);
  });
  function sameRows(a, b) {
    return a && b && a.length === b.length && a.every(function (row, i) {
      return row.length === b[i].length && row.every(function (v, j) { return v === b[i][j]; });
    });
  }
  /* —— 从 WPS / Excel / 浏览器粘贴带样式的表格（剪贴板 text/html） —— */
  function classStyleMap(styleText) {
    var map = {};
    String(styleText || '').replace(/\.([\w-]+)\s*\{([^}]*)\}/g, function (_, cls, body) {
      map[cls] = body;
      return '';
    });
    return map;
  }
  function parseClipboardTable(html) {
    var doc2 = new DOMParser().parseFromString(html, 'text/html');
    var table = doc2.querySelector('table');
    if (!table) return null;
    var csMap = {};
    doc2.querySelectorAll('style').forEach(function (s) {
      Object.assign(csMap, classStyleMap(s.textContent));
    });
    // 展开成矩形网格：colspan/rowspan 占位，覆盖格记 covered
    var grid = [];
    Array.prototype.forEach.call(table.querySelectorAll('tr'), function (tr, r) {
      grid[r] = grid[r] || [];
      var c = 0;
      Array.prototype.forEach.call(tr.children, function (td) {
        if (!/^(TD|TH)$/.test(td.tagName)) return;
        while (grid[r][c]) c++;
        var st = {};
        String(td.className || '').split(/\s+/).forEach(function (cl) {
          if (cl) Object.assign(st, Core.parseStyleDecl(csMap[cl] || ''));
        });
        Object.assign(st, Core.parseStyleDecl(td.getAttribute('style') || ''));
        var entry = {
          text: td.textContent.replace(/\u00a0/g, ' '),
          props: Core.pasteStyleToProps(st),
          cs: +(td.getAttribute('colspan') || 1),
          rs: +(td.getAttribute('rowspan') || 1)
        };
        grid[r][c] = entry;
        for (var i = 0; i < entry.rs; i++) {
          for (var j = 0; j < entry.cs; j++) {
            if (i || j) {
              grid[r + i] = grid[r + i] || [];
              grid[r + i][c + j] = { covered: true };
            }
          }
        }
        c += entry.cs;
      });
    });
    var w = 0;
    grid.forEach(function (row) { w = Math.max(w, row.length); });
    var cells = grid.map(function (row) {
      var line = [];
      for (var c = 0; c < w; c++) {
        var e = row[c];
        line.push(e && !e.covered ? e : null);
      }
      return line;
    });
    return { cells: cells, w: w };
  }
  function pasteHTMLTable(parsed) {
    commitEdit();
    var rc = rect();
    um.capture();
    doc.transact(function () {
      parsed.cells.forEach(function (line, i) {
        line.forEach(function (e, j) {
          var r = rc.r1 + i, c = rc.c1 + j;
          if (r >= ROWS || c >= COLS) return;
          if (!e) return;
          setCell(r, c, e.text);
          var b = cellBlocks.get(r + ',' + c);
          if (!b) return;
          var p = e.props;
          if (p) {
            if (p.bg) doc.setProp(b.id, 'bg', p.bg);
            if (p.color) doc.setProp(b.id, 'color', p.color);
            if (p.align) doc.setProp(b.id, 'align', p.align);
            if (p.fs) doc.setProp(b.id, 'fs', p.fs);
            var n = doc.aliveItems(b).length;
            if (n) {
              if (p.bold) doc.format(b, 0, n, 'strong', 1);
              if (p.italic) doc.format(b, 0, n, 'em', 1);
              if (p.underline) doc.format(b, 0, n, 'u', 1);
            }
          }
          if (e.cs > 1 || e.rs > 1) doc.setProp(b.id, 'span', [e.rs, e.cs]);
        });
      });
    });
    selF = {
      r: Math.min(rc.r1 + parsed.cells.length - 1, ROWS - 1),
      c: Math.min(rc.c1 + parsed.w - 1, COLS - 1)
    };
    render();
    toast('已粘贴表格（含背景/字色/合并样式）');
  }
  function gridFocused() {
    var tag = document.activeElement && document.activeElement.tagName;
    return tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA';
  }

  /* ═══════════ 编辑（单格，锚点位置） ═══════════ */
  var fbar = document.getElementById('fbar');
  var cellref = document.getElementById('cellref');
  function select(r, c) {
    commitEdit();
    selA = { r: clampR(r), c: clampC(c) };
    selF = { r: selA.r, c: selA.c };
    render();
    var td = tdOf(selA.r, selA.c);
    if (td) td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    sendCursor();
  }
  function extendTo(r, c) {
    selF = { r: clampR(r), c: clampC(c) };
    render();
    var td = tdOf(selF.r, selF.c);
    if (td) td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function selectAll() { selA = { r: 0, c: 0 }; selF = { r: ROWS - 1, c: COLS - 1 }; render(); }

  function startEdit(initial, caretEnd) {
    if (editing) commitEdit();
    var r = selA.r, c = selA.c;
    var td = tdOf(r, c);
    if (!td) return;
    editing = { r: r, c: c };
    var input = document.createElement('input');
    input.className = 'cell-input';
    input.value = initial != null ? initial : rawOf(r, c);
    // 日期列且当前值为标准日期 → 升级为日历选择框
    var ctc = colTypeOf(c);
    if (!initial && ctc && ctc.type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(input.value)) input.type = 'date';
    td.appendChild(input);
    editing.input = input;
    input.focus();
    if (initial == null) {
      if (caretEnd) {   // F2 = 追加编辑：光标落尾部（Excel 习惯）；双击 = 全选覆盖
        var L = input.value.length;
        try { input.setSelectionRange(L, L); } catch (err) {}
        if (input.type === 'date') input.type = 'text';   // date 输入框不支持 setSelectionRange
      } else input.select();
    }
    render();
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); commitEdit(); select(r + 1, c); }
      else if (e.key === 'Tab') { e.preventDefault(); commitEdit(); select(r, c + (e.shiftKey ? -1 : 1)); }
      else if (e.key === 'Escape') { e.preventDefault(); cancelEdit(); }
      e.stopPropagation();
    });
    input.addEventListener('input', function () { fbar.value = input.value; });
    input.addEventListener('blur', function () { if (editing && editing.input === input) commitEdit(); });
  }
  function commitEdit() {
    if (!editing) return;
    var v = editing.input.value, r = editing.r, c = editing.c;
    editing = null;
    var td = tdOf(r, c);
    var inp = td && td.querySelector('.cell-input');
    if (inp) inp.remove();
    if (v !== rawOf(r, c)) setCell(r, c, v);
    render();
  }
  function cancelEdit() {
    if (!editing) return;
    editing = null;
    document.querySelectorAll('.cell-input').forEach(function (el) { el.remove(); });
    render();
  }
  function updateFbar() {
    var rc = rect();
    cellref.textContent = Core.coordName(selA.r, selA.c) +
      ((rc.r1 !== rc.r2 || rc.c1 !== rc.c2) ? ':' + Core.coordName(selF.r, selF.c) : '');
    if (!editing && document.activeElement !== fbar) fbar.value = rawOf(selA.r, selA.c);
  }
  fbar.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); setCell(selA.r, selA.c, fbar.value); select(selA.r + 1, selA.c); }
    else if (e.key === 'Escape') { updateFbar(); fbar.blur(); }
  });
  fbar.addEventListener('focus', function () { if (editing) commitEdit(); fbar.value = rawOf(selA.r, selA.c); });

  /* ═══════════ 查找替换 ═══════════ */
  var findbar = document.getElementById('findbar'),
      fFind = document.getElementById('f-find'), fRepl = document.getElementById('f-repl'),
      fCount = document.getElementById('f-count');
  function openFind(prefill) {
    commitEdit();
    findbar.style.display = 'flex';
    if (prefill) fFind.value = prefill;
    fFind.focus();
    fFind.select();
    updateFindCount();
  }
  function closeFind() { findbar.style.display = 'none'; }
  function escReg(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function sortedCellKeys() {
    var keys = Array.from(cellBlocks.keys()).sort(function (a, b) {
      var p1 = a.split(','), p2 = b.split(',');
      return (+p1[0] - +p2[0]) || (+p1[1] - +p2[1]);
    });
    return keys;
  }
  function findNext() {
    var q = fFind.value;
    if (!q) return;
    var keys = sortedCellKeys();
    var startR = selF.r, startC = selF.c;
    var found = null, idx = -1, total = 0;
    for (var i = 0; i < keys.length; i++) {
      var p = keys[i].split(','), r = +p[0], c = +p[1];
      if (rawOf(r, c).toLowerCase().indexOf(q.toLowerCase()) >= 0) {
        total++;
        if (!found && (r > startR || (r === startR && c > startC))) { found = { r: r, c: c }; idx = total; }
      }
    }
    if (!found && keys.length) {   // 环绕：从头找第一个匹配格（不能拿 keys[0] 冒充，它可能不含关键词）
      for (var j = 0; j < keys.length; j++) {
        var pj = keys[j].split(','), rj = +pj[0], cj = +pj[1];
        if (rawOf(rj, cj).toLowerCase().indexOf(q.toLowerCase()) >= 0) { found = { r: rj, c: cj }; idx = 1; break; }
      }
    }
    if (found) {
      select(found.r, found.c);
      fCount.textContent = idx + ' / ' + total + ' 处';
    } else fCount.textContent = '未找到';
  }
  function replaceOne() {
    var q = fFind.value, rp = fRepl.value;
    if (!q) return;
    var raw = rawOf(selA.r, selA.c);
    if (raw.toLowerCase().indexOf(q.toLowerCase()) >= 0) {
      setCell(selA.r, selA.c, raw.replace(new RegExp(escReg(q), 'i'), rp));
      render();
    }
    findNext();
  }
  function replaceAll() {
    var q = fFind.value, rp = fRepl.value;
    if (!q) return;
    var re = new RegExp(escReg(q), 'gi');
    var n = 0;
    um.capture();
    doc.transact(function () {
      cellBlocks.forEach(function (b, key) {
        var p = key.split(','), r = +p[0], c = +p[1];
        var raw = rawOf(r, c);
        if (raw && raw.toLowerCase().indexOf(q.toLowerCase()) >= 0) {
          setCell(r, c, raw.replace(re, rp));
          n++;
        }
      });
    });
    fCount.textContent = '替换 ' + n + ' 格';
    toast('已替换 ' + n + ' 个单元格');
  }
  document.getElementById('f-next').addEventListener('click', findNext);
  document.getElementById('f-one').addEventListener('click', replaceOne);
  document.getElementById('f-all').addEventListener('click', replaceAll);
  document.getElementById('f-close').addEventListener('click', closeFind);
  fFind.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); findNext(); } });
  fRepl.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); replaceOne(); } });
  function updateFindCount() { fCount.textContent = ''; }

  /* ═══════════ 鼠标交互（选区 / 填充柄 / 行列宽高拖拽） ═══════════ */
  gridEl.addEventListener('mousedown', function (e) {
    if (editing && e.target.classList && e.target.classList.contains('cell-input')) return;
    closeCtxMenu();
    var link = e.target.closest && e.target.closest('a.cell-link');
    if (link) { window.open(link.href, '_blank', 'noopener'); e.preventDefault(); return; }
    var dva = e.target.closest && e.target.closest('.dv-arrow');
    if (dva) { openDvList(); e.preventDefault(); return; }
    var fltBtn = e.target.closest && e.target.closest('.flt');
    if (fltBtn) { openFilter(+fltBtn.dataset.c); e.preventDefault(); return; }
    var rz = e.target.closest && e.target.closest('.rz');
    if (rz) {
      if (rz.classList.contains('rz-col')) {
        resizeDrag = { type: 'col', idx: +rz.dataset.c, x0: e.clientX, w0: getColW(+rz.dataset.c) };
      } else {
        resizeDrag = { type: 'row', idx: +rz.dataset.r, y0: e.clientY, h0: getRowH(+rz.dataset.r) };
      }
      e.preventDefault();
      return;
    }
    var handle = e.target.closest && e.target.closest('.fill-handle');
    if (handle) {
      fillDrag = { src: rect(), preview: null };
      e.preventDefault();
      return;
    }
    var th = e.target.closest('th');
    // 点行/列头 = 选中整行/整列：保持当前视口位置不动（Excel 习惯），绝不把选区末端 scrollIntoView；
    // Shift+表头 = 从当前锚延伸到该行/列（键盘选区模型的鼠标等价）
    if (th && th.classList.contains('rn')) {
      commitEdit();
      if (e.shiftKey) { selF = { r: +th.dataset.r, c: COLS - 1 }; render(); sendCursor(); return; }
      selA = { r: +th.dataset.r, c: selA.c }; selF = { r: +th.dataset.r, c: COLS - 1 }; render(); sendCursor(); return;
    }
    if (th && th.dataset && th.dataset.c != null) {
      commitEdit();
      if (e.shiftKey) { selF = { r: ROWS - 1, c: +th.dataset.c }; render(); sendCursor(); return; }
      selA = { r: selA.r, c: +th.dataset.c }; selF = { r: ROWS - 1, c: +th.dataset.c }; render(); sendCursor(); return;
    }
    if (th) { selectAll(); sendCursor(); return; }
    var td = e.target.closest('td.cell');
    if (!td) return;
    if (e.shiftKey) { selF = { r: clampR(+td.dataset.r), c: clampC(+td.dataset.c) }; render(); e.preventDefault(); return; }
    commitEdit();
    // 右键点击选区内：保留选区（Excel 习惯）；左键或选区外点击才重置
    if (e.button === 2 && inRect(+td.dataset.r, +td.dataset.c, rect())) { e.preventDefault(); return; }
    selA = { r: +td.dataset.r, c: +td.dataset.c };
    selF = { r: selA.r, c: selA.c };
    dragSel = true;
    render();
    e.preventDefault();
  });
  document.addEventListener('mousemove', function (e) {
    if (resizeDrag) {
      if (resizeDrag.type === 'col') {
        var w = Math.max(MIN_COL_W, Math.min(MAX_COL_W, resizeDrag.w0 + e.clientX - resizeDrag.x0));
        if (colEls[resizeDrag.idx]) colEls[resizeDrag.idx].style.width = w + 'px';
        resizeDrag.cur = w;
      } else {
        var h2 = Math.max(MIN_ROW_H, Math.min(MAX_ROW_H, resizeDrag.h0 + e.clientY - resizeDrag.y0));
        if (trEls[resizeDrag.idx]) trEls[resizeDrag.idx].style.height = h2 + 'px';
        resizeDrag.cur = h2;
      }
      return;
    }
    if (dragSel) {
      var td = e.target && e.target.closest ? e.target.closest('td.cell') : null;
      var thr = e.target && e.target.closest ? e.target.closest('th.rn[data-r]') : null;
      var thc = e.target && e.target.closest ? e.target.closest('thead th[data-c]') : null;
      if (td) { selF = { r: clampR(+td.dataset.r), c: clampC(+td.dataset.c) }; scheduleRender(); }
      else if (thr) { selF = { r: clampR(+thr.dataset.r), c: COLS - 1 }; scheduleRender(); }   // 拖过行头 = 延伸到整行
      else if (thc) { selF = { r: ROWS - 1, c: clampC(+thc.dataset.c) }; scheduleRender(); }   // 拖过列头 = 延伸到整列
    } else if (fillDrag) {
      var td2 = e.target && e.target.closest ? e.target.closest('td.cell') : null;
      var prev = null;
      if (td2) {
        var r = +td2.dataset.r, c = +td2.dataset.c, s = fillDrag.src;
        if (r > s.r2) prev = { r1: s.r2 + 1, c1: s.c1, r2: r, c2: s.c2 };
        else if (r < s.r1) prev = { r1: r, c1: s.c1, r2: s.r1 - 1, c2: s.c2 };
        else if (c > s.c2) prev = { r1: s.r1, c1: s.c2 + 1, r2: s.r2, c2: c };
        else if (c < s.c1) prev = { r1: s.r1, c1: c, r2: s.r2, c2: s.c1 - 1 };
      }
      if (JSON.stringify(prev) !== JSON.stringify(fillDrag.preview)) {
        fillDrag.preview = prev;
        scheduleRender();
      }
    }
  });
  document.addEventListener('mouseup', function () {
    if (resizeDrag) {
      var d = resizeDrag;
      resizeDrag = null;
      if (d.cur != null) setMeta(d.type === 'col' ? 'cw' + d.idx : 'rh' + d.idx, d.cur);
      return;
    }
    if (dragSel) { dragSel = false; sendCursor(); }
    if (fillDrag) {
      var p = fillDrag.preview, s = fillDrag.src;
      fillDrag = null;
      if (p && p.r2 >= s.r1 && p.r1 <= s.r2 && p.c2 >= s.c1 && p.c1 <= s.c2) p = null;   // 回拖到源区内取消（完整矩形相交判断，横向拖拽不误杀）
      if (p) {
        um.capture();
        var rowsN = s.r2 - s.r1 + 1, colsN = s.c2 - s.c1 + 1;
        // 纵向拖拽连续数字 → 等差填充序列（Excel 习惯：1,2 拖出 3,4,5；单个数字拖出 1,2,3……）
        var verySeq = p.c1 === s.c1 && p.c2 === s.c2 && p.r1 === s.r2 + 1 && p.r2 >= p.r1;
        var seqInfo = verySeq ? fillSeriesInfo(s, rowsN) : null;
        doc.transact(function () {
          for (var r = p.r1; r <= p.r2; r++) for (var c = p.c1; c <= p.c2; c++) {
            var sr = s.r1 + ((r - s.r1) % rowsN + rowsN) % rowsN;
            var sc = s.c1 + ((c - s.c1) % colsN + colsN) % colsN;
            var val;
            if (seqInfo && seqInfo.cols[c - p.c1]) {
              var base = seqInfo.cols[c - p.c1];
              val = String(base.start + base.step * (r - s.r1));
            } else {
              // 公式按目标与源单元格的差值做相对引用偏移；普通值原样复制
              val = shiftFormula(rawOf(sr, sc), r - sr, c - sc);
            }
            setCell(r, c, val);
          }
        });
        selA = { r: s.r1, c: s.c1 };
        selF = { r: Math.max(s.r2, p.r2), c: Math.max(s.c2, p.c2) };
        if (seqInfo) toast('已按序列填充');
      }
      render();
    }
  });
  gridEl.addEventListener('dblclick', function (e) {
    var fh = e.target.closest && e.target.closest('.fill-handle');
    if (fh) { fillAutoDown(); e.preventDefault(); return; }   // 双击填充柄 = 自动向下填充（Excel 习惯）
    var rz = e.target.closest && e.target.closest('.rz.rz-col');
    if (rz) { autoFitCol(+rz.dataset.c); e.preventDefault(); return; }   // 双击列头右缘 = 自适应列宽（Excel 习惯）
    var td = e.target.closest('td.cell');
    if (!td) return;
    selA = { r: +td.dataset.r, c: +td.dataset.c };
    selF = { r: selA.r, c: selA.c };
    startEdit();
  });
  /* 双击列头边界：该列自适应列宽（全表内容扫描，与右键「自动调整列宽」同算法） */
  function autoFitCol(c) {
    if (!guardEdit()) return;
    commitEdit();
    var maxLen = 0;
    for (var r = 0; r < ROWS; r++) {
      var t = plainText(r, c);
      if (t.length > maxLen) maxLen = t.length;
    }
    setMeta('cw' + c, Math.min(MAX_COL_W, Math.max(MIN_COL_W, Math.ceil(maxLen * 8 + 22))));
    toast('已自适应列宽');
  }
  /* 双击填充柄：按左侧相邻列的数据区末端自动向下填充（左侧无数据则看右侧；
   * 目标区 = 填充源区正下方到基准列最后非空行。序列数字走序列填充，其余复制+公式偏移。 */
  function fillAutoDown() {
    if (!guardEdit()) return;
    commitEdit();
    var s = rect();
    if (s.r2 >= ROWS - 1) { toast('已在最后一行'); return; }
    // 基准列：优先源区左邻列，左邻无数据则右邻
    var baseC = -1;
    if (s.c1 > 0) {
      for (var r0 = s.r1; r0 <= s.r2; r0++) if (rawOf(r0, s.c1 - 1) !== '') { baseC = s.c1 - 1; break; }
    }
    if (baseC < 0 && s.c2 + 1 < COLS) {
      for (var r1 = s.r1; r1 <= s.r2; r1++) if (rawOf(r1, s.c2 + 1) !== '') { baseC = s.c2 + 1; break; }
    }
    if (baseC < 0) { toast('左侧/右侧没有基准数据列，无法自动填充'); return; }
    var endR = s.r1;
    for (var r2 = s.r1; r2 < ROWS; r2++) if (rawOf(r2, baseC) !== '') endR = r2;   // 基准列最后非空行
    if (endR <= s.r2) { toast('基准列数据已在选区之内'); return; }
    // 构造填充目标 = 源区正下方到 endR；数字列走序列填充，其余复制 + 公式偏移
    var target = { r1: s.r2 + 1, r2: endR, c1: s.c1, c2: s.c2 };
    var rowsN = s.r2 - s.r1 + 1;
    var seq = fillSeriesInfo(s, rowsN);
    um.capture();
    doc.transact(function () {
      for (var c = s.c1; c <= s.c2; c++) {
        var si = seq && seq.cols[c - s.c1];
        for (var r = target.r1; r <= target.r2; r++) {
          var v;
          if (si) v = String(si.start + si.step * (r - s.r1));   // 序列延续
          else v = shiftFormula(rawOf(s.r1 + ((r - s.r1) % rowsN), c), r - (s.r1 + ((r - s.r1) % rowsN)), 0);   // 复制+公式偏移
          setCell(r, c, v);
        }
      }
    });
    selA = { r: s.r1, c: s.c1 };
    selF = { r: target.r2, c: s.c2 };
    render();
    toast('已自动填充 ' + (target.r2 - target.r1 + 1) + ' 行' + (seq ? '（数字序列）' : ''));
  }

  /* ═══════════ 键盘 ═══════════ */
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'f' || e.key.toLowerCase() === 'h')) {
      openFind(e.key.toLowerCase() === 'h' ? fFind.value : '');
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape' && findbar.style.display !== 'none') { closeFind(); return; }
    if (editing) return;
    if (!gridFocused()) return;
    var rc = rect();
    if (e.ctrlKey || e.metaKey) {
      var k = e.key.toLowerCase();
      if (k === 'z') { um.undo(); e.preventDefault(); return; }
      if (k === 'y' || (k === 'z' && e.shiftKey)) { um.redo(); e.preventDefault(); return; }
      if (k === 'b') { toggleMark('strong'); e.preventDefault(); return; }
      if (k === 'i') { toggleMark('em'); e.preventDefault(); return; }
      if (k === 'u') { toggleMark('u'); e.preventDefault(); return; }
      if (k === 'a') { selectAll(); e.preventDefault(); return; }
      if (k === 'd') { fillDirection(false); e.preventDefault(); return; }
      if (k === 'r') { fillDirection(true); e.preventDefault(); return; }
      if (k === 'g') { gotoDialog(); e.preventDefault(); return; }
      if (k === 'p') { e.preventDefault(); printSheet(); return; }
      if (e.key === 'ArrowUp') { jumpEdge(-1, 0); e.preventDefault(); return; }
      if (e.key === 'ArrowDown') { jumpEdge(1, 0); e.preventDefault(); return; }
      if (e.key === 'ArrowLeft') { jumpEdge(0, -1); e.preventDefault(); return; }
      if (e.key === 'ArrowRight') { jumpEdge(0, 1); e.preventDefault(); return; }
      if (e.key === 'Home') { select(0, 0); e.preventDefault(); return; }
      if (e.key === 'End') { select(maxDataRow(), maxDataCol()); e.preventDefault(); return; }
      if (e.key === 'Home' && e.shiftKey) { selA = { r: selA.r, c: 0 }; selF = { r: selA.r, c: 0 }; extendTo(0, 0); e.preventDefault(); return; }   // Ctrl+Shift+Home 选区延伸到 A1
      return;
    }
    if (e.altKey && e.key === '=') { autoSum(); e.preventDefault(); return; }
    // 裸 Home/End/PageUp/PageDown（Excel 习惯）
    if (e.key === 'Home') { select(clampR(selA.r), 0); e.preventDefault(); return; }   // 本行 A 列
    if (e.key === 'End') { select(clampR(selA.r), maxDataCol()); e.preventDefault(); return; }   // 本行数据末列
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      var dP = (e.key === 'PageDown' ? 1 : -1) * PAGE_STEP;
      if (e.shiftKey) extendTo(selF.r + dP, selF.c); else select(rc.r1 + dP, selA.c);
      e.preventDefault(); return;
    }
    if (e.key === ' ' || e.code === 'Space') {
      if (e.shiftKey) {   // Shift+Space 选中整行
        commitEdit(); selA = { r: selA.r, c: rc.c1 }; selF = { r: selA.r, c: COLS - 1 }; render(); sendCursor(); e.preventDefault(); return;
      }
      if (e.ctrlKey || e.metaKey) {   // Ctrl+Space 选中整列
        commitEdit(); selA = { r: rc.r1, c: selA.c }; selF = { r: ROWS - 1, c: selA.c }; render(); sendCursor(); e.preventDefault(); return;
      }
    }
    switch (e.key) {
      case 'ArrowUp': e.shiftKey ? extendTo(rc.r1 - 1, selF.c) : select(rc.r1 - 1, selA.c); e.preventDefault(); return;
      case 'ArrowDown': e.shiftKey ? extendTo(rc.r2 + 1, selF.c) : select(rc.r2 + 1, selA.c); e.preventDefault(); return;
      case 'ArrowLeft': e.shiftKey ? extendTo(selF.r, rc.c1 - 1) : select(selA.r, rc.c1 - 1); e.preventDefault(); return;
      case 'ArrowRight': e.shiftKey ? extendTo(selF.r, rc.c2 + 1) : select(selA.r, rc.c2 + 1); e.preventDefault(); return;
      case 'Tab': select(selA.r, rc.c1 + (e.shiftKey ? -1 : 1)); e.preventDefault(); return;
      case 'Enter': select(rc.r1 + (e.shiftKey ? -1 : 1), selA.c); e.preventDefault(); return;
      case 'F2': startEdit(null, true); e.preventDefault(); return;   // F2 = 光标落尾的追加编辑
      case 'Delete': case 'Backspace': clearContent(); e.preventDefault(); return;
      case 'Escape': selF = { r: selA.r, c: selA.c }; render(); return;
    }
    if (e.key.length === 1 && !e.altKey) {
      selA = { r: rc.r1, c: rc.c1 };
      selF = { r: selA.r, c: selA.c };
      startEdit(e.key);
      e.preventDefault();
    }
  });
  /* Ctrl+方向键：跳到数据区边缘（连续空区后下一个有值格） */
  function jumpEdge(dr, dc) {
    var r = selA.r, c = selA.c;
    var cur = rawOf(r, c);
    // 若当前格为空 → 跳到下一个有值；否则跳到连续区边缘
    var step = function (rr, cc) { return rr >= 0 && rr < ROWS && cc >= 0 && cc < COLS && rawOf(rr, cc) !== ''; };
    if (cur !== '') {
      while (step(r + dr, c + dc)) { r += dr; c += dc; }
    } else {
      var nr = r + dr, nc = c + dc;
      while (nr >= 0 && nr < ROWS && nc >= 0 && nc < COLS && rawOf(nr, nc) === '') { nr += dr; nc += dc; }
      r = Math.max(0, Math.min(ROWS - 1, nr)); c = Math.max(0, Math.min(COLS - 1, nc));
    }
    select(r, c);
  }
  /* Ctrl+G 定位对话框 */
  function gotoDialog() {
    openModal('定位单元格', '<div class="mrow"><label>坐标</label><input id="go-ref" placeholder="如 B12 或 A1:C5"></div>' +
      '<div class="mbtns"><button class="btn" id="go-cancel">取消</button><button class="btn primary" id="go-ok">定位</button></div>',
      function (mask, close) {
        var inp = mask.querySelector('#go-ref');
        inp.focus();
        var ok = function () {
          var m = /^([A-Za-z]{1,2})(\d{1,4})(?::([A-Za-z]{1,2})(\d{1,4}))?$/.exec(inp.value.trim());
          if (!m) { toast('坐标格式如 B12 或 A1:C5'); return; }
          var c1 = Core.colIdx(m[1].toUpperCase()), r1 = parseInt(m[2], 10) - 1;
          if (c1 < 0 || c1 >= COLS || r1 < 0 || r1 >= ROWS) { toast('坐标超出当前表格范围'); return; }
          close();
          if (m[3]) {
            var c2 = Core.colIdx(m[3].toUpperCase()), r2 = parseInt(m[4], 10) - 1;
            selA = { r: clampR(r1), c: clampC(c1) }; selF = { r: clampR(r2), c: clampC(c2) };
            select(selA.r, selA.c);
            extendTo(selF.r, selF.c);
          } else select(r1, c1);
        };
        mask.querySelector('#go-ok').addEventListener('click', ok);
        mask.querySelector('#go-cancel').addEventListener('click', close);
        inp.addEventListener('keydown', function (ev) { ev.stopPropagation(); if (ev.key === 'Enter') ok(); });
      });
  }
  /* Alt+= 自动求和：在当前格插入对上方（无则左侧）连续数字区的 SUM 公式 */
  function autoSum() {
    if (!guardEdit()) return;
    var r = selA.r, c = selA.c;
    function sumRange(r1, r2, c1, c2) {
      if (r2 < r1 || c2 < c1) return '';
      return '=SUM(' + Core.coordName(r1, c1) + ':' + Core.coordName(r2, c2) + ')';
    }
    function numCell(rr, cc) {
      if (rr < 0 || cc < 0) return false;
      var raw = rawOf(rr, cc);
      if (raw === '') return false;
      if (raw.charAt(0) === '=') { var v = evalKey(rr + ',' + cc, []); return typeof v === 'number'; }
      return Core.NUM_RE.test(raw.trim());
    }
    // 上方连续数字区（含公式结果）
    var top = r - 1;
    while (numCell(top, c)) top--;
    if (r - 1 >= 0 && numCell(r - 1, c)) {
      var f1 = sumRange(top + 1, r - 1, c, c);
      if (f1) { um.capture(); doc.transact(function () { setCell(r, c, f1); }); render(); toast('已插入 ' + f1); return; }
    }
    // 左侧连续数字区
    var left = c - 1;
    while (numCell(r, left)) left--;
    if (c - 1 >= 0 && numCell(r, c - 1)) {
      var f2 = sumRange(r, r, left + 1, c - 1);
      if (f2) { um.capture(); doc.transact(function () { setCell(r, c, f2); }); render(); toast('已插入 ' + f2); return; }
    }
    // 无连续数字区 → 若右侧/下方有数据，选一整片再求和
    um.capture(); doc.transact(function () { setCell(r, c, '=SUM()'); }); render();
    toast('已插入 SUM，请编辑范围');
  }
  /* Ctrl+End 落点：内容区最后一行/列 */
  function maxDataRow() {
    var m = 0;
    cellBlocks.forEach(function (b, key) {
      if (!doc.alive(b)) return;
      var p = key.split(','), r = +p[0];
      if (rawOf(r, +p[1]) !== '' && r > m) m = r;
    });
    return m;
  }
  function maxDataCol() {
    var m = 0;
    cellBlocks.forEach(function (b, key) {
      if (!doc.alive(b)) return;
      var p = key.split(','), c = +p[1];
      if (rawOf(+p[0], c) !== '' && c > m) m = c;
    });
    return m;
  }

  /* ═══════════ 筛选（列头漏斗 → 值清单勾选；隐藏行为本地视图态，不同步） ═══════════ */
  var fltPanel = document.createElement('div');
  fltPanel.className = 'fltpanel';
  fltPanel.style.display = 'none';
  document.body.appendChild(fltPanel);
  var fltAxis = 'col', fltCol = -1, fltRow = -1, fltDistinct = [], fltTemp = null;

  function fltValCmp(a, b) {
    var na = a !== '' && Core.NUM_RE.test(a), nb = b !== '' && Core.NUM_RE.test(b);
    if (na && nb) return (+a) - (+b);
    if (na) return -1;
    if (nb) return 1;
    if (a === '') return -1;
    if (b === '') return 1;
    return a < b ? -1 : a > b ? 1 : 0;
  }
  /* 数据筛选开关（Excel 习惯）：开启后列头才出现漏斗；关闭时清除所有筛选 */
  function toggleFilterMode() {
    filterMode = !filterMode;
    if (!filterMode) {
      if (filters.size) filters.clear();
      if (rowFilters.size) rowFilters.clear();
    }
    touchActiveView();
    render();
    toast(filterMode ? '已开启筛选：点击列头漏斗 / 工具栏选筛选当前列或当前行' : '已关闭筛选');
  }
  /* 筛选入口菜单（工具栏）：显式选择「筛选当前列」或「筛选当前行」 */
  function openFilterMenu() {
    if (!toolBtns || !toolBtns.filter) return;
    var r = toolBtns.filter.getBoundingClientRect();
    renderMenu(ctxEl, [
      { icon: 'filter', label: '筛选当前列（' + Core.colName(selA.c) + ' 列）…', fn: function () { openFilter(selA.c); } },
      { icon: 'filter', label: '筛选当前行（第 ' + (selA.r + 1) + ' 行）…', fn: function () { openRowFilter(selA.r); } },
      { sep: 1 },
      { icon: 'ok', label: (filterMode ? '关闭' : '开启') + '列头筛选按钮', fn: toggleFilterMode },
      { icon: 'clear', label: '清除所有筛选', fn: clearAllFilters }
    ]);
    ctxEl.style.display = 'block';
    ctxEl.style.left = Math.min(r.left, window.innerWidth - 240) + 'px';
    ctxEl.style.top = Math.min(r.bottom + 4, window.innerHeight - 180) + 'px';
  }
  /* 条件筛选（列 → {op, v1}），与"值列表筛选"（Set）并存 */
  var FLT_OPS = [['contains', '包含'], ['notContains', '不包含'], ['eq', '等于'], ['ne', '不等于'], ['gt', '大于'], ['lt', '小于'], ['ge', '大于等于'], ['le', '小于等于'], ['empty', '为空'], ['notEmpty', '非空']];
  function filterCondPass(txt, val, cond) {
    var op = cond.op, needle = String(cond.v1 == null ? '' : cond.v1).trim();
    var s = String(txt == null ? '' : txt).trim();
    if (op === 'empty') return s === '';
    if (op === 'notEmpty') return s !== '';
    var lower = s.toLowerCase(), nl = needle.toLowerCase();
    if (op === 'contains') return lower.indexOf(nl) >= 0;
    if (op === 'notContains') return lower.indexOf(nl) < 0;
    var aNum = typeof val === 'number', bNum = Core.NUM_RE.test(needle);
    if (aNum && bNum) {
      var a = val, b = parseFloat(needle);
      switch (op) {
        case 'eq': return a === b;
        case 'ne': return a !== b;
        case 'gt': return a > b;
        case 'lt': return a < b;
        case 'ge': return a >= b;
        case 'le': return a <= b;
      }
    }
    if (op === 'eq') return lower === nl;
    if (op === 'ne') return lower !== nl;
    if (op === 'gt') return lower > nl;
    if (op === 'lt') return lower < nl;
    if (op === 'ge') return lower >= nl;
    if (op === 'le') return lower <= nl;
    return true;
  }
  function filterCellValue(r, col) {
    var raw = rawOf(r, col);
    if (raw.charAt(0) === '=') { var v = evalKey(r + ',' + col, []); return { text: plainText(r, col), val: v }; }
    var txt = plainText(r, col);
    return { text: txt, val: Core.NUM_RE.test(raw.trim()) ? parseFloat(raw) : txt };
  }
  function fltCurMap() { return fltAxis === 'col' ? filters : rowFilters; }
  function fltCurKey() { return fltAxis === 'col' ? fltCol : fltRow; }
  function fltCurLabel() {
    return fltAxis === 'col' ? (Core.colName(fltCol) + ' 列') : ('第 ' + (fltRow + 1) + ' 行');
  }
  function fltHiddenCount() {
    return fltAxis === 'col' ? hiddenRows.size : fltHiddenCols.size;
  }
  function fltHiddenUnit() {
    return fltAxis === 'col' ? ' 行' : ' 列';
  }
  /* 打开筛选面板：axis='col' 按列筛选（隐藏行）；axis='row' 按行筛选（隐藏列） */
  function openFilter(col) { openFilterPanel('col', col); }
  function openRowFilter(row) { openFilterPanel('row', row); }
  function openFilterPanel(axis, idx) {
    closeCtxMenu();
    if (!filterMode) filterMode = true;   // 入口顺手开启筛选模式（列头漏斗可见）
    var tEl = gridEl.querySelector('table.sheet');
    if (tEl) tEl.classList.add('filter-mode');
    fltAxis = axis;
    if (axis === 'col') fltCol = idx; else fltRow = idx;
    fltDistinct = [];
    var seen = new Set();
    if (axis === 'col') {
      for (var r = 0; r < ROWS; r++) {
        var t = plainText(r, idx);
        if (!seen.has(t)) { seen.add(t); fltDistinct.push(t); }
      }
    } else {
      for (var c = 0; c < COLS; c++) {
        var t2 = plainText(idx, c);
        if (!seen.has(t2)) { seen.add(t2); fltDistinct.push(t2); }
      }
    }
    fltDistinct.sort(fltValCmp);
    var curFlt = (axis === 'col' ? filters : rowFilters).get(idx);
    fltTemp = new Set((curFlt instanceof Set ? curFlt : seen));   // 未筛选过/条件筛选 → 默认全选
    var curCond = (curFlt && !(curFlt instanceof Set)) ? curFlt : null;
    var title = axis === 'col' ? ('筛选 ' + Core.colName(idx) + ' 列（隐藏行）') : ('筛选 第 ' + (idx + 1) + ' 行（隐藏列）');
    var emptyTxt = axis === 'col' ? '本列没有数据' : '本行没有数据';
    var h = '<div class="fp-head">' + title + '</div>' +
      '<div class="fp-cond"><select class="fp-op">' + opOptions(FLT_OPS, curCond ? curCond.op : 'contains') + '</select>' +
      '<input class="fp-v" placeholder="条件值" value="' + esc(curCond ? (curCond.v1 || '') : '') + '">' +
      '<button class="btn blue" data-act="cond-ok">按条件</button></div><div class="fp-list">';
    fltDistinct.forEach(function (t, i) {
      h += '<label class="fp-item"><input type="checkbox" data-v="' + i + '"' + (fltTemp.has(t) ? ' checked' : '') + '><span>' +
        esc(t === '' ? '(空白)' : (t.length > 24 ? t.slice(0, 24) + '…' : t)) + '</span></label>';
    });
    if (!fltDistinct.length) h += '<div class="fp-empty">' + emptyTxt + '</div>';
    h += '</div><div class="fp-btns">' +
      '<button class="btn" data-act="all">全选</button>' +
      '<button class="btn" data-act="clear">清除筛选</button>' +
      '<button class="btn blue" data-act="ok">确定</button></div>';
    fltPanel.innerHTML = h;
    var anchor = axis === 'col' ? thOfCol(idx) : thOfRow(idx);
    var box = anchor ? anchor.getBoundingClientRect() : { left: 120, bottom: 120 };
    fltPanel.style.display = 'block';
    fltPanel.style.left = Math.max(8, Math.min(box.left, window.innerWidth - 280)) + 'px';
    fltPanel.style.top = Math.min(box.bottom + 4, window.innerHeight - 280) + 'px';
  }
  function closeFilter() { fltPanel.style.display = 'none'; }
  fltPanel.onchange = function (e) {
    var i = e.target && e.target.dataset ? e.target.dataset.v : null;
    if (i == null || !fltDistinct) return;
    var t = fltDistinct[+i];
    if (e.target.checked) fltTemp.add(t); else fltTemp.delete(t);
  };
  fltPanel.onclick = function (e) {
    var b = e.target.closest ? e.target.closest('button') : null;
    if (!b) return;
    var act = b.dataset.act;
    var m = fltCurMap(), key = fltCurKey(), lbl = fltCurLabel();
    if (act === 'all') {
      fltTemp = new Set(fltDistinct);
      fltPanel.querySelectorAll('input[type=checkbox]').forEach(function (cb) { cb.checked = true; });
    } else if (act === 'clear') {
      m.delete(key);
      touchActiveView();
      applyFilters(); closeFilter();
      toast('已清除' + lbl + '筛选');
    } else if (act === 'cond-ok') {
      var opSel = fltPanel.querySelector('.fp-op'), vInp = fltPanel.querySelector('.fp-v');
      var cop = opSel ? opSel.value : 'contains', cv = vInp ? vInp.value.trim() : '';
      if (cop !== 'empty' && cop !== 'notEmpty' && cv === '') { toast('请输入条件值'); return; }
      m.set(key, { op: cop, v1: cv });
      touchActiveView();
      applyFilters(); closeFilter();
      toast('已按条件筛选 ' + lbl + '（隐藏 ' + fltHiddenCount() + fltHiddenUnit() + '）');
    } else if (act === 'ok') {
      // 当前格是条件筛选时，全选列表不代表用户想清除条件 —— 保持原条件不动
      var curKeep = m.get(key);
      if (fltTemp.size >= fltDistinct.length) { if (!(curKeep && !(curKeep instanceof Set))) m.delete(key); }
      else m.set(key, fltTemp);
      touchActiveView();   // 视图 = 筛选+隐藏列+斑马纹+统计行的完整配置
      applyFilters(); closeFilter();
      if (m.has(key)) toast('已筛选 ' + lbl + '（隐藏 ' + fltHiddenCount() + fltHiddenUnit() + '）');
    }
  };
  function clearAllFilters() {
    if (!filters.size && !rowFilters.size) { toast('当前没有筛选'); return; }
    filters.clear();
    rowFilters.clear();
    touchActiveView();
    applyFilters();
    toast('已清除所有筛选');
  }
  /* 依据 filters（列→隐藏行）与 rowFilters（行→隐藏列）重算并应用到 DOM（每次渲染重算） */
  function applyFilters() {
    hiddenRows = new Set();
    if (filters.size) {
      for (var r = 0; r < ROWS; r++) {
        var hide = false;
        filters.forEach(function (allowed, col) {
          if (hide) return;
          if (allowed instanceof Set) {
            if (!allowed.has(plainText(r, col))) hide = true;
          } else if (allowed && allowed.op) {
            var fv = filterCellValue(r, col);
            if (!filterCondPass(fv.text, fv.val, allowed)) hide = true;
          }
        });
        if (hide) hiddenRows.add(r);
      }
    }
    for (var r2 = 0; r2 < ROWS; r2++) {
      if (trEls[r2]) trEls[r2].style.display = hiddenRows.has(r2) ? 'none' : '';
    }
    for (var c = 0; c < COLS; c++) {
      var th = thOfCol(c);
      if (th) th.classList.toggle('flt-on', filters.has(c));
    }
    // 行筛选：按行值隐藏列（与手动隐藏列 hiddenCols 并集生效）
    var newHiddenCols = new Set();
    if (rowFilters.size) {
      for (var cc = 0; cc < COLS; cc++) {
        var hideC = false;
        rowFilters.forEach(function (allowed, row) {
          if (hideC) return;
          if (allowed instanceof Set) {
            if (!allowed.has(plainText(row, cc))) hideC = true;
          } else if (allowed && allowed.op) {
            var fv2 = filterCellValue(row, cc);
            if (!filterCondPass(fv2.text, fv2.val, allowed)) hideC = true;
          }
        });
        if (hideC) newHiddenCols.add(cc);
      }
    }
    var touchedCols = new Set();
    fltHiddenCols.forEach(function (c) { touchedCols.add(c); });
    newHiddenCols.forEach(function (c) { touchedCols.add(c); });
    touchedCols.forEach(function (c) {
      if (hiddenCols.has(c)) return;   // 手动隐藏列由 buildGrid 负责
      var on = newHiddenCols.has(c);
      if (colEls[c]) colEls[c].classList.toggle('c-hid', on);
      var th2 = thOfCol(c);
      if (th2) th2.classList.toggle('c-hid', on);
      for (var rr = 0; rr < ROWS; rr++) {
        var tdc = tdOf(rr, c);
        if (tdc) tdc.classList.toggle('c-hid', on);
      }
      for (var si = 0; si < statEls.length; si++) {
        if (+statEls[si].dataset.sc === c) statEls[si].classList.toggle('c-hid', on);
      }
    });
    fltHiddenCols = newHiddenCols;
  }

  /* ═══════════ 独立视图（个人视图：筛选组合本地保存/切换，不影响协作者） ═══════════ */
  // 注意：cfg.room 可在运行时通过 applyCfg 切换，键名必须动态生成（不能模块加载时固化）
  function viewsLS() { return 'ruisi-sheet-views-' + cfg.room; }
  var activeViewId = null;   // null = 自定义/默认态
  function viewsDb() {
    try {
      var r = JSON.parse(localStorage.getItem(viewsLS()) || '{}');
      return (r && typeof r === 'object' && !Array.isArray(r)) ? r : {};
    } catch (e) { return {}; }
  }
  function saveViewsDb(db) {
    try { localStorage.setItem(viewsLS(), JSON.stringify(db)); } catch (e) {}
  }
  function sheetViews() {
    var list = viewsDb()[sheetNoteId(cfg.room, tabs.list[curSheet])];
    return Array.isArray(list) ? list : [];
  }
  function writeViews(list) {
    var db = viewsDb();
    db[sheetNoteId(cfg.room, tabs.list[curSheet])] = list;
    saveViewsDb(db);
  }
  function saveCurrentView(name) {
    var list = sheetViews();
    var fl = [];
    filters.forEach(function (fltVal, col) {
      fl.push([col, fltVal instanceof Set ? Array.from(fltVal) : fltVal]);
    });
    var v = {
      id: 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4),
      name: name, fmode: filterMode, fl: fl, rf: (function () {
        var rf = [];
        rowFilters.forEach(function (val, row) { rf.push([row, val instanceof Set ? Array.from(val) : val]); });
        return rf;
      })(),
      hiddenCols: Array.from(hiddenCols), zebra: zebraOn, statRow: statRowOn, rowhl: rowHlOn
    };
    list.push(v);
    writeViews(list);
    activeViewId = v.id;
    toast('已保存视图「' + name + '」');
  }
  function applyView(v) {
    filterMode = !!v.fmode;
    filters = new Map((v.fl || []).map(function (p) {
      return [p[0], Array.isArray(p[1]) ? new Set(p[1]) : p[1]];
    }));
    rowFilters = new Map((v.rf || []).map(function (p) {
      return [p[0], Array.isArray(p[1]) ? new Set(p[1]) : p[1]];
    }));
    hiddenCols = new Set(v.hiddenCols || []);
    zebraOn = !!v.zebra;
    try { localStorage.setItem('ruisi-sheet-zebra', zebraOn ? '1' : '0'); } catch (e) {}
    statRowOn = !!v.statRow;
    try { localStorage.setItem('ruisi-sheet-statrow', statRowOn ? '1' : '0'); } catch (e) {}
    if (v.rowhl != null) {
      rowHlOn = !!v.rowhl;
      try { localStorage.setItem('ruisi-sheet-rowhl', rowHlOn ? '1' : '0'); } catch (e) {}
    }
    activeViewId = v.id;
    buildGrid();   // 隐藏列/统计行变化会影响表格结构
    render();
    toast('已切换到视图「' + v.name + '」');
  }
  function restoreDefaultView() {
    filterMode = false;
    filters = new Map();
    rowFilters = new Map();
    hiddenCols = new Set();
    activeViewId = null;
    buildGrid();
    render();
    toast('已恢复默认视图');
  }
  function deleteActiveView() {
    if (!activeViewId) return;
    var name = '';
    sheetViews().forEach(function (v) { if (v.id === activeViewId) name = v.name; });
    writeViews(sheetViews().filter(function (v) { return v.id !== activeViewId; }));
    activeViewId = null;
    toast('已删除视图「' + name + '」');
  }
  /* 新建视图：锚定工具栏按钮的小浮层命名 */
  var viewSavePanel = document.createElement('div');
  viewSavePanel.className = 'fltpanel';
  viewSavePanel.style.display = 'none';
  document.body.appendChild(viewSavePanel);
  function saveViewPrompt() {
    closeCtxMenu();
    // 默认以当前用户名命名（优先取协作面板里正在编辑的名字），重名自动追加序号
    var uname = '';
    try { uname = (iName && iName.value ? iName.value.trim() : '') || (cfg.name || '').trim(); } catch (e) { uname = (cfg.name || '').trim(); }
    if (!uname) uname = '匿名';
    var base = uname + ' 的视图', defName = base, n = 2;
    var used = {};
    sheetViews().forEach(function (v) { if (v && v.name) used[v.name] = 1; });
    while (used[defName]) defName = base + ' ' + (n++);
    viewSavePanel.innerHTML = '<div class="fp-head">新建视图（保存当前筛选组合）</div>' +
      '<input class="vs-input" id="vs-name" placeholder="视图名称" value="' + esc(defName) + '">' +
      '<div class="fp-btns" style="margin-top:8px">' +
      '<button class="btn" id="vs-cancel">取消</button>' +
      '<button class="btn blue" id="vs-ok">保存</button></div>';
    viewSavePanel.style.display = 'block';
    var r = toolBtns.view.getBoundingClientRect();
    viewSavePanel.style.left = Math.min(r.left, window.innerWidth - 250) + 'px';
    viewSavePanel.style.top = (r.bottom + 6) + 'px';
    var inp = document.getElementById('vs-name');
    inp.focus(); inp.select();
    var ok = function () {
      var v = inp.value.trim();
      viewSavePanel.style.display = 'none';
      if (v) saveCurrentView(v);
    };
    document.getElementById('vs-ok').addEventListener('click', ok);
    document.getElementById('vs-cancel').addEventListener('click', function () { viewSavePanel.style.display = 'none'; });
    inp.addEventListener('keydown', function (ev) {
      ev.stopPropagation();
      if (ev.key === 'Enter') ok();
      else if (ev.key === 'Escape') viewSavePanel.style.display = 'none';
    });
  }
  function viewMenuItems() {
    var list = sheetViews();
    var items = [
      { icon: 'view', label: '新建视图（保存当前筛选）…', fn: saveViewPrompt },
      { icon: 'clear', label: '恢复默认视图', fn: restoreDefaultView },
      { sep: 1 },
      { icon: 'ok', label: '斑马纹' + (zebraOn ? '（当前）' : ''), fn: toggleZebra },
      { icon: 'ok', label: '统计行' + (statRowOn ? '（当前）' : ''), fn: toggleStatRow },
      { icon: 'ok', label: '高亮选中行' + (rowHlOn ? '（当前）' : ''), fn: toggleRowHl }
    ];
    if (list.length) items.push({ sep: 1 });
    list.forEach(function (v) {
      items.push({
        icon: v.id === activeViewId ? 'ok' : 'view',
        label: v.name + (v.id === activeViewId ? '（当前）' : ''),
        fn: function () { applyView(v); }
      });
    });
    if (activeViewId) items.push({ sep: 1 }, { icon: 'drow', label: '删除当前视图', fn: deleteActiveView });
    return items;
  }
  function toggleZebra() {
    closeCtxMenu();
    zebraOn = !zebraOn;
    try { localStorage.setItem('ruisi-sheet-zebra', zebraOn ? '1' : '0'); } catch (e) {}
    var tbl = gridEl.querySelector('table.sheet');
    if (tbl) tbl.classList.toggle('zebra', zebraOn);
    touchActiveView();
    toast(zebraOn ? '已开启斑马纹' : '已关闭斑马纹');
  }
  function toggleRowHl() {
    closeCtxMenu();
    rowHlOn = !rowHlOn;
    try { localStorage.setItem('ruisi-sheet-rowhl', rowHlOn ? '1' : '0'); } catch (e) {}
    touchActiveView();
    render();
    toast(rowHlOn ? '已开启高亮选中行' : '已关闭高亮选中行');
  }
  /* 统计行（视图开关）：底部固定行，数值列求和、文本列计数 */
  var statRowOn = false;
  try { statRowOn = localStorage.getItem('ruisi-sheet-statrow') === '1'; } catch (e) {}
  var statEls = [];
  function toggleStatRow() {
    closeCtxMenu();
    statRowOn = !statRowOn;
    try { localStorage.setItem('ruisi-sheet-statrow', statRowOn ? '1' : '0'); } catch (e) {}
    buildGrid();
    render();
    touchActiveView();
    toast(statRowOn ? '已开启统计行（数值列求和 / 文本列计数）' : '已关闭统计行');
  }
  function updateStatRow() {
    if (!statRowOn || !statEls.length) return;
    var sums = [], counts = [];
    for (var c = 0; c < COLS; c++) { sums[c] = 0; counts[c] = 0; }
    cellBlocks.forEach(function (b, key) {
      if (!doc.alive(b)) return;
      var p = key.split(','), r = +p[0], c = +p[1];
      if (hiddenCols.has(c) || rawOf(r, c) === '' || coveredMap.has(key)) return;
      var v = evalKey(key, []);
      if (typeof v === 'number') sums[c] += v;
      else counts[c]++;
    });
    for (var c2 = 0; c2 < COLS; c2++) {
      if (!statEls[c2]) continue;
      if (sums[c2] !== 0) statEls[c2].textContent = Core.fmtNumber(sums[c2], null);
      else if (counts[c2]) statEls[c2].textContent = counts[c2] + ' 项';
      else statEls[c2].textContent = '';
    }
  }
  /* 行级评论（腾讯文档式）：挂在 A 列块 prop 'rc' 上，随排序/删行移动 */
  function rowComments(r) { return blockProp(r, 0, 'rc', null); }
  var rowPanel = null;
  function openRowPanel(r) {
    closeCtxMenu();
    commitEdit();
    if (rowPanel) rowPanel.remove();
    var list = rowComments(r) || [];
    rowPanel = document.createElement('div');
    rowPanel.className = 'fltpanel rowpanel';
    var h = '<div class="fp-head">第 ' + (r + 1) + ' 行评论</div><div class="fp-list" id="rp-list">';
    if (!list.length) h += '<div class="fp-empty">暂无评论</div>';
    list.forEach(function (cm, i) {
      h += '<div class="rp-item"><div class="rp-meta">' + esc(cm.by || '') + ' · ' + esc(cm.ts || '') +
        '<span class="rp-del" data-i="' + i + '" title="删除">✕</span></div><div class="rp-text">' + esc(cm.text) + '</div></div>';
    });
    h += '</div><textarea id="rp-text" placeholder="写下评论，回车提交"></textarea>';
    rowPanel.innerHTML = h;
    document.body.appendChild(rowPanel);
    var td = tdOf(r, 0);
    var box = td ? td.getBoundingClientRect() : { right: 200, top: 100 };
    rowPanel.style.display = 'block';
    rowPanel.style.left = Math.max(8, Math.min(box.right + 8, window.innerWidth - 300)) + 'px';
    rowPanel.style.top = Math.min(box.top, window.innerHeight - 260) + 'px';
    Array.prototype.forEach.call(rowPanel.querySelectorAll('.rp-del'), function (d) {
      d.addEventListener('click', function () {
        var i = +d.dataset.i;
        var cur = rowComments(r) || [];
        cur.splice(i, 1);
        um.capture();
        doc.transact(function () { doc.setProp(ensureBlock(r, 0).id, 'rc', cur.length ? cur : null); });
        render();
        openRowPanel(r);
      });
    });
    var ta = rowPanel.querySelector('#rp-text');
    ta.addEventListener('keydown', function (ev) {
      ev.stopPropagation();
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        var text = ta.value.trim();
        if (!text) return;
        var cur = (rowComments(r) || []).slice();
        cur.push({ by: cfg.name, text: text, ts: new Date().toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) });
        um.capture();
        doc.transact(function () { doc.setProp(ensureBlock(r, 0).id, 'rc', cur); });
        render();
        openRowPanel(r);
      }
    });
    ta.focus();
  }
  function closeRowPanel() { if (rowPanel) { rowPanel.remove(); rowPanel = null; } }

  /* ═══════════ 版本快照（本地手动快照：内容+样式，FIFO 最多 10 份，可整体撤销恢复） ═══════════ */
  // 键名动态生成：cfg.room 可运行时切换（与 viewsLS 同理）
  function snapsLS() { return 'ruisi-sheet-snaps-' + cfg.room; }
  function snapsDb() {
    try {
      var r = JSON.parse(localStorage.getItem(snapsLS()) || '{}');
      return (r && typeof r === 'object' && !Array.isArray(r)) ? r : {};
    } catch (e) { return {}; }
  }
  function saveSnapsDb(db) {
    try { localStorage.setItem(snapsLS(), JSON.stringify(db)); } catch (e) { toast('快照保存失败（可能超出存储配额）'); }
  }
  function sheetSnaps() {
    var list = snapsDb()[sheetNoteId(cfg.room, tabs.list[curSheet])];
    return Array.isArray(list) ? list : [];
  }
  function writeSnaps(list) {
    var db = snapsDb();
    db[sheetNoteId(cfg.room, tabs.list[curSheet])] = list;
    saveSnapsDb(db);
  }
  function takeSnapshot() {
    var cells = {};
    cellBlocks.forEach(function (b, key) {
      if (!doc.alive(b)) return;
      var p = key.split(','), r = +p[0], c = +p[1];
      if (rawOf(r, c) === '' && coveredMap.has(key)) return;
      cells[key] = {
        raw: rawOf(r, c),
        p: {
          align: blockProp(r, c, 'align', ''), color: blockProp(r, c, 'color', ''),
          bg: blockProp(r, c, 'bg', ''), fs: blockProp(r, c, 'fs', 0),
          bd: blockProp(r, c, 'bd', 0), wrap: blockProp(r, c, 'wrap', 0),
          fmt: blockProp(r, c, 'fmt', null), span: blockProp(r, c, 'span', null),
          img: blockProp(r, c, 'img', ''), cmt: blockProp(r, c, 'cmt', '')
        }
      };
      if (c === 0) {
        var rcList = rowComments(r);
        if (rcList && rcList.length) cells[key].rc = rcList;   // 行评论随首格备份
      }
    });
    // meta（列宽/行高/列类型/冻结/数据验证/条件格式/图表/网格尺寸）一并入快照，否则恢复后布局/规则丢失
    var meta = {};
    if (metaBlock && doc.alive(metaBlock) && metaBlock.props) {
      Object.keys(metaBlock.props).forEach(function (k) {
        var v = metaBlock.props[k] && metaBlock.props[k].v;
        if (v == null) return;
        if (isMetaKeyName(k)) meta[k] = v;
      });
    }
    var list = sheetSnaps();
    list.push({
      id: 'k' + Date.now().toString(36),
      name: '快照 ' + new Date().toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }),
      cells: cells,
      meta: meta
    });
    while (list.length > 10) list.shift();   // FIFO
    writeSnaps(list);
    toast('已创建快照（保留最近 10 份）');
  }
  function restoreSnapshot(id) {
    var snap = null;
    sheetSnaps().forEach(function (s) { if (s.id === id) snap = s; });
    if (!snap) return;
    closeCtxMenu();
    um.capture();
    doc.transact(function () {
      // 清空当前表全部块
      cellBlocks.forEach(function (b, key) {
        if (doc.alive(b)) doc.setDel(b.id, 1);
      });
      // 写回快照（同一撤销单元：Ctrl+Z 可整体还原恢复操作）
      Object.keys(snap.cells).forEach(function (key) {
        var e = snap.cells[key], p = key.split(','), r = +p[0], c = +p[1];
        if (r >= ROWS || c >= COLS) return;
        if (e.raw !== '') setCell(r, c, e.raw);
        var b = cellBlocks.get(key);
        if (!b) return;
        var pr = e.p || {};
        if (pr.align) doc.setProp(b.id, 'align', pr.align);
        if (pr.color) doc.setProp(b.id, 'color', pr.color);
        if (pr.bg) doc.setProp(b.id, 'bg', pr.bg);
        if (pr.fs) doc.setProp(b.id, 'fs', pr.fs);
        if (pr.bd) doc.setProp(b.id, 'bd', 1);
        if (pr.wrap) doc.setProp(b.id, 'wrap', 1);
        if (pr.fmt) doc.setProp(b.id, 'fmt', pr.fmt);
        if (pr.span) doc.setProp(b.id, 'span', pr.span);
        if (pr.img) doc.setProp(b.id, 'img', pr.img);
        if (pr.cmt) doc.setProp(b.id, 'cmt', pr.cmt);
        if (e.rc) doc.setProp(b.id, 'rc', e.rc);
      });
      // meta 同一撤销单元内恢复：先清当前值再写回快照值
      var m = ensureMeta();
      Object.keys(m.props || {}).forEach(function (k) {
        if (isMetaKeyName(k)) doc.setProp(m.id, k, null);
      });
      Object.keys(snap.meta || {}).forEach(function (k) {
        if (isMetaKeyName(k)) doc.setProp(m.id, k, snap.meta[k]);
      });
    });
    render();
    toast('已恢复「' + snap.name + '」（Ctrl+Z 可撤销恢复操作）');
  }
  function snapMenuItems() {
    var list = sheetSnaps();
    var items = [{ icon: 'camera', label: '创建快照（当前工作表）…', fn: function () { closeCtxMenu(); takeSnapshot(); } }];
    if (list.length) items.push({ sep: 1 });
    list.slice().reverse().forEach(function (s) {
      items.push({ icon: 'ok', label: s.name, fn: function () { restoreSnapshot(s.id); } });
    });
    return items;
  }
  function openSnapMenu() {
    var r = toolBtns.view.getBoundingClientRect();
    renderMenu(ctxEl, snapMenuItems());
    ctxEl.style.display = 'block';
    ctxEl.style.left = Math.min(r.left, window.innerWidth - 220) + 'px';
    ctxEl.style.top = Math.min(r.bottom + 4, window.innerHeight - ctxEl.offsetHeight - 8) + 'px';
  }
  function openViewMenu() {
    viewSavePanel.style.display = 'none';
    var r = toolBtns.view.getBoundingClientRect();
    renderMenu(ctxEl, viewMenuItems());
    ctxEl.style.display = 'block';
    ctxEl.style.left = Math.min(r.left, window.innerWidth - 200) + 'px';
    ctxEl.style.top = Math.min(r.bottom + 4, window.innerHeight - ctxEl.offsetHeight - 8) + 'px';
  }

  /* ═══════════ 右键菜单（ContextMenu） ═══════════ */
  var ctxEl = document.getElementById('ctxmenu');
  var CTX_ITEMS = [
    { icon: 'copy', label: '复制', key: 'Ctrl+C', fn: function () { doCopy(false); } },
    { icon: 'cut', label: '剪切', key: 'Ctrl+X', fn: function () { doCopy(true); } },
    { icon: 'paste', label: '粘贴', key: 'Ctrl+V', fn: menuPaste },
    { icon: 'copy', label: '仅粘贴数值', fn: pasteValuesOnly },
    { icon: 'paste', label: '仅粘贴格式', fn: pasteFormatOnly },
    { icon: 'paste', label: '转置粘贴', fn: pasteTranspose },
    { sep: 1 },
    { icon: 'sortasc', label: '按本列升序', fn: function () { sortRange(false); } },
    { icon: 'sortdesc', label: '按本列降序', fn: function () { sortRange(true); } },
    { icon: 'sortasc', label: '多关键字段排序…', fn: openSortDialog },
    { icon: 'filter', label: '筛选当前列（' + Core.colName(selA.c) + ' 列）…', fn: function () { openFilter(rect().c1); } },
    { icon: 'filter', label: '筛选当前行（第 ' + (selA.r + 1) + ' 行）…', fn: function () { openRowFilter(rect().r1); } },
    { icon: 'filter', label: '清除所有筛选', fn: clearAllFilters },
    { icon: 'find', label: '查找替换…', key: 'Ctrl+F', fn: function () { openFind(); } },
    { sep: 1 },
    { icon: 'comment', label: '插入 / 编辑批注…', fn: editComment },
    { icon: 'clear', label: '清除批注', fn: clearComment },
    { sep: 1 },
    { icon: 'dv', label: '数据验证…', fn: openDvDialog },
    { icon: 'cf', label: '条件格式…', fn: openCfDialog },
    { icon: 'chart', label: '插入图表…', fn: openChart },
    { icon: 'pivot', label: '数据透视表…', fn: openPivotDialog },
    { icon: 'pivot', label: '刷新透视表', fn: refreshPivot },
    { icon: 'img', label: '在单元格插入图片…', fn: openImagePicker },
    { icon: 'clear', label: '清除单元格图片', fn: clearCellImg },
    { sep: 1 },
    { icon: 'clear', label: '清空内容', key: 'Del', fn: clearContent },
    { icon: 'strike', label: '清除格式', fn: clearFormat },
    { icon: 'merge', label: '合并 / 取消合并', fn: cmdMerge },
    { sep: 1 },
    { icon: 'irow', label: '上方插入一行', fn: function () { insertRow(rect().r1); } },
    { icon: 'drow', label: '下方插入一行', fn: function () { insertRow(rect().r2 + 1); } },
    { icon: 'drow', label: '删除所选行', fn: deleteRows },
    { sep: 1 },
    { icon: 'icol', label: '左侧插入一列', fn: function () { insertCol(rect().c1); } },
    { icon: 'icol', label: '右侧插入一列', fn: function () { insertCol(rect().c2 + 1); } },
    { icon: 'dcol', label: '删除所选列', fn: deleteCols },
    { sep: 1 },
    { icon: 'view', label: '追加行（+50）', fn: appendRows },
    { icon: 'view', label: '追加列（+5）', fn: appendCols },
    { icon: 'download', label: '打印当前工作表…', fn: printSheet },
    { icon: 'view', label: '自动调整列宽', fn: function () { fitSize('fitcol'); } },
    { icon: 'view', label: '自动调整行高', fn: function () { fitSize('fitrow'); } }
  ];
  /* 菜单渲染通用化：右键菜单 / 独立视图菜单共用 */
  function renderMenu(el, items) {
    el.innerHTML = '';
    items.forEach(function (it) {
      if (it.sep) { var s = document.createElement('div'); s.className = 'msep'; el.appendChild(s); return; }
      var mi = document.createElement('div');
      mi.className = 'mi';
      mi.setAttribute('role', 'menuitem');
      mi.innerHTML = icon(it.icon) + '<span>' + esc(it.label) + '</span>' + (it.key ? '<span class="ks">' + it.key + '</span>' : '');
      mi.addEventListener('click', function () { closeCtxMenu(); commitEdit(); it.fn(); });
      el.appendChild(mi);
    });
  }
  renderMenu(ctxEl, CTX_ITEMS);
  gridEl.addEventListener('contextmenu', function (e) {
    var thc = e.target.closest('thead th[data-c]');
    if (thc) {
      e.preventDefault();
      commitEdit();
      renderMenu(ctxEl, colMenuItems(+thc.dataset.c));
      ctxEl.style.display = 'block';
      ctxEl.style.left = Math.min(e.clientX, window.innerWidth - 200) + 'px';
      ctxEl.style.top = Math.min(e.clientY, window.innerHeight - ctxEl.offsetHeight - 8) + 'px';
      return;
    }
    var thr = e.target.closest('th.rn[data-r]');
    if (thr) {
      e.preventDefault();
      commitEdit();
      var rr = +thr.dataset.r;
      renderMenu(ctxEl, [
        { icon: 'filter', label: '筛选当前行（第 ' + (rr + 1) + ' 行）…', fn: function () { openRowFilter(rr); } },
        { icon: 'filter', label: '筛选当前列（' + Core.colName(selA.c) + ' 列）…', fn: function () { openFilter(selA.c); } },
        { sep: 1 },
        { icon: 'comment', label: '行评论…', fn: function () { openRowPanel(rr); } },
        { icon: 'irow', label: '在此行上方插入一行', fn: function () { insertRow(rr); } }
      ]);
      ctxEl.style.display = 'block';
      ctxEl.style.left = Math.min(e.clientX, window.innerWidth - 200) + 'px';
      ctxEl.style.top = Math.min(e.clientY, window.innerHeight - ctxEl.offsetHeight - 8) + 'px';
      return;
    }
    var td = e.target.closest('td.cell');
    if (!td) return;
    e.preventDefault();
    commitEdit();
    if (!inRect(+td.dataset.r, +td.dataset.c, rect())) {
      selA = { r: +td.dataset.r, c: +td.dataset.c };
      selF = { r: selA.r, c: selA.c };
      render();
    }
    ctxEl.style.display = 'block';
    ctxEl.style.left = Math.min(e.clientX, window.innerWidth - 190) + 'px';
    ctxEl.style.top = Math.min(e.clientY, window.innerHeight - ctxEl.offsetHeight - 8) + 'px';
  });
  function closeCtxMenu() { ctxEl.style.display = 'none'; }
  document.addEventListener('mousedown', function (e) {
    if (!ctxEl.contains(e.target)) closeCtxMenu();
    if (colorPop && !colorPop.contains(e.target) && !(colorPopBtn && colorPopBtn.contains(e.target))) closeColorPop();   // 点击色板外/按钮外关闭
    if (rowPanel && !rowPanel.contains(e.target)) closeRowPanel();
    if (fltPanel.style.display !== 'none' && !fltPanel.contains(e.target) && !(e.target.closest && e.target.closest('.flt'))) closeFilter();
    if (dvPanel.style.display !== 'none' && !dvPanel.contains(e.target) && !(e.target.closest && e.target.closest('.dv-arrow'))) closeDvList();
  }, true);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeCtxMenu(); });
  /* —— 菜单粘贴 ——
   * Async Clipboard API（readText）仅在 https/localhost + 授权后可用；
   * file:// 直接打开或权限被拒时弹「Ctrl+V 捕获框」，借 paste 事件完成粘贴（免权限）。 */
  var pasteTrap = null;
  function closePasteTrap() { if (pasteTrap) { pasteTrap.remove(); pasteTrap = null; } }
  function openPasteTrap() {
    closePasteTrap();
    pasteTrap = document.createElement('div');
    pasteTrap.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(15,23,34,.45);display:flex;align-items:center;justify-content:center';
    var card = document.createElement('div');
    card.style.cssText = 'background:#fff;border-radius:10px;padding:18px 20px;box-shadow:0 12px 40px rgba(15,23,34,.25);width:300px;text-align:center;font:13px/1.6 system-ui,sans-serif;color:#24292E';
    card.innerHTML = '<div style="font-weight:600;font-size:14px;margin-bottom:6px">按 Ctrl+V 完成粘贴</div>' +
      '<div style="color:#5A6B7B;margin-bottom:12px">浏览器限制菜单直接读剪贴板，按下快捷键即可写入表格</div>';
    var ta = document.createElement('textarea');
    ta.setAttribute('aria-label', '粘贴捕获区');
    ta.style.cssText = 'position:absolute;opacity:0;width:1px;height:1px;left:-9999px';
    card.appendChild(ta);
    var cancel = document.createElement('button');
    cancel.textContent = '取消（Esc）';
    cancel.style.cssText = 'margin-top:4px;padding:5px 14px;border:1px solid #C9D1D9;border-radius:6px;background:#F6F8FA;cursor:pointer';
    cancel.addEventListener('click', closePasteTrap);
    card.appendChild(cancel);
    pasteTrap.appendChild(card);
    document.body.appendChild(pasteTrap);
    ta.addEventListener('paste', function (e) {
      e.preventDefault();
      var html = '', text = '';
      try { html = (e.clipboardData || window.clipboardData).getData('text/html') || ''; } catch (err) {}
      try { text = (e.clipboardData || window.clipboardData).getData('text/plain') || ''; } catch (err) {}
      closePasteTrap();
      if (html && /<table[\s>]/i.test(html)) {
        var parsed = parseClipboardTable(html);
        if (parsed && parsed.cells.length) { pasteHTMLTable(parsed); return; }   // Excel/WPS 表格带样式
      }
      if (!text) { toast('剪贴板为空'); return; }
      var rows = text.replace(/\r/g, '').split('\n').map(function (l) { return l.split('\t'); });
      if (rows.length && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') rows.pop();
      pasteRows(rows, lastCopied && sameRows(lastCopied.rows, rows) ? lastCopied.src : null);
      toast('已粘贴 ' + rows.length + ' 行');
    });
    ta.addEventListener('keydown', function (e) { if (e.key === 'Escape') closePasteTrap(); });
    pasteTrap.addEventListener('mousedown', function (e) { if (e.target === pasteTrap) closePasteTrap(); });
    setTimeout(function () { if (pasteTrap) ta.focus(); }, 0);   // 必须聚焦可接收 paste 事件的元素
  }
  function menuPaste() {
    if (lastCopied) { pasteRows(lastCopied.rows, lastCopied.src); return; }   // 表内复制的走内部缓冲（带公式偏移）
    if (navigator.clipboard && navigator.clipboard.readText) {
      navigator.clipboard.readText().then(function (t) {
        if (t) {
          var rows = t.replace(/\r/g, '').split('\n').map(function (l) { return l.split('\t'); });
          if (rows.length && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') rows.pop();
          pasteRows(rows, null);
          toast('已粘贴文本（含背景色等样式的表格请用 Ctrl+V 或重新打开菜单再试）');
        } else openPasteTrap();
      }).catch(openPasteTrap);   // file:// / 权限拒绝 → 捕获框兜底
    } else openPasteTrap();
  }

  /* ═══════════ 序列列表下拉（数据验证 type:'list' 的快捷录入） ═══════════ */
  var dvPanel = document.createElement('div');
  dvPanel.className = 'fltpanel';
  dvPanel.style.display = 'none';
  document.body.appendChild(dvPanel);
  function closeDvList() { dvPanel.style.display = 'none'; }
  function updateDvList() {
    var old = gridEl.querySelector('.dv-arrow');
    if (old) old.remove();
    if (editing) return;
    var rule = dvFor(selA.r, selA.c);
    var ct = colTypeOf(selA.c);
    if (!(rule && rule.type === 'list') && !(ct && (ct.type === 'single' || ct.type === 'multi' || ct.type === 'member') && (ct.options || []).length)) return;
    var td = tdOf(selA.r, selA.c);
    if (!td) return;
    var a = document.createElement('span');
    a.className = 'dv-arrow';
    a.title = '从列表选择';
    a.innerHTML = icon('down');
    td.appendChild(a);
  }
  function openDvList() {
    var rule = dvFor(selA.r, selA.c);
    var ct = colTypeOf(selA.c);
    var opts, isMulti = false;
    if (ct && (ct.type === 'single' || ct.type === 'multi' || ct.type === 'member') && (ct.options || []).length) {
      opts = ct.options.map(function (o) { return o.t; });
      isMulti = ct.type === 'multi';
    } else if (rule && rule.type === 'list') {
      opts = String(rule.list || '').split(',').map(function (x) { return x.trim(); })
        .filter(function (x) { return x !== ''; });
    } else return;
    if (!opts.length) return;
    var cur = rawOf(selA.r, selA.c);
    var picked = new Set(isMulti ? cur.split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean) : [cur]);
    var h = '<div class="fp-head">选择 ' + Core.coordName(selA.r, selA.c) + ' 的值</div><div class="fp-list">';
    opts.forEach(function (o) {
      var tag = findTag(ct, o);
      var inn = tag ? '<span class="tag" style="background:' + tag.c + ';color:' + tagInk(tag.c) + '">' + esc(o) + '</span>' : esc(o);
      if (isMulti) {
        h += '<label class="fp-item"><input type="checkbox" data-v="' + esc(o) + '"' + (picked.has(o) ? ' checked' : '') + '>' + inn + '</label>';
      } else {
        h += '<div class="fp-item" data-v="' + esc(o) + '">' + inn + '</div>';
      }
    });
    h += '</div>';
    if (isMulti) h += '<div class="fp-btns"><button class="btn blue" data-act="mok">确定</button></div>';
    dvPanel.innerHTML = h;
    var td = tdOf(selA.r, selA.c);
    var box = td ? td.getBoundingClientRect() : { left: 100, bottom: 100 };
    dvPanel.style.display = 'block';
    dvPanel.style.left = Math.max(8, Math.min(box.left, window.innerWidth - 280)) + 'px';
    dvPanel.style.top = Math.min(box.bottom + 2, window.innerHeight - 240) + 'px';
  }
  dvPanel.onclick = function (e) {
    var btn = e.target.closest && e.target.closest('button[data-act="mok"]');
    if (btn) {
      // 多选列：勾选项合并写回
      var picked = [];
      dvPanel.querySelectorAll('input[type=checkbox]:checked').forEach(function (cb) { picked.push(cb.dataset.v); });
      closeDvList();
      setCell(selA.r, selA.c, picked.join(','));
      render();
      return;
    }
    if (e.target.closest && e.target.closest('label.fp-item')) return;   // 多选勾选不关闭面板
    var it = e.target.closest ? e.target.closest('.fp-item') : null;
    if (!it) return;
    var v = it.getAttribute('data-v');
    closeDvList();
    setCell(selA.r, selA.c, v);
    render();
  };

  /* ═══════════ 对话框（Modal） ═══════════ */
  function openModal(title, bodyHTML, onOpen) {
    var mask = document.createElement('div');
    mask.className = 'modal-mask';
    mask.innerHTML = '<div class="modal" role="dialog" aria-label="' + esc(title) + '">' +
      '<div class="mhead">' + esc(title) + '<span class="mclose" title="关闭">×</span></div>' +
      '<div class="mbody">' + bodyHTML + '</div></div>';
    document.body.appendChild(mask);
    function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }
    function close() { mask.remove(); document.removeEventListener('keydown', onKey, true); }
    mask.querySelector('.mclose').addEventListener('click', close);
    mask.addEventListener('mousedown', function (e) { if (e.target === mask) close(); });
    document.addEventListener('keydown', onKey, true);
    if (onOpen) onOpen(mask, close);
    return { mask: mask, close: close };
  }
  var DV_OPS = [
    ['between', '介于'], ['notBetween', '不介于'], ['eq', '等于'],
    ['gt', '大于'], ['lt', '小于'], ['ge', '大于等于'], ['le', '小于等于']
  ];
  var CF_OPS = [['gt', '大于'], ['lt', '小于'], ['ge', '大于等于'], ['le', '小于等于'], ['eq', '等于'], ['ne', '不等于'],
    ['between', '介于'], ['notBetween', '不介于'], ['contains', '包含文本'], ['notContains', '不包含文本'],
    ['begins', '开头是'], ['ends', '结尾是'], ['empty', '为空'], ['notEmpty', '非空']];
  function opOptions(list, cur) {
    return list.map(function (p) {
      return '<option value="' + p[0] + '"' + (p[0] === cur ? ' selected' : '') + '>' + p[1] + '</option>';
    }).join('');
  }
  function removeRuleProps(prefix, rc) {
    Object.keys(metaBlock && metaBlock.props || {}).forEach(function (k) {
      if (k.slice(0, prefix.length) !== prefix) return;
      var u = metaBlock.props[k] && metaBlock.props[k].v;
      if (!u || typeof u !== 'object' || u.r1 == null) return;
      if (u.r1 <= rc.r2 && u.r2 >= rc.r1 && u.c1 <= rc.c2 && u.c2 >= rc.c1) doc.setProp(metaBlock.id, k, null);
    });
  }
  function clearRules(prefix) {
    um.capture();
    doc.transact(function () { removeRuleProps(prefix, rect()); });
    render();
  }

  /* —— 数据验证对话框 —— */
  function openDvDialog() {
    commitEdit();
    closeDvList();
    var rc = rect();
    var cur = dvFor(rc.r1, rc.c1);
    var rangeText = Core.coordName(rc.r1, rc.c1) + ':' + Core.coordName(rc.r2, rc.c2);
    var body =
      '<div class="mrow"><label>范围</label><input readonly value="' + esc(rangeText) + '"></div>' +
      '<div class="mrow"><label>类型</label><select id="dv-type">' +
      '<option value="">不限制</option>' +
      '<option value="num"' + (cur && cur.type === 'num' ? ' selected' : '') + '>数字</option>' +
      '<option value="list"' + (cur && cur.type === 'list' ? ' selected' : '') + '>序列列表</option>' +
      '<option value="len"' + (cur && cur.type === 'len' ? ' selected' : '') + '>文本长度</option></select></div>' +
      '<div class="mrow" id="dv-oprow"><label>运算</label><select id="dv-op">' + opOptions(DV_OPS, cur ? cur.op : 'between') + '</select></div>' +
      '<div class="mrow" id="dv-v1row"><label>值 1</label><input id="dv-v1" value="' + esc(cur ? cur.v1 : '') + '"></div>' +
      '<div class="mrow" id="dv-v2row"><label>值 2</label><input id="dv-v2" value="' + esc(cur ? cur.v2 : '') + '"></div>' +
      '<div class="mrow" id="dv-listrow"><label>列表项</label><input id="dv-list" placeholder="逗号分隔，如：待办,进行中,已完成" value="' + esc(cur && cur.list || '') + '"></div>' +
      '<div class="mrow"><label>出错提示</label><input id="dv-msg" placeholder="留空用默认提示" value="' + esc(cur && cur.msg || '') + '"></div>' +
      '<div class="mbtns"><button class="btn" id="dv-clear">清除本区</button>' +
      '<button class="btn" id="dv-cancel">取消</button>' +
      '<button class="btn primary" id="dv-ok">保存</button></div>';
    openModal('数据验证', body, function (mask, close) {
      var $ = function (id) { return mask.querySelector('#' + id); };
      function refresh() {
        var t = $('dv-type').value, op = $('dv-op').value;
        var isRange = t === 'num' || t === 'len';
        $('dv-oprow').style.display = isRange ? '' : 'none';
        $('dv-v1row').style.display = isRange ? '' : 'none';
        $('dv-v2row').style.display = isRange && op === 'between' ? '' : 'none';
        $('dv-listrow').style.display = t === 'list' ? '' : 'none';
      }
      $('dv-type').addEventListener('change', refresh);
      $('dv-op').addEventListener('change', refresh);
      refresh();
      $('dv-cancel').addEventListener('click', close);
      $('dv-clear').addEventListener('click', function () { close(); clearRules('dv'); toast('已清除本区数据验证'); });
      $('dv-ok').addEventListener('click', function () {
        var t = $('dv-type').value;
        um.capture();
        doc.transact(function () {
          removeRuleProps('dv', rc);
          if (t) doc.setProp(ensureMeta().id, newRuleId('dv'), {
            r1: rc.r1, c1: rc.c1, r2: rc.r2, c2: rc.c2,
            type: t,
            op: $('dv-op').value,
            v1: $('dv-v1').value.trim(),
            v2: $('dv-v2').value.trim(),
            list: $('dv-list').value.trim(),
            msg: $('dv-msg').value.trim()
          });
        });
        close();
        render();
        toast(t ? '已设置数据验证' : '已清除本区数据验证');
      });
    });
  }

  /* —— 条件格式对话框 —— */
  var CF_KINDS = [['fmt', '条件格式'], ['bar', '数据条'], ['scale', '色阶'], ['icon', '图标集']];
  function cfDesc(e) {
    var u = e.u;
    var kind = u.kind || 'fmt';
    var cond;
    if (kind === 'bar') cond = '数据条';
    else if (kind === 'scale') cond = '色阶（低 → 高）';
    else if (kind === 'icon') cond = '图标集（▲ ● ▼）';
    else {
      var lbl = { gt: '>', lt: '<', ge: '≥', le: '≤', eq: '=', ne: '≠', between: '介于', notBetween: '不介于', contains: '包含', notContains: '不包含', begins: '开头是', ends: '结尾是', empty: '为空', notEmpty: '非空' }[u.op] || u.op;
      var emptyOp = u.op === 'empty' || u.op === 'notEmpty';
      cond = lbl + (emptyOp ? '' : ' ' + (u.op === 'between' || u.op === 'notBetween' ? u.v1 + ' ~ ' + u.v2 : u.v1));
    }
    var chipBg = kind === 'scale' ? (cssColor(u.bg) || 'transparent') : (cssColor(u.bg) || 'transparent');
    return '<span class="cf-chip" style="background:' + esc(chipBg) + ';color:' + esc(cssColor(u.color) || 'inherit') + '">' + esc(cond) + '</span>' +
      '<button class="btn cf-del" data-k="' + esc(e.k) + '">删除</button>';
  }
  function openCfDialog() {
    commitEdit();
    var rc = rect();
    var rangeText = Core.coordName(rc.r1, rc.c1) + ':' + Core.coordName(rc.r2, rc.c2);
    var mine = metaRuleEntries('cf').filter(function (e) {
      var u = e.u;
      return u.r1 <= rc.r2 && u.r2 >= rc.r1 && u.c1 <= rc.c2 && u.c2 >= rc.c1;
    });
    var body =
      '<div class="mrow"><label>范围</label><input readonly value="' + esc(rangeText) + '"></div>' +
      '<div class="mrow"><label>类型</label><select id="cf-kind">' +
      CF_KINDS.map(function (k) { return '<option value="' + k[0] + '">' + k[1] + '</option>'; }).join('') + '</select></div>' +
      '<div class="mrow" id="cf-oprow"><label>条件</label><select id="cf-op">' + opOptions(CF_OPS, 'gt') + '</select></div>' +
      '<div class="mrow" id="cf-v1row"><label>值 1</label><input id="cf-v1" placeholder="数值或文本"></div>' +
      '<div class="mrow" id="cf-v2row"><label>值 2</label><input id="cf-v2"></div>' +
      '<div class="mrow"><label id="cf-bglbl">填充色</label><input type="color" id="cf-bg" value="#FFF3C4"></div>' +
      '<div class="mrow" id="cf-bg2row"><label>高值色</label><input type="color" id="cf-bg2" value="#C9E3F5"></div>' +
      '<div class="mrow"><label>文字色</label><input type="color" id="cf-color" value="#24292E"></div>' +
      '<div class="mrow"><label>加粗</label><input type="checkbox" id="cf-bold" checked></div>' +
      '<div class="mrow"><label>现有规则</label><div id="cf-list" class="cflist">' +
      (mine.length ? mine.map(cfDesc).join('') : '<span class="muted">无</span>') + '</div></div>' +
      '<div class="mbtns"><button class="btn" id="cf-clear">清除本区</button>' +
      '<button class="btn" id="cf-cancel">取消</button>' +
      '<button class="btn primary" id="cf-ok">添加规则</button></div>';
    openModal('条件格式', body, function (mask, close) {
      var $ = function (id) { return mask.querySelector('#' + id); };
      function refresh() {
        var kind = $('cf-kind').value, op = $('cf-op').value;
        var isFmt = kind === 'fmt';
        $('cf-oprow').style.display = isFmt ? '' : 'none';
        $('cf-v1row').style.display = isFmt && op !== 'empty' && op !== 'notEmpty' ? '' : 'none';
        $('cf-v2row').style.display = isFmt && (op === 'between' || op === 'notBetween') ? '' : 'none';
        $('cf-bg2row').style.display = kind === 'scale' ? '' : 'none';
        var bl = { fmt: '填充色', bar: '数据条颜色', scale: '低值色', icon: '（不用）' }[kind];
        $('cf-bglbl').textContent = bl;
        $('cf-bg').parentNode.style.display = kind === 'icon' ? 'none' : '';
        $('cf-bold').parentNode.style.display = isFmt ? '' : 'none';
        $('cf-color').parentNode.style.display = kind === 'icon' ? 'none' : '';
      }
      $('cf-kind').addEventListener('change', refresh);
      $('cf-op').addEventListener('change', refresh);
      refresh();
      $('cf-cancel').addEventListener('click', close);
      $('cf-clear').addEventListener('click', function () { close(); clearRules('cf'); toast('已清除本区条件格式'); });
      mask.addEventListener('click', function (e) {
        var b = e.target.closest ? e.target.closest('.cf-del') : null;
        if (!b) return;
        um.capture();
        doc.transact(function () { doc.setProp(metaBlock.id, b.getAttribute('data-k'), null); });
        render();
        var row = b.closest('.mrule');
        if (row) row.remove();
        toast('已删除规则');
      });
      $('cf-ok').addEventListener('click', function () {
        var kind = $('cf-kind').value;
        var v1 = $('cf-v1').value.trim();
        if (kind === 'fmt' && $('cf-op').value !== 'empty' && $('cf-op').value !== 'notEmpty' && !v1) { toast('请输入条件值'); return; }
        um.capture();
        doc.transact(function () {
          doc.setProp(ensureMeta().id, newRuleId('cf'), {
            r1: rc.r1, c1: rc.c1, r2: rc.r2, c2: rc.c2,
            kind: kind, op: $('cf-op').value, v1: v1, v2: $('cf-v2').value.trim(),
            bg: $('cf-bg').value, bg2: $('cf-bg2').value, color: $('cf-color').value, bold: $('cf-bold').checked
          });
        });
        close();
        render();
        toast('已添加条件格式规则');
      });
    });
  }

  /* ═══════════ 图表（持久化在 meta ch<id>，协作同步；可拖拽/换类型/下载 SVG/PNG） ═══════════ */
  var chartEls = {};   // meta key → 浮层面板 DOM
  function chartValue(r, c) {
    var raw = rawOf(r, c);
    if (raw.charAt(0) === '=') {
      var v = evalKey(r + ',' + c, []);
      return typeof v === 'number' ? v : String(v == null ? '' : v);
    }
    return Core.NUM_RE.test(raw.trim()) ? parseFloat(raw) : raw;
  }
  var CHART_KINDS = [['bar', '柱状图'], ['line', '折线图'], ['area', '面积图'], ['pie', '饼图'], ['doughnut', '环形图'], ['scatter', '散点图']];
  function chartDataFor(u) {
    var rows = [], bx = ruleBox(u);
    if (bx) {
      for (var r = bx.r1; r <= bx.r2; r++) {
        var row = [];
        for (var c = bx.c1; c <= bx.c2; c++) row.push(chartValue(r, c));
        rows.push(row);
      }
    }
    return Core.pickChartData(rows);
  }
  function chartSvgFor(u) {
    var cd = chartDataFor(u);
    if (!cd.cats.length || !cd.series.length) {
      return '<svg xmlns="http://www.w3.org/2000/svg" width="470" height="300"><text x="235" y="150" text-anchor="middle" fill="#5F6672" font-size="13">选区没有可作图的数据</text></svg>';
    }
    return Core.chartSVG(u.kind || 'bar', cd, 470, 300);
  }
  function downloadChart(key) {
    var cur = metaRuleEntries('ch').filter(function (x) { return x.k === key; })[0];
    if (!cur) return;
    var u = cur.u, svg = chartSvgFor(u);
    var base = '图表_' + Core.coordName(u.r1, u.c1) + '_' + Core.coordName(u.r2, u.c2);
    var blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var img = new Image();
    img.onload = function () {
      try {
        var cv = document.createElement('canvas');
        cv.width = 940; cv.height = 600;
        var ctx = cv.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
        ctx.drawImage(img, 0, 0, cv.width, cv.height);
        URL.revokeObjectURL(url);
        cv.toBlob(function (b) {
          if (b) downloadBlob(b, base + '.png');
          else downloadBlob(blob, base + '.svg');
        }, 'image/png');
      } catch (e) { URL.revokeObjectURL(url); downloadBlob(blob, base + '.svg'); }
    };
    img.onerror = function () { URL.revokeObjectURL(url); downloadBlob(blob, base + '.svg'); };
    img.src = url;
  }
  function renderCharts() {
    var entries = (metaBlock && doc.alive(metaBlock)) ? metaRuleEntries('ch') : [];
    var seen = {};
    entries.forEach(function (e) {
      var u = e.u;
      if (!u || typeof u !== 'object') return;
      seen[e.k] = true;
      var el = chartEls[e.k];
      if (!el) {
        el = document.createElement('div');
        el.className = 'chart-panel';
        el.innerHTML =
          '<div class="chart-head"><b>图表</b>' +
          '<select class="chart-kind">' + CHART_KINDS.map(function (k) { return '<option value="' + k[0] + '">' + k[1] + '</option>'; }).join('') + '</select>' +
          '<span class="chart-src"></span>' +
          '<button class="btn chart-dl" title="下载 PNG / SVG">下载</button>' +
          '<span class="chart-close" title="删除图表">×</span></div>' +
          '<div class="chart-body"></div>';
        document.body.appendChild(el);
        chartEls[e.k] = el;
        (function (key, panel) {
          panel.querySelector('.chart-kind').addEventListener('change', function () {
            if (!guardEdit()) return;
            var cur = metaRuleEntries('ch').filter(function (x) { return x.k === key; })[0];
            if (!cur) return;
            var nu = Object.assign({}, cur.u, { kind: this.value });
            um.capture();
            doc.transact(function () { doc.setProp(metaBlock.id, key, nu); });
            renderCharts();
            try { touchActiveView(); } catch (er) {}
          });
          panel.querySelector('.chart-close').addEventListener('click', function () {
            if (!guardEdit()) return;
            um.capture();
            doc.transact(function () { doc.setProp(metaBlock.id, key, null); });
            panel.remove();
            delete chartEls[key];
            renderCharts();
            toast('已删除图表');
          });
          panel.querySelector('.chart-dl').addEventListener('click', function () { downloadChart(key); });
          panel.querySelector('.chart-head').addEventListener('mousedown', function (e) {
            if (e.target.closest('select,button,.chart-close')) return;
            var box = panel.getBoundingClientRect();
            var ox = e.clientX - box.left, oy = e.clientY - box.top;
            function mv(ev) {
              panel.style.left = Math.max(0, Math.min(ev.clientX - ox, window.innerWidth - 120)) + 'px';
              panel.style.top = Math.max(0, Math.min(ev.clientY - oy, window.innerHeight - 60)) + 'px';
            }
            function up() {
              document.removeEventListener('mousemove', mv);
              document.removeEventListener('mouseup', up);
              if (!guardEdit()) return;
              var cur = metaRuleEntries('ch').filter(function (x) { return x.k === key; })[0];
              if (!cur) return;
              var box2 = panel.getBoundingClientRect();
              var nu = Object.assign({}, cur.u, { x: Math.round(box2.left), y: Math.round(box2.top) });
              um.capture();
              doc.transact(function () { doc.setProp(metaBlock.id, key, nu); });
            }
            document.addEventListener('mousemove', mv);
            document.addEventListener('mouseup', up);
            e.preventDefault();
          });
        })(e.k, el);
      }
      el.style.left = (u.x != null ? u.x : Math.max(8, window.innerWidth - 520)) + 'px';
      el.style.top = (u.y != null ? u.y : 84) + 'px';
      var srcSpan = el.querySelector('.chart-src');
      if (srcSpan) srcSpan.textContent = '数据 ' + Core.coordName(u.r1, u.c1) + ':' + Core.coordName(u.r2, u.c2);
      var sel = el.querySelector('.chart-kind');
      if (sel && sel.value !== (u.kind || 'bar')) sel.value = u.kind || 'bar';
      var body = el.querySelector('.chart-body');
      if (body) body.innerHTML = chartSvgFor(u);
    });
    Object.keys(chartEls).forEach(function (k) {
      if (!seen[k]) { if (chartEls[k]) chartEls[k].remove(); delete chartEls[k]; }
    });
  }
  function openChart() {
    if (!guardEdit()) return;
    commitEdit();
    var rc = rect();
    var cd = chartDataFor({ r1: rc.r1, c1: rc.c1, r2: rc.r2, c2: rc.c2 });
    if (!cd.cats.length || !cd.series.length) { toast('选区没有可作图的数据'); return; }
    var hasNum = cd.series.some(function (s) { return s.data.some(function (v) { return v !== 0; }); });
    if (!hasNum) { toast('选区没有数值'); return; }
    var count = metaRuleEntries('ch').length;
    var u = {
      kind: 'bar', r1: rc.r1, c1: rc.c1, r2: rc.r2, c2: rc.c2,
      x: Math.max(8, window.innerWidth - 520 - (count % 4) * 24), y: 84 + (count % 4) * 24
    };
    um.capture();
    doc.transact(function () { doc.setProp(ensureMeta().id, newRuleId('ch'), u); });
    renderCharts();
    toast('已插入图表（已保存到文档，可拖动 / 切换类型 / 下载）');
  }

  /* ═══════════ 看板视图（腾讯智能表格式：按单选/多选/成员列分组，卡片展示行） ═══════════ */
  var kanbanPanel = null, kanbanPlaced = false;
  function openKanban() {
    commitEdit();
    // 分组字段：优先显式选中的分组列，否则取第一个 single/multi/member 类型列
    var group = kanbanGroupCol >= 0 ? kanbanGroupCol : -1;
    if (group < 0) {
      for (var c = 0; c < COLS; c++) {
        var ct = colTypeOf(c);
        if (ct && (ct.type === 'single' || ct.type === 'multi' || ct.type === 'member')) { group = c; break; }
      }
    }
    var gct = group >= 0 ? colTypeOf(group) : null;
    if (!gct || !(gct.type === 'single' || gct.type === 'multi' || gct.type === 'member')) {
      toast('需要一个单选/多选/成员列作为分组字段（列头右键 → 列设置）');
      return;
    }
    // 数据行：从第 2 行起，跳过整行空白（首行视为表头）
    var lines = [];
    for (var r = 1; r < ROWS; r++) {
      var any = false;
      for (var c2 = 0; c2 < COLS; c2++) if (rawOf(r, c2) !== '') { any = true; break; }
      if (any) lines.push(r);
    }
    if (!kanbanPanel) {
      kanbanPanel = document.createElement('div');
      kanbanPanel.className = 'kb-panel';
      document.body.appendChild(kanbanPanel);
      kanbanPanel.addEventListener('mousedown', function (e) {   // 标题栏拖拽
        if (!e.target.closest('.kb-head') || e.target.tagName === 'SELECT') return;
        var box = kanbanPanel.getBoundingClientRect();
        var ox = e.clientX - box.left, oy = e.clientY - box.top;
        function mv(ev) {
          kanbanPanel.style.left = Math.max(0, Math.min(ev.clientX - ox, window.innerWidth - 160)) + 'px';
          kanbanPanel.style.top = Math.max(0, Math.min(ev.clientY - oy, window.innerHeight - 60)) + 'px';
        }
        function up() { document.removeEventListener('mousemove', mv); document.removeEventListener('mouseup', up); }
        document.addEventListener('mousemove', mv);
        document.addEventListener('mouseup', up);
        e.preventDefault();
      });
      kanbanPanel.addEventListener('dblclick', function (e) {   // 双击卡片 → 定位到该行（面板只建一次，事件委托绑一次）
        var card = e.target.closest('.kb-card');
        if (!card) return;
        var rr = +card.dataset.r;
        select(rr, 0);
        kanbanPanel.style.display = 'none';
      });
    }
    function pillOf(txt) {
      if (!txt) return '';
      var tg = findTag(gct, txt);
      if (!tg) return '<span class="kb-pill">' + esc(txt) + '</span>';
      return '<span class="kb-pill" style="background:' + tg.c + ';color:' + tagInk(tg.c) + '">' + esc(txt) + '</span>';
    }
    // 列名集合（卡片里显示 列名: 值）
    var cols = [];
    for (var cc = 0; cc < COLS; cc++) {
      if (cc === group) continue;
      var empty = true;
      for (var k = 0; k < lines.length; k++) if (rawOf(lines[k], cc) !== '') { empty = false; break; }
      if (!empty) cols.push(cc);
    }
    // 分桶：选项顺序优先，未匹配归「未分组」（无原型对象，防 __proto__ 键污染）
    var buckets = Object.create(null);
    var order = [];
    (gct.options || []).forEach(function (o) { buckets[o.t] = []; order.push(o.t); });
    var un = [];
    lines.forEach(function (rr) {
      var v = plainText(rr, group).trim();
      var keys = gct.type === 'multi' ? v.split(/[,，]/).map(function (x) { return x.trim(); }).filter(Boolean) : [v];
      var placed = false;
      keys.forEach(function (kk) {
        if (kk && Object.prototype.hasOwnProperty.call(buckets, kk)) { buckets[kk].push(rr); placed = true; }
        else if (kk) {
          if (!Object.prototype.hasOwnProperty.call(buckets, kk)) { buckets[kk] = []; order.push(kk); }
          buckets[kk].push(rr); placed = true;
        }
      });
      if (!placed) un.push(rr);
    });
    if (un.length) { buckets['\u0000未分组'] = un; order.push('\u0000未分组'); }
    var html = '<div class="kb-head"><b>看板视图</b>' +
      '<select class="kb-group">' + (function () {
        var o = '';
        for (var c3 = 0; c3 < COLS; c3++) {
          var t = colTypeOf(c3);
          if (t && (t.type === 'single' || t.type === 'multi' || t.type === 'member'))
            o += '<option value="' + c3 + '"' + (c3 === group ? ' selected' : '') + '>按「' + esc(colLabel(c3)) + '」分组</option>';
        }
        return o;
      })() + '</select>' +
      '<span class="kb-count">' + lines.length + ' 张卡片</span>' +
      '<span class="kb-close" title="关闭">×</span></div><div class="kb-cols"></div>';
    kanbanPanel.innerHTML = html;
    var headClose = kanbanPanel.querySelector('.kb-close');
    headClose.addEventListener('click', function () { kanbanPanel.style.display = 'none'; });
    var gsel = kanbanPanel.querySelector('.kb-group');
    gsel.addEventListener('change', function () {
      kanbanGroupCol = +gsel.value;
      openKanban();
    });
    var box = kanbanPanel.querySelector('.kb-cols');
    order.forEach(function (key) {
      var label = key === '\u0000未分组' ? '未分组' : key;
      var arr = buckets[key];
      var colHtml = '<div class="kb-col"><div class="kb-col-head">' + pillOf(label) +
        '<span class="kb-n">' + arr.length + '</span></div><div class="kb-cards">';
      arr.forEach(function (rr) {
        colHtml += '<div class="kb-card" data-r="' + rr + '">';
        // 卡片标题：行首非空文本列（通常是名称/任务）
        var title = '', titleCol = -1;
        for (var t2 = 0; t2 < cols.length; t2++) {
          var tv = plainText(rr, cols[t2]).trim();
          if (tv) { title = tv; titleCol = cols[t2]; break; }
        }
        if (titleCol >= 0) colHtml += '<div class="kb-title">' + esc(title) + '</div>';
        for (var ci = 0; ci < cols.length; ci++) {
          var c4 = cols[ci];
          if (c4 === titleCol) continue;
          var val = plainText(rr, c4).trim();
          if (!val) continue;
          var ct4 = colTypeOf(c4);
          var shown;
          if (ct4 && (ct4.type === 'single' || ct4.type === 'multi' || ct4.type === 'member')) {
            shown = val.split(/[,，]/).filter(function (x) { return x.trim(); }).map(function (x) {
              var tg = findTag(ct4, x.trim());
              return tg ? '<span class="kb-pill" style="background:' + tg.c + ';color:' + tagInk(tg.c) + '">' + esc(x.trim()) + '</span>' : esc(x.trim());
            }).join(' ');
          } else if (ct4 && ct4.type === 'progress') {
            var pct = progressPct(rawOf(rr, c4));
            shown = pct >= 0 ? '<span class="progress" style="display:inline-flex;width:120px;vertical-align:middle"><span class="progress-bar"><span class="progress-fill" style="width:' + pct + '%"></span></span><span>' + pct + '%</span></span>' : esc(val);
          } else {
            shown = '<span class="kb-val">' + esc(val) + '</span>';
          }
          colHtml += '<div class="kb-row"><span class="kb-k">' + esc(colLabel(c4)) + '</span>' + shown + '</div>';
        }
        colHtml += '</div>';
      });
      colHtml += '</div></div>';
      box.insertAdjacentHTML('beforeend', colHtml);
    });
    kanbanPanel.style.display = 'block';
    if (!kanbanPlaced) {   // 首次打开居中定位，之后保留用户拖拽位置
      kanbanPlaced = true;
      kanbanPanel.style.left = Math.max(8, Math.min((window.innerWidth - 760) / 2, window.innerWidth - 440)) + 'px';
      kanbanPanel.style.top = '96px';
    }
  }
  var kanbanGroupCol = -1;

  /* ═══════════ 数据透视表（对话框配置 → 预览 → 插入为新工作表） ═══════════ */
  var PIVOT_AGGS = [['sum', '求和'], ['count', '计数'], ['avg', '平均'], ['max', '最大'], ['min', '最小']];
  function openPivotDialog() {
    commitEdit();
    var rc = rect();
    var rows = [];
    for (var r = rc.r1; r <= rc.r2; r++) {
      var row = [];
      for (var c = rc.c1; c <= rc.c2; c++) row.push(chartValue(r, c));
      rows.push(row);
    }
    if (rows.length < 2) { toast('选区至少需要表头和一行数据'); return; }
    // 第一行全文本 → 表头；否则用列字母当字段名，数据从第一行起
    var headIsText = rows[0].every(function (v) { return v === '' || v == null || !(typeof v === 'number' || Core.NUM_RE.test(String(v).trim())); }) &&
      rows[0].some(function (v) { return v !== '' && v != null; });
    var fields, data;
    if (headIsText) {
      fields = rows[0].map(function (v, i) { return v === '' || v == null ? Core.colName(i) : String(v); });
      data = rows.slice(1);
    } else {
      fields = rows[0].map(function (v, i) { return Core.colName(i); });
      data = rows;
    }
    var fieldOpts = fields.map(function (f, i) { return '<option value="' + i + '">' + esc(f) + '</option>'; }).join('');
    var aggOpts = PIVOT_AGGS.map(function (p) { return '<option value="' + p[0] + '">' + p[1] + '</option>'; }).join('');
    var body =
      '<div class="mrow"><label>范围</label><input readonly value="' +
      esc(Core.coordName(rc.r1, rc.c1) + ':' + Core.coordName(rc.r2, rc.c2) + '（' + data.length + ' 行）') + '"></div>' +
      '<div class="mrow"><label>行字段</label><select id="pv-row">' + fieldOpts + '</select></div>' +
      '<div class="mrow"><label>列字段</label><select id="pv-col"><option value="-1">（无）</option>' + fieldOpts + '</select></div>' +
      '<div class="mrow"><label>值字段</label><select id="pv-val">' + fieldOpts + '</select></div>' +
      '<div class="mrow"><label>汇总方式</label><select id="pv-agg">' + aggOpts + '</select></div>' +
      '<div class="mbtns"><button class="btn" id="pv-gen">生成预览</button>' +
      '<button class="btn" id="pv-cancel">取消</button>' +
      '<button class="btn primary" id="pv-insert" disabled>插入为新工作表</button></div>' +
      '<div id="pv-out" class="pv-out"></div>';
    var cur = null;
    openModal('数据透视表', body, function (mask, close) {
      var $ = function (id) { return mask.querySelector('#' + id); };
      function build() {
        return Core.pivotData(data, fields, {
          row: +$('pv-row').value,
          col: +$('pv-col').value,
          val: +$('pv-val').value,
          agg: $('pv-agg').value
        });
      }
      $('pv-cancel').addEventListener('click', close);
      $('pv-gen').addEventListener('click', function () {
        cur = build();
        var h = '<table class="pv-table">';
        cur.grid.forEach(function (line, ri) {
          h += '<tr>';
          line.forEach(function (v, ci2) {
            var tag = (ri === 0 || ri === cur.grid.length - 1 || ci2 === 0 || ci2 === line.length - 1) ? 'th' : 'td';
            h += '<' + tag + '>' + esc(typeof v === 'number' ? Core.fmtNumber(v, null) : v) + '</' + tag + '>';
          });
          h += '</tr>';
        });
        h += '</table>';
        $('pv-out').innerHTML = h;
        $('pv-insert').disabled = false;
      });
      $('pv-insert').addEventListener('click', function () {
        if (!cur) return;
        var cfgPivot = { row: +$('pv-row').value, col: +$('pv-col').value, val: +$('pv-val').value, agg: $('pv-agg').value };
        var srcTab = tabs.list[curSheet];   // 打开对话框时所在的工作表才是数据源（插入后会新建末尾标签）
        var srcInfo = { r1: rc.r1, c1: rc.c1, r2: rc.r2, c2: rc.c2, cfg: cfgPivot,
          srcTab: srcTab ? srcTab.name : '', srcNote: srcTab ? sheetNoteId(cfg.room, srcTab) : '' };
        close();
        insertPivotSheet(cur.grid, srcInfo);
      });
    });
  }
  /* 把透视结果 grid 写入一张新工作表（表头行与总计行加粗）。
   * 同时把透视配置存到新表 meta pvdata，支持"刷新透视表"（重新从源表聚合）。 */
  function insertPivotSheet(grid, source) {
    if (!guardEdit()) return;
    tabs.list.push({ id: 'p' + Date.now().toString(36), name: '透视表' });
    openSheet(tabs.list.length - 1);
    um.capture();
    doc.transact(function () {
      grid.forEach(function (line, r) {
        line.forEach(function (v, c) {
          var b = ensureBlock(r, c);
          doc.insertString(b, 0, String(v == null ? '' : v));
          if (r === 0 || r === grid.length - 1) {
            doc.format(b, 0, doc.aliveItems(b).length, 'strong', 1);
          }
        });
      });
      if (source) {
        var m = ensureMeta();
        doc.setProp(m.id, 'pvdata', {
          r1: source.r1, c1: source.c1, r2: source.r2, c2: source.c2,
          cfg: source.cfg, srcTab: source.srcTab || '',
          srcNote: source.srcNote || '',
          sheetNote: sheetNoteId(cfg.room, tabs.list[curSheet])
        });
      }
    });
    render();
    toast('透视表已插入到新工作表（右键或工具栏"刷新透视表"可重新聚合）');
  }
  /* 刷新透视表：按 meta pvdata 找到源工作表，重新聚合写入当前透视表 */
  function refreshPivot() {
    if (!guardEdit()) return;
    var pv = metaBlock ? doc.prop(metaBlock, 'pvdata', null) : null;
    if (!pv || !pv.cfg) { toast('当前工作表不是透视表'); return; }
    // 找源工作表（按 srcNote 或名称）
    var srcIdx = -1;
    tabs.list.forEach(function (t, i) {
      if (i === curSheet) return;
      if (sheetNoteId(cfg.room, t) === pv.srcNote || (pv.srcTab && t.name === pv.srcTab)) srcIdx = i;
    });
    if (srcIdx < 0) { toast('找不到透视表源工作表'); return; }
    // 读取源表数据（公式取显示值文本）
    var srcSess = tabDocs.get(sheetNoteId(cfg.room, tabs.list[srcIdx]));
    if (!srcSess) { toast('源工作表未加载'); return; }
    var saved = { doc: doc, values: values, ROWS: ROWS, COLS: COLS, engine: engine };
    doc = srcSess.doc;
    ROWS = sheetDimsOf(doc).rows; COLS = sheetDimsOf(doc).cols;
    var rows;
    try {
      rebuildIndex(); engine = makeEngine(); values = new Map();
      rows = [];
      for (var r = pv.r1; r <= pv.r2; r++) {
        var line = [];
        for (var c = pv.c1; c <= pv.c2; c++) line.push(chartValue(r, c));
        rows.push(line);
      }
    } finally {   // 读取源表抛异常也必须恢复全局会话状态，否则后续编辑写错文档
      doc = saved.doc; values = saved.values; ROWS = saved.ROWS; COLS = saved.COLS; engine = saved.engine;
      rebuildIndex();
    }
    if (!rows.length || !rows[0] || !rows[0].length) { toast('源数据区域为空，无法刷新透视表'); return; }
    var headIsText = rows[0] && rows[0].every(function (v) { return v === '' || v == null || !(typeof v === 'number' || Core.NUM_RE.test(String(v).trim())); });
    var fields = (headIsText ? rows[0] : rows[0]).map(function (v, i) { return String(v == null ? '' : v) || Core.colName(i); });
    var data = headIsText ? rows.slice(1) : rows;
    var grid = Core.pivotData(data, fields, pv.cfg).grid;
    um.capture();
    doc.transact(function () {
      // 清空旧内容（保留样式条带之外的单元格简化处理：按新 grid 覆盖、旧多余格清空）
      cellBlocks.forEach(function (b) {
        if (!doc.alive(b)) return;
        var n = doc.aliveItems(b).length;
        if (n) doc.remove(b, 0, n);
        doc.setProp(b.id, 'span', null);
      });
      grid.forEach(function (ln, rr) {
        ln.forEach(function (v, cc) {
          var b = ensureBlock(rr, cc);
          doc.insertString(b, 0, String(v == null ? '' : v));
          if (rr === 0 || rr === grid.length - 1) doc.format(b, 0, doc.aliveItems(b).length, 'strong', 1);
        });
      });
    });
    render();
    toast('透视表已刷新（' + data.length + ' 行源数据）');
  }

  /* ═══════════ 单元格图片（prop 'img' = dataURL，随块走：排序/行列操作自动跟随） ═══════════ */
  function compressImage(file, cb) {
    var fr = new FileReader();
    fr.onload = function () {
      var im = new Image();
      im.onload = function () {
        var MAX = 480;
        var sc = Math.min(1, MAX / Math.max(im.width, im.height));
        var w = Math.max(1, Math.round(im.width * sc)), h = Math.max(1, Math.round(im.height * sc));
        var cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        var ctx = cv.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(im, 0, 0, w, h);
        cb(cv.toDataURL('image/jpeg', 0.85));
      };
      im.src = fr.result;
    };
    fr.readAsDataURL(file);
  }
  var imgInput = document.createElement('input');
  imgInput.type = 'file';
  imgInput.accept = 'image/*';
  imgInput.style.display = 'none';
  document.body.appendChild(imgInput);
  imgInput.addEventListener('change', function () {
    var f = imgInput.files && imgInput.files[0];
    imgInput.value = '';
    if (!f) return;
    if (f.type && !/^image\//.test(f.type)) { toast('请选择图片文件'); return; }
    var r = selA.r, c = selA.c;
    compressImage(f, function (src) {
      um.capture();
      doc.transact(function () {
        doc.setProp(ensureBlock(r, c).id, 'img', src);
      });
      render();
      toast('已插入图片到 ' + Core.coordName(r, c) + '（行高列宽可拖拽调整显示大小）');
    });
  });
  function openImagePicker() { commitEdit(); imgInput.click(); }
  function clearCellImg() {
    var b = cellBlocks.get(selA.r + ',' + selA.c);
    if (!b || !doc.prop(b, 'img', '')) { toast('该单元格没有图片'); return; }
    um.capture();
    doc.transact(function () { doc.setProp(b.id, 'img', null); });
    render();
    toast('已清除单元格图片');
  }

  /* ═══════════ 导入 / 导出（CSV/TSV/XLSX；导入为新工作表，腾讯文档同款交互） ═══════════ */
  var fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = '.csv,.tsv,.txt,.xlsx';
  fileInput.style.display = 'none';
  document.body.appendChild(fileInput);
  fileInput.addEventListener('change', function () {
    var f = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (!f) return;
    if (!/\.(csv|tsv|txt|xlsx)$/i.test(f.name)) { toast('仅支持 CSV / TSV / TXT / XLSX 文件'); return; }
    if (/\.xlsx$/i.test(f.name)) {
      importXlsxFile(f).catch(function (err) { toast('XLSX 导入失败：' + (err && err.message || err)); });
    } else importDelimFile(f);
  });
  function importCsv() { commitEdit(); fileInput.click(); }
  function importDelimFile(f) {
    var fr = new FileReader();
    fr.onload = function () {
      var parsed = Core.parseCSV(fr.result);
      if (!parsed.rows.length) { toast('文件为空'); return; }
      commitRowsToNewSheet(parsed.rows, f.name.replace(/\.[^.]+$/, '').slice(0, 20) || '导入', parsed.rows.length + ' 行（CSV/TSV）');
    };
    fr.readAsText(f, 'utf-8');
  }
  async function importXlsxFile(f) {
    try {
      var buf = await f.arrayBuffer();
      var sheets = await Core.xlsxToSheets(buf);
      var real = sheets.filter(function (s) { return s.rows.some(function (row) { return row.some(function (v) { return v !== ''; }); }); });
      if (!real.length) { toast('XLSX 中没有数据'); return; }
      commitRowsToNewSheet(real[0].rows, (f.name.replace(/\.xlsx$/i, '').slice(0, 20)) || '导入', real.length + ' 个工作表（XLSX，导入第一个非空表）');
      // 其余表也导入
      for (var i = 1; i < real.length; i++) {
        commitRowsToNewSheet(real[i].rows, (real[i].name || 'Sheet' + (i + 1)).slice(0, 20), 'XLSX');
      }
    } catch (err) {
      toast('XLSX 导入失败：' + err.message);
    }
  }
  function commitRowsToNewSheet(rows, name, srcLabel) {
    tabs.list.push({ id: 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: name });
    openSheet(tabs.list.length - 1);
    // 按导入数据尺寸扩展网格（上限 MAX_ROWS × MAX_COLS），不再截断在 100×26
    var maxCols = 0;
    rows.forEach(function (line) { if (line.length > maxCols) maxCols = line.length; });
    if (rows.length > ROWS || maxCols > COLS) {
      var wasClip = rows.length > MAX_ROWS || maxCols > MAX_COLS;
      growGrid(rows.length, maxCols);
      if (wasClip) toast('数据超过上限，超出 ' + MAX_ROWS + ' 行 / ' + MAX_COLS + ' 列的部分已截断');
    }
    um.capture();
    doc.transact(function () {
      rows.forEach(function (line, i) {
        if (i >= ROWS) return;
        line.forEach(function (v, j) {
          if (j < COLS && v !== '') setCell(i, j, v);
        });
      });
    });
    render();
    toast('已导入 ' + Math.min(rows.length, ROWS) + ' 行到新工作表「' + name + '」（' + srcLabel + '）');
  }
  function collectSheetRows() {
    var maxR = -1, maxC = -1;
    cellBlocks.forEach(function (b, key) {
      if (!doc.alive(b)) return;
      var p = key.split(','), r = +p[0], c = +p[1];
      if (rawOf(r, c) !== '') { if (r > maxR) maxR = r; if (c > maxC) maxC = c; }
    });
    if (maxR < 0) return null;
    var rows = [];
    for (var r = 0; r <= maxR; r++) {
      var line = [];
      for (var c = 0; c <= maxC; c++) line.push(plainText(r, c));
      rows.push(line);
    }
    return rows;
  }
  function downloadBlob(blob, filename) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
  }
  function exportCsv() {
    commitEdit();
    var rows = collectSheetRows();
    if (!rows) { toast('当前工作表没有内容'); return; }
    downloadBlob(new Blob([Core.toCSV(rows)], { type: 'text/csv;charset=utf-8' }), (tabs.list[curSheet].name || '表格') + '.csv');
    toast('已导出当前工作表为 CSV（含 BOM，Excel/WPS 可直接打开）');
  }
  /* 富单元格导出：raw（保留公式）+ 显示值 + 样式/格式 + 合并 + 列宽行高 + 冻结 */
  function collectSheetXlsx() {
    var cells = [], maxR = -1, maxC = -1;
    cellBlocks.forEach(function (b, key) {
      if (!doc.alive(b)) return;
      var p = key.split(','), r = +p[0], c = +p[1];
      var raw = rawOf(r, c);
      var align = blockProp(r, c, 'align', '');
      var color = blockProp(r, c, 'color', '');
      var bg = blockProp(r, c, 'bg', '');
      var fs = blockProp(r, c, 'fs', 0);
      var bd = blockProp(r, c, 'bd', 0);
      var wrap = blockProp(r, c, 'wrap', 0);
      var fmt = blockProp(r, c, 'fmt', null);
      var bold = cellFullyMarked(r, c, 'strong'), italic = cellFullyMarked(r, c, 'em');
      var underline = cellFullyMarked(r, c, 'u'), strike = cellFullyMarked(r, c, 'del');
      var hasStyle = !!(align || color || bg || fs || bd || wrap || bold || italic || underline || strike || fmt);
      if (raw === '' && !hasStyle) return;
      cells.push({
        r: r, c: c, raw: raw, display: plainText(r, c), fmt: fmt,
        style: { bold: bold, italic: italic, underline: underline, strike: strike, color: color, bg: bg, fs: fs, align: align, wrap: !!wrap, border: !!bd }
      });
      if (r > maxR) maxR = r;
      if (c > maxC) maxC = c;
    });
    if (maxR < 0) return null;
    var merges = [];
    mergeMap.forEach(function (v, key) {
      var p = key.split(',');
      merges.push([+p[0], +p[1], v[0], v[1]]);
    });
    var colWidths = {}, rowHeights = {};
    for (var c = 0; c <= maxC; c++) { var w = getColW(c); if (w !== DEF_COL_W) colWidths[c] = w; }
    for (var r = 0; r <= maxR; r++) { var h = getRowH(r); if (h !== DEF_ROW_H) rowHeights[r] = h; }
    var fz = freezeParams();
    return { cells: cells, merges: merges, colWidths: colWidths, rowHeights: rowHeights, freezeRows: fz.rows, freezeCols: fz.cols };
  }
  function pushSheet(sheets, t, i) {
    var rich = collectSheetXlsx();
    if (rich) sheets.push({
      name: (t.name || 'Sheet' + (i + 1)).replace(/[\[\]\:\*\?\/\\]/g, '_'),
      cells: rich.cells, merges: rich.merges, colWidths: rich.colWidths, rowHeights: rich.rowHeights,
      freezeRows: rich.freezeRows, freezeCols: rich.freezeCols
    });
  }
  function exportXlsx() {
    commitEdit();
    // 切表期间有挂起的 rAF 渲染会读到中间全局态，先取消并同步重排
    renderQueued = false;
    var sheets = [], skipped = 0;
    tabs.list.forEach(function (t, i) {
      var sess = tabDocs.get(sheetNoteId(cfg.room, t));
      var saved = null;
      if (sess && i !== curSheet) {
        // 非当前表：临时切到其文档读取内容（含其网格尺寸与独立求值缓存）
        saved = { doc: doc, values: values, ROWS: ROWS, COLS: COLS, engine: engine };
        try {
          var dims = sheetDimsOf(sess.doc);
          doc = sess.doc;
          ROWS = dims.rows; COLS = dims.cols;
          rebuildIndex();
          buildMerges();
          engine = makeEngine();
          values = new Map();
          pushSheet(sheets, t, i);
        } finally {   // 读取该表抛异常也要恢复全局会话，保证继续导出其余表
          doc = saved.doc; values = saved.values; ROWS = saved.ROWS; COLS = saved.COLS; engine = saved.engine;
          rebuildIndex();
          buildMerges();
        }
      } else if (i === curSheet) {
        pushSheet(sheets, t, i);
      } else skipped++;   // 未加载过会话的表：跳过（绝不能拿当前表数据冒充）
    });
    if (!sheets.length) { toast('没有可导出的工作表'); return; }
    var fname = (cfg.room || '表格').replace(/[\[\]\:\*\?\/\\]/g, '_') + '.xlsx';
    downloadBlob(new Blob([Core.buildXlsx(sheets)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), fname);
    toast('已导出 ' + sheets.length + ' 个工作表为 XLSX（保留公式/样式/合并/列宽行高/冻结）' +
      (skipped ? '；' + skipped + ' 个未加载的工作表已跳过' : ''));
    scheduleRender();
  }
  function openExportMenu() {
    var r = toolBtns.export.getBoundingClientRect();
    renderMenu(ctxEl, [
      { icon: 'download', label: '当前工作表 → CSV', fn: exportCsv },
      { icon: 'download', label: '全部工作表 → XLSX', fn: exportXlsx },
      { icon: 'download', label: '打印当前工作表…', fn: printSheet }
    ]);
    ctxEl.style.display = 'block';
    ctxEl.style.left = Math.min(r.left, window.innerWidth - 200) + 'px';
    ctxEl.style.top = Math.min(r.bottom + 4, window.innerHeight - ctxEl.offsetHeight - 8) + 'px';
  }
  /* 打印：构造只含当前表格内容的打印页（新窗口 → 打印） */
  function printSheet() {
    commitEdit();
    var rows = collectSheetRows();
    if (!rows) { toast('当前工作表没有内容'); return; }
    var h = '<!doctype html><html><head><meta charset="utf-8"><title>' + esc(tabs.list[curSheet].name || '表格') + '</title>' +
      '<style>@page{size:A4 landscape;margin:12mm}body{font:12px/1.4 system-ui,sans-serif;color:#24292E}' +
      'table{border-collapse:collapse;width:100%}td,th{border:1px solid #B7BEC7;padding:3px 6px;text-overflow:ellipsis;white-space:nowrap;max-width:220px;overflow:hidden}' +
      'th{background:#F6F8FA;font-weight:600}tr{page-break-inside:avoid}</style></head><body><table>';
    rows.forEach(function (line, r) {
      h += '<tr>' + line.map(function (v, c) {
        var tag = r === 0 ? 'th' : 'td';
        return '<' + tag + '>' + esc(v == null ? '' : String(v)) + '</' + tag + '>';
      }).join('') + '</tr>';
    });
    h += '</table></body></html>';
    var w = window.open('', '_blank');
    if (!w) { toast('请允许弹出窗口后再打印'); return; }
    w.document.write(h);
    w.document.close();
    setTimeout(function () { try { w.focus(); w.print(); } catch (e) {} }, 200);
  }
  /* 自动行高/列宽：按内容长度估算（列按当前选区列；行按当前选区行） */
  function fitSize(which) {
    if (!guardEdit()) return;
    commitEdit();
    var rc = rect(), m = ensureMeta();
    um.capture();
    doc.transact(function () {
      if (which === 'fitcol') {
        for (var c = rc.c1; c <= rc.c2; c++) {
          var maxLen = 0;
          for (var r = 0; r < ROWS; r++) {
            var t = plainText(r, c);
            if (t.length > maxLen) maxLen = t.length;
          }
          var w = Math.min(MAX_COL_W, Math.max(MIN_COL_W, Math.ceil(maxLen * 8 + 22)));
          doc.setProp(m.id, 'cw' + c, w);
        }
        toast('已按内容自动调整列宽');
      } else {
        for (var r2 = rc.r1; r2 <= rc.r2; r2++) {
          var maxLen2 = 0, wrapped = false;
          for (var c2 = 0; c2 < COLS; c2++) {
            var t2 = plainText(r2, c2);
            if (t2.length > maxLen2) maxLen2 = t2.length;
            if (blockProp(r2, c2, 'wrap', 0)) wrapped = true;
          }
          var lines = wrapped ? Math.max(1, Math.ceil(maxLen2 / 12)) : 1;
          var h = Math.min(MAX_ROW_H, Math.max(MIN_ROW_H, lines * 22 + 4));
          doc.setProp(m.id, 'rh' + r2, h);
        }
        toast('已按内容自动调整行高');
      }
    });
  }

  /* ═══════════ 批注（prop 'cmt'，红色角标 + 悬停气泡） ═══════════ */
  function editComment() {
    var r = selA.r, c = selA.c;
    var t = prompt('批注内容（清空并确定即删除批注）：', blockProp(r, c, 'cmt', ''));
    if (t == null) return;
    commitEdit();
    um.capture();
    doc.transact(function () {
      if (t === '') {
        var b0 = cellBlocks.get(r + ',' + c);
        if (b0) doc.setProp(b0.id, 'cmt', null);
      } else {
        doc.setProp(ensureBlock(r, c).id, 'cmt', t);
      }
    });
    hideCmtPop();
    render();
  }
  function clearComment() {
    var b = cellBlocks.get(selA.r + ',' + selA.c);
    if (!b || !doc.prop(b, 'cmt', '')) { toast('该单元格没有批注'); return; }
    um.capture();
    doc.transact(function () { doc.setProp(b.id, 'cmt', null); });
    hideCmtPop();
    render();
  }
  var cmtPop = null;
  function showCmtPop(td, text) {
    if (!cmtPop) {
      cmtPop = document.createElement('div');
      cmtPop.className = 'cmt-pop';
      document.body.appendChild(cmtPop);
    }
    cmtPop.textContent = text;
    cmtPop.style.display = 'block';
    var box = td.getBoundingClientRect();
    cmtPop.style.left = Math.min(box.right + 6, window.innerWidth - 260) + 'px';
    cmtPop.style.top = Math.min(box.top + 2, window.innerHeight - 70) + 'px';
  }
  function hideCmtPop() { if (cmtPop) cmtPop.style.display = 'none'; }
  gridEl.addEventListener('mouseover', function (e) {
    var td = e.target.closest ? e.target.closest('td.cell') : null;
    if (!td) return;
    var cmt = blockProp(+td.dataset.r, +td.dataset.c, 'cmt', '');
    if (cmt) showCmtPop(td, cmt); else hideCmtPop();
  });
  gridEl.addEventListener('mouseleave', hideCmtPop);

  /* ═══════════ 状态栏（选区统计 + 缩放） ═══════════ */
  var statusbarEl = document.getElementById('statusbar');
  var zoomBadge = null;
  function updateZoomBadge() {
    if (!zoomBadge) {
      zoomBadge = document.createElement('span');
      zoomBadge.className = 'zoom-badge';
      zoomBadge.title = 'Ctrl+滚轮 调整缩放';
      zoomBadge.style.cssText = 'margin-left:auto;cursor:default;opacity:.75;user-select:none';
      statusbarEl.appendChild(zoomBadge);
    }
    zoomBadge.textContent = Math.round(zoomLevel * 100) + '%';
  }
  function updateStatusbar(rc) {
    // 大选区（如 Ctrl+A / 整列）逐格求值代价高（每次渲染都会调用），只显示格数
    var cellsAll = (rc.r2 - rc.r1 + 1) * (rc.c2 - rc.c1 + 1);
    if (cellsAll > 200) {
      statusbarEl.innerHTML = '<span>选区 <b>' + cellsAll + '</b> 格（选区过大，统计已省略）</span>';
      updateZoomBadge();
      return;
    }
    var sum = 0, cnt = 0, cells = 0;
    var seen = new Set();
    for (var r = rc.r1; r <= rc.r2; r++) {
      for (var c = rc.c1; c <= rc.c2; c++) {
        var key = r + ',' + c;
        if (coveredMap.has(key)) key = coveredMap.get(key);
        if (seen.has(key)) continue;
        seen.add(key);
        cells++;
        var v = evalKey(key, []);
        if (typeof v === 'number') { sum += v; cnt++; }
        else if (typeof v === 'string' && Core.NUM_RE.test(v.trim())) { sum += parseFloat(v); cnt++; }
      }
    }
    var h = '<span>选区 <b>' + cells + '</b> 格</span>';
    if (cnt > 0) {
      h += '<span>求和 <b>' + Core.fmtNumber(sum, null) + '</b></span>';
      h += '<span>平均 <b>' + Core.fmtNumber(sum / cnt, null) + '</b></span>';
      h += '<span>数值 <b>' + cnt + '</b></span>';
    }
    statusbarEl.innerHTML = h;
    updateZoomBadge();
  }

  /* ═══════════ 示例数据 ═══════════ */
  function insertSample() {
    um.capture();
    doc.transact(function () {
      var data = [
        ['商品', '一月', '二月', '合计'],
        ['键盘', 129, 156, '=SUM(B2:C2)'],
        ['鼠标', 89, 74, '=SUM(B3:C3)'],
        ['显示器', 320, 288, '=SUM(B4:C4)'],
        ['合计', '=SUM(B2:B4)', '=SUM(C2:C4)', '=SUM(D2:D4)'],
        [],
        ['平均', '=AVERAGE(B2:B4)', '=AVERAGE(C2:C4)', '=AVERAGE(D2:D4)']
      ];
      for (var r = 0; r < data.length; r++) {
        for (var c = 0; c < data[r].length; c++) {
          var v = data[r][c];
          if (v == null) continue;
          var b = ensureBlock(r, c);
          var n = doc.aliveItems(b).length;
          if (n) doc.remove(b, 0, n);
          doc.insertString(b, 0, String(v));
          if (r === 0) doc.format(b, 0, doc.aliveItems(b).length, 'strong', 1);
        }
      }
      var a1 = cellBlocks.get('0,0');
      doc.setProp(a1.id, 'bg', '#E7F0FA');
      var d1 = ensureBlock(0, 3);
      doc.setProp(d1.id, 'bg', '#E7F0FA');
    });
  }

  /* ═══════════ 轻提示 ═══════════ */
  var toastT = null;
  function toast(msg) {
    var el = document.getElementById('rs-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'rs-toast';
      el.style.cssText = 'position:fixed;left:50%;bottom:44px;transform:translateX(-50%);z-index:99;' +
        'background:#24292E;color:#fff;font-size:12.5px;padding:6px 16px;border-radius:999px;opacity:.92;';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.style.display = 'block';
    clearTimeout(toastT);
    toastT = setTimeout(function () { el.style.display = 'none'; }, 1800);
  }

  /* ═══════════ 协作面板 ═══════════ */
  var iRoom = document.getElementById('i-room'), iName = document.getElementById('i-name'),
      iColor = document.getElementById('i-color'), iUrl = document.getElementById('i-url'),
      btnConn = document.getElementById('btn-conn'), dot = document.getElementById('dot'),
      statusText = document.getElementById('status-text'), peersEl = document.getElementById('peers');
  iRoom.value = cfg.room; iName.value = cfg.name; iColor.value = cfg.color; iUrl.value = cfg.url;
  var connected = false;
  function currentCfg() {
    return {
      url: iUrl.value.trim() || 'ws://localhost:8787/ws',
      room: iRoom.value.trim() || 'demo',
      name: iName.value.trim() || '匿名',
      color: iColor.value
    };
  }
  function applyCfg() {
    var prevRoom = cfg.room;
    var c = currentCfg();
    cfg = c;
    try { localStorage.setItem(LS_CFG, JSON.stringify(c)); } catch (e) {}
    if (sync) { sync.url = c.url; sync.name = c.name; sync.color = c.color; }
    if (c.room !== prevRoom) {   // 换房间 → 重载该房间的标签页并打开上次停留页
      tabs = loadTabs();
      openSheet(Math.min(tabs.cur || 0, tabs.list.length - 1));
    }
  }
  btnConn.addEventListener('click', function () {
    if (!connected) { applyCfg(); wantConn = true; sync.connect(); }
    else { wantConn = false; sync.disconnect(); }
  });
  function connUI(st) {
    dot.className = 'dot ' + st;
    statusText.textContent = st === 'ok' ? '已连接 ' + cfg.room : st === 'busy' ? '连接中…' : st === 'fatal' ? '协议不匹配' : '离线';
    btnConn.textContent = st === 'ok' || st === 'busy' ? '断开' : '连接';
    connected = st === 'ok' || st === 'busy';
    if (st === 'off') { peers = []; renderPeers(); }
    ['i-room', 'i-name', 'i-color', 'i-url'].forEach(function (id2) {
      var el = document.getElementById(id2);
      if (el) el.disabled = connected;
    });
  }
  function renderPeers() {
    var h = '';
    peers.forEach(function (p) {
      h += '<span class="peer" style="background:' + esc(cssColor(p.color) || '#5F6672') + '">' + esc(p.name || p.site.slice(0, 6)) + '</span>';
    });
    peersEl.innerHTML = h;
  }
  function sendCursor() {
    if (sync.status() === 'ok') sync.sendCursor({ r: selA.r, c: selA.c });
  }

  /* ═══════════ 多工作表（每页 = 独立 CRDT 文档：noteId 前缀 sheet-<房间>） ═══════════
   * 标签列表与当前页存 localStorage（按房间隔离）；首个表沿用旧 noteId 兼容历史数据。
   * 会话按 noteId 缓存：切回已打开过的表无需重新拉取，Undo 历史也各自独立。 */
  var LS_TABS = 'ruisi-sheet-tabs';
  var tabs = null, curSheet = 0, wantConn = false;
  var tabDocs = new Map();   // noteId → { doc, sync, um }

  function sheetNoteId(room, s) { return 'sheet-' + room + (s.id === 'main' ? '' : '-' + s.id); }
  function loadTabs() {
    var t = { list: [{ id: 'main', name: 'Sheet1' }], cur: 0 };
    try { Object.assign(t, JSON.parse(localStorage.getItem(LS_TABS + ':' + cfg.room) || '{}')); } catch (e) {}
    if (!Array.isArray(t.list) || !t.list.length) t.list = [{ id: 'main', name: 'Sheet1' }];
    t.list.forEach(function (s) { if (!s.id) s.id = 's' + Math.random().toString(36).slice(2, 8); });
    return t;
  }
  function saveTabs() {
    try { localStorage.setItem(LS_TABS + ':' + cfg.room, JSON.stringify(tabs)); } catch (e) {}
  }
  function makeSession(noteId) {
    var hooks = collabHooks();
    var d, sc, um, sess;
    if (RC && typeof RC.createCollabSession === 'function') {
      // 共用装配层（ruisi-core）：Doc + SyncClient + UndoManager + 钩子注入
      sess = RC.createCollabSession({
        doc: freshDoc(), url: cfg.url, noteId: noteId,
        name: cfg.name, color: cfg.color, autoConnect: false,
        hooks: {
          token: hooks.token, store: hooks.store,
          onSession: function (s) { if (hooks.onSession) { try { hooks.onSession(Object.assign({ room: cfg.room }, s)); } catch (e) {} } }
        }
      });
      d = sess.doc; sc = sess.sync; um = sess.um;
    } else {
      d = freshDoc();
      var scOpts = {
        url: cfg.url, noteId: noteId,
        name: cfg.name, color: cfg.color, autoConnect: false
      };
      // 协作接口：令牌透传给同步客户端（服务端 RS_TOKEN 鉴权）
      if (hooks.token) scOpts.token = hooks.token;
      sc = new RE.SyncClient(d, scOpts);
      // 协作接口：离线日志存储（如 IndexedDBJournal / 服务端离线缓存适配器）
      if (hooks.store && typeof sc.attachStore === 'function') {
        try { sc.attachStore(hooks.store); } catch (e) {}
      }
      um = new RE.UndoManager(d);
      sess = { doc: d, sync: sc, um: um, noteId: noteId };
      // 协作接口：会话创建后通知宿主（权限、版本历史、审计日志、评论线程等）
      if (hooks.onSession) { try { hooks.onSession(Object.assign({ room: cfg.room, noteId: noteId }, sess)); } catch (e) {} }
    }
    d.on('change', function () { d._cellMap = null; scheduleRender(); saveIdThrottled(); });
    sc.on('synced', function () { connected = true; connUI('ok'); });
    sc.on('close', function () { connUI(sc._closed ? 'off' : 'busy'); });
    sc.on('error', function () { connUI('busy'); });
    sc.on('protocol', function (m) { connUI('fatal'); alert('协议不匹配：请升级客户端（服务端需要 ' + (m && m.need) + '）'); });
    sc.on('peers', function (list) { peers = list || []; renderPeers(); scheduleRender(); });
    return sess;
  }
  function openSheet(i) {
    if (i < 0 || i >= tabs.list.length) return;
    saveId();
    if (sync) sync.disconnect();
    curSheet = i;
    tabs.cur = i;
    saveTabs();
    var nid = sheetNoteId(cfg.room, tabs.list[i]);
    var sess = tabDocs.get(nid);
    if (!sess) { sess = makeSession(nid); tabDocs.set(nid, sess); }
    doc = sess.doc; sync = sess.sync; um = sess.um;
    sync.url = cfg.url; sync.name = cfg.name; sync.color = cfg.color;
    // 重置视图状态（筛选是本地视图态，随表切换清空）
    metaBlock = null;
    ROWS = DEF_ROWS; COLS = DEF_COLS;   // 先回默认尺寸，渲染时 syncGridSize 按本表 meta 恢复
    engine = makeEngine();
    cellBlocks = new Map(); values = new Map();
    lastRaw = new Map(); deps = new Map(); rdeps = new Map();
    mergeMap = new Map(); coveredMap = new Map();
    lastSig = null;
    lastHtml = new Map(); lastCls = new Map(); lastCss = new Map(); tdCache = new Map();
    selA = { r: 0, c: 0 }; selF = { r: 0, c: 0 };
    editing = null;
    filters.clear(); rowFilters.clear(); filterMode = false; activeViewId = null; hiddenRows = new Set(); hiddenCols = new Set(); fltHiddenCols = new Set(); closeFilter(); closeRowPanel();
    connected = false;
    connUI('off');
    // 切换工作表：清空旧表的图表面板（新表按自身 meta 重建）
    Object.keys(chartEls).forEach(function (k) { if (chartEls[k]) chartEls[k].remove(); });
    chartEls = {};
    renderTabs();
    render();
    if (wantConn) sync.connect();
  }
  function renderTabs() {
    var h = '';
    tabs.list.forEach(function (s, i) {
      h += '<span class="tab' + (i === curSheet ? ' on' : '') + '" data-i="' + i + '" title="双击重命名">' +
        esc(s.name);
      if (i === curSheet && tabs.list.length > 1) h += '<span class="tab-x" data-x="' + i + '" title="删除工作表">×</span>';
      h += '</span>';
    });
    h += '<span class="tab tab-add" data-add="1" title="新建工作表">＋</span>';
    tabsEl.innerHTML = h;
  }
  function addSheet() {
    tabs.list.push({ id: 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: 'Sheet' + (tabs.list.length + 1) });
    openSheet(tabs.list.length - 1);
    toast('已新建工作表');
  }
  function deleteSheet(i) {
    if (tabs.list.length <= 1) { toast('至少保留一个工作表'); return; }
    if (!confirm('删除工作表「' + tabs.list[i].name + '」？')) return;
    var s = tabs.list.splice(i, 1)[0];
    var sess = tabDocs.get(sheetNoteId(cfg.room, s));
    if (sess && sess.sync) sess.sync.disconnect();
    tabDocs.delete(sheetNoteId(cfg.room, s));
    openSheet(Math.min(curSheet > i ? curSheet - 1 : curSheet, tabs.list.length - 1));
    toast('已删除工作表');
  }
  /* 双击标签 → 原位编辑（WPS/Excel 习惯），Enter/失焦保存，Esc 取消 */
  function startTabRename(el, i) {
    var old = tabs.list[i].name;
    var inp = document.createElement('input');
    inp.className = 'tab-rename';
    inp.value = old;
    inp.maxLength = 40;
    el.textContent = '';
    el.appendChild(inp);
    inp.focus();
    inp.select();
    var done = function (save) {
      if (!inp.isConnected) return;
      var v = inp.value.trim();
      inp.remove();
      if (save && v && v !== old) {
        tabs.list[i].name = v;
        saveTabs();
      }
      renderTabs();
    };
    inp.addEventListener('keydown', function (ev) {
      ev.stopPropagation();   // 防止网格快捷键（Delete 等）抢走
      if (ev.key === 'Enter') done(true);
      else if (ev.key === 'Escape') done(false);
    });
    inp.addEventListener('blur', function () { done(true); });
    inp.addEventListener('mousedown', function (ev) { ev.stopPropagation(); });
    inp.addEventListener('dblclick', function (ev) { ev.stopPropagation(); });
  }
  var tabsEl = document.getElementById('sheettabs');
  tabsEl.addEventListener('click', function (e) {
    if (e.target.closest('.tab-add')) { addSheet(); return; }
    var x = e.target.closest('.tab-x');
    if (x) { deleteSheet(+x.dataset.x); return; }
    var t = e.target.closest('.tab');
    if (t && t.dataset.i != null && +t.dataset.i !== curSheet) openSheet(+t.dataset.i);
  });
  tabsEl.addEventListener('dblclick', function (e) {
    var t = e.target.closest('.tab');
    if (t && t.dataset.i != null) startTabRename(t, +t.dataset.i);
  });

  /* 视图缩放（本地偏好，Ctrl+滚轮，不影响协作文档） */
  var zoomLevel = 1;
  try { zoomLevel = Math.max(0.6, Math.min(1.6, Number(localStorage.getItem('ruisi-sheet-zoom')) || 1)); } catch (e) {}
  function applyZoom() {
    gridEl.style.zoom = zoomLevel;
    try { localStorage.setItem('ruisi-sheet-zoom', String(zoomLevel)); } catch (e) {}
  }
  gridEl.addEventListener('wheel', function (e) {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    zoomLevel = Math.max(0.6, Math.min(1.6, +(zoomLevel + (e.deltaY < 0 ? 0.1 : -0.1)).toFixed(2)));
    applyZoom();
    updateZoomBadge();
    toast('缩放 ' + Math.round(zoomLevel * 100) + '%');
  }, { passive: false });
  applyZoom();

  /* ═══════════ 启动 ═══════════ */
  tabs = loadTabs();
  curSheet = Math.min(tabs.cur || 0, tabs.list.length - 1);
  var saveT = null;
  function saveIdThrottled() { if (!saveT) saveT = setTimeout(function () { saveT = null; saveId(); }, 1500); }
  openSheet(curSheet);
  window.addEventListener('beforeunload', function () { saveId(); if (editing) commitEdit(); });
  if (new URLSearchParams(location.search).get('auto') === '1') { wantConn = true; applyCfg(); sync.connect(); }
    return {
      getDoc: function () { return doc; },
      getSync: function () { return sync; },
      getUndo: function () { return um; },
      switchSheet: openSheet
    };
  }
  return _boot;
}));
