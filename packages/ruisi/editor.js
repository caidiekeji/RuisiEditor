/*!
 * RuisiEditor v3.4.2
 * 编码：UTF-8（无 BOM）。文件含中文注释与提示文案，请勿另存为 GBK/GB2312，
 * 否则中文会全部乱码；HTML 引入时建议 <script src="ruisiedito.JS" charset="utf-8">。
 * 纯 JS 所见即所得 Markdown 编辑器 + 自研 CRDT 实时协作内核，零依赖，UMD（浏览器全局 / CommonJS / AMD）
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * v3.0：L3 —— Web / 桌面互通的实时协作
 * ═══════════════════════════════════════════════════════════════════════════
 *   - 真相从"DOM"换成"CRDT 文档模型"（RuisiEditor.Doc）：DOM 只是视图
 *   - 两层 RGA：块序列（after 锚点）+ 块内字符序列（origin 锚点），锚点即 CRDT 树，前序遍历即线性顺序
 *   - 状态同步：网络传输 Update（带状态向量的块并集），到达顺序无关、重复发送无害
 *   - 删除语义：tombstone，块 / 字符删除都是 LWW 寄存器（带 lamport 戳），永不物理删除
 *   - marks：逐字符 per-key LWW；导出按固定嵌套顺序 strong > em > code > del > link，全端逐字节一致
 *   - move 不改 blockId（反链 / 评论 / 光标不失效）；并发 move LWW；环检测按"断 lamport 小的边"确定裁决
 *   - 撤销：发逆操作，永不回滚；一次 Ctrl+Z 只回滚一个本地事务
 *   - 光标锚定：{ blockId, leftOpId }，不是数字 offset
 *   - 同步协议：hello 握手（protocol 校验）→ diff → update → ack；离线 journal（IndexedDB / 内存）
 *   - awareness（在线状态、对方光标）不进 CRDT：JSON 广播，丢了就丢了
 *
 * v2 的能力全部保留：富文本编辑、表格、输入规则（行首 # / - / 1. / > / - [ ] / ``` 与 ---）、
 * 粘贴、源码模式（Ctrl+/）、撤销/重做、自动保存、Shift+Enter 块内软换行
 *
 * v3.1 修复（数据正确性与协议）
 *   - 本地持久化：快照 + 未确认 update 落盘（IndexedDB / Node 文件），启动只 merge 回放，
 *     不再 fromMarkdown 重建 —— 刷新不再翻倍、同 site 重载不再分叉
 *   - Doc 只创建一次：setValue / 源码模式走 replaceAll 事务，撤销栈与同步连接不会指向旧实例
 *   - 快照 GC 必须以"所有已知 site 都确认"为前提（snapshot(confirmed)），无确认向量时一律不回收
 *   - 视图刷新只重渲染 dirty 块，并在重建前后按块锚点保存/恢复选区
 *   - awareness 真正接通：sendCursor + 服务端 peer/cursor 广播 + 对方光标高亮
 *   - 协议不匹配为终态：提示升级并停止重连
 *
 * v3.2 修复（构造与联机路径，均为实测发现的硬故障）
 *   - 构造函数调用了根本不存在的 this._bind() → 原版一 new 就抛异常、编辑器根本起不来；改为 bindEvents(this)
 *   - 源码模式输入防抖仍在换 Doc 实例（ed.crdt = docFromMarkdown(...)）→ 统一走 replaceAll
 *   - 输入规则把块对象当 blockId 传给 setProp（'undefined:undefined'）→ 传 b.id
 *   - 合并远端 update 触发的 change 会立刻回发同一批数据 → 每次收到都多一个来回，现按 _suppress 抑制
 *   - 并发首连双向播种导致正文翻倍 → 播种资格由服务端裁决（hello 带 first），房间非空时服务端内容为准
 *   - 服务端端口占用时崩溃堆栈无提示、/ws 路径前缀匹配过宽 → 明确提示 + 精确匹配
 *
 * v3.4.2 修复（表格对齐保真）
 *   - 表格分隔行里的显式左对齐 ':---' / ':-' 原先被归成"无标记"，
 *     导出时又统一写成 '---'，于是 | :- | 往返变成 | --- |（逐字节不幂等）。
 *     现区分"显式左对齐"与"无标记"，三者（左/中/右）各自原样还原。
 *
 * v3.4.1 修复（深文档与输入性能，均为实测发现的真瓶颈）
 *   - 深文档爆栈：linearize 的 visit 是递归的，块锚点天然链式，4000 组标题+段落
 *     （8000 块）即 Maximum call stack size exceeded。改为显式栈，遍历序完全等价。
 *     现 10000 组（20000 块）正常。
 *   - 输入卡顿：transact 每次（= 每次按键）都无条件 diff(before)，而 diff 会
 *     cloneBlock 全部块。4000 块文档单次按键白烧 70ms+。改为惰性 getter，
 *     只有真正读 tx.update 的订阅者才付出代价。实测单次输入 74.5ms → 29.4ms。
 *
 * v3.4.0 新增（剪贴板规范化层：补齐"解析 → 规范化 → 插入"这条专业编辑器必备链路）
 *   - 富文本粘贴：读 text/html，正向白名单降级（b/strong、i/em、code、a、h1-h6、
 *     ul/ol/li、blockquote、pre、table、hr、br），保留格式不再退化成纯文本。
 *     危险节点整棵丢弃（script/style/iframe/object/embed/svg/math…），
 *     所有 URL 过 safeUrl，绝不把外部 HTML 塞进 innerHTML；解析不出内容才回落纯文本。
 *   - 硬换行建模为行内原子节点 hardbreak：Markdown 行尾反斜杠、HTML 的 <br> 都归一到它。
 *     此前硬换行与软换行都存成 '\n' 字符，导出时统一写成 '  \n'，
 *     于是 'line1\' round-trip 变成 'line1\\  '（多一个可见反斜杠）。
 *   - 软换行导出改为裸换行：'  \n' 是 GFM 硬换行写法，用在软换行上会让别家渲染器
 *     把同段换行当成硬断开，且 round-trip 不幂等。
 *
 * v3.3.2 修复（外部评估报告的必改项，均先复现再修）
 *   - 源码模式连续输入乱序丢字：rawHighlight 原先在 innerHTML 覆盖之后才取选区，
 *     拿到的是已脱离文档的旧节点，setStart 抛 IndexSizeError 被空 catch 吞掉，
 *     光标被丢回行首 —— 每敲一字插到开头（实测 abcdef 输 123 得 32abcdef1）。
 *     改为覆盖前把选区换算成纯文本偏移，覆盖后遍历文本节点重定位。
 *   - 源码模式的改动不可撤销：退出时 undoManager.clear() 清空了整个撤销栈，
 *     源码里改坏了按 Ctrl+Z 救不回来。改为只切分撤销单元，保留撤销记录。
 *   - Ctrl/⌘+Shift+Z 不是重做：原先与 Ctrl+Z 一起绑成撤销，习惯了重做键位的人
 *     一按就继续删内容。改为重做（与 Word / VSCode / macOS 一致）。
 *   - 有序列表起始编号丢失：classify 不解析 start，`3. c` 往返变 `1. c`。
 *     现建模为块属性 start，导出与渲染的计数器都以它起算，`3.` 保持 `3.`。
 *   - frontmatter 往返损坏：首行 --- 被当成水平线，YAML 元数据被拆成正文段落。
 *     新增块类型 frontmatter：整段原样保存、只读展示、导出逐字符还原（含 ... 收尾）。
 *
 * 快速开始（单机，用法与 v2 完全相同）
 *   <div id="editor"></div>
 *   <script src="ruisiedito.JS"></script>
 *   <script>new RuisiEditor('#editor', { value: '# 你好' });</script>
 *
 * 实时协作（web 端 / 桌面端跑同一份文件，连同一个服务端即可互通）
 *   new RuisiEditor('#editor', {
 *     collab: {
 *       url: 'ws://localhost:8787/ws',   // 同步服务端地址
 *       noteId: 'doc-42',               // 笔记 id
 *       name: '张三', color: '#A8452E',  // awareness 展示信息（可选）
 *       journal: new RuisiEditor.IndexedDBJournal()  // 离线 journal（可选，默认内存）
 *     }
 *   });
 *   服务端参考实现：ruisiedito.server.js（纯 Node，零依赖）；Durable Objects 复用同一份 Doc 逻辑。
 *
 * 配置项（第二参数，全部可选；v2 配置原样可用）
 *   value / toolbar / changeDelay / autosave / uploadImage / onSave   —— 与 v2 相同
 *   site      本端 CRDT site 标识（不传则随机生成）
 *   collab    协作配置 { url, noteId, token, name, color, journal, autoConnect, protocol }
 *             token 会以 Bearer 形式放在 WebSocket 子协议位置（protocols: ['rs.<token>']）
 *
 * 实例方法（v2 API 全部保留）
 *   getValue() setValue(md) getBlocks() insertText(text) onChange(cb)
 *   save(url, extra, method) load(url) exec(cmd) toggleRaw() focus() destroy()
 *   getDoc()                取得底层 RuisiEditor.Doc（CRDT 文档）
 *   connect() disconnect()  手动连接 / 断开协作
 *   getPeers()              当前在线的其他协作者
 *
 * exec 命令：与 v2 相同（bold italic strike code link h quote ul ol task codeblock table hr undo redo raw copy save）
 *
 * 静态成员（供桌面端 / 服务端 / 测试复用同一份内核）
 *   RuisiEditor.Doc            CRDT 文档类：insertBlock setProp moveBlock insertText deleteText
 *                               format merge(diff) diff(sv) stateVector() toMarkdown() snapshot()
 *   RuisiEditor.fromMarkdown(md, site)  Markdown → Doc
 *   RuisiEditor.toMarkdown(doc)         Doc → Markdown（确定性导出）
 *   RuisiEditor.mergeUpdates(a, b)      两个 Update 求并
 *   RuisiEditor.MemoryStore / IndexedDBJournal / IndexedDBStore / NodeFileStore（本地持久化）
 *   RuisiEditor.minVector / vecCovers  状态向量工具（快照 GC 的确认裁决）
 *   RuisiEditor.SyncClient             同步客户端（可脱离编辑器单独使用）
 *   RuisiEditor.PROTOCOL               协议版本（握手校验，不匹配直接拒绝）
 *   RuisiEditor.selfTest()             跑一遍内核属性测试，返回 { ok, failures }
 *
 * 后端接口约定（与 v2 相同）：/api/docs 等接口不变；协作服务端见 ruisiedito.server.js。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else if (typeof define === 'function' && define.amd) define([], function () { return factory(root); });
  else root.RuisiEditor = factory(root);
}(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  /* ================= 协作内核（外部包 ruisi-core，避免与 UI 重复维护） ================= */
  var _RuisiCore = (function () {
    if (typeof require === 'function') {
      try { return require('./core.js'); } catch (e) {}
      try { return require('ruisi-core'); } catch (e2) {}
    }
    if (root && root.RuisiCore) return root.RuisiCore;
    if (typeof globalThis !== 'undefined' && globalThis.RuisiCore) return globalThis.RuisiCore;
    return null;
  })();
  if (!_RuisiCore) throw new Error('RuisiEditor 缺少内核依赖：请先加载 ruisi-core.js（或在 Node 中 require("ruisi-core")）');
  var _k = _RuisiCore.kernel || {};
  var Doc = _RuisiCore.Doc;
  var UndoManager = _RuisiCore.UndoManager;
  var SyncClient = _RuisiCore.SyncClient;
  var MemoryStore = _RuisiCore.MemoryStore;
  var IndexedDBJournal = _RuisiCore.IndexedDBJournal;
  var IndexedDBStore = _RuisiCore.IndexedDBStore;
  var NodeFileStore = _RuisiCore.NodeFileStore;
  var minVector = _RuisiCore.minVector;
  var vecCovers = _RuisiCore.vecCovers;
  var mergeUpdates = _RuisiCore.mergeUpdates;
  var docFromMarkdown = _RuisiCore.fromMarkdown;
  var docToMarkdown = _RuisiCore.toMarkdown;
  var selfTest = _RuisiCore.selfTest;
  var PROTOCOL = _RuisiCore.PROTOCOL;
  var VERSION = _RuisiCore.VERSION;
  // 内核内部工具（编辑器 UI 与 Markdown 导出共用；非公共契约）
  var esc = _k.esc, bidSel = _k.bidSel, cssEsc = _k.cssEsc, safeUrl = _k.safeUrl;
  var randomSite = _k.randomSite, prng = _k.prng, stableStringify = _k.stableStringify;
  var keyOf = _k.keyOf, gid = _k.gid;
  var itemText = _k.itemText, itemVis = _k.itemVis, itemsVis = _k.itemsVis;
  var isAtomItem = _k.isAtomItem, hasMark = _k.hasMark, atomSpanClass = _k.atomSpanClass;
  var itemMd = _k.itemMd, markSig = _k.markSig, blockMd = _k.blockMd;
  var inlineMd = _k.inlineMd, registerInlineKind = _k.registerInlineKind;
  var INLINE_KINDS = _k.INLINE_KINDS;


  /* ================= 常量 ================= */
  // VERSION / PROTOCOL 已在上方从 ruisi-core 取值，不在此重复硬编码，避免包升级后版本号漂移。
  var MARK_ORDER = ['strong', 'em', 'code', 'del', 'link']; // 导出 / 渲染的固定嵌套顺序（外 → 内）

  /* ================= 样式 ================= */
  var CSS_ID = 'ruisi-editor-style';
  var CSS = [
    '.rs-wrap{--rs-paper:#FFFFFF;--rs-ink:#2A2722;--rs-ink2:#6C6455;--rs-ink3:#B0AA9C;',
    '--rs-accent:#A8452E;--rs-accent-soft:rgba(168,69,46,.045);--rs-line:#E8E5DD;',
    '--rs-caret:#3A3733;',
    '--rs-code-bg:#292620;--rs-code-fg:#D8D1C0;',
    '--rs-lh:1.72;--rs-gap:.62em;',   // 行高与段间距：需要更松/更紧只改这两个变量
    'position:relative;max-width:860px;margin:0 auto;padding:12px 24px 28px;',
    'color:var(--rs-ink);background:var(--rs-paper);',
    'font-family:"Noto Serif SC","Songti SC","SimSun",serif;font-size:16px;line-height:var(--rs-lh);',
    '-webkit-font-smoothing:antialiased;box-sizing:border-box}',
    '.rs-wrap *{box-sizing:border-box}',
    '.rs-wrap ::selection{background:rgba(168,69,46,.18)}',
    '.rs-toolbar{display:flex;flex-wrap:wrap;gap:2px;padding:6px 0 10px;margin-bottom:8px;',
    'border-bottom:1px solid var(--rs-line)}',
    '.rs-btn{display:inline-flex;align-items:center;justify-content:center;height:30px;min-width:30px;',
    'padding:0 7px;border:0;background:none;border-radius:6px;cursor:pointer;color:var(--rs-ink2);',
    'transition:background .12s,color .12s}',
    '.rs-btn:hover{background:rgba(42,39,34,.07);color:var(--rs-ink)}',
    '.rs-btn.on{color:var(--rs-accent);background:rgba(168,69,46,.08)}',
    '.rs-ic{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;',
    'stroke-linecap:round;stroke-linejoin:round;display:block}',
    '.rs-sep{width:1px;background:var(--rs-line);margin:2px 6px}',
    '.rs-body{outline:none;min-height:180px;padding-bottom:14px;cursor:text;caret-color:var(--rs-caret,#3A3733)}',
    '.rs-block{position:relative;padding:1px 6px}',
    '.rs-block:empty{min-height:var(--rs-lh)}',
    '.rs-block :is(h1,h2,h3,h4,h5,h6):empty{min-height:1.2em}',
    '.rs-block[data-empty]::before{content:"写点什么…";color:var(--rs-ink3);opacity:.6}',
    '.rs-block+.rs-block{margin-top:.1em}',
    '.rs-block[data-type=p]{margin-bottom:var(--rs-gap)}',
    '.rs-block[data-type=heading]{margin-top:.95em;margin-bottom:.32em}',
    '.rs-block[data-type=li],.rs-block[data-type=task]{margin-bottom:.08em;margin-left:calc(var(--ind,0)*1.5em)}',
    '.rs-block[data-type=quote]{margin:.6em 0}',
    '.rs-block[data-type=code]{margin:.8em 0}',
    '.rs-block[data-type=table]{margin:.72em 0}',
    '.rs-block[data-type=hr]{margin:1.1em 0}',
    '.rs-block h1,.rs-block h2,.rs-block h3,.rs-block h4,.rs-block h5,.rs-block h6{line-height:1.45;margin:0}',
    '.rs-block h1{font-size:1.85em;font-weight:900}',
    '.rs-block h2{font-size:1.48em;font-weight:700}',
    '.rs-block h3{font-size:1.2em;font-weight:700}',
    '.rs-block h4{font-size:1.05em;font-weight:700}',
    '.rs-block[data-type=li]::before,.rs-block[data-type=task]::before{display:inline-block;width:1.7em;',
    'text-align:right;margin-right:.3em;color:var(--rs-ink3)}',
    '.rs-block[data-type=li][data-indent="1"]::before,.rs-block[data-type=task][data-indent="1"]::before{content:"◦"}',
    '.rs-block[data-type=li][data-indent="2"]::before,.rs-block[data-type=task][data-indent="2"]::before{content:"▪"}',
    '.rs-block[data-type=li][data-indent="3"]::before,.rs-block[data-type=task][data-indent="3"]::before{content:"·"}',
    '.rs-block[data-type=li]:not([data-indent])::before,.rs-block[data-type=li][data-indent="0"]::before,',
    '.rs-block[data-type=task]:not([data-indent])::before,.rs-block[data-type=task][data-indent="0"]::before{content:"•"}',
    '.rs-block[data-type=li][data-ordered="1"]::before{content:attr(data-num) ".";color:var(--rs-accent);font-size:.88em}',
    '.rs-block[data-type=task][data-ordered="1"]::before{content:none}',
    '.rs-cb{display:inline-block;width:1em;height:1em;border:1.5px solid var(--rs-ink3);border-radius:3px;',
    'vertical-align:-.12em;margin-right:.45em;cursor:pointer;position:relative;top:1px;',
    '-webkit-user-select:none;user-select:none}',
    '.rs-cb[data-x="1"]{background:var(--rs-accent);border-color:var(--rs-accent)}',
    '.rs-cb[data-x="1"]::after{content:"";position:absolute;left:.22em;top:.05em;width:.3em;height:.55em;',
    'border:solid #fff;border-width:0 2px 2px 0;transform:rotate(42deg)}',
    '.rs-done{color:var(--rs-ink3);text-decoration:line-through}',
    '.rs-quote{border-left:3px solid rgba(42,39,34,.22);padding:.15em 0 .15em 1em;color:var(--rs-ink2)}',
    '.rs-block pre{background:var(--rs-code-bg);border-radius:8px;padding:1em 1.2em;overflow-x:auto;margin:0;',
    'caret-color:var(--rs-code-fg)}',
    '.rs-block pre{contenteditable:false;-webkit-user-modify:read-only}',
    '.rs-block pre code{display:block;font:13.5px/1.65 ui-monospace,Menlo,Consolas,monospace;',
    'color:var(--rs-code-fg);min-height:1.65em;outline:none}',
    '.rs-block pre code:focus{outline:none}',
    '.rs-block pre:focus-within{box-shadow:0 0 0 2px rgba(216,209,192,.16)}',
    '.rs-kw{color:#D98E73}.rs-str{color:#A8B87E}.rs-num{color:#D4A85E}.rs-com{color:#7A7362;font-style:italic}',
    '.rs-tblwrap{overflow-x:auto}',
    '.rs-block table{border-collapse:collapse;width:100%;table-layout:fixed;font-size:.95em;line-height:1.6}',
    '.rs-tblctl{position:absolute;display:none;z-index:30}',
    '.rs-tblctl.on{display:block}',
    '.rs-tblbtn{display:flex;align-items:center;justify-content:center;width:26px;height:26px;',
    'border-radius:7px;background:#fff;border:1px solid var(--rs-line);color:var(--rs-ink2);',
    'box-shadow:0 1px 4px rgba(42,39,34,.1);cursor:pointer;user-select:none;transition:.14s}',
    '.rs-tblbtn:hover{color:var(--rs-accent);border-color:var(--rs-accent);box-shadow:0 2px 8px rgba(168,69,46,.18)}',
    '.rs-tblbtn.open{color:#fff;background:var(--rs-accent);border-color:var(--rs-accent)}',
    '.rs-tblbtn .rs-ic{width:15px;height:15px}',
    '.rs-tblmenu{position:absolute;display:none;flex-direction:row;align-items:center;padding:5px;',
    'border-radius:10px;background:#FFFFFF;border:1px solid var(--rs-line);',
    'box-shadow:0 12px 32px rgba(42,39,34,.16),0 2px 8px rgba(42,39,34,.08);',
    'font:12.5px/1.5 "Noto Sans SC","PingFang SC",sans-serif;color:var(--rs-ink)}',
    '.rs-tblmenu.on{display:flex;animation:rs-pop .13s cubic-bezier(.2,.9,.3,1.2)}',
    '@keyframes rs-pop{from{opacity:0;transform:translateY(-4px) scale(.98)}to{opacity:1;transform:none}}',
    '.rs-tblmi{display:flex;align-items:center;justify-content:center;width:27px;height:27px;',
    'border-radius:6px;cursor:pointer;user-select:none;color:var(--rs-ink2);transition:background .12s,color .12s}',
    '.rs-tblmi:hover{background:var(--rs-accent-soft);color:var(--rs-ink)}',
    '.rs-tblmi .g{width:16px;height:16px;display:flex;align-items:center;justify-content:center;opacity:.8}',
    '.rs-tblmi .g svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.7;',
    'stroke-linecap:round;stroke-linejoin:round}',
    '.rs-tblmi.on{color:var(--rs-accent);background:var(--rs-accent-soft)}',
    '.rs-tblmi.danger{color:#B4543F}',
    '.rs-tblmi.danger:hover{background:rgba(180,84,63,.1);color:#9E4433}',
    '.rs-tblsep{width:1px;height:16px;margin:0 4px;background:var(--rs-line)}',
    // 插入表格：仿 Typora 的网格选择器
    '.rs-pick{position:absolute;display:none;z-index:32;padding:9px 9px 8px;border-radius:10px;',
    'background:var(--rs-paper);border:1px solid var(--rs-line);',
    'box-shadow:0 12px 32px rgba(42,39,34,.16),0 1px 0 rgba(255,255,255,.9) inset}',
    '.rs-pick.on{display:block;animation:rs-pop .12s ease-out}',
    '.rs-pickar{position:absolute;top:-5px;width:9px;height:9px;background:var(--rs-paper);',
    'border-left:1px solid var(--rs-line);border-top:1px solid var(--rs-line);transform:rotate(45deg)}',
    '.rs-pickgrid{display:grid;grid-template-columns:repeat(6,22px);gap:3px}',
    '.rs-pcell{width:22px;height:22px;border:1px solid #DFD9CB;border-radius:3px;',
    'background:#FCFAF4;cursor:pointer;transition:background .08s,border-color .08s}',
    '.rs-pcell.on{background:rgba(168,69,46,.15);border-color:var(--rs-accent)}',
    '.rs-pickfoot{display:flex;align-items:center;justify-content:center;gap:7px;margin-top:8px;',
    'padding-top:7px;border-top:1px solid var(--rs-line)}',
    '.rs-picknum{min-width:54px;text-align:center;padding:2px 7px;border:1px solid var(--rs-line);',
    'border-radius:4px;font:12px/1.45 ui-monospace,Menlo,monospace;color:var(--rs-ink);letter-spacing:.02em}',
    '.rs-pickhint{font:11px/1 sans-serif;color:var(--rs-ink3)}',
    '.rs-block th,.rs-block td{border:1px solid var(--rs-line);padding:.4em 1em;text-align:left;',
    'height:2.45em;vertical-align:middle;overflow-wrap:anywhere}',   // 空单元格也保持起始行高
    '.rs-block th{background:rgba(42,39,34,.04);font-weight:700}',
    '.rs-block th p,.rs-block td p{margin:0}',
    '.rs-block tr.peer-hl td{background:rgba(168,69,46,.06)}',
    '.rs-rule{height:1px;background:var(--rs-line)}',
    '.rs-block[data-type=frontmatter]{margin:.3em 0 .5em;border:1px solid var(--rs-line);',
    'border-radius:8px;background:#FBFAF7;overflow:hidden;padding:0}',
    '.rs-fm-tag{font:600 10px/1 "PingFang SC","Microsoft YaHei",sans-serif;letter-spacing:.12em;',
    'text-transform:uppercase;color:var(--rs-ink3);padding:6px 10px 5px;border-bottom:1px solid var(--rs-line)}',
    '.rs-fm-body{margin:0;padding:8px 10px;font:12.5px/1.65 ui-monospace,Menlo,Consolas,monospace;',
    'color:var(--rs-ink2);background:transparent;white-space:pre-wrap;word-break:break-word;border-radius:0}',
    '.rs-code{font:600 .85em ui-monospace,Menlo,Consolas,monospace;background:rgba(42,39,34,.07);',
    'padding:.12em .4em;border-radius:4px;color:#8C4A2E}',
    '.rs-link{color:#3A6A6E;text-decoration:underline;text-underline-offset:3px}',
    '.rs-img{max-width:100%;border-radius:6px;margin:.4em 0}',
    '.rs-mk{color:var(--rs-ink3)}',
    '.rs-b{font-weight:700}.rs-i{font-style:italic}.rs-d{text-decoration:line-through}',
    '.rs-tc{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.88em;',
    'background:rgba(42,39,34,.05);padding:.05em .3em;border-radius:3px;color:#8C4A2E}',
    '.rs-math{font-family:"Cambria Math","Times New Roman",serif;font-style:italic;background:rgba(58,106,110,.07);',
    'padding:.05em .3em;border-radius:3px;color:#3A6A6E}',
    '.rs-wl{color:#3A6A6E;border-bottom:1px dashed rgba(58,106,110,.5);cursor:pointer}',
    '.rs-mention{color:#8C4A2E;background:rgba(168,69,46,.08);border-radius:3px;padding:.05em .25em}',
    '.rs-block.peer-hl{background:rgba(168,69,46,.035);border-radius:4px;box-shadow:inset 2px 0 0 var(--pc,#A8452E)}',
    '.rs-peer{position:absolute;pointer-events:none;z-index:5;width:2px;background:var(--pc,#A8452E);min-height:1.1em}',
    '.rs-peer span{position:absolute;left:0;top:-1.25em;white-space:nowrap;font:11px/1.3 sans-serif;',
    'color:#fff;background:var(--pc,#A8452E);padding:1px 5px;border-radius:3px 3px 3px 0;opacity:.92}',
    '.rs-raw{white-space:pre-wrap;outline:none;min-height:240px;padding:4px 2px;',
    'font:13.5px/1.8 ui-monospace,Menlo,Consolas,monospace;caret-color:var(--rs-caret,#3A3733)}',
    '.rs-status{display:flex;justify-content:space-between;gap:12px;padding-top:6px;margin-top:8px;',
    'border-top:1px solid var(--rs-line);font-size:12px;color:var(--rs-ink3);letter-spacing:.04em}',
    '.rs-status b{color:var(--rs-ink2);font-weight:600}',
    '.rs-sync{display:inline-flex;align-items:center;gap:5px}',
    '.rs-dot{width:7px;height:7px;border-radius:50%;background:var(--rs-ink3);display:inline-block}',
    '.rs-dot.ok{background:#4C9A5B}.rs-dot.busy{background:#D4A85E}.rs-dot.off{background:var(--rs-ink3)}',
    '.rs-toast{position:fixed;left:50%;bottom:48px;transform:translateX(-50%);z-index:9999;',
    'background:#2A2722;color:#F1EBDD;padding:9px 20px;border-radius:8px;font-size:13px;',
    'opacity:0;pointer-events:none;transition:opacity .25s}',
    '.rs-toast.show{opacity:1}',
    '.rs-banner{display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#8C4A2E;',
    'background:rgba(212,168,94,.18);border:1px solid rgba(212,168,94,.5);border-radius:6px;padding:4px 10px;margin:6px 0}'
  ].join('');

  function injectStyle() {
    if (typeof document === 'undefined' || document.getElementById(CSS_ID)) return;
    var style = document.createElement('style');
    style.id = CSS_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  /* ---------- 主题定制：theme 走 CSS 变量写到实例根，css 用 :self 绑定该实例 ---------- */
  // 语义名 → 组件 CSS 变量。也允许直接传 '--rs-accent' 这样的原生变量名。
  var THEME_MAP = {
    paper: '--rs-paper', ink: '--rs-ink', ink2: '--rs-ink2', ink3: '--rs-ink3',
    accent: '--rs-accent', primary: '--rs-accent', accentSoft: '--rs-accent-soft',
    line: '--rs-line', border: '--rs-line', caret: '--rs-caret',
    codeBg: '--rs-code-bg', codeFg: '--rs-code-fg', lh: '--rs-lh', gap: '--rs-gap'
  };
  function applyTheme(el, theme) {
    if (!el || !theme || typeof theme !== 'object') return;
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

  /* ================= 工具栏图标（内联 Sprite） ================= */
  var SPRITE_ID = 'ruisi-editor-sprite';
  var ICONS = {
    undo:     '<path d="M8.5 6.5l-4 4 4 4"/><path d="M4.5 10.5h10a4 4 0 0 1 0 8h-4"/>',
    redo:     '<path d="M15.5 6.5l4 4-4 4"/><path d="M19.5 10.5h-10a4 4 0 0 0 0 8h4"/>',
    bold:     '<path d="M7 4.5v15"/><path d="M7 4.5h4.6a3.8 3.8 0 0 1 0 7.5H7"/><path d="M7 12h5.4a4 4 0 0 1 0 7.5H7"/>',
    italic:   '<path d="M10 4.5h6.5M7.5 19.5H14M14 4.5L10 19.5"/>',
    strike:   '<path d="M16.5 7c-.8-1.3-2.4-2.1-4.2-2.1-2.5 0-4.3 1.3-4.3 3.1 0 1.8 1.5 2.7 4.3 3.4 3 .7 4.6 1.6 4.6 3.5 0 2-2 3.4-4.6 3.4-2 0-3.8-.8-4.8-2.2"/><path d="M4 12h16"/>',
    code:     '<path d="M8.5 7l-5 5 5 5"/><path d="M15.5 7l5 5-5 5"/>',
    link:     '<path d="M10.2 13.8a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.5 1.5"/><path d="M13.8 10.2a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5"/>',
    h:        '<path d="M4.5 5v14M12 5v14M4.5 12H12"/><path d="M17.2 10.5l2.3-1.5v10"/>',
    quote:    '<rect x="4" y="5.5" width="6.5" height="6.5" rx="2"/><rect x="13.5" y="5.5" width="6.5" height="6.5" rx="2"/><path d="M8.5 12c0 3-1.7 4.8-4.5 5.7"/><path d="M18 12c0 3-1.7 4.8-4.5 5.7"/>',
    ul:       '<path d="M9.5 6h11M9.5 12h11M9.5 18h11"/><circle cx="4.5" cy="6" r="1.3" fill="currentColor" stroke="none"/><circle cx="4.5" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="4.5" cy="18" r="1.3" fill="currentColor" stroke="none"/>',
    ol:       '<path d="M10.5 6h10.5M10.5 12h10.5M10.5 18h10.5"/><path d="M4.3 5.2l1.1-.7v3.6M4.2 8.1h2.6"/><path d="M4 14.2c0-.9.7-1.5 1.6-1.5 1 0 1.6.5 1.6 1.3 0 1.2-2 2-3.2 3.2h3.4"/><path d="M4.2 16.4c.4-.7 1-1.1 1.8-1.1 1 0 1.7.5 1.7 1.4 0 .7-.5 1.1-1.2 1.2.8.1 1.4.5 1.4 1.4 0 .9-.8 1.5-1.9 1.5-.8 0-1.4-.4-1.8-1"/>',
    task:     '<path d="M4 6l2 2 3.8-4"/><path d="M4 15l2 2 3.8-4"/><path d="M13.5 6h7M13.5 12h7M13.5 18h7"/>',
    codeblock:'<path d="M4.5 7l5 5-5 5"/><path d="M12 19h7.5"/>',
    table:    '<rect x="3.5" y="4" width="17" height="16" rx="2.2"/><path d="M3.5 9.5h17M3.5 14.7h17M9.5 4v16M15 4v16"/>',
    hr:       '<path d="M4 12h16"/><path d="M7 8.5L3.5 12 7 15.5"/><path d="M17 8.5l3.5 3.5L17 15.5"/>',
    copy:     '<rect x="9" y="9" width="11.5" height="11.5" rx="2.2"/><path d="M5.5 15H5a2.2 2.2 0 0 1-2.2-2.2V5A2.2 2.2 0 0 1 5 2.8h7.8A2.2 2.2 0 0 1 15 5v.5"/>',
    save:     '<path d="M5.8 4h10.4L20 7.8V19a1.8 1.8 0 0 1-1.8 1.8H5.8A1.8 1.8 0 0 1 4 19V5.8A1.8 1.8 0 0 1 5.8 4z"/><path d="M8 4v5.5h7V4"/><rect x="7.5" y="13" width="9" height="7.8" rx=".8"/>',
    raw:      '<path d="M3 12s3.5-6.5 9-6.5 9 6.5 9 6.5-3.5 6.5-9 6.5S3 12 3 12z"/><circle cx="12" cy="12" r="3.2"/>',
    math:     '<path d="M18.5 5.5H6.2l6.3 6.5-6.3 6.5h12.3"/>',
    image:    '<rect x="3.5" y="4" width="17" height="16" rx="2.2"/><circle cx="8.5" cy="9" r="1.6"/><path d="M4 17.5l4.6-4.8 3.6 3.6 2.7-2.8 4.6 4.5"/>'
  };
  function injectSprite() {
    if (typeof document === 'undefined' || document.getElementById(SPRITE_ID)) return;
    var html = '';
    for (var k in ICONS) html += '<symbol id="rs-i-' + k + '" viewBox="0 0 24 24">' + ICONS[k] + '</symbol>';
    var holder = document.createElement('div');
    holder.id = SPRITE_ID;
    holder.style.display = 'none';
    holder.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg">' + html + '</svg>';
    document.body.appendChild(holder);
  }

  /* ================= 代码高亮（沿用 v2） ================= */
  var KEYWORDS = ['function', 'return', 'const', 'let', 'var', 'if', 'else', 'for', 'while', 'class',
    'import', 'from', 'export', 'default', 'new', 'this', 'async', 'await', 'try', 'catch', 'throw',
    'typeof', 'of', 'in', 'switch', 'case', 'break', 'continue', 'def', 'print', 'True', 'False',
    'None', 'null', 'true', 'false', 'undefined'];
  function highlightCode(code) {
    var out = '', i = 0, n = code.length;
    while (i < n) {
      var ch = code[i];
      if (ch === '/' && code[i + 1] === '/') { out += '<span class="rs-com">' + esc(code.slice(i)) + '</span>'; break; }
      if (ch === '/' && code[i + 1] === '*') {
        var e0 = code.indexOf('*/', i + 2); e0 = e0 < 0 ? n : e0 + 2;
        out += '<span class="rs-com">' + esc(code.slice(i, e0)) + '</span>'; i = e0; continue;
      }
      if (ch === '#' && (i === 0 || /\s/.test(code[i - 1]))) {
        out += '<span class="rs-com">' + esc(code.slice(i)) + '</span>'; break;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        var j = i + 1;
        while (j < n && code[j] !== ch) { if (code[j] === '\\') j++; j++; }
        var e1 = Math.min(j + 1, n);
        out += '<span class="rs-str">' + esc(code.slice(i, e1)) + '</span>'; i = e1; continue;
      }
      if (/\d/.test(ch) && !/[a-zA-Z_$]/.test(code[i - 1] || '')) {
        var j2 = i + 1;
        while (j2 < n && /[\d._a-fA-FxX]/.test(code[j2])) j2++;
        out += '<span class="rs-num">' + esc(code.slice(i, j2)) + '</span>'; i = j2; continue;
      }
      if (/[a-zA-Z_$]/.test(ch)) {
        var j3 = i + 1;
        while (j3 < n && /[\w$]/.test(code[j3])) j3++;
        var w = code.slice(i, j3);
        out += (KEYWORDS.indexOf(w) >= 0) ? '<span class="rs-kw">' + esc(w) + '</span>' : esc(w);
        i = j3; continue;
      }
      out += esc(ch); i++;
    }
    return out;
  }

  /* ================= 渲染（模型 → 富文本 DOM） ================= */
  function openTag(k, v) {
    if (k === 'strong') return '<strong>';
    if (k === 'em') return '<em>';
    if (k === 'del') return '<del>';
    if (k === 'code') return '<code class="rs-code">';
    if (k === 'link') {
      var u = safeUrl(v);
      return '<a class="rs-link"' + (u ? ' href="' + esc(u) + '"' : '') + ' target="_blank" rel="noopener noreferrer">';
    }
    return '<span>';
  }
  function closeTag(k) {
    if (k === 'strong') return '</strong>';
    if (k === 'em') return '</em>';
    if (k === 'del') return '</del>';
    if (k === 'code') return '</code>';
    if (k === 'link') return '</a>';
    return '</span>';
  }
  function itemHtml(it) {
    if (it.ch === '\n') return '<br>';
    if (it.ch && typeof it.ch === 'object') {
      var def = INLINE_KINDS[it.ch.kind];
      return def ? def.html(it.ch, keyOf(it.id)) : '';
    }
    return esc(it.ch);
  }
  // 远端 merge 的原子节点白名单：kind 必须是已注册类型，字段必须是字符串且限长。
  // 这是"不信任远端 ch"的根因修复——渲染层转义是兜底，入库校验才是第一道门。
  function sanitizeAtomCh(ch) {
    if (!ch || typeof ch !== 'object') return null;
    var def = INLINE_KINDS[ch.kind];
    if (!def || typeof def.norm !== 'function') return null;
    try { return def.norm(ch); } catch (e) { return null; }
  }
  // 行内项 → HTML；嵌套顺序固定 strong > em > code > del > link
  function inlineHtml(items) {
    var spans = [], cur = null, i, it;
    for (i = 0; i < items.length; i++) {
      it = items[i];
      var sig = markSig(it.marks);
      if (!cur || cur.sig !== sig) { cur = { sig: sig, marks: it.marks, items: [] }; spans.push(cur); }
      cur.items.push(it);
    }
    var out = '', open = [];
    function closeAll() { while (open.length) out += closeTag(open.pop()); }
    for (i = 0; i < spans.length; i++) {
      var sp = spans[i];
      if (hasMark(sp.marks, 'code')) {
        closeAll();
        out += '<code class="rs-code">';
        // 原子节点的文本语义（mention label / 图片 alt…）来自远端且未经解析器，
        // 拼进 HTML 前必须转义 —— 曾经 unescaped 直接拼，构成存储型 XSS。
        sp.items.forEach(function (x) { out += esc(itemText(x)); });
        out += '</code>';
        continue;
      }
      var want = MARK_ORDER.filter(function (k) { return hasMark(sp.marks, k); });
      while (open.length && open.some(function (x) { return want.indexOf(x) < 0; })) out += closeTag(open.pop());
      want.forEach(function (k) { if (open.indexOf(k) < 0) { out += openTag(k, sp.marks[k].v); open.push(k); } });
      sp.items.forEach(function (x) { out += itemHtml(x); });
    }
    closeAll();
    return out;
  }
  // 块 → 根元素 innerHTML
  function blockInnerHtml(doc, b) {
    var t = doc.type(b);
    switch (t) {
      case 'heading': {
        var lv = Math.max(1, Math.min(6, (+doc.prop(b, 'level', 1) | 0) || 1));
        return '<h' + lv + '>' + inlineHtml(doc.aliveItems(b)) + '</h' + lv + '>';
      }
      case 'li':
      case 'task': {
        var h = '';
        if (t === 'task') h += '<span class="rs-cb" data-x="' + (doc.prop(b, 'checked', false) ? 1 : 0) + '" contenteditable="false"></span>';
        h += '<span' + (t === 'task' && doc.prop(b, 'checked', false) ? ' class="rs-done"' : '') + '>' + inlineHtml(doc.aliveItems(b)) + '</span>';
        return h;
      }
      case 'quote':
        return '<div class="rs-quote">' + inlineHtml(doc.aliveItems(b)) + '</div>';
      case 'code':
        // pre 是只读容器，code 才是编辑目标：光标必须落在 code 里，
        // 否则敲的字会游离在 pre 上（黑底黑字看不见 + 模型外文本被重渲染抹掉）
        return '<pre data-lang="' + esc(doc.prop(b, 'lang', '') || '') + '" contenteditable="false">' +
          '<code contenteditable="true" spellcheck="false">' + esc(doc.textOf(b)) + '</code></pre>';
      case 'hr':
        return '<div class="rs-rule"></div>';
      case 'frontmatter':
        // 元数据给机器读，不做行内语法解析，等宽原样展示
        return '<div class="rs-fm-tag">frontmatter</div>' +
          '<pre class="rs-fm-body">' + esc(doc.textOf(b)) + '</pre>';
      case 'table': {
        // 与 blockMd 一致：表格列数上限 64，远端注入 cols=1e7 时不能撑爆渲染循环
        var cols = Math.max(1, Math.min(64, doc.prop(b, 'cols', 1) | 0));
        var align = doc.prop(b, 'align', null) || [];
        var cells = doc.order(b.id).filter(doc.alive.bind(doc));
        var h2 = '<div class="rs-tblwrap"><table>';
        var rows = Math.ceil(cells.length / cols);
        for (var r = 0; r < rows; r++) {
          h2 += r === 0 ? '<thead><tr>' : (r === 1 ? '</thead><tbody><tr>' : '<tr>');
          for (var c = 0; c < cols; c++) {
            var cell = cells[r * cols + c];
            var st = safeAlign(align[c]) ? ' style="text-align:' + safeAlign(align[c]) + '"' : '';
            h2 += (r === 0 ? '<th' : '<td') + st + (cell ? ' data-bid="' + esc(keyOf(cell.id)) + '"' : '') + '>' +
              (cell ? inlineHtml(doc.aliveItems(cell)) : '') + (r === 0 ? '</th>' : '</td>');
          }
          h2 += '</tr>';
        }
        if (rows === 1) h2 += '<tbody></tbody>';
        else h2 += '</tbody>';
        return h2 + '</table></div>';
      }
      default:
        return inlineHtml(doc.aliveItems(b));
    }
  }
  function cellAlign(doc, table, c) {
    var align = doc.prop(table, 'align', null) || [];
    return align[c] || '';
  }
  function isTextType(t) { return t === 'p' || t === 'heading' || t === 'li' || t === 'task' || t === 'quote' || t === 'cell'; }

  /* ================= 视图层：模型 → DOM ================= */
  // 每个块对应 .rs-block[data-bid=keyOf(id)]；渲染以 CRDT 模型为唯一真相
  function blockEl(doc, b) {
    var t = doc.type(b);
    var el = document.createElement('div');
    el.className = 'rs-block';
    el.setAttribute('data-bid', keyOf(b.id));
    el.setAttribute('data-type', t);
    if (t === 'heading') el.setAttribute('data-level', doc.prop(b, 'level', 1));
    if (t === 'li' || t === 'task') {
      el.setAttribute('data-indent', doc.prop(b, 'indent', 0) || 0);
      el.setAttribute('data-ordered', t === 'li' && doc.prop(b, 'ordered', false) ? '1' : '0');
    }
    if (t === 'code') {
      el.setAttribute('data-fence', doc.prop(b, 'fence', '') || '```');
      el.setAttribute('data-lang', doc.prop(b, 'lang', '') || '');
    }
    if (t === 'hr') el.contentEditable = 'false';
    if (t === 'frontmatter') el.contentEditable = 'false';
    el.innerHTML = blockInnerHtml(doc, b);
    return el;
  }
  // 根块列表 → body children（不含 tombstone）
  function renderBody(ed) {
    var doc = ed.crdt;
    var cap = captureSelection(ed);
    ed.body.innerHTML = '';
    var frag = document.createDocumentFragment();
    var roots = doc.rootBlocks();
    for (var i = 0; i < roots.length; i++) {
      var el = blockEl(doc, roots[i]);
      el.setAttribute('data-i', i);
      frag.appendChild(el);
    }
    ed.body.appendChild(frag);
    renumber(ed);
    updateStatus(ed);
    restoreSelection(ed, cap);
  }
  function renumber(ed) {
    var doc = ed.crdt;
    var roots = doc.rootBlocks();
    var counters = {};
    var els = ed.body.children;
    for (var i = 0; i < roots.length; i++) {
      var t = doc.type(roots[i]);
      var el = els[i];
      if (!el) continue;
      if (t === 'li' && doc.prop(roots[i], 'ordered', false)) {
        var pt = i > 0 ? doc.type(roots[i - 1]) : null;
        if (!(pt === 'li' || pt === 'task')) counters = {};
        var ind = doc.prop(roots[i], 'indent', 0);
        Object.keys(counters).forEach(function (k) { if (+k > ind) delete counters[k]; });
        // 与导出同一条规则：本层首项以块自带 start 起算，否则 `3. c` 会渲染成 1.
        if (!counters[ind]) counters[ind] = Math.max(1, +doc.prop(roots[i], 'start', 1) || 1) - 1;
        counters[ind] += 1;
        el.setAttribute('data-num', counters[ind]);
      }
    }
  }
  function statusInfo(ed) {
    var chars = 0, blocks = 0, tName = '—';
    var doc = ed.crdt;
    var roots = doc.rootBlocks();
    blocks = roots.length;
    for (var i = 0; i < roots.length; i++) {
      if (doc.type(roots[i]) === 'table') {
        // 表格字符按单元格累计（表头 + 单元格都是子块）
        var cells = doc.order(roots[i].id).filter(doc.alive.bind(doc));
        for (var ci = 0; ci < cells.length; ci++) chars += doc.textOf(cells[ci]).replace(/\s/g, '').length;
        continue;
      }
      chars += doc.textOf(roots[i]).replace(/\s/g, '').length;
    }
    var info = selInfo(ed);
    if (info) {
      var b = ed.crdt.block(info.bid);
      if (b) {
        var t = doc.type(b);
        tName = t === 'heading' ? 'H' + doc.prop(b, 'level', 1) : t;
      }
    }
    return { chars: chars, blocks: blocks, tName: tName };
  }
  function updateStatus(ed) {
    if (!ed.status) return;
    var s = statusInfo(ed);
    var c = ed.status.querySelector('[data-st="chars"]');
    var bEl = ed.status.querySelector('[data-st="blocks"]');
    var tEl = ed.status.querySelector('[data-st="type"]');
    if (c) c.textContent = s.chars;
    if (bEl) bEl.textContent = s.blocks;
    if (tEl) tEl.textContent = s.tName;
  }
  // 选区快照：只记块锚点 + 块内下标，DOM 重建后按新元素复位
  function captureSelection(ed) {
    if (!ed.body || ed.rawMode || ed.composing || ed._destroyed) return null;
    var sel;
    try { sel = getSelection(); } catch (e) { return null; }
    if (!sel || !sel.rangeCount) return null;
    if (!ed.body.contains(sel.anchorNode)) return null;
    var info = selInfo(ed);
    if (!info) return null;
    var cap = { bid: info.bid, bidE: info.bidE, start: info.start, end: info.end, collapsed: !!info.collapsed, multi: !!info.multi };
    if (info.cell && info.cell.parentElement) {          // 表格里：还要记住第几行第几列
      var td = info.cell, rg = sel.getRangeAt(0);
      cap.cell = {
        r: td.parentElement.rowIndex, c: td.cellIndex,
        start: domOffsetToIndex(td, rg.startContainer, rg.startOffset),
        end: domOffsetToIndex(td, rg.endContainer, rg.endOffset)
      };
    }
    return cap;
  }
  function restoreSelection(ed, cap) {
    if (!cap || ed.rawMode || ed.composing || ed._destroyed) return;
    var el = ed.body.querySelector(bidSel(cap.bid));
    if (!el) return;
    if (cap.cell) {                                      // 表格：按行列回到原单元格，别跳回第一格
      var tb = el.querySelector('table');
      var row = tb && tb.rows[cap.cell.r];
      var td = row && row.cells[cap.cell.c];
      if (!td) return;
      try { placeCaretIdx(td, cap.cell.start); } catch (e) {}
      return;
    }
    try {
      if (!cap.collapsed && !cap.multi && cap.bid === cap.bidE) {
        var p1 = indexToDomPos(el, cap.start), p2 = indexToDomPos(el, cap.end);
        var r = document.createRange();
        r.setStart(p1.node, p1.off);
        r.setEnd(p2.node, p2.off);
        var s = getSelection();
        s.removeAllRanges();
        s.addRange(r);
        return;
      }
    } catch (e) {}
    caretAtBlock(ed, cap.bid, cap.start);
  }
  // 局部刷新：只重渲染 dirty 块（不传就以最近一次 change 事件的 dirty 集为准）
  function refreshBlocks(ed, dirtyKeys) {
    var doc = ed.crdt;
    if (dirtyKeys == null) dirtyKeys = ed._lastDirty;
    // 纯文本输入走的是"DOM 已经是结果"的路径，重建本块只会白烧 CPU 并让光标/滚动抖，
    // 所以这一次跳过它；captureSelection 也推迟到真要重建时再做
    var skipBid = ed._skipBid || null;
    ed._skipBid = null;
    var cap = null;
    function needCap() { if (!cap) cap = captureSelection(ed); return cap; }
    var roots = doc.rootBlocks();
    var els = {};
    for (var i = 0; i < ed.body.children.length; i++) {
      var ch = ed.body.children[i];
      els[ch.getAttribute('data-bid')] = ch;
    }
    // 根集变化（插块/删块/move）：全量重排；否则只更新变化块
    var rootIds = roots.map(function (b) { return keyOf(b.id); });
    var prevIds = [];
    for (var q = 0; q < ed.body.children.length; q++) prevIds.push(ed.body.children[q].getAttribute('data-bid'));
    var sameOrder = rootIds.length === prevIds.length;
    if (sameOrder) for (var w = 0; w < rootIds.length; w++) if (rootIds[w] !== prevIds[w]) { sameOrder = false; break; }
    if (!sameOrder) { renderBody(ed); return; }
    for (var k = 0; k < roots.length; k++) {
      var bid = keyOf(roots[k].id);
      var el = els[bid];
      if (!el) { renderBody(ed); return; }
      var dirty = !dirtyKeys || dirtyKeys.has(bid) || dirtyKeys.has('*');
      // 块属性变化也重渲染
      if (dirty) {
        if (skipBid && bid === skipBid && el.getAttribute('data-type') === doc.type(roots[k])) {
          el.setAttribute('data-i', k);
          continue;
        }
        needCap();
        var ne = blockEl(doc, roots[k]);
        ne.setAttribute('data-i', k);
        ed.body.replaceChild(ne, el);
      } else el.setAttribute('data-i', k);
    }
    renumber(ed);
    updateStatus(ed);
    if (cap) restoreSelection(ed, cap);   // 没重建过块就不动光标
    updateTableBar(ed);
  }

  /* ================= 选区 / 光标（锚点 ↔ DOM） ================= */
  // 块内 DOM 位置 → 行内项下标（按 aliveItems 序）
  function domOffsetToIndex(el, node, off) {
    var acc = 0, done = false;
    function visit(n) {
      if (done) return;
      if (n.nodeType === 3) {
        var t = n.textContent;
        if (n === node) { acc += Math.min(off, t.length); done = true; return; }
        acc += t.length;
        return;
      }
      if (n.nodeType !== 1) return;
      var tag = n.nodeName.toLowerCase();
      if (tag === 'br') { if (n === node) { done = true; return; } acc += 1; return; }
      if (n.classList && n.classList.contains('rs-cb')) return;
      if (atomSpanClass(n)) {
        if (n === node) { if (off > 0) acc += 1; done = true; return; }
        acc += 1; return;
      }
      if (n === node) {
        var e2 = Math.min(off, n.childNodes.length);
        for (var k = 0; k < e2; k++) visit(n.childNodes[k]);
        done = true;
        return;
      }
      if (tag === 'img') { acc += 1; return; }
      for (var c = n.firstChild; c; c = c.nextSibling) visit(c);
      if (tag === 'span' && n.classList.contains('rs-done')) return;
      if (tag === 'code') { /* code 内文本已按字符计数 */ }
    }
    visit(el);
    return acc;
  }
  // 行内项下标 → DOM 位置 { node, off }（沿 aliveItems 摆放）
  function indexToDomPos(el, target) {
    var res = null, acc = 0;
    function text(node) {
      if (res) return;
      var len = node.textContent.length;
      if (target <= acc + len) { res = { node: node, off: target - acc }; }
      else acc += len;
    }
    (function visit(n) {
      if (res) return;
      for (var c = n.firstChild; c; c = c.nextSibling) {
        if (res) return;
        if (c.nodeType === 3) text(c);
        else if (c.nodeType === 1) {
          var tag = c.nodeName.toLowerCase();
          if (c.classList && c.classList.contains('rs-cb')) continue;
          if (tag === 'br') { if (target === acc) { res = { node: c.parentElement ? c.parentElement : el, off: [].indexOf.call(c.parentElement.childNodes, c) }; } acc += 1; continue; }
          if (tag === 'img') { if (target === acc) { res = { node: c.parentElement, off: [].indexOf.call(c.parentElement.childNodes, c) }; } acc += 1; continue; }
          if (atomSpanClass(c)) { if (target === acc) { res = { node: c.parentElement, off: [].indexOf.call(c.parentElement.childNodes, c) }; } acc += 1; continue; }
          visit(c);
        }
      }
    })(el);
    if (!res) {
      // 块尾：找最后一个文本节点
      var last = null;
      (function find(n) { for (var c = n.lastChild; c; c = c.previousSibling) { if (c.nodeType === 3 && c.textContent.length) { last = c; return; } if (c.nodeType === 1 && !c.classList.contains('rs-cb')) { find(c); if (last) return; } } })(el);
      if (last) return { node: last, off: last.textContent.length };
      return { node: el, off: 0 };
      }
    return res;
  }
  function placeCaretIdx(el, idx) {
    var p = indexToDomPos(el, idx);
    try {
      var r = document.createRange();
      r.setStart(p.node, p.off);
      r.collapse(true);
      var s = getSelection();
      s.removeAllRanges();
      s.addRange(r);
    } catch (e) {}
  }
  // 当前选区 → { bid, start, end, multi, cell }（块内 aliveItems 下标）
  function selInfo(ed) {
    if (ed.rawMode) return null;
    var sel = getSelection();
    if (!sel || !sel.rangeCount) return null;
    var r = sel.getRangeAt(0);
    function blkOf(n) {
      var el = n.nodeType === 1 ? n : n.parentElement;
      return el ? el.closest('.rs-block') : null;
    }
    var sb = blkOf(r.startContainer), eb = blkOf(r.endContainer);
    if (!sb || !eb || !ed.body.contains(sb) || !ed.body.contains(eb)) return null;
    function cellOf(n) {
      var el = n.nodeType === 1 ? n : n.parentElement;
      return el ? el.closest('td,th') : null;
    }
    var sCell = cellOf(r.startContainer), eCell = cellOf(r.endContainer);
    var bid = sb.getAttribute('data-bid');
    var bidE = eb.getAttribute('data-bid');
    var sIdx = domOffsetToIndex(sb, r.startContainer, r.startOffset);
    var eIdx = domOffsetToIndex(eb, r.endContainer, r.endOffset);
    return {
      el: sb, elE: eb, bid: bid, bidE: bidE,
      multi: bid !== bidE || sCell !== eCell,
      collapsed: r.collapsed,
      start: sIdx, end: eIdx,
      inCell: !!sCell, cell: sCell
    };
  }
  // 把选区放回 { bid, idx }（远程/渲染后恢复光标）
  function caretAtBlock(ed, bid, idx) {
    var el = ed.body.querySelector(bidSel(bid));
    if (!el) return;
    if (el.getAttribute('data-type') === 'hr') return;
    if (el.getAttribute('data-type') === 'table') return focusCell(ed, bid, 0, 0);
    if (el.getAttribute('data-type') === 'code') {
      var code = el.querySelector('code') || el;
      var len = code.textContent.length;
      idx = Math.max(0, Math.min(idx == null ? len : idx, len));
      placeCaretIdx(code, idx);
      return;
    }
    placeCaretIdx(el, idx || 0);
  }
  function focusCell(ed, bid, r, c, atEnd) {
    var el = ed.body.querySelector(bidSel(bid));
    if (!el) return;
    var table = el.querySelector('table');
    if (!table) return;
    var row = table.rows[r];
    var cell = row && row.cells[c];
    if (!cell) return;
    focusBody(ed);
    var p = indexToDomPos(cell, atEnd ? 1e9 : 0);
    try {
      var rr = document.createRange();
      rr.setStart(p.node, p.off);
      rr.collapse(true);
      var s = getSelection();
      s.removeAllRanges();
      s.addRange(rr);
    } catch (e) {}
  }
  function focusBody(ed) {
    try { ed.body.focus({ preventScroll: true }); } catch (e) { ed.body.focus(); }
  }

  /* ================= 模型 → DOM 同步（输入法后、程序性修改后） ================= */
  // 全量重建某块 innerHTML，保持光标在 idx
  function rerenderBlockAt(ed, bid, idx) {
    var doc = ed.crdt;
    var b = doc.block(bid);
    if (!b) return;
    var el = ed.body.querySelector(bidSel(bid));
    if (!el) { renderBody(ed); return; }
    el.innerHTML = blockInnerHtml(doc, b);
    var t = doc.type(b);
    if (t !== 'code' && t !== 'hr') placeCaretIdx(el, idx || 0);
  }
  // 本地编辑后同步：DOM 变化 → 模型操作（input 事件里调用）
  // 策略：对比 DOM 序列化与模型文本，最小 diff 后写模型；写完由 refreshBlocks 恢复 DOM
  function syncBlockFromDom(ed, el, caretIdx) {
    var doc = ed.crdt;
    var bid = el.getAttribute('data-bid');
    var b = doc.block(bid);
    if (!b) return;
    var t = doc.type(b);
    if (t === 'hr') return;
    if (t === 'code') {
      // el 是块容器；游离文本只会出现在 <pre> 内、<code> 之外（旧数据/极端输入法时序）
      var pre2 = el.querySelector('pre') || el;
      var code = pre2.querySelector('code');
      var stray = '';
      if (code) {
        var strays = [];
        for (var n = pre2.firstChild; n; n = n.nextSibling) {
          if (n === code) continue;
          if (n.nodeType === 3 || (n.nodeType === 1 && n.tagName !== 'CODE')) {
            stray += n.textContent;
            strays.push(n);
          }
        }
        if (stray) for (var si = 0; si < strays.length; si++) pre2.removeChild(strays[si]);
        var body = (code.textContent + stray).replace(/\u200B/g, '');
      } else {
        var body = pre2.textContent.replace(/\u200B/g, '');
      }
      var cur = doc.textOf(b);
      if (cur !== body) {
        doc.transact(function () {
          var common = 0, m = Math.min(cur.length, body.length);
          while (common < m && cur[common] === body[common]) common++;
          var tail = cur.length - common, nTail = body.length - common;
          if (tail) doc.remove(b, common, cur.length);
          if (nTail) doc.insertString(b, common, body.slice(common));
        });
      }
      return;
    }
    if (t === 'table') { syncTableFromDom(ed, el, b); return; }
    // 普通文本块：DOM 可见字符序 → 模型
    var curItems = doc.aliveItems(b);
    var curText = itemsVis(curItems);
    var domText = domPlainText(el);
    if (curText === domText) return;
    ed._skipBid = null;
    var m = curItems.length, dLen = domText.length;
    // 前后公共段：可见文本 1 字符 = 1 个 aliveItems 项，所以公共长度直接就是项下标
    var pre = 0, cap2 = Math.min(m, dLen);
    while (pre < cap2 && itemVis(curItems[pre]) === domText[pre]) pre++;
    var suf = 0;
    while (suf < cap2 - pre && itemVis(curItems[m - 1 - suf]) === domText[dLen - 1 - suf]) suf++;
    var endM = m - suf, endD = dLen - suf;
    // 中间段按原子节点切段：段内是纯字符，段间的原子节点原地保留（沿用同一 id）。
    // 绝不把 U+FFFC 当普通字符写进模型 —— 否则节点会退化成一个怪字符。
    var domSegs = domText.slice(pre, endD).split(ATOM), itemSegs = [[]];
    for (var si = pre; si < endM; si++) {
      if (isAtomItem(curItems[si])) itemSegs.push([]);
      else itemSegs[itemSegs.length - 1].push(curItems[si]);
    }
    var edits = [], pos = pre;
    if (domSegs.length === itemSegs.length) {
      for (var k = 0; k < itemSegs.length; k++) {
        var runM = itemSegs[k].map(function (x) { return x.ch; }).join('');
        var runD = domSegs[k];
        if (runM !== runD) {
          var cp = 0, cm = Math.min(runM.length, runD.length);
          while (cp < cm && runM[cp] === runD[cp]) cp++;
          var cs = 0;
          while (cs < cm - cp && runM[runM.length - 1 - cs] === runD[runD.length - 1 - cs]) cs++;
          edits.push({
            from: pos + cp,
            to: pos + runM.length - cs,
            text: runD.slice(cp, runD.length - cs)
          });
        }
        pos += runM.length + (k < itemSegs.length - 1 ? 1 : 0);   // +1 跳过该段的原子节点
      }
    } else {
      // 原子节点数量变了（用户整块删掉/粘贴出新的）：只能整块按 DOM 重建
      edits.push({ from: 0, to: m, text: null, rebuild: true });
    }
    doc.transact(function () {
      ed._skipBid = bid;   // 本块 DOM 已经是用户敲完后的样子，刷新时不必重建
      // 从后往前改，前面的下标才不被移位影响
      edits.sort(function (x, y) { return y.from - x.from; });
      edits.forEach(function (e) {
        if (e.rebuild) {
          var fresh = itemsFromDom(doc, el);
          if (m) doc.remove(b, 0, m);
          if (fresh.length) doc.insert(b, 0, fresh);
          return;
        }
        if (e.to > e.from) doc.remove(b, e.from, e.to);
        if (e.text) {
          var add2 = [];
          for (var kk = 0; kk < e.text.length; kk++) add2.push({ ch: e.text[kk], marks: marksAtDomEnd(el, e.from + kk) });
          doc.insert(b, e.from, add2);
        }
      });
    });
    ed._skipBid = null;   // 事务没触发刷新时兜底
    // 视图刷新由文档 change 事件完成（带 dirty 集，只重建本块并复位选区），
    // 这里不再二次全量重渲染 —— 否则会拿着已经被替换掉的老 el 去放光标
  }
  function domPlainText(el) {
    var out = '';
    (function visit(n) {
      for (var c = n.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) out += c.textContent.replace(/\u200B/g, '');
        else if (c.nodeType === 1) {
          var tag = c.nodeName.toLowerCase();
          if (c.classList && c.classList.contains('rs-cb')) continue;
          if (tag === 'br') { out += '\n'; continue; }
          if (tag === 'img') { out += ATOM; continue; }
          if (atomSpanClass(c)) { out += ATOM; continue; }
          visit(c);
          if (tag === 'code' || tag === 'strong' || tag === 'em' || tag === 'del' || tag === 'a' || tag === 'span') { /* 文本已递归 */ }
        }
      }
    })(el);
    return out;
  }
  // 块尾插入时的 marks（沿用块尾字符的 marks）
  // DOM → 行内项（原子节点数量变化时的兜底重建；marks 只按元素恢复常见几种）
  function itemsFromDom(doc, el) {
    var out = [];
    (function visit(n, marks) {
      for (var c = n.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) {
          var t = c.textContent.replace(/\u200B/g, '');
          for (var i = 0; i < t.length; i++) out.push({ ch: t[i], marks: marks });
          continue;
        }
        if (c.nodeType !== 1) continue;
        var tag = c.nodeName.toLowerCase();
        if (c.classList && c.classList.contains('rs-cb')) continue;
        if (tag === 'br') { out.push({ ch: '\n', marks: marks }); continue; }
        if (tag === 'img') {
          out.push({ ch: { kind: 'image', url: c.getAttribute('src') || '', alt: c.getAttribute('alt') || '' }, marks: marks });
          continue;
        }
        var ac = atomSpanClass(c);
        if (ac) {
          var txt = c.textContent || '';
          if (ac === 'rs-math') out.push({ ch: { kind: 'math', tex: txt }, marks: marks });
          else if (ac === 'rs-wl') out.push({ ch: { kind: 'wikilink', target: txt }, marks: marks });
          else out.push({ ch: { kind: 'mention', label: txt.replace(/^@/, '') }, marks: marks });
          continue;
        }
        var nm = marks;
        if (tag === 'strong' || tag === 'b') nm = withMark(doc, marks, 'bold');
        else if (tag === 'em' || tag === 'i') nm = withMark(doc, marks, 'italic');
        else if (tag === 'del' || tag === 's') nm = withMark(doc, marks, 'strike');
        else if (tag === 'code') nm = withMark(doc, marks, 'code');
        visit(c, nm);
      }
    })(el, null);
    return out;
  }
  function withMark(doc, m, k) {
    var o = {};
    if (m) for (var mk in m) o[mk] = m[mk];
    o[k] = reg(true, doc.nextId());
    return o;
  }
  function marksAtDomEnd(el, upto) {
    return null; // 简化：新文本默认无 marks；格式化走 format 命令
  }
  function syncTableFromDom(ed, el, table) {
    var doc = ed.crdt;
    var tbl = el.querySelector('table');
    if (!tbl) return;
    var cols = Math.max(1, doc.prop(table, 'cols', 1));
    var cells = doc.order(table.id).filter(doc.alive.bind(doc));
    var rows = [].slice.call(tbl.rows);
    doc.transact(function () {
      var ci = 0;
      for (var r = 0; r < rows.length; r++) {
        var cs = [].slice.call(rows[r].cells);
        for (var c = 0; c < cs.length; c++) {
          var model = cells[ci];
          var domTxt = cs[c].textContent.replace(/\u200B/g, '');
          if (model) {
            var cur = doc.textOf(model);
            if (cur !== domTxt) {
              var common = 0, m = Math.min(cur.length, domTxt.length);
              while (common < m && cur[common] === domTxt[common]) common++;
              if (cur.length - common) doc.remove(model, common, cur.length);
              if (domTxt.length - common) doc.insertString(model, common, domTxt.slice(common));
            }
          } else if (domTxt) {
            // 新增单元格
            var last = cells[cells.length - 1];
            var nb = doc.insertBlock(last ? last.id : table.id, table.id, 'cell', {}, parseInlineItems(domTxt.replace(/\\\|/g, '|')));
            cells.push(nb);
          }
          ci++;
        }
      }
      // DOM 里列数比模型多（外部脚本/粘贴改了表结构）时按实际列数校准，
      // 否则新列会被旧 cols 折到下一行
      var domCols = cols;
      rows.forEach(function (rr) { domCols = Math.max(domCols, rr.cells.length); });
      doc.setProp(table.id, 'cols', domCols);
    });
  }

  /* ================= 编辑命令（写模型 → 刷视图） ================= */
  // 回车：拆块（普通块） / code 内换行 / 表格下行 / li 空项出列
  function cmdEnter(ed) {
    var info = selInfo(ed);
    if (!info) return;
    var doc = ed.crdt;
    var b = doc.block(info.bid);
    if (!b) return;
    var t = doc.type(b);
    if (t === 'code') { e2insertText(ed, '\n'); return; }
    if (t === 'hr') { var nxt = nextAlive(ed, info.bid); if (nxt) caretAtBlock(ed, nxt, 0); return; }
    if (info.inCell) { cellEnter(ed, info); return; }
    if (!info.collapsed) { deleteItems(ed, info); info = selInfo(ed); if (!info) return; b = doc.block(info.bid); t = doc.type(b); }
    var items = doc.aliveItems(b);
    var off = Math.min(info.start, items.length);
    var head = items.slice(0, off).map(itemToSrc);
    var tail = items.slice(off).map(itemToSrc);
    if (t === 'li' || t === 'task' || t === 'quote') { if (!textOfItems(items).trim()) { outdentEmpty(ed, info, b, t); return; } }
    doc.transact(function () {
      // 尾部内容移入新块
      if (tail.length) {
        doc.remove(b, off, items.length);
      }
      var indent = doc.prop(b, 'indent', 0);
      var nb = doc.insertBlock(b.id, null, t === 'heading' ? 'p' : t, t === 'heading' ? {} : { indent: indent, ordered: false, checked: false }, tail);
      if (t === 'li' && doc.prop(b, 'ordered', false)) doc.setProp(nb.id, 'ordered', true);
    });
    refreshBlocks(ed, null);
    var nbKey = afterKeyOf(doc, b);
    caretAtBlock(ed, nbKey, 0);
    emitChange(ed);
  }
  function textOfItems(items) { return items.map(itemText).join(''); }
  function itemToSrc(it) { return { ch: cloneCh(it.ch), marks: marksPlain(it) }; }
  function marksPlain(it) {
    if (!it.marks) return null;
    var m = {};
    for (var k in it.marks) m[k] = it.marks[k].v;
    return m;
  }
  function afterKeyOf(doc, b) {
    var roots = doc.rootBlocks();
    for (var i = 0; i < roots.length; i++) if (sameId(roots[i].id, b.id)) return i + 1 < roots.length ? keyOf(roots[i + 1].id) : keyOf(roots[roots.length - 1].id);
    return null;
  }
  function nextAlive(ed, bid) {
    var roots = ed.crdt.rootBlocks();
    for (var i = 0; i < roots.length; i++) if (keyOf(roots[i].id) === bid) return i + 1 < roots.length ? keyOf(roots[i + 1].id) : null;
    return null;
  }
  function outdentEmpty(ed, info, b, t) {
    var doc = ed.crdt;
    if (t === 'quote' || (t === 'li' && !(doc.prop(b, 'indent', 0) > 0))) {
      // 转普通段落
      doc.transact(function () { doc.setProp(b.id, 'type', 'p'); });
    } else {
      doc.transact(function () { doc.setProp(b.id, 'indent', Math.max(0, doc.prop(b, 'indent', 0) - 1)); });
    }
    refreshBlocks(ed, null);
    caretAtBlock(ed, keyOf(b.id), 0);
    emitChange(ed);
  }
  function e2insertText(ed, text) {
    var info = selInfo(ed);
    if (!info) return;
    var el = info.el;
    var b = ed.crdt.block(info.bid);
    if (!b) return;
    ed.crdt.transact(function () {
      if (!info.collapsed) deleteItems(ed, info, true);
      var ins = [];
      for (var i = 0; i < text.length; i++) ins.push({ ch: text[i], marks: null });
      ed.crdt.insert(b, info.start, ins);
    });
    rerenderBlockAt(ed, keyOf(b.id), info.start + text.length);
    emitChange(ed);
  }
  // 删除选区（同块删字符；跨块：尾块剩余并入首块，中间块删除）
  function deleteItems(ed, info, skipRefresh) {
    var doc = ed.crdt;
    if (info.collapsed && !info.multi) return;
    var sB = doc.block(info.bid), eB = doc.block(info.bidE);
    if (!sB || !eB) return;
    if (sameId(sB.id, eB.id) && !info.multi) {
      doc.transact(function () { doc.remove(sB, info.start, info.end); });
      if (!skipRefresh) { rerenderBlockAt(ed, keyOf(sB.id), info.start); }
      return;
    }
    // 跨块
    var roots = doc.rootBlocks();
    var si = -1, ei = -1;
    for (var i = 0; i < roots.length; i++) {
      if (sameId(roots[i].id, sB.id)) si = i;
      if (sameId(roots[i].id, eB.id)) ei = i;
    }
    if (si < 0 || ei < 0) return;
    if (si > ei) { var tmp = si; si = ei; ei = tmp; var tb = sB; sB = eB; eB = tb; var to = info.start; info.start = info.end; info.end = to; }
    var tailItems = [];
    doc.transact(function () {
      tailItems = doc.aliveItems(eB).slice(info.end).map(itemToSrc);
      for (var k = si; k <= ei; k++) {
        var bk = roots[k];
        if (k === si) doc.remove(bk, info.start, doc.aliveItems(bk).length);
        else if (k === ei) doc.remove(bk, 0, info.end);
        else doc.setDel(bk.id, 1);
      }
      if (tailItems.length && sameId(roots[si].id, sB.id)) doc.insert(sB, info.start, tailItems);
      // 中间块删除后，eB 若空且非首块则删除
      if (keyOf(eB.id) !== keyOf(sB.id) && !doc.aliveItems(eB).length) doc.setDel(eB.id, 1);
    });
    if (!skipRefresh) { refreshBlocks(ed, null); caretAtBlock(ed, keyOf(sB.id), info.start); }
  }
  // 退格合并到上一块
  function cmdBackspace(ed) {
    var info = selInfo(ed);
    if (!info) return;
    if (info.multi) { deleteItems(ed, info); emitChange(ed); return; }
    if (!info.collapsed) { deleteItems(ed, info); emitChange(ed); return; }
    if (info.inCell && info.start === 0) { cellNav(ed, -1, true); return; }
    if (info.start > 0) return; // 默认行为：execCommand delete
    var doc = ed.crdt;
    var b = doc.block(info.bid);
    if (!b) return;
    var t = doc.type(b);
    // 列表降级
    if (t === 'li' || t === 'task') {
      if (doc.prop(b, 'indent', 0) > 0) { doc.transact(function () { doc.setProp(b.id, 'indent', doc.prop(b, 'indent', 0) - 1); }); refreshBlocks(ed, null); caretAtBlock(ed, keyOf(b.id), 0); emitChange(ed); return; }
      doc.transact(function () { doc.setProp(b.id, 'type', 'p'); });
      refreshBlocks(ed, null); caretAtBlock(ed, keyOf(b.id), 0); emitChange(ed); return;
    }
    if (t === 'quote') { doc.transact(function () { doc.setProp(b.id, 'type', 'p'); }); refreshBlocks(ed, null); caretAtBlock(ed, keyOf(b.id), 0); emitChange(ed); return; }
    if (t === 'heading') { doc.transact(function () { doc.setProp(b.id, 'type', 'p'); }); refreshBlocks(ed, null); caretAtBlock(ed, keyOf(b.id), info.start); emitChange(ed); return; }
    // 与上一块合并
    var roots = doc.rootBlocks();
    var idx = -1;
    for (var i = 0; i < roots.length; i++) if (sameId(roots[i].id, b.id)) { idx = i; break; }
    if (idx <= 0) return;
    var prev = roots[idx - 1];
    var pt = doc.type(prev);
    if (pt === 'table') { var cells = doc.order(prev.id).filter(doc.alive.bind(doc)); focusCell(ed, keyOf(prev.id), Math.ceil(cells.length / Math.max(1, doc.prop(prev, 'cols', 1))) - 1, 99, true); return; }
    if (pt === 'hr') { doc.transact(function () { doc.setDel(prev.id, 1); }); refreshBlocks(ed, null); return; }
    if (pt === 'code' || doc.textOf(prev) === '' ) {
      // code 块前合并：跳到 code 块尾
      if (pt === 'code') { caretAtBlock(ed, keyOf(prev.id), 1e9); return; }
    }
    var prevLen = doc.aliveItems(prev).length;
    doc.transact(function () {
      var items = doc.aliveItems(b).map(itemToSrc);
      doc.insert(prev, prevLen, items);
      doc.setDel(b.id, 1);
    });
    refreshBlocks(ed, null);
    caretAtBlock(ed, keyOf(prev.id), prevLen);
    emitChange(ed);
  }
  function cmdDelete(ed) {
    var info = selInfo(ed);
    if (!info) return;
    if (info.multi || !info.collapsed) { deleteItems(ed, info); emitChange(ed); return; }
    if (info.inCell) return;
    var doc = ed.crdt;
    var b = doc.block(info.bid);
    var items = doc.aliveItems(b);
    if (info.start < items.length) return; // 默认删除字符
    var roots = doc.rootBlocks();
    var idx = -1;
    for (var i = 0; i < roots.length; i++) if (sameId(roots[i].id, b.id)) { idx = i; break; }
    if (idx < 0 || idx + 1 >= roots.length) return;
    var next = roots[idx + 1];
    var nt = doc.type(next);
    if (nt === 'table') { focusCell(ed, keyOf(next.id), 0, 0); return; }
    if (nt === 'hr') { doc.transact(function () { doc.setDel(next.id, 1); }); refreshBlocks(ed, null); return; }
    if (nt === 'code') { caretAtBlock(ed, keyOf(next.id), 0); return; }
    doc.transact(function () {
      var nItems = doc.aliveItems(next).map(itemToSrc);
      doc.insert(b, info.start, nItems);
      doc.setDel(next.id, 1);
    });
    refreshBlocks(ed, null);
    caretAtBlock(ed, keyOf(b.id), info.start);
    emitChange(ed);
  }
  // Tab：单元格导航 / 列表缩进
  function cmdTab(ed, e) {
    var info = selInfo(ed);
    if (!info) return;
    if (info.inCell) { cellNav(ed, e.shiftKey ? -1 : 1, false); return; }
    var b = ed.crdt.block(info.bid);
    if (!b) return;
    var t = ed.crdt.type(b);
    if (t === 'li' || t === 'task') {
      var doc = ed.crdt;
      doc.transact(function () {
        var ind = doc.prop(b, 'indent', 0);
        doc.setProp(b.id, 'indent', e.shiftKey ? Math.max(0, ind - 1) : Math.min(3, ind + 1));
      });
      refreshBlocks(ed, null);
      caretAtBlock(ed, keyOf(b.id), info.start);
      emitChange(ed);
      return;
    }
    e2insertText(ed, '  ');
  }
  function cellNav(ed, dir, toEnd) {
    var info = selInfo(ed);
    if (!info || !info.inCell) return;
    var bid = info.bid;
    var table = info.el.querySelector('table');
    if (!table) return;
    var cell = info.cell;
    var r = cell.parentElement.rowIndex, c = cell.cellIndex + dir;
    var rows = [].slice.call(table.rows);
    if (c >= rows[r].cells.length) { r++; c = 0; }
    if (c < 0) { r--; if (r < 0) return; c = rows[r].cells.length - 1; }
    if (r >= rows.length) { addTableRow(ed, bid, rows.length, 0); return; }
    focusCell(ed, bid, r, c, toEnd && dir < 0);
  }
  function cellEnter(ed, info) {
    var bid = info.bid;
    var table = info.el.querySelector('table');
    if (!table) return;
    var r = info.cell.parentElement.rowIndex, c = info.cell.cellIndex;
    var rows = [].slice.call(table.rows);
    if (r + 1 < rows.length) { focusCell(ed, bid, r + 1, c); return; }
    addTableRow(ed, bid, rows.length, c);
  }
  function addTableRow(ed, bid, atRow, col) {
    var doc = ed.crdt;
    var t = doc.block(bid);
    var cells = doc.order(t.id).filter(doc.alive.bind(doc));
    var cols = Math.max(1, doc.prop(t, 'cols', 1));
    doc.transact(function () {
      var last = cells.length ? cells[cells.length - 1] : null;
      for (var c = 0; c < cols; c++) {
        last = doc.insertBlock(last ? last.id : null, t.id, 'cell', {}, []);
      }
 doc.setProp(t.id, 'rows', (doc.prop(t, 'rows', 0) || Math.ceil(cells.length / cols)) + 1);
    });
    refreshBlocks(ed, null);
    focusCell(ed, bid, atRow, col || 0);
    emitChange(ed);
  }

  /* ---------- 表格结构编辑：增删行列、删整表 ---------- */
  // 当前光标所在的表格上下文（不在单元格里返回 null）
  function tableCtx(ed) {
    var info = selInfo(ed);
    if (!info || !info.inCell || !info.cell) return null;
    var doc = ed.crdt;
    var table = doc.block(info.bid);
    if (!table || doc.type(table) !== 'table') return null;
    var tblEl = info.el.querySelector('table');
    if (!tblEl) return null;
    var cells = doc.order(table.id).filter(doc.alive.bind(doc));
    var cols = Math.max(1, doc.prop(table, 'cols', 1));
    var rows = Math.ceil(cells.length / cols);
    var r = info.cell.parentElement.rowIndex;
    var c = info.cell.cellIndex;
    if (!(r >= 0 && r < rows && c >= 0 && c < cols)) return null;
    return { doc: doc, table: table, tblEl: tblEl, cells: cells, cols: cols, rows: rows, r: r, c: c };
  }
  // 第 atRow 行之前那个锚点：首行锚在表格块上，其余锚在上一行最后一格
  function rowAnchor(ctx, atRow) {
    if (atRow <= 0) return ctx.table.id;
    var b = ctx.cells[atRow * ctx.cols - 1];
    return b ? b.id : ctx.table.id;
  }
  // 第 atRow 行、第 atCol 列之前那个锚点（atCol=0 退化为行首锚点）
  function colAnchor(ctx, atRow, atCol) {
    if (atCol <= 0) return rowAnchor(ctx, atRow);
    var b = ctx.cells[atRow * ctx.cols + atCol - 1];
    return b ? b.id : rowAnchor(ctx, atRow);
  }
  // where: 'above' | 'below'
  function tableInsertRow(ed, where) {
    var ctx = tableCtx(ed);
    if (!ctx) { toast(ed, '把光标放进表格单元格再操作'); return; }
    var atRow = where === 'above' ? ctx.r : ctx.r + 1;
    ctx.doc.transact(function () {
      var after = rowAnchor(ctx, atRow);
      for (var c = 0; c < ctx.cols; c++) after = ctx.doc.insertBlock(after, ctx.table.id, 'cell', {}, []);
      ctx.doc.setProp(ctx.table.id, 'rows', ctx.rows + 1);
    });
    refreshBlocks(ed, null);
    focusCell(ed, keyOf(ctx.table.id), atRow, ctx.c);
    emitChange(ed);
  }
  // where: 'left' | 'right'
  function tableInsertCol(ed, where) {
    var ctx = tableCtx(ed);
    if (!ctx) { toast(ed, '把光标放进表格单元格再操作'); return; }
    var atCol = where === 'left' ? ctx.c : ctx.c + 1;
    ctx.doc.transact(function () {
      for (var r = 0; r < ctx.rows; r++) {
        ctx.doc.insertBlock(colAnchor(ctx, r, atCol), ctx.table.id, 'cell', {}, []);
      }
      ctx.doc.setProp(ctx.table.id, 'cols', ctx.cols + 1);
    });
    refreshBlocks(ed, null);
    focusCell(ed, keyOf(ctx.table.id), ctx.r, atCol);
    emitChange(ed);
  }
  // mode: 'left' | 'center' | 'right'；作用于光标所在列
  function tableAlignCol(ed, mode) {
    var ctx = tableCtx(ed);
    if (!ctx) { toast(ed, '把光标放进表格单元格再操作'); return; }
    var align = (ctx.doc.prop(ctx.table, 'align', null) || []).slice();
    while (align.length < ctx.cols) align.push('');
    align[ctx.c] = (align[ctx.c] === mode) ? '' : mode;   // 重复点击 = 取消
    ctx.doc.transact(function () { ctx.doc.setProp(ctx.table.id, 'align', align); });
    refreshBlocks(ed, null);
    focusCell(ed, keyOf(ctx.table.id), ctx.r, ctx.c);
    emitChange(ed);
  }
  function tableDeleteRow(ed) {
    var ctx = tableCtx(ed);
    if (!ctx) { toast(ed, '把光标放进表格单元格再操作'); return; }
    if (ctx.rows <= 1) { tableDelete(ed); return; }   // 只剩一行 = 整表删掉
    var r = ctx.r;
    ctx.doc.transact(function () {
      for (var c = 0; c < ctx.cols; c++) {
        var b = ctx.cells[r * ctx.cols + c];
        if (b) ctx.doc.setDel(b.id, 1);
      }
      ctx.doc.setProp(ctx.table.id, 'rows', ctx.rows - 1);
    });
    refreshBlocks(ed, null);
    focusCell(ed, keyOf(ctx.table.id), Math.min(r, ctx.rows - 2), ctx.c);
    emitChange(ed);
  }
  function tableDeleteCol(ed) {
    var ctx = tableCtx(ed);
    if (!ctx) { toast(ed, '把光标放进表格单元格再操作'); return; }
    if (ctx.cols <= 1) { tableDelete(ed); return; }
    var c0 = ctx.c;
    ctx.doc.transact(function () {
      for (var r = 0; r < ctx.rows; r++) {
        var b = ctx.cells[r * ctx.cols + c0];
        if (b) ctx.doc.setDel(b.id, 1);
      }
      ctx.doc.setProp(ctx.table.id, 'cols', ctx.cols - 1);
    });
    refreshBlocks(ed, null);
    focusCell(ed, keyOf(ctx.table.id), ctx.r, Math.min(c0, ctx.cols - 2));
    emitChange(ed);
  }
  function tableDelete(ed) {
    var ctx = tableCtx(ed);
    if (!ctx) { toast(ed, '把光标放进表格单元格再操作'); return; }
    var doc = ctx.doc, tKey = keyOf(ctx.table.id);
    var idx = indexOfRoot(doc, tKey);
    doc.transact(function () {
      for (var i = 0; i < ctx.cells.length; i++) doc.setDel(ctx.cells[i].id, 1);
      doc.setDel(ctx.table.id, 1);
    });
    refreshBlocks(ed, null);
    var roots = doc.rootBlocks();
    if (!roots.length) {
      var nb = doc.ensureParagraph();
      caretAtBlock(ed, keyOf(nb.id), 0);
    } else {
      caretAtBlock(ed, keyOf(roots[Math.min(Math.max(idx, 0), roots.length - 1)].id), 0);
    }
    emitChange(ed);
  }
  // 只有光标在表格里才浮出的小图标；菜单点开才显示
  function updateTableBar(ed) {
    var ctl = ed.tblCtl;
    if (!ctl) return;
    var ctx = (ed.rawMode || ed._destroyed) ? null : tableCtx(ed);
    if (!ctx) { ctl.classList.remove('on'); ed._closeTableMenu(); return; }
    ctl.classList.add('on');
    // 当前列已有对齐 → 对应按钮高亮（默认左对齐是隐式的，不标）
    var amap = { left: 'alignLeft', center: 'alignCenter', right: 'alignRight' };
    var curAlign = (ctx.doc.prop(ctx.table, 'align', null) || [])[ctx.c] || '';
    for (var ak in amap) {
      var ab = ed.tblCtl.querySelector('[data-tbl="' + amap[ak] + '"]');
      if (ab) ab.classList.toggle('on', ak === curAlign);
    }
    var wr = ed.wrap.getBoundingClientRect(), tr = ctx.tblEl.getBoundingClientRect();
    var bw = ctl.offsetWidth || 26, bh = ctl.offsetHeight || 26;
    // 表格铺满正文宽度，右侧没有空位：图标骑在表格右上角边框上，
    // 只压住单元格的右侧内边距，不会盖住文字
    var rightRoom = wr.width - (tr.right - wr.left);
    var left = rightRoom > bw + 10 ? tr.right - wr.left + 8 : tr.right - wr.left - 10;
    var top = tr.top - wr.top - 6;
    ctl.style.left = Math.round(Math.max(0, Math.min(left, wr.width - bw))) + 'px';
    ctl.style.top = Math.round(Math.max(0, top)) + 'px';
    if (ed.tblMenu && ed.tblMenu.classList.contains('on')) ed._positionTableMenu();
  }
  RuisiEditor.prototype._hoverPick = function (rows, cols) {
    if (!this.pickGrid) return;
    var cells = this.pickGrid.children;
    for (var i = 0; i < cells.length; i++) {
      var el = cells[i];
      var on = (+el.getAttribute('data-r') <= rows) && (+el.getAttribute('data-c') <= cols);
      if (on) el.classList.add('on'); else el.classList.remove('on');
    }
    if (this.pickNum) this.pickNum.textContent = cols + ' × ' + rows;
  };
  RuisiEditor.prototype._positionPick = function () {
    var pick = this.pick, anchor = this._pickAnchor;
    if (!pick || !anchor) return;
    var wr = this.wrap.getBoundingClientRect(), br = anchor.getBoundingClientRect();
    var pw = pick.offsetWidth || 168, ph = pick.offsetHeight || 300;
    var left = Math.max(2, Math.min(br.left - wr.left, wr.width - pw - 2));
    var top = br.bottom - wr.top + 7;
    if (top + ph > this.wrap.clientHeight) top = Math.max(2, br.top - wr.top - ph - 7);
    pick.style.left = Math.round(left) + 'px';
    pick.style.top = Math.round(top) + 'px';
    var arrow = pick.querySelector('.rs-pickar');
    if (arrow) {
      var ax = br.left - wr.left - left + br.width / 2 - 5;
      arrow.style.left = Math.round(Math.max(8, Math.min(ax, pw - 20))) + 'px';
    }
  };
  RuisiEditor.prototype._openPick = function (anchor) {
    if (!this.pick) return;
    this._pickAnchor = anchor || this.pickBtn;
    this._hoverPick(2, 3);
    this.pick.classList.add('on');
    this._positionPick();
    if (this.pickBtn) this.pickBtn.classList.add('on');
  };
  RuisiEditor.prototype._closePick = function () {
    if (!this.pick) return;
    this.pick.classList.remove('on');
    if (this.pickBtn) this.pickBtn.classList.remove('on');
  };
  RuisiEditor.prototype._togglePick = function (anchor) {
    if (!this.pick) return;
    if (this.pick.classList.contains('on')) this._closePick();
    else this._openPick(anchor);
  };
  RuisiEditor.prototype.insertTable = function (cols, rows) { cmdTable(this, cols, rows); };
  RuisiEditor.prototype._positionTableMenu = function () {
    var ctl = this.tblCtl, menu = this.tblMenu;
    if (!ctl || !menu) return;
    var cw = ctl.offsetWidth || 26, ch = ctl.offsetHeight || 26;
    var mw = menu.offsetWidth || 150, mh = menu.offsetHeight || 190;
    var wrapW = this.wrap.clientWidth || 0;
    var ctlLeft = parseFloat(ctl.style.left) || 0;
    var ctlTop = parseFloat(ctl.style.top) || 0;
    var left = Math.max(0, Math.min(ctlLeft + cw - mw, wrapW - mw));
    var top = ctlTop + ch + 6;
    if (top + mh > this.wrap.clientHeight) top = Math.max(0, ctlTop - mh - 6);  // 下面放不下就翻到上面
    menu.style.left = Math.round(left - ctlLeft) + 'px';
    menu.style.top = Math.round(top - ctlTop) + 'px';
  };
  RuisiEditor.prototype._openTableMenu = function () {
    if (!this.tblMenu) return;
    this.tblMenu.classList.add('on');
    this._positionTableMenu();
    if (this.tblBtn) this.tblBtn.classList.add('open');
  };
  RuisiEditor.prototype._closeTableMenu = function () {
    if (!this.tblMenu) return;
    this.tblMenu.classList.remove('on');
    if (this.tblBtn) this.tblBtn.classList.remove('open');
  };
  RuisiEditor.prototype._toggleTableMenu = function () {
    if (!this.tblMenu) return;
    if (this.tblMenu.classList.contains('on')) this._closeTableMenu();
    else { updateTableBar(this); this._openTableMenu(); }
  };

  /* ================= 格式 / 块转换 ================= */
  function cmdFormat(ed, kind) {
    if (ed.rawMode) return;
    var info = selInfo(ed);
    if (!info) { toast(ed, '请先点击正文'); return; }
    if (info.multi) { toast(ed, '请在同一块内选择文字'); return; }
    var doc = ed.crdt;
    var b = doc.block(info.bid);
    if (!b) return;
    if (doc.type(b) === 'code') { toast(ed, '代码块内不支持行内格式'); return; }
    var key = kind === 'bold' ? 'strong' : kind === 'italic' ? 'em' : kind === 'strike' ? 'del' : 'code';
    var sel = getSelection();
    if (!sel.rangeCount) return;
    var r = sel.getRangeAt(0);
    if (r.collapsed) {
      // 折叠：切换"下一段输入的格式"——在光标处插入零宽项并标记
      var has = info.start > 0 && hasMarkIdx(doc, b, info.start - 1, key);
      doc.transact(function () {
        var marks = {};
        if (!has) marks[key] = 1;
        var it = doc.insert(b, info.start, [{ ch: '\u200B', marks: marks }]);
      });
      rerenderBlockAt(ed, keyOf(b.id), info.start + 1);
      emitChange(ed);
      return;
    }
    var cur = hasMarkIdx(doc, b, info.start, key);
    doc.transact(function () { doc.format(b, info.start, info.end, key, cur ? null : 1); });
    rerenderBlockAt(ed, keyOf(b.id), info.start);
    // 恢复选区
    try {
      var el = ed.body.querySelector(bidSel(keyOf(b.id)));
      var s = indexToDomPos(el, info.start), e2 = indexToDomPos(el, info.end);
      var rr = document.createRange();
      rr.setStart(s.node, s.off); rr.setEnd(e2.node, e2.off);
      sel.removeAllRanges(); sel.addRange(rr);
    } catch (e) {}
    emitChange(ed);
  }
  function hasMarkIdx(doc, b, idx, key) {
    var it = doc.aliveItems(b)[idx];
    return !!(it && it.marks && it.marks[key] != null);
  }
  function cmdLink(ed) {
    var info = selInfo(ed);
    if (!info) { toast(ed, '请先点击正文'); return; }
    if (info.multi) { toast(ed, '请在同一块内选择文字'); return; }
    var doc = ed.crdt;
    var b = doc.block(info.bid);
    var items = doc.aliveItems(b);
    var cur = info.start < items.length && items[info.start].marks && items[info.start].marks.link ? items[info.start].marks.link.v : '';
    var url = prompt('链接地址：', cur || 'https://');
    if (url === null) return;
    if (info.collapsed) {
      doc.transact(function () { doc.insert(b, info.start, [{ ch: url || '链接', marks: { link: url } }]); });
      rerenderBlockAt(ed, keyOf(b.id), info.start + (url || '链接').length);
    } else {
      doc.transact(function () { doc.format(b, info.start, info.end, 'link', url); });
      rerenderBlockAt(ed, keyOf(b.id), info.start);
    }
    emitChange(ed);
  }
  // 插入图片/链接：网址指向图片文件时显示为图片本身，否则显示为可点击链接
  function looksLikeImageUrl(u) {
    return /^data:image\//i.test(u) || /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)(\?|#|$)/i.test(u);
  }
  function cmdImage(ed) {
    var info = selInfo(ed);
    if (!info) { toast(ed, '请先点击正文'); return; }
    if (info.multi) { toast(ed, '请在同一块内选择文字'); return; }
    var doc = ed.crdt;
    var b = doc.block(info.bid);
    if (doc.type(b) === 'code' || doc.type(b) === 'hr') { toast(ed, '该块不支持插入图片'); return; }
    var url = prompt('图片或链接地址：', 'https://');
    if (url === null) return;
    url = String(url || '').trim();
    if (!url || url === 'https://') return;
    if (looksLikeImageUrl(url)) {
      if (doc.type(b) === 'table' || doc.type(b) === 'cell') { toast(ed, '表格单元格里暂不支持嵌图，请放在表格外'); return; }
      doc.transact(function () { doc.insert(b, info.start, [{ ch: { kind: 'image', url: url, alt: '图片' }, marks: null }]); });
      rerenderBlockAt(ed, keyOf(b.id), info.start + 1);
    } else {
      doc.transact(function () { doc.insert(b, info.start, [{ ch: url, marks: { link: url } }]); });
      rerenderBlockAt(ed, keyOf(b.id), info.start + url.length);
    }
    emitChange(ed);
  }
  function cmdHeading(ed, n) {
    var info = selInfo(ed);
    if (!info) { toast(ed, '请先点击正文'); return; }
    var doc = ed.crdt;
    var b = doc.block(info.bid);
    var t = doc.type(b);
    if (t === 'table' || t === 'hr' || t === 'code' || t === 'cell') { toast(ed, '该块不支持转换为标题'); return; }
    doc.transact(function () {
      if (n && t === 'heading' && doc.prop(b, 'level', 1) === n) doc.setProp(b.id, 'type', 'p');
      else if (n) { doc.setProp(b.id, 'type', 'heading'); doc.setProp(b.id, 'level', n); }
      else doc.setProp(b.id, 'type', 'p');
    });
    refreshBlocks(ed, null);
    caretAtBlock(ed, keyOf(b.id), Math.min(info.start, doc.aliveItems(b).length));
    emitChange(ed);
  }
  function cmdList(ed, ordered) {
    var info = selInfo(ed);
    if (!info) { toast(ed, '请先点击正文'); return; }
    var doc = ed.crdt;
    var b = doc.block(info.bid);
    var t = doc.type(b);
    if (t === 'table' || t === 'hr' || t === 'code') { toast(ed, '该块不支持转换'); return; }
    doc.transact(function () {
      if (t === 'li' && !!doc.prop(b, 'ordered', false) === !!ordered) { doc.setProp(b.id, 'type', 'p'); }
      else { doc.setProp(b.id, 'type', 'li'); doc.setProp(b.id, 'ordered', !!ordered); }
    });
    refreshBlocks(ed, null);
    caretAtBlock(ed, keyOf(b.id), info.start);
    emitChange(ed);
  }
  function cmdTask(ed) {
    var info = selInfo(ed);
    if (!info) { toast(ed, '请先点击正文'); return; }
    var doc = ed.crdt;
    var b = doc.block(info.bid);
    var t = doc.type(b);
    if (t === 'table' || t === 'hr' || t === 'code') { toast(ed, '该块不支持转换'); return; }
    doc.transact(function () {
      if (t === 'task') doc.setProp(b.id, 'type', 'p');
      else { doc.setProp(b.id, 'type', 'task'); doc.setProp(b.id, 'checked', false); }
    });
    refreshBlocks(ed, null);
    caretAtBlock(ed, keyOf(b.id), info.start);
    emitChange(ed);
  }
  function cmdQuote(ed) {
    var info = selInfo(ed);
    if (!info) { toast(ed, '请先点击正文'); return; }
    var doc = ed.crdt;
    var b = doc.block(info.bid);
    var t = doc.type(b);
    if (t === 'table' || t === 'hr' || t === 'code') { toast(ed, '该块不支持转换'); return; }
    doc.transact(function () { doc.setProp(b.id, 'type', t === 'quote' ? 'p' : 'quote'); });
    refreshBlocks(ed, null);
    caretAtBlock(ed, keyOf(b.id), info.start);
    emitChange(ed);
  }
  function cmdCodeblock(ed) {
    var info = selInfo(ed);
    if (!info) { toast(ed, '请先点击正文'); return; }
    var doc = ed.crdt;
    var b = doc.block(info.bid);
    var t = doc.type(b);
    if (t === 'table' || t === 'hr') { toast(ed, '该块不支持转换'); return; }
    doc.transact(function () {
      if (t === 'code') doc.setProp(b.id, 'type', 'p');
      else { doc.setProp(b.id, 'type', 'code'); doc.setProp(b.id, 'lang', ''); }
    });
    refreshBlocks(ed, null);
    caretAtBlock(ed, keyOf(b.id), 0);
    emitChange(ed);
  }
  var CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
  function caretToDocEnd(ed) {
    var doc = ed.crdt;
    var roots = doc.rootBlocks();
    var last = roots.length ? roots[roots.length - 1] : null;
    if (!last) return null;
    caretAtBlock(ed, keyOf(last.id), 0);
    return selInfo(ed);
  }
  function cmdTable(ed, cols, rows) {
    var info = selInfo(ed);
    if (!info) info = caretToDocEnd(ed);              // 从工具栏直接点：光标落到文末再插
    if (!info) { toast(ed, '请先点击正文'); return; }
    var doc = ed.crdt, tb = null;
    cols = Math.max(1, Math.min(12, parseInt(cols, 10) || 3));
    rows = Math.max(2, Math.min(60, parseInt(rows, 10) || 2));
    doc.transact(function () {
      tb = doc.insertBlock(info.bid, null, 'table', { cols: cols, align: [] }, []);
      var last = null;
      for (var h = 0; h < cols; h++) {
        last = doc.insertBlock(last, tb.id, 'cell', {}, parseInlineItems('列' + (CN_NUM[h] || (h + 1))));
      }
      for (var r = 1; r < rows; r++) for (var c = 0; c < cols; c++) last = doc.insertBlock(last, tb.id, 'cell', {}, []);
    });
    refreshBlocks(ed, null);
    if (tb) focusCell(ed, keyOf(tb.id), 0, 0);
    emitChange(ed);
    toast(ed, 'Tab 切换单元格；光标在表格里，右上角会出小图标');
  }
  function cmdHr(ed) {
    var info = selInfo(ed);
    if (!info) { toast(ed, '请先点击正文'); return; }
    var doc = ed.crdt;
    var nb = null;
    doc.transact(function () {
      var hr = doc.insertBlock(info.bid, null, 'hr', {}, []);
      nb = doc.insertBlock(hr.id, null, 'p', {}, []);
    });
    refreshBlocks(ed, null);
    caretAtBlock(ed, keyOf(nb.id), 0);
    emitChange(ed);
  }
  function indexOfRoot(doc, bid) {
    var roots = doc.rootBlocks();
    for (var i = 0; i < roots.length; i++) if (keyOf(roots[i].id) === bid) return i;
    return -1;
  }

  /* ================= 粘贴 / 图片 / 复制 ================= */

  /* ═══════════════════════════════════════════════════════════════════════
   * 剪贴板规范化：把外部 HTML 降级成模型能表达的最小集合
   * ---------------------------------------------------------------------
   * 原则（与 ProseMirror / Lexical 的 clipboard parser 一致）：
   *   - 正向白名单：只认 BLOCK_TAGS / MARK_TAGS 里的标签，其余标签"透明化"
   *     （保留其子节点文本，丢掉标签本身与全部属性）；
   *   - 危险节点整棵丢弃：script/style/iframe/object/embed/link/meta/svg/math
   *     （svg/math 内部可挂脚本，整棵删比逐个属性过滤安全）；
   *   - 只读文本与结构化属性，绝不把属性值当 HTML 用；
   *   - 所有 URL 一律过 safeUrl()，与渲染层同一把关。
   * 输出中间表示 BlockDesc[]：
   *   { type: 'p'|'heading'|'li'|'task'|'quote'|'code'|'table'|'hr'|'frontmatter',
   *     props: {...}, inline: [ {ch:'a', marks:{}} | {kind:'hardbreak'} ] }
   * ═══════════════════════════════════════════════════════════════════════ */
  var HTML_DROP_TAGS = {
    SCRIPT: 1, STYLE: 1, IFRAME: 1, OBJECT: 1, EMBED: 1, LINK: 1, META: 1,
    BASE: 1, FORM: 1, INPUT: 1, BUTTON: 1, SELECT: 1, TEXTAREA: 1,
    SVG: 1, MATH: 1, NOSCRIPT: 1, TEMPLATE: 1, FRAME: 1, FRAMESET: 1, AUDIO: 1, VIDEO: 1
  };
  // 会被当作"块边界"的标签：切块用
  var HTML_BLOCK_TAGS = {
    P: 1, DIV: 1, SECTION: 1, ARTICLE: 1, HEADER: 1, FOOTER: 1, MAIN: 1,
    ASIDE: 1, NAV: 1, ADDRESS: 1, FIGURE: 1, FIGCAPTION: 1, DETAILS: 1,
    SUMMARY: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1,
    UL: 1, OL: 1, LI: 1, BLOCKQUOTE: 1, PRE: 1, TABLE: 1, HR: 1,
    DL: 1, DT: 1, DD: 1
  };
  var HTML_MARK_FOR = {
    STRONG: 'strong', B: 'strong',
    EM: 'em', I: 'em',
    DEL: 'del', S: 'del', STRIKE: 'del',
    CODE: 'code', KBD: 'code', SAMP: 'code', TT: 'code'
  };
  function isDropped(el) { return !!(el && el.nodeType === 1 && HTML_DROP_TAGS[el.tagName]); }

  // 把一段 DOM 里的行内结构摊平成 inline 数组（递归，带 marks 继承）
  function collectInline(node, marks, out) {
    if (!node) return;
    for (var c = node.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) {
        // 只取文本；空白折叠交给调用方（块级文本需要保留换行，行内不需要连续空格）
        var txt = c.nodeValue.replace(/\u00A0/g, ' ');
        var cs = Array.from(txt);
        for (var i = 0; i < cs.length; i++) out.push({ ch: cs[i], marks: marks });
        continue;
      }
      if (c.nodeType !== 1) continue;
      if (isDropped(c)) continue;
      var tag = c.tagName;
      if (tag === 'BR') { out.push({ ch: { kind: 'hardbreak' }, marks: marks }); continue; }
      // 图片
      if (tag === 'IMG') {
        var src = c.getAttribute('src') || '';
        if (/^data:image\//i.test(src)) {
          // 内嵌图（Word/网页常见）：不搬进模型（会让文档体积爆炸），留占位文本
          out.push({ ch: '[' + (c.getAttribute('alt') || '图片') + ']', marks: marks });
        } else {
          var u = safeUrl(src);
          if (u) out.push({ ch: { kind: 'image', url: u, alt: c.getAttribute('alt') || '' }, marks: marks });
        }
        continue;
      }
      // 链接
      if (tag === 'A') {
        var href = safeUrl(c.getAttribute('href') || '');
        var lm = marks;
        if (href) { lm = {}; for (var k in marks) lm[k] = marks[k]; lm.link = href; }
        collectInline(c, lm, out);
        continue;
      }
      // 行内格式
      var mk = HTML_MARK_FOR[tag];
      if (mk) {
        var nm = {}; for (var k2 in marks) nm[k2] = marks[k2];
        if (mk !== 'code' && marks.code) { /* code 内不再叠加其它 mark，保持与解析端一致 */ }
        nm[mk] = 1;
        collectInline(c, nm, out);
        continue;
      }
      // 块级标签出现在行内：当 br 处理，避免两段文字粘连
      if (HTML_BLOCK_TAGS[tag]) {
        if (out.length && !(out[out.length - 1].ch && typeof out[out.length - 1].ch === 'object' && out[out.length - 1].ch.kind === 'hardbreak')) {
          out.push({ ch: { kind: 'hardbreak' }, marks: marks });
        }
        collectInline(c, marks, out);
        continue;
      }
      // 其它未知标签：透明化，只取内容
      collectInline(c, marks, out);
    }
  }
  // 去掉块首尾的纯空白项（HTML 里的缩进换行不该变成正文）
  function trimInline(arr) {
    function isWs(it) { return it.ch && typeof it.ch === 'string' && /^[ \t\r\n]$/.test(it.ch); }
    var a = 0, b = arr.length;
    while (a < b && isWs(arr[a])) a++;
    while (b > a && isWs(arr[b - 1])) b--;
    return arr.slice(a, b);
  }
  function inlineHasContent(arr) {
    for (var i = 0; i < arr.length; i++) {
      var it = arr[i];
      if (it.ch && typeof it.ch === 'object') return true;
      if (it.ch && String(it.ch).trim()) return true;
    }
    return false;
  }
  // <pre> → 代码块：取纯文本，保留换行与缩进
  function preText(el) {
    var t = el.textContent || '';
    return t.replace(/\r/g, '').replace(/\n$/, '');
  }
  // <table> → table 块描述（cols / align / cells）
  function htmlTableDesc(el) {
    var rows = el.querySelectorAll ? el.querySelectorAll('tr') : [];
    var cells = [], maxCols = 0;
    for (var r = 0; r < rows.length; r++) {
      var tds = rows[r].children, row = [];
      for (var c = 0; c < tds.length; c++) {
        var td = tds[c];
        if (td.tagName !== 'TD' && td.tagName !== 'TH') continue;
        var al = safeAlign(td.getAttribute('align') || (td.style && td.style.textAlign) || '');
        row.push({ align: al, inline: trimInline((function () { var o = []; collectInline(td, {}, o); return o; })()) });
      }
      if (row.length) { cells.push(row); if (row.length > maxCols) maxCols = row.length; }
    }
    if (!cells.length) return null;
    return { type: 'table', props: { cols: maxCols }, rows: cells };
  }
  function safeAlign(v) {
    var x = String(v || '').toLowerCase();
    return x === 'center' ? 'center' : x === 'right' ? 'right' : x === 'left' ? 'left' : '';
  }
  // 主入口：HTML 片段 → BlockDesc[]
  function parseHtmlBlocks(html) {
    var docEl;
    try {
      docEl = new DOMParser().parseFromString(String(html == null ? '' : html), 'text/html');
    } catch (e) {
      return [];
    }
    if (!docEl || !docEl.body) return [];
    var blocks = [];
    // 一次遍历 body 的直接子节点；块级各自成块，裸行内文本按段落聚合
    var pendingInline = [];
    function flushInline() {
      var t = trimInline(pendingInline);
      pendingInline = [];
      if (inlineHasContent(t)) blocks.push({ type: 'p', props: {}, inline: t });
    }
    function walk(el) {
      for (var c = el.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) {
          var tv = c.nodeValue.replace(/\u00A0/g, ' ');
          if (tv) {
            var cs = Array.from(tv);
            for (var i = 0; i < cs.length; i++) pendingInline.push({ ch: cs[i], marks: {} });
          }
          continue;
        }
        if (c.nodeType !== 1) continue;
        if (isDropped(c)) continue;
        var tag = c.tagName;
        var hd = /^H([1-6])$/.exec(tag);
        if (hd) {
          flushInline();
          var o = []; collectInline(c, {}, o);
          blocks.push({ type: 'heading', props: { level: +hd[1] }, inline: trimInline(o) });
          continue;
        }
        if (tag === 'P') {
          flushInline();
          var op = []; collectInline(c, {}, op);
          var tp = trimInline(op);
          if (inlineHasContent(tp)) blocks.push({ type: 'p', props: {}, inline: tp });
          continue;
        }
        if (tag === 'PRE') {
          flushInline();
          var code = c.querySelector('code');
          blocks.push({ type: 'code', props: { lang: guessLang(c, code), fence: '```' }, inline: stringItems(preText(c)) });
          continue;
        }
        if (tag === 'BLOCKQUOTE') {
          flushInline();
          var oq = []; collectInline(c, {}, oq);
          var tq = trimInline(oq);
          if (inlineHasContent(tq)) blocks.push({ type: 'quote', props: {}, inline: tq });
          continue;
        }
        if (tag === 'UL' || tag === 'OL') {
          flushInline();
          walkList(c, tag === 'OL', blocks);
          continue;
        }
        if (tag === 'TABLE') {
          flushInline();
          var td2 = htmlTableDesc(c);
          if (td2) blocks.push(td2);
          continue;
        }
        if (tag === 'HR') { flushInline(); blocks.push({ type: 'hr', props: {}, inline: [] }); continue; }
        if (HTML_BLOCK_TAGS[tag]) {
          // div / section / li 游离 / dl 等容器：递归处理，块内保持块语义
          flushInline();
          walk(c);
          flushInline();
          continue;
        }
        // 顶层行内标签：并入当前段落
        var oi = []; collectInline({ firstChild: c, nextSibling: null }, {}, oi);
        for (var q = 0; q < oi.length; q++) pendingInline.push(oi[q]);
      }
    }
    function walkList(listEl, ordered, out) {
      var start = ordered ? Math.max(1, parseInt(listEl.getAttribute('start') || '1', 10) || 1) : 1;
      var depth = 0;
      (function walkItems(parent, ind) {
        for (var c = parent.firstChild; c; c = c.nextSibling) {
          if (c.nodeType !== 1 || c.tagName !== 'LI') continue;
          // 本项目内容（排除嵌套列表）
          var o = [];
          var nested = [];
          for (var k = c.firstChild; k; k = k.nextSibling) {
            if (k.nodeType === 1 && (k.tagName === 'UL' || k.tagName === 'OL')) { nested.push(k); continue; }
            if (k.nodeType === 1 && HTML_DROP_TAGS[k.tagName]) continue;
            collectInline({ firstChild: k, nextSibling: null }, {}, o);
          }
          var ti = trimInline(o);
          var isTask = false, checked = false;
          if (ti.length && ti[0].ch && typeof ti[0].ch === 'string' && /^[ \t]*\[[ xX]\]/.test(ti.map(function (x) { return x.ch && typeof x.ch === 'string' ? x.ch : ''; }).join(''))) {
            isTask = true;
            var joined = ti.map(function (x) { return x.ch && typeof x.ch === 'string' ? x.ch : '\uFFFC'; }).join('');
            var mm = /^[ \t]*\[([ xX])\][ \t]*/.exec(joined);
            checked = mm[1] !== ' ';
            var drop = mm[0].length, acc = 0, cut = 0;
            for (; cut < ti.length && acc < drop; cut++) {
              var cx = ti[cut].ch;
              acc += (cx && typeof cx === 'string') ? Array.from(cx).length : 1;
            }
            ti = ti.slice(cut);
          }
          if (inlineHasContent(ti) || !nested.length) {
            out.push(isTask
              ? { type: 'task', props: { checked: checked, indent: Math.min(3, ind) }, inline: ti }
              : (ordered
                ? { type: 'li', props: { ordered: true, indent: Math.min(3, ind), start: out.length === 0 || true ? start : 1 }, inline: ti }
                : { type: 'li', props: { ordered: false, indent: Math.min(3, ind) }, inline: ti }));
          }
          for (var n = 0; n < nested.length; n++) walkItems(nested[n], ind + 1);
        }
      })(listEl, 0);
    }
    walk(docEl.body);
    flushInline();
    return blocks;
  }
  function guessLang(pre, code) {
    var cls = (pre && pre.className || '') + ' ' + (code && code.className || '');
    var m = /(?:language|lang)-([A-Za-z0-9+#-]+)/.exec(cls);
    if (m) return m[1];
    var d = pre && pre.getAttribute && pre.getAttribute('data-lang');
    return d ? String(d) : '';
  }
  // 中间表示 → 文档（一次事务；与 Markdown 路径共用）
  function applyBlockDescs(doc, afterId, descs) {
    var prev = afterId, first = null;
    for (var i = 0; i < descs.length; i++) {
      var d = descs[i], nb;
      if (d.type === 'table') {
        nb = doc.insertBlock(prev, null, 'table', { cols: d.props.cols, align: [] }, []);
        var last = null;
        for (var r = 0; r < d.rows.length; r++) {
          for (var c = 0; c < d.props.cols; c++) {
            var cell = d.rows[r][c];
            last = doc.insertBlock(last, nb.id, 'cell', {}, cell ? cell.inline : []);
          }
        }
      } else {
        nb = doc.insertBlock(prev, null, d.type, d.props || {}, d.inline || []);
      }
      if (!first) first = nb;
      prev = nb.id;
    }
    return first;
  }
  function applyTypeFromDesc(doc, b, d) {
    var n = doc.aliveItems(b).length;
    if (n) doc.remove(b, 0, n);
    doc.setProp(b.id, 'type', d.type);
    Object.keys(d.props || {}).forEach(function (k) { doc.setProp(b.id, k, d.props[k]); });
    if (d.inline && d.inline.length) doc.insert(b, 0, d.inline);
  }
  function pasteHandler(ed, e) {
    e.preventDefault();
    if (ed.rawMode) {
      var rt = e.clipboardData.getData('text/plain');
      if (rt != null) {
        var pre = ed.rawEl;
        try { document.execCommand('insertText', false, rt); }
        catch (err) { if (pre) pre.textContent += rt; }
        rawHighlight(ed);
      }
      return;
    }
    var info = selInfo(ed);
    if (!info) { focusBody(ed); info = selInfo(ed); }
    if (!info) return;
    var items = e.clipboardData.items || [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].type && items[i].type.indexOf('image/') === 0) {
        var f = items[i].getAsFile();
        if (f) { insertImage(ed, f, info); return; }
      }
    }
    // 富文本优先：从网页 / Word / 飞书复制的内容带 text/html，
    // 走 parseHtmlBlocks 白名单降级，保留加粗、链接、标题、列表、表格。
    // 解析不出任何内容时回落纯文本 —— 两条路径都汇到同一个 applyBlockDescs。
    var html = '';
    try { html = e.clipboardData.getData('text/html') || ''; } catch (errHtml) { html = ''; }
    if (html) {
      var descs = null;
      try { descs = parseHtmlBlocks(html); } catch (errParse) { descs = null; }
      if (descs && descs.length) { insertBlockDescs(ed, descs, info); return; }
    }
    var text = e.clipboardData.getData('text/plain');
    if (!text) return;
    insertMarkdown(ed, text);
  }
  // 把结构化块描述插入文档（与 Markdown 粘贴同一套"空块改型 / 段首插前 / 段中拆分"规则）
  function insertBlockDescs(ed, descs, info) {
    var doc = ed.crdt;
    var b = doc.block(info.bid);
    if (!b) return;
    var t = doc.type(b);
    if (t === 'code') {
      // 代码块里粘贴：只取纯文本，不改变结构
      var flat = '';
      descs.forEach(function (d) {
        (d.inline || []).forEach(function (it) {
          flat += it.ch && typeof it.ch === 'object' ? '' : (it.ch || '');
        });
        flat += '\n';
      });
      e2insertText(ed, flat.replace(/\n$/, ''));
      return;
    }
    var firstDesc = descs[0];
    var isBlockFirst = firstDesc.type !== 'p';
    doc.transact(function () {
      var curItems = doc.aliveItems(b);
      var curN = curItems.length;
      var off = info.start;
      if (isBlockFirst && isTextType(t)) {
        var afterId;
        if (curN === 0) {
          applyTypeFromDesc(doc, b, firstDesc);
          afterId = b.id;
        } else if (off === 0) {
          var prev = prevSiblingRoot(doc, b);
          var nb0 = applyBlockDescs(doc, prev ? prev.id : null, [firstDesc]);
          doc.moveAfter(b.id, nb0.id);
          afterId = nb0.id;
        } else {
          var tail = doc.insertBlock(b.id, null, t, propsForType(doc, b), curItems.slice(off));
          doc.remove(b, off, curN);
          var nb1 = applyBlockDescs(doc, b.id, [firstDesc]);
          doc.moveAfter(tail.id, nb1.id);
          afterId = nb1.id;
        }
        if (descs.length > 1) applyBlockDescs(doc, afterId, descs.slice(1));
        return;
      }
      // 首块是段落：内容并入当前块，其余块依次插入
      doc.insert(b, off, firstDesc.inline || []);
      if (descs.length > 1) applyBlockDescs(doc, b.id, descs.slice(1));
    });
    refreshBlocks(ed, null);
    var roots = doc.rootBlocks();
    var idx = indexOfRoot(doc, keyOf(b.id));
    var target = idx + descs.length - 1 < roots.length ? roots[idx + descs.length - 1] : b;
    caretAtBlock(ed, keyOf(target.id), doc.aliveItems(target).length);
    emitChange(ed);
  }
  function insertMarkdown(ed, text) {
    var info = selInfo(ed);
    if (!info) { focusBody(ed); info = selInfo(ed); }
    if (!info) return;
    var doc = ed.crdt;
    var b = doc.block(info.bid);
    if (!b) return;
    var t = doc.type(b);
    if (t === 'code') { e2insertText(ed, text); return; }
    if (t === 'cell' || info.inCell) {
      e2insertText(ed, text.replace(/\s*\n\s*/g, ' '));
      return;
    }
    var raws = parseBlocks(text);
    if (!raws.length) return;
    if (!info.collapsed || info.multi) { deleteItems(ed, info, true); info = selInfo(ed); if (!info) return; b = doc.block(info.bid); }
    var off = info.start;
    doc.transact(function () {
      var blocks = raws.map(function (r) { return r.raw; });
      var firstCls = classify(blocks[0]);
      var curItems = doc.aliveItems(b);
      var curN = curItems.length;

      // 首块是块级类型（# 标题 / - 列表 / > 引用 / ``` 代码 / --- / frontmatter）时，
      // 不能把标记并入当前段落：并进去就成了段落文本，导出时 escapeLineStarts
      // 又会把行首 # - > 当块标记转义，粘一次多一堆反斜杠。
      if (isBlockType(firstCls.type) && isTextType(t)) {
        var host = b;          // 承载粘贴首块的块
        var insertAfter = b.id; // 后续块挂在这个块之后
        if (curN === 0) {
          // 当前段落是空的：直接把它改型，不额外造块（否则会多一个空段落）
          applyTypeToBlock(doc, b, blocks[0], firstCls);
          host = b;
        } else if (off === 0) {
          // 光标在段首：新块插在当前段落之前，原段落整体保留
          var prev = prevSiblingRoot(doc, b);
          var nb0 = makeBlockFromRaw(doc, prev ? prev.id : null, blocks[0], firstCls);
          doc.moveAfter(b.id, nb0.id);   // 原段落挪到新块之后
          host = nb0;
        } else {
          // 光标在段落中间：光标之后的内容切出去，新块插在两者之间
          var tail = doc.insertBlock(b.id, null, t, propsForType(doc, b), curItems.slice(off));
          doc.remove(b, off, curN);
          var nb1 = makeBlockFromRaw(doc, b.id, blocks[0], firstCls);
          doc.moveAfter(tail.id, nb1.id);
          host = nb1;
        }
        var afterId = host.id;
        for (var i2 = 1; i2 < blocks.length; i2++) {
          var nb2 = makeBlockFromRaw(doc, afterId, blocks[i2], classify(blocks[i2]));
          afterId = nb2.id;
        }
        return;
      }

      // 首块是行内文本：并入当前块（原有语义）
      doc.insert(b, off, inlineOnlyText(blocks[0]));
      var afterId2 = b.id;
      for (var j2 = 1; j2 < blocks.length; j2++) {
        var nb3 = makeBlockFromRaw(doc, afterId2, blocks[j2], classify(blocks[j2]));
        afterId2 = nb3.id;
      }
    });
    refreshBlocks(ed, null);
    var roots = doc.rootBlocks();
    var idx = indexOfRoot(doc, keyOf(b.id));
    var target = idx + raws.length - 1 < roots.length ? roots[idx + raws.length - 1] : b;
    caretAtBlock(ed, keyOf(target.id), doc.aliveItems(target).length);
    emitChange(ed);
  }
  function inlineOnlyText(raw) { return parseInlineItems(raw); }
  // 这些是"块级"类型：粘贴时不能把标记并进段落文本
  function isBlockType(t) {
    return t === 'heading' || t === 'li' || t === 'task' || t === 'quote' ||
      t === 'code' || t === 'hr' || t === 'table' || t === 'frontmatter';
  }
  // 复制块的类型属性（用于把当前段落拆成两半时延续原类型）
  function propsForType(doc, b) {
    var t = doc.type(b), p = {};
    if (t === 'heading') p.level = doc.prop(b, 'level', 1);
    if (t === 'li' || t === 'task') {
      p.indent = doc.prop(b, 'indent', 0);
      p.ordered = doc.prop(b, 'ordered', false);
      p.checked = doc.prop(b, 'checked', false);
      p.start = doc.prop(b, 'start', 1);
    }
    if (t === 'code') { p.lang = doc.prop(b, 'lang', ''); p.fence = doc.prop(b, 'fence', '```'); }
    if (t === 'frontmatter') p.fmClose = doc.prop(b, 'fmClose', '---');
    return p;
  }
  // 把一个既有块原地改型：清空内容、换成新类型的属性与文本（粘贴到空段落时用）
  function applyTypeToBlock(doc, b, raw, cls) {
    var n = doc.aliveItems(b).length;
    if (n) doc.remove(b, 0, n);
    var props = {};
    if (cls.type === 'code') { props.lang = cls.lang || ''; props.fence = cls.fence || '```'; }
    else if (cls.type === 'heading') props.level = cls.level || 1;
    else if (cls.type === 'li') {
      props.ordered = !!cls.ordered; props.indent = cls.indent || 0;
      if (cls.ordered) props.start = cls.start || 1;
    }
    else if (cls.type === 'task') { props.checked = !!cls.checked; props.indent = cls.indent || 0; }
    else if (cls.type === 'frontmatter') {
      var fb = fmBody(raw);
      props.fmClose = fb && fb.close === '...' ? '...' : '---';
    }
    doc.setProp(b.id, 'type', cls.type);
    Object.keys(props).forEach(function (k) { doc.setProp(b.id, k, props[k]); });
    var items;
    if (cls.type === 'code') items = stringItems(codeBody(raw));
    else if (cls.type === 'frontmatter') { var fb2 = fmBody(raw); items = stringItems(fb2 ? fb2.body : ''); }
    else if (cls.type === 'hr' || cls.type === 'table') items = [];
    else if (cls.type === 'quote') items = parseInlineItems(quoteLines(raw));
    else items = parseInlineItems(raw.slice(cls.lead || 0));
    if (items.length) doc.insert(b, 0, items);
  }
  // 根块序列里 b 的前一个块（用于"插到当前段落之前"）
  function prevSiblingRoot(doc, b) {
    var roots = doc.rootBlocks();
    for (var i = 0; i < roots.length; i++) {
      if (sameId(roots[i].id, b.id)) return i > 0 ? roots[i - 1] : null;
    }
    return null;
  }
  // 按 Markdown 原始文本建一个块（粘贴与解析共用同一套类型规则）
  function makeBlockFromRaw(doc, afterId, raw, cls) {
    var type = cls.type, props = {}, items = [];
    if (type === 'code') {
      props = { lang: cls.lang || '', fence: cls.fence || '```' };
      items = stringItems(codeBody(raw));
    } else if (type === 'frontmatter') {
      var fb = fmBody(raw);
      props = { fmClose: fb && fb.close === '...' ? '...' : '---' };
      items = stringItems(fb ? fb.body : '');
    } else if (type === 'heading') {
      props = { level: cls.level || 1 };
      items = parseInlineItems(raw.slice(cls.lead || 0));
    } else if (type === 'li') {
      props = cls.ordered
        ? { ordered: true, indent: cls.indent, start: cls.start || 1 }
        : { ordered: false, indent: cls.indent };
      items = parseInlineItems(raw.slice(cls.lead || 0));
    } else if (type === 'task') {
      props = { checked: cls.checked, indent: cls.indent };
      items = parseInlineItems(raw.slice(cls.lead || 0));
    } else if (type === 'quote') {
      items = parseInlineItems(quoteLines(raw));
    } else if (type === 'hr') {
      items = [];
    } else if (type === 'table') {
      items = [];
    } else {
      // 普通段落是默认分支 —— 漏了它，粘贴多段文本时第二段起全变空块
      items = parseInlineItems(raw);
    }
    return doc.insertBlock(afterId, null, type, props, items);
  }
  function inlineItemsSafe(raw, cls) {
    var body = raw.slice(cls.lead || 0);
    return parseInlineItems(cls.type === 'quote' ? quoteLines(raw) : body);
  }
  function insertImage(ed, file, info) {
    var doInsert = function (url) {
      var doc = ed.crdt;
      var b = doc.block(info.bid);
      doc.transact(function () {
        doc.insert(b, info.start, [{ ch: { kind: 'image', url: url, alt: file.name || '' }, marks: null }]);
      });
      rerenderBlockAt(ed, keyOf(b.id), info.start + 1);
      emitChange(ed);
      toast(ed, '图片已插入');
    };
    if (typeof ed.options.uploadImage === 'function') {
      toast(ed, '图片上传中…');
      ed.options.uploadImage(file).then(function (url) { doInsert(url); })
        .catch(function (err) { toast(ed, '图片上传失败'); if (console.error) console.error(err); });
    } else {
      var rd = new FileReader();
      rd.onload = function () { doInsert(rd.result); toast(ed, '已插入图片（内嵌 dataURL）'); };
      rd.readAsDataURL(file);
    }
  }
  function selectionMd(ed) {
    var info = selInfo(ed);
    if (!info || (info.collapsed && !info.multi)) return null;
    var doc = ed.crdt;
    if (!info.multi) {
      var items = doc.aliveItems(doc.block(info.bid));
      return items.slice(info.start, info.end).map(function (it) {
        return it.ch && typeof it.ch === 'object' ? itemMd(it) : it.ch;
      }).join('');
    }
    // 跨块：导出各块 Markdown 后拼接
    var roots = doc.rootBlocks();
    var si = indexOfRoot(doc, info.bid), ei = indexOfRoot(doc, info.bidE);
    if (si < 0 || ei < 0) return null;
    if (si > ei) return null;
    var parts = [];
    for (var k = si; k <= ei; k++) parts.push(blockMd(doc, roots[k], k));
    return parts.join('\n\n');
  }
  function copyHandler(ed, e) {
    if (ed.rawMode) return;
    var md = selectionMd(ed);
    if (md == null) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', md);
  }
  function cutHandler(ed, e) {
    if (ed.rawMode) return;
    var md = selectionMd(ed);
    if (md == null) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', md);
    var info = selInfo(ed);
    if (!info) return;
    if (info.multi || !info.collapsed) { deleteItems(ed, info); emitChange(ed); }
  }

  /* ================= 源码模式 ================= */
  function highlightSource(md) {
    return esc(md).replace(/```[\s\S]*?```/g, function (m) { return '<span class="rs-tc">' + m + '</span>'; });
  }
  // 文本节点内的绝对偏移：把 node 之前的全部可见文本累计起来。
  // 不保存节点引用 —— innerHTML 重建后节点全换，旧引用必失效。
  function rawOffsetOf(el, node, off) {
    if (!el || !node) return null;
    if (node === el) return off;
    var total = 0, found = false;
    (function walk(n) {
      if (found || !n) return;
      if (n === node) { found = true; return; }
      if (n.nodeType === 3) { total += n.nodeValue.length; return; }
      for (var c = n.firstChild; c && !found; c = c.nextSibling) walk(c);
    })(el);
    return found ? total + off : null;
  }
  // 按绝对偏移找回 (文本节点, 节点内偏移)；超出末尾就贴到最后一个文本节点
  function rawPointAt(el, offset) {
    var remain = Math.max(0, offset), lastText = null;
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
    var n;
    while ((n = walker.nextNode())) {
      var len = n.nodeValue.length;
      if (remain <= len) return { node: n, off: remain };
      remain -= len;
      lastText = n;
    }
    return lastText ? { node: lastText, off: lastText.nodeValue.length } : null;
  }
  // 源码高亮后重建 DOM；选区必须在 innerHTML 覆盖之前换算成偏移。
  // 原实现在覆盖之后才 getSelection()：拿到的是已脱离文档的旧节点，
  // setStart 必抛 IndexSizeError 且被空 catch 吞掉 → 光标回行首 →
  // 每敲一个字就被插到开头（实测 abcdef 输 123 得到 32abcdef1）。
  function rawHighlight(ed) {
    if (!ed.rawEl) return;
    var md = ed.rawEl.textContent;
    var sel = getSelection();
    var selSave = null;
    if (sel.rangeCount) {
      var r = sel.getRangeAt(0);
      var a = rawOffsetOf(ed.rawEl, r.startContainer, r.startOffset);
      var b2 = rawOffsetOf(ed.rawEl, r.endContainer, r.endOffset);
      if (a != null) selSave = { start: a, end: b2 == null ? a : Math.max(a, b2), collapsed: r.collapsed };
    }
    ed.rawEl.innerHTML = highlightSource(md);
    if (!selSave) return;
    var pa = rawPointAt(ed.rawEl, selSave.start);
    if (!pa) return;
    try {
      var nr = document.createRange();
      nr.setStart(pa.node, Math.min(pa.off, pa.node.nodeValue.length));
      if (selSave.collapsed) nr.collapse(true);
      else {
        var pb = rawPointAt(ed.rawEl, selSave.end);
        if (pb) nr.setEnd(pb.node, Math.min(pb.off, pb.node.nodeValue.length));
        else nr.collapse(true);
      }
      sel.removeAllRanges(); sel.addRange(nr);
    } catch (e) {
      // 兜底贴末尾，绝不把光标丢回行首（宁可位置偏，也不要乱序）
      try {
        var t2 = rawPointAt(ed.rawEl, Number.MAX_SAFE_INTEGER);
        if (t2) {
          var nr2 = document.createRange();
          nr2.setStart(t2.node, t2.node.nodeValue.length);
          nr2.collapse(true);
          sel.removeAllRanges(); sel.addRange(nr2);
        }
      } catch (e2) {}
    }
  }
  function toggleRawMode(ed) {
    ed._closePick();
    var btn = ed.wrap.querySelector('[data-cmd="raw"]');
    if (ed.rawMode) {
      var text = ed.rawEl ? ed.rawEl.textContent : '';
      var changed = text !== (ed._rawBase != null ? ed._rawBase : text);
      ed.rawMode = false;
      ed.rawEl = null;
      ed._rawBase = null;
      // 源码内容回写模型（同一实例，事务内替换）；内容没变时整篇不动，
      // 避免 blockId 全换、旧块变 tombstone（协作端会当成"整篇删除重发"）。
      if (changed) {
        // 源码模式的编辑是真实的用户动作，必须留下撤销记录：
        // 原实现这里 clear() 把整个撤销栈清空，源码里改坏了按 Ctrl+Z 救不回来。
        // replaceAll 走事务、逆操作已入栈；只切一刀，别和之前的打字并成一个单元。
        ed.undoManager.capture();
        ed.crdt.replaceAll(text);
        ed.undoManager.capture();
      }
      // 视图必须无条件重建：这一步同时负责把源码框换回正常视图
      renderBody(ed);
      var roots = ed.crdt.rootBlocks();
      if (roots.length) caretAtBlock(ed, keyOf(roots[roots.length - 1].id), ed.crdt.textOf(roots[roots.length - 1]).length);
      // 进出源码模式不弹提示：高频操作，提示只会干扰
    } else {
      ed.rawMode = true;
      ed.body.innerHTML = '';
      var pre = document.createElement('div');
      pre.className = 'rs-raw';
      pre.contentEditable = 'true';
      // 记下进入源码模式时的文本快照：退出时若一字未改就不重建文档
      ed._rawBase = ed.crdt.toMarkdown();
      pre.innerHTML = highlightSource(ed._rawBase);
      ed.body.appendChild(pre);
      ed.rawEl = pre;
      focusBody(ed);
      try {
        var r = document.createRange();
        r.selectNodeContents(pre);
        r.collapse(false);
        var sel = getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
      } catch (e) {}
      // 同上：进入源码模式也不提示
    }
    if (btn) btn.classList.toggle('on', ed.rawMode);
    updateTableBar(ed);            // 源码模式下表格工具条必须收起
    updateStatus(ed);
    emitChange(ed);
  }

  /* ================= 事件接线 / 状态栏 / toast / emit ================= */
  function toast(ed, msg) {
    if (!ed.toastEl) {
      ed.toastEl = document.createElement('div');
      ed.toastEl.className = 'rs-toast';
      ed.toastEl.style.bottom = (48 + (ed._instanceId - 1) * 44) + 'px';
      ed.wrap.appendChild(ed.toastEl);
    }
    ed.toastEl.textContent = msg;
    ed.toastEl.classList.add('show');
    clearTimeout(ed._toastT);
    ed._toastT = setTimeout(function () { if (ed.toastEl) ed.toastEl.classList.remove('show'); }, 1800);
  }
  function emitChange(ed) {
    if (!ed._ready) return;
    clearTimeout(ed._emitT);
    ed._emitT = setTimeout(function () {
      if (ed._destroyed) return;
      var md = ed.crdt.toMarkdown();
      ed._changeCbs.forEach(function (cb) { try { cb(md); } catch (e) { if (console.error) console.error(e); } });
      if (ed.options.autosave) autosave(ed, md);
      // 本地快照落盘（防抖），刷新后据此恢复，而不是从 Markdown 重建
      ed._persist();
    }, typeof ed.options.changeDelay === 'number' ? ed.options.changeDelay : 300);
  }
  function autosave(ed, md) {
    var cfg = ed.options.autosave;
    if (!cfg) return;
    var url = typeof cfg === 'string' ? cfg : cfg.url;
    if (!url) return;
    var method = (typeof cfg === 'object' && cfg.method) || 'POST';
    var headers = { 'Content-Type': 'application/json' };
    if (typeof cfg === 'object' && cfg.headers) for (var hk in cfg.headers) headers[hk] = cfg.headers[hk];
    var payload = {};
    if (typeof cfg === 'object' && cfg.extra) for (var ek in cfg.extra) payload[ek] = cfg.extra[ek];
    payload.content = md;
    var self = ed;
    ed._saveSeq++;
    var seq = ed._saveSeq;
    if (ed._saveCtrl) { try { ed._saveCtrl.abort(); } catch (e) {} }
    if (typeof AbortController !== 'undefined') ed._saveCtrl = new AbortController();
    fetch(url, {
      method: method, headers: headers, body: JSON.stringify(payload),
      signal: ed._saveCtrl ? ed._saveCtrl.signal : undefined
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      if (r.status === 204 || r.status === 205) return {};
      return r.text().then(function (t) { if (!t) return {}; try { return JSON.parse(t); } catch (e) { return { raw: t }; } });
    }).then(function (res) {
      if (seq !== self._saveSeq) return;
      if (typeof cfg === 'object' && cfg.onSaved) cfg.onSaved(res);
    }).catch(function (err) {
      if (err && err.name === 'AbortError') return;
      if (typeof cfg === 'object' && cfg.onError) cfg.onError(err);
    });
  }
  function bindEvents(ed) {
    var self = ed;
    ed._on(ed.body, 'input', function (e) {
      if (self.composing || e.isComposing) return;
      if (self.rawMode) { rawHighlight(self); scheduleRawSync(self); return; }
      var info = selInfo(self);
      if (!info) return;
      syncBlockFromDom(self, info.el, info.start);
      applyInputRule(self);
      updateStatus(self);
      emitChange(self);
    });
    ed._on(ed.body, 'compositionstart', function () { self.composing = true; });
    ed._on(ed.body, 'compositionend', function () {
      self.composing = false;
      if (self.rawMode) { rawHighlight(self); scheduleRawSync(self); return; }
      var info = selInfo(self);
      if (info) { syncBlockFromDom(self, info.el, info.start); applyInputRule(self); emitChange(self); }
    });
    ed._on(ed.body, 'keydown', function (e) { keydown(self, e); });
    ed._on(ed.body, 'click', function (e) { click(self, e); });
    ed._on(ed.body, 'mousedown', function (e) { mousedown(self, e); });
    ed._on(ed.body, 'paste', function (e) { pasteHandler(self, e); });
    ed._on(ed.body, 'dragover', function (e) { e.preventDefault(); });
    ed._on(ed.body, 'drop', function (e) {
      e.preventDefault();
      var t = e.dataTransfer.getData('text/plain');
      if (t) insertMarkdown(self, t);
    });
    ed._on(ed.wrap, 'copy', function (e) { copyHandler(self, e); });
    ed._on(ed.wrap, 'cut', function (e) { cutHandler(self, e); });
    ed._on(document, 'selectionchange', function () {
      if (self._destroyed || self.rawMode) return;
      updateStatus(self);
      sendCursorThrottled(self);
      updateTableBar(self);
    });
    ed._on(window, 'scroll', function () { updateTableBar(self); ed._closePick(); }, true);
    ed._on(window, 'resize', function () { updateTableBar(self); });
  }
  // awareness：光标用 Anchor（{ blockId, left }），120ms 节流
  function sendCursorThrottled(ed) {
    if (!ed.sync || !ed.sync.sendCursor || ed.rawMode) return;
    clearTimeout(ed._cursorT);
    ed._cursorT = setTimeout(function () {
      if (ed._destroyed || !ed.sync) return;
      var info = selInfo(ed);
      if (!info) { ed.sync.sendCursor(null); return; }
      var b = ed.crdt.block(info.bid);
      var a = b ? ed.crdt.anchorAt(b, info.start) : null;
      ed.sync.sendCursor(a ? { blockId: a.blockId, left: a.left, idx: a.idx } : null);
    }, 120);
  }
  // 行首输入规则（v2 能力）：#{1,6}空格 / - / 1. / > / - [ ] / ``` / ---
  var INPUT_RULES = [
    { re: /^(#{1,6})\s$/, props: function (m) { return { type: 'heading', level: m[1].length }; } },
    { re: /^[-*+]\s\[( |x|X)\]\s$/, props: function (m) { return { type: 'task', checked: m[1] !== ' ', indent: 0 }; } },
    { re: /^[-*+]\s$/, props: function () { return { type: 'li', ordered: false, indent: 0 }; } },
    { re: /^(\d{1,9})[.)]\s$/, props: function () { return { type: 'li', ordered: true, indent: 0 }; } },
    { re: /^>\s$/, props: function () { return { type: 'quote' }; } },
    { re: /^```$/, props: function () { return { type: 'code', lang: '' }; } }
  ];
  function applyInputRule(ed) {
    if (ed.rawMode || ed.composing || ed._destroyed) return;
    var info = selInfo(ed);
    if (!info || !info.collapsed || info.multi) return;
    var doc = ed.crdt, b = doc.block(info.bid);
    if (!b || doc.type(b) !== 'p') return;
    var text = doc.textOf(b);
    if (!text || text.length > 12) return;
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(text)) {
      var nb = null;
      doc.transact(function () {
        doc.remove(b, 0, doc.aliveItems(b).length);
        doc.setProp(b.id, 'type', 'hr');
        nb = doc.insertBlock(b.id, null, 'p', {}, []);
      });
      if (nb) caretAtBlock(ed, keyOf(nb.id), 0);
      emitChange(ed);
      return;
    }
    for (var i = 0; i < INPUT_RULES.length; i++) {
      var m = INPUT_RULES[i].re.exec(text);
      if (!m) continue;
      var props = INPUT_RULES[i].props(m);
      doc.transact(function () {
        doc.remove(b, 0, doc.aliveItems(b).length);
        for (var k in props) doc.setProp(b.id, k, props[k]);
      });
      caretAtBlock(ed, keyOf(b.id), 0);
      emitChange(ed);
      return;
    }
  }
  var _rawSyncT = null;
  function scheduleRawSync(ed) {
    clearTimeout(_rawSyncT);
    _rawSyncT = setTimeout(function () {
      if (!ed.rawMode || !ed.rawEl || ed._destroyed) return;
      var text = ed.rawEl.textContent;
      // 源码模式输入同步：同样只能在同一实例内 replaceAll（换实例会让 undo/sync/change 全指向旧文档）
      ed.crdt.replaceAll(text);
      emitChange(ed);
    }, 500);
  }
  function keydown(ed, e) {
    if (ed.composing || e.isComposing || e.keyCode === 229) return;
    var mod = e.ctrlKey || e.metaKey;
    if (mod) {
      var k = e.key.toLowerCase();
      if (k === 'b') { e.preventDefault(); return cmdFormat(ed, 'bold'); }
      if (k === 'i') { e.preventDefault(); return cmdFormat(ed, 'italic'); }
      if (k === 'k') { e.preventDefault(); return cmdLink(ed); }
      if (k === '`') { e.preventDefault(); return cmdFormat(ed, 'code'); }
      if (k === 's') { e.preventDefault(); return saveShortcut(ed); }
      // Ctrl/⌘+Shift+Z 是"重做"的通行键位（Word / VSCode / macOS），
      // 不能和 Ctrl+Z 一起绑成撤销，否则习惯重做的人一按就把内容又删一段
      if (k === 'z') { e.preventDefault(); return e.shiftKey ? ed.undoManager.redo() : ed.undoManager.undo(); }
      if (k === 'y') { e.preventDefault(); return ed.undoManager.redo(); }
      if (k === '/') { e.preventDefault(); return toggleRawMode(ed); }
      if (/^[1-6]$/.test(e.key)) { e.preventDefault(); return cmdHeading(ed, +e.key); }
      if (e.key === '0') { e.preventDefault(); return cmdHeading(ed, 0); }
      return;
    }
    if (ed.rawMode) {
      if (e.key === 'Enter') {
        e.preventDefault();
        try { document.execCommand('insertText', false, '\n'); } catch (err) {}
        rawHighlight(ed);
      }
      return;
    }
    switch (e.key) {
      case 'Enter':
        e.preventDefault();
        // Shift+Enter：块内软换行。模型里是 '\n' 字符，导出成裸换行（不带行尾两空格）——
        // '  \n' 是 GFM 硬换行写法，用在软换行上会让别家渲染器把它当硬断开。
        // 真正的硬换行（行尾反斜杠）用 hardbreak 行内节点，两者互不干扰。
        if (e.shiftKey) e2insertText(ed, '\n');
        else cmdEnter(ed);
        break;
      case 'Backspace': {
        var info = selInfo(ed);
        if (!info) break;
        if (info.multi || !info.collapsed || info.start === 0) { e.preventDefault(); cmdBackspace(ed); }
        break;
      }
      case 'Delete': {
        var infoD = selInfo(ed);
        if (!infoD) break;
        var bD = ed.crdt.block(infoD.bid);
        var atEnd = bD && infoD.collapsed && infoD.start >= ed.crdt.aliveItems(bD).length;
        if (infoD.multi || !infoD.collapsed || (atEnd && !infoD.inCell)) { e.preventDefault(); cmdDelete(ed); }
        break;
      }
      case 'Tab': e.preventDefault(); cmdTab(ed, e); break;
      case 'Escape': ed.body.blur(); break;
    }
  }
  function click(ed, e) {
    if (ed.rawMode) return;
    var cb = e.target.closest ? e.target.closest('.rs-cb') : null;
    if (cb) {
      e.preventDefault();
      var blk = cb.closest('.rs-block');
      if (!blk) return;
      var bid = blk.getAttribute('data-bid');
      var b = ed.crdt.block(bid);
      if (!b) return;
      ed.crdt.transact(function () { ed.crdt.setProp(b.id, 'checked', !ed.crdt.prop(b, 'checked', false)); });
      refreshBlocks(ed, null);
      emitChange(ed);
      return;
    }
    var a = e.target.closest ? e.target.closest('a') : null;
    if (a && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      var href = a.getAttribute('href');
      if (href) window.open(href, '_blank');
    }
  }
  function mousedown(ed, e) {
    if (ed.rawMode || e.button !== 0) return;
    var blk = e.target.closest ? e.target.closest('.rs-block') : null;
    if (blk && blk.getAttribute('data-type') === 'hr') {
      e.preventDefault();
      var nx = nextAlive(ed, blk.getAttribute('data-bid'));
      if (nx) caretAtBlock(ed, nx, 0);
      return;
    }
    if (e.target === ed.body) {
      var last = ed.body.lastElementChild;
      if (last && e.clientY > last.getBoundingClientRect().bottom) {
        e.preventDefault();
        var doc = ed.crdt;
        var roots = doc.rootBlocks();
        var lastB = roots[roots.length - 1];
        if (!lastB || (doc.type(lastB) === 'p' && !doc.textOf(lastB))) {
          if (lastB) caretAtBlock(ed, keyOf(lastB.id), doc.textOf(lastB).length);
          return;
        }
        var nb = null;
        doc.transact(function () { nb = doc.insertBlock(lastB.id, null, 'p', {}, []); });
        refreshBlocks(ed, null);
        caretAtBlock(ed, keyOf(nb.id), 0);
        emitChange(ed);
      }
    }
  }
  function saveShortcut(ed) {
    if (ed.options.onSave) { ed.options.onSave(ed.getValue()); return; }
    if (ed.options.autosave) { toast(ed, '保存中…'); autosave(ed, ed.getValue()); return; }
    toast(ed, '未配置保存接口');
    if (console.log) console.log('[RuisiEditor] 未配置保存接口，当前内容：\n' + ed.getValue());
  }

  /* ═══════════════════════════════════════════════════════════════════════
   * RuisiEditor：视图装配（v2 构造方式不变）
   * ═══════════════════════════════════════════════════════════════════════ */
  var INSTANCE_COUNT = 0;
  var PICK_COLS = 6, PICK_ROWS = 10;          // 插入表格选择器的网格大小
  var TOOLS = [
    ['undo', '撤销 (Ctrl+Z)'], ['redo', '重做 (Ctrl+Shift+Z)'], null,
    ['bold', '加粗 (Ctrl+B)'], ['italic', '斜体 (Ctrl+I)'], ['strike', '删除线'], ['code', '行内代码 (Ctrl+`)'], ['link', '链接 (Ctrl+K)'], ['image', '插入图片（网址是图片时直接显示）'], null,
    ['h', '标题 (Ctrl+1..3)'], ['quote', '引用'], ['ul', '无序列表'], ['ol', '有序列表'], ['task', '任务列表'], ['codeblock', '代码块'], ['table', '表格'], ['hr', '分割线'], null,
    ['copy', '复制 Markdown'], ['save', '保存 (Ctrl+S)'], ['raw', '源码模式 (Ctrl+/)']
  ];
  function RuisiEditor(el, options) {
    if (!(this instanceof RuisiEditor)) return new RuisiEditor(el, options);
    this.options = options || {};
    this.el = typeof el === 'string' ? document.querySelector(el) : el;
    if (!this.el) throw new Error('RuisiEditor: 未找到挂载元素');
    injectStyle();
    injectSprite();
    this.rawMode = false;
    this.rawEl = null;
    this.composing = false;
    this._changeCbs = [];
    this._handlers = [];
    this._emitT = null;
    this._toastT = null;
    this._bootT = null;
    this._cursorT = null;
    this._saveSeq = 0;
    this._saveCtrl = null;
    this._ready = false;
    this._destroyed = false;
    this._instanceId = ++INSTANCE_COUNT;
    this._lastDirty = null;
    this.toastEl = null;
    var opt = this.options, self = this;
    var collab = opt.collab || null;
    var store = collab ? (collab.store || collab.journal || null) : null;
    this._store = store;
    this._noteId = (collab && collab.noteId) || 'default';
    // 单实例：Doc 只创建一次，内容变更一律走事务（不允许再出现"换 Doc"路径）
    var initValue = opt.value != null ? opt.value : (opt.markdown || '');
    this._seedValue = initValue;
    this.crdt = new Doc(opt.site);
    this.undoManager = new UndoManager(this.crdt);
    this._build();
    // 主题：变量写到内部 .rs-wrap（内联优先于样式表），css 用实例唯一类隔离
    applyTheme(this.wrap, opt.theme);
    var instClass = 'rs-wrap-' + this._instanceId;
    this.wrap.classList.add(instClass);
    this._customStyle = applyCustomCSS('.' + instClass, opt.css);
    bindEvents(this);          // 原版误写成 this._bind()，全文件没有该方法 → 构造即抛异常
    // 视图唯一刷新入口：模型 change 事件（无协作时也要注册，否则本地编辑不刷新）
    this.crdt.on('change', function (dirty) {
      self._lastDirty = dirty;
      if (self._destroyed || self.rawMode) return;
      refreshBlocks(self, dirty);
    });
    if (!store && !collab) {
      this.crdt.replaceAll(initValue);
      this.undoManager.clear();   // 装载不是用户动作：否则新开编辑器按一次撤销就把正文清空
      renderBody(this);
      this._ready = true;
    }
    if (collab) {
      // seed：只有房间为空（我是第一份内容）才把 value 播种进去；
      // 房间已有内容时以服务端为准，避免同文本不同 id 的正文翻倍
      this.sync = new SyncClient(this.crdt, Object.assign({}, collab, { seed: store ? null : initValue }));
      this.sync.on('peers', function (peers) { renderPeers(self, peers); });
      this.sync.on('protocol', function (m) {
        toast(self, '客户端版本过旧，请升级（服务端协议 ' + (m && m.need) + '）');
      });
      this.sync.on('synced', function () {
        clearTimeout(self._seedT);
        self._markReady();
      });
      if (store) {
        this.sync.attachStore(store, this._noteId);
        this._boot().then(function () {
          if (self._destroyed) return;
          self._markReady();
          if (collab.autoConnect !== false) self.sync.connect();
        });
      } else if (collab.autoConnect !== false) {
        this.sync.connect();
        // 服务端不可达时的兜底：2.5s 后仍没握上手，就按本地 value 起步（离线也能用）
        this._seedT = setTimeout(function () {
          if (self._destroyed || self._ready) return;
          self.crdt.replaceAll(initValue);
          self._markReady();
        }, 2500);
      } else {
        // autoConnect:false = 纯本地使用，直接用 value
        this.crdt.replaceAll(initValue);
        this._markReady();
      }
    }
  }
  // 只标记一次就绪并首帧渲染
  RuisiEditor.prototype._markReady = function () {
    if (this._ready || this._destroyed) return;
    this._ready = true;
    this.undoManager.clear();   // 播种/回放出来的内容同样不算用户动作
    renderBody(this);
    updateStatus(this);
  };
  // 异步恢复：meta → 快照 → 未确认 update，全程只 merge，绝不从 Markdown 重建
  RuisiEditor.prototype._boot = function () {
    var self = this, store = this._store, note = this._noteId;
    return Promise.resolve()
      .then(function () { return store.loadMeta ? store.loadMeta(note) : null; })
      .then(function (meta) {
        if (meta) {
          if (meta.site && !self.options.site) self.crdt.site = meta.site;
          if (typeof meta.clock === 'number' && meta.clock > self.crdt.clock) self.crdt.clock = meta.clock;
        }
        return store.loadSnapshot(note);
      })
      .then(function (snap) {
        if (snap && snap.blocks && snap.blocks.length) { self.crdt.merge(snap); return; }
        var v = self.options.value != null ? self.options.value : (self.options.markdown || '');
        if (v) self.crdt.replaceAll(v);
      })
      .then(function () { return store.pending ? store.pending(note) : []; })
      .then(function (list) {
        (list || []).forEach(function (e) {
          if (!e || !e.update) return;
          try { self.crdt.merge(e.update); }
          catch (err) { if (console.error) console.error('[RuisiEditor] 回放 update 失败：' + err.message); }
        });
      })
      .catch(function (err) { if (console.error) console.error('[RuisiEditor] 本地恢复失败：' + (err && err.message)); });
  };
  // 本地落盘（防抖 1.2s）：快照 + 元信息，刷新后从这里恢复
  RuisiEditor.prototype._persist = function () {
    var self = this;
    if (!this._store) return;
    clearTimeout(this._bootT);
    this._bootT = setTimeout(function () {
      if (self._destroyed) return;
      var store = self._store, note = self._noteId;
      try {
        Promise.resolve(store.saveSnapshot(note, self.crdt.snapshot()))
          .then(function () {
            return store.saveMeta ? store.saveMeta(note, { site: self.crdt.site, clock: self.crdt.clock, protocol: PROTOCOL }) : null;
          })
          .catch(function (e) { if (console.error) console.error('[RuisiEditor] 快照保存失败：' + (e && e.message)); });
      } catch (e) { if (console.error) console.error('[RuisiEditor] 快照保存失败：' + e.message); }
    }, 1200);
  };
  RuisiEditor.prototype._on = function (target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    this._handlers.push({ target: target, type: type, fn: fn });
  };
  RuisiEditor.prototype._build = function () {
    var self = this;
    var wrap = document.createElement('div');
    wrap.className = 'rs-wrap';
    if (this.options.toolbar !== false) {
      var bar = document.createElement('div');
      bar.className = 'rs-toolbar';
      TOOLS.forEach(function (t) {
        if (!t) {
          var sep = document.createElement('span');
          sep.className = 'rs-sep';
          bar.appendChild(sep);
          return;
        }
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'rs-btn';
        b.setAttribute('data-cmd', t[0]);
        b.title = t[1];
        b.innerHTML = '<svg class="rs-ic" aria-hidden="true"><use href="#rs-i-' + t[0] + '"></use></svg>';
        self._on(b, 'mousedown', function (e) { e.preventDefault(); });
        self._on(b, 'click', function () {
          if (t[0] === 'table') { self._togglePick(b); return; }   // 表格：先弹网格选择行列
          self.exec(t[0]);
        });
        if (t[0] === 'table') self.pickBtn = b;
        bar.appendChild(b);
      });
      wrap.appendChild(bar);
    }
    var body = document.createElement('div');
    body.className = 'rs-body';
    body.contentEditable = 'true';
    body.spellcheck = false;
    wrap.appendChild(body);
    // 表格控件：平时只有一个小图标，点开才是菜单
    var tblCtl = document.createElement('div');
    tblCtl.className = 'rs-tblctl';
    var tblBtn = document.createElement('span');
    tblBtn.className = 'rs-tblbtn';
    tblBtn.setAttribute('role', 'button');
    tblBtn.setAttribute('title', '表格操作');
    tblBtn.innerHTML = '<svg class="rs-ic" aria-hidden="true"><use href="#rs-i-table"></use></svg>';
    var tblMenu = document.createElement('div');
    tblMenu.className = 'rs-tblmenu';
    // 表格菜单小图标：统一 14×14 网格、实心主线（去掉半透明副线），与工具栏同一线性语言
    var TI = {
      rowAbove: '<svg viewBox="0 0 14 14"><path d="M7 9.8V3.4M4.4 5.9L7 3.3l2.6 2.6"/><path d="M2.4 11.8h9.2"/></svg>',
      rowBelow: '<svg viewBox="0 0 14 14"><path d="M7 4.2v6.4M4.4 8.1L7 10.7l2.6-2.6"/><path d="M2.4 2.2h9.2"/></svg>',
      colLeft: '<svg viewBox="0 0 14 14"><path d="M10 7H3.6M5.7 4.4L3.1 7l2.6 2.6"/><path d="M11.8 2.4v9.2"/></svg>',
      colRight: '<svg viewBox="0 0 14 14"><path d="M4 7h6.4M8.3 4.4L10.9 7l-2.6 2.6"/><path d="M2.2 2.4v9.2"/></svg>',
      rowDel: '<svg viewBox="0 0 14 14"><path d="M2.6 4h8.8M5.4 4V2.8a.9.9 0 0 1 .9-.9h1.4a.9.9 0 0 1 .9.9V4M3.8 4l.5 6.8a1 1 0 0 0 1 .9h3.4a1 1 0 0 0 1-.9L10.2 4"/><path d="M5.8 6.4v3M8.2 6.4v3"/></svg>',
      colDel: '<svg viewBox="0 0 14 14"><path d="M4 2.6v8.8M10 2.6v8.8"/><path d="M5.8 7h2.4"/></svg>',
      tableDel: '<svg viewBox="0 0 14 14"><rect x="2.2" y="3" width="9.6" height="8" rx="1.2"/><path d="M2.2 5.8h9.6M6.9 3v8"/><path d="M11.6 1.8L2.4 12.2"/></svg>',
      alignLeft: '<svg viewBox="0 0 14 14"><path d="M2 3.6h10M2 7h6M2 10.4h8.2"/></svg>',
      alignCenter: '<svg viewBox="0 0 14 14"><path d="M2 3.6h10M4 7h6M2.9 10.4h8.2"/></svg>',
      alignRight: '<svg viewBox="0 0 14 14"><path d="M2 3.6h10M6 7h6M3.8 10.4h8.2"/></svg>'
    };
    // 横排全图标；o = [cmd, iconKey, tooltip, danger?]，悬停用浏览器 title 提示
    [['rowAbove', 'rowAbove', '上方插入行'], ['rowBelow', 'rowBelow', '下方插入行'],
     ['colLeft', 'colLeft', '左侧插入列'], ['colRight', 'colRight', '右侧插入列'],
     ['sep'],
     ['alignLeft', 'alignLeft', '本列左对齐'], ['alignCenter', 'alignCenter', '本列居中'], ['alignRight', 'alignRight', '本列右对齐'],
     ['sep'],
     ['rowDel', 'rowDel', '删除本行', 1], ['colDel', 'colDel', '删除本列', 1], ['tableDel', 'tableDel', '删除表格', 1]
    ].forEach(function (o) {
      if (o[0] === 'sep') {
        var sp = document.createElement('span');
        sp.className = 'rs-tblsep';
        tblMenu.appendChild(sp);
        return;
      }
      var mi = document.createElement('span');
      mi.className = 'rs-tblmi' + (o[3] ? ' danger' : '');
      mi.setAttribute('data-tbl', o[0]);
      mi.title = o[2];
      mi.setAttribute('aria-label', o[2]);
      var g = document.createElement('span');
      g.className = 'g';
      g.innerHTML = TI[o[1]] || '';
      mi.appendChild(g);
      tblMenu.appendChild(mi);
    });
    tblCtl.appendChild(tblBtn);
    tblCtl.appendChild(tblMenu);
    self._on(tblCtl, 'mousedown', function (e) { e.preventDefault(); });        // 点控件别把选区弄丢
    self._on(tblBtn, 'click', function (e) {
      e.preventDefault(); e.stopPropagation();
      self._toggleTableMenu();
    });
    self._on(tblMenu, 'click', function (e) {
      var t = e.target && e.target.closest ? e.target.closest('[data-tbl]') : null;
      if (!t) return;
      e.preventDefault(); e.stopPropagation();
      self._closeTableMenu();
      self.exec(t.getAttribute('data-tbl'));
    });
    self._on(document, 'mousedown', function (e) {
      if (!tblMenu.classList.contains('on')) return;
      if (tblCtl.contains(e.target)) return;
      self._closeTableMenu();
    }, true);
    self._on(document, 'keydown', function (e) {
      if (e.key === 'Escape' && tblMenu.classList.contains('on')) self._closeTableMenu();
    });
    wrap.appendChild(tblCtl);
    this.tblCtl = tblCtl;
    this.tblBtn = tblBtn;
    this.tblMenu = tblMenu;

    // 插入表格的网格选择器（仿 Typora：悬停选 N 列 × M 行）
    var pick = document.createElement('div');
    pick.className = 'rs-pick';
    var parr = document.createElement('span');
    parr.className = 'rs-pickar';
    pick.appendChild(parr);
    var grid = document.createElement('div');
    grid.className = 'rs-pickgrid';
    for (var pr = 1; pr <= PICK_ROWS; pr++) {
      for (var pc = 1; pc <= PICK_COLS; pc++) {
        var pcell = document.createElement('span');
        pcell.className = 'rs-pcell';
        pcell.setAttribute('data-r', pr);
        pcell.setAttribute('data-c', pc);
        grid.appendChild(pcell);
      }
    }
    pick.appendChild(grid);
    var pfoot = document.createElement('div');
    pfoot.className = 'rs-pickfoot';
    var pnum = document.createElement('span');
    pnum.className = 'rs-picknum';
    var phint = document.createElement('span');
    phint.className = 'rs-pickhint';
    phint.textContent = '列 × 行';
    pfoot.appendChild(pnum);
    pfoot.appendChild(phint);
    pick.appendChild(pfoot);
    self._on(pick, 'mousedown', function (e) { e.preventDefault(); });    // 别抢走正文光标
    self._on(grid, 'mousemove', function (e) {
      var c = e.target && e.target.closest ? e.target.closest('[data-r]') : null;
      if (c) self._hoverPick(+c.getAttribute('data-r'), +c.getAttribute('data-c'));
    });
    self._on(grid, 'mouseleave', function () { self._hoverPick(2, 3); });
    self._on(grid, 'click', function (e) {
      var c = e.target && e.target.closest ? e.target.closest('[data-r]') : null;
      if (!c) return;
      e.preventDefault(); e.stopPropagation();
      var rows = +c.getAttribute('data-r'), cols = +c.getAttribute('data-c');
      self._closePick();
      self.insertTable(cols, rows);
    });
    self._on(document, 'mousedown', function (e) {
      if (!pick.classList.contains('on')) return;
      if (pick.contains(e.target)) return;
      if (self.pickBtn && self.pickBtn.contains(e.target)) return;
      self._closePick();
    }, true);
    self._on(document, 'keydown', function (e) {
      if (e.key === 'Escape' && pick.classList.contains('on')) self._closePick();
    });
    wrap.appendChild(pick);
    this.pick = pick;
    this.pickGrid = grid;
    this.pickNum = pnum;
    this._hoverPick(2, 3);
    var status = document.createElement('div');
    status.className = 'rs-status';
    status.innerHTML = '<span><b data-st="chars">0</b> 字 · <b data-st="blocks">0</b> 块 · <b data-st="type">—</b></span>' +
      '<span class="rs-sync"><span data-st="net" class="rs-dot off"></span><span data-st="peers"></span>跨块选择 · Tab 切换单元格</span>';
    wrap.appendChild(status);
    this.el.innerHTML = '';
    this.el.appendChild(wrap);
    this.wrap = wrap;
    this.body = body;
    this.status = status;
  };
  function renderPeers(ed, peers) {
    if (!ed.status) return;
    var el = ed.status.querySelector('[data-st="peers"]');
    var dot = ed.status.querySelector('[data-st="net"]');
    if (dot && ed.sync) {
      var st = ed.sync.status();
      dot.className = 'rs-dot ' + (st === 'ok' ? 'ok' : st === 'busy' ? 'busy' : st === 'fatal' ? 'err' : 'off');
    }
    if (el) el.textContent = peers && peers.length ? peers.map(function (p) { return p.name || String(p.site).slice(0, 4); }).join('、') + ' 在线 · ' : '';
    // 清除旧高亮 / 光标
    var olds = ed.wrap.querySelectorAll('.rs-peer,.peer-hl');
    for (var i = 0; i < olds.length; i++) {
      if (olds[i].classList.contains('rs-peer')) olds[i].remove();
      else olds[i].classList.remove('peer-hl');
    }
    (peers || []).forEach(function (p) {
      if (!p.cursor) return;
      // Anchor 的 blockId 是 {c,s}；兼容老的 {bid} 形态
      var bk = p.cursor.blockId ? (p.cursor.blockId.c + ':' + p.cursor.blockId.s) : p.cursor.bid;
      if (!bk) return;
      var host = null;
      try { host = ed.body.querySelector('[data-bid="' + cssEsc(bk) + '"]'); } catch (e) { host = null; }
      if (!host) return;
      var pc = /^#[0-9a-f]{3,8}$/i.test(p.color || '') ? p.color : '#A8452E';
      host.classList.add('peer-hl');
      host.style.setProperty('--pc', pc);
      var mark = document.createElement('div');
      mark.className = 'rs-peer';
      mark.style.setProperty('--pc', pc);
      var label = document.createElement('span');
      label.textContent = p.name || p.site;
      label.style.setProperty('--pc', pc);
      mark.appendChild(label);
      host.appendChild(mark);
    });
  }

  /* ---------- v2 兼容 API ---------- */
  RuisiEditor.prototype.getValue = function () { return this.crdt.toMarkdown(); };
  RuisiEditor.prototype.setValue = function (md) {
    var text = md == null ? '' : md;
    this.undoManager.clear();
    if (this.rawMode) {
      this.crdt.replaceAll(text);
      if (this.rawEl) this.rawEl.innerHTML = highlightSource(this.crdt.toMarkdown());
    } else {
      // 同一 Doc 上的替换事务，change 事件负责刷新视图（不再换实例，同步/撤销不失效）
      this.crdt.replaceAll(text);
    }
    this.undoManager.clear();
    this._emit();
  };
  RuisiEditor.prototype.getBlocks = function () {
    var doc = this.crdt;
    return doc.rootBlocks().map(function (b) { return blockMd(doc, b, 0); });
  };
  RuisiEditor.prototype.insertText = function (text) {
    if (this.rawMode) { this._focusRaw(); try { document.execCommand('insertText', false, String(text)); } catch (e) {} return; }
    focusBody(this);
    var info = selInfo(this);
    if (!info) { ensureCaretEnd(this); info = selInfo(this); }
    if (!info) return;
    insertMarkdown(this, String(text));
  };
  RuisiEditor.prototype._focusRaw = function () { focusBody(this); };
  function ensureCaretEnd(ed) {
    var roots = ed.crdt.rootBlocks();
    if (!roots.length) return;
    var last = roots[roots.length - 1];
    caretAtBlock(ed, keyOf(last.id), ed.crdt.textOf(last).length);
  }
  RuisiEditor.prototype.onChange = function (cb) {
    if (typeof cb === 'function') this._changeCbs.push(cb);
    return this;
  };
  RuisiEditor.prototype._emit = function () { emitChange(this); };
  RuisiEditor.prototype.getDoc = function () { return this.crdt; };
  RuisiEditor.prototype.connect = function () { if (this.sync) this.sync.connect(); };
  RuisiEditor.prototype.disconnect = function () { if (this.sync) this.sync.disconnect(); };
  RuisiEditor.prototype.getPeers = function () { return this.sync ? this.sync.getPeers() : []; };
  RuisiEditor.prototype.save = function (url, extra, method) {
    var payload = {};
    if (extra) for (var k in extra) payload[k] = extra[k];
    payload.content = this.getValue();
    return fetch(url, {
      method: method || 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      if (r.status === 204) return {};
      return r.json();
    });
  };
  RuisiEditor.prototype.load = function (url) {
    var self = this;
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (res) {
      var d = res && res.data ? res.data : res;
      var md = d && (d.content != null ? d.content : d.markdown);
      if (typeof md === 'string') self.setValue(md);
      return res;
    });
  };
  RuisiEditor.prototype.toggleRaw = function () { toggleRawMode(this); };
  RuisiEditor.prototype.focus = function () {
    if (this.rawMode) { focusBody(this); return; }
    ensureCaretEnd(this);
  };
  RuisiEditor.prototype.copy = function () {
    var self = this, text = this.getValue();
    function done() { toast(self, '已复制 Markdown'); }
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (e) {}
      ta.remove();
      done();
    }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else fallback();
  };
  RuisiEditor.prototype.exec = function (name) {
    if (this.rawMode && name !== 'raw' && name !== 'copy' && name !== 'save') return;
    // 命令式操作前切一刀，避免和 500ms 内刚打的字并进同一个撤销单元
    if (name !== 'undo' && name !== 'redo' && name !== 'copy' && name !== 'save') this.undoManager.capture();
    switch (name) {
      case 'bold': return cmdFormat(this, 'bold');
      case 'italic': return cmdFormat(this, 'italic');
      case 'strike': return cmdFormat(this, 'strike');
      case 'code': return cmdFormat(this, 'code');
      case 'link': return cmdLink(this);
    case 'image': return cmdImage(this);
      case 'h': {
        var info = selInfo(this);
        var lvl = 1;
        if (info) {
          var b = this.crdt.block(info.bid);
          var t = b && this.crdt.type(b);
          lvl = t === 'heading' ? (this.crdt.prop(b, 'level', 1) >= 3 ? 0 : this.crdt.prop(b, 'level', 1) + 1) : 1;
        }
        return cmdHeading(this, lvl);
      }
      case 'quote': return cmdQuote(this);
      case 'ul': return cmdList(this, false);
      case 'ol': return cmdList(this, true);
      case 'task': return cmdTask(this);
      case 'codeblock': return cmdCodeblock(this);
      case 'table': return cmdTable(this);
      case 'rowAbove': return tableInsertRow(this, 'above');
      case 'rowBelow': return tableInsertRow(this, 'below');
      case 'colLeft': return tableInsertCol(this, 'left');
      case 'colRight': return tableInsertCol(this, 'right');
    case 'alignLeft': return tableAlignCol(this, 'left');
    case 'alignCenter': return tableAlignCol(this, 'center');
    case 'alignRight': return tableAlignCol(this, 'right');
      case 'rowDel': return tableDeleteRow(this);
      case 'colDel': return tableDeleteCol(this);
      case 'tableDel': return tableDelete(this);
      case 'hr': return cmdHr(this);
      case 'undo': return this.undoManager.undo();
      case 'redo': return this.undoManager.redo();
      case 'raw': return toggleRawMode(this);
      case 'copy': return this.copy();
      case 'save': return saveShortcut(this);
    }
  };
  RuisiEditor.prototype.undo = function () { return this.undoManager.undo(); };
  RuisiEditor.prototype.redo = function () { return this.undoManager.redo(); };
  RuisiEditor.prototype.destroy = function () {
    this._closePick();
    if (this._customStyle && this._customStyle.parentNode) {
      this._customStyle.parentNode.removeChild(this._customStyle);
      this._customStyle = null;
    }
    this._destroyed = true;
    clearTimeout(this._emitT);
    clearTimeout(this._toastT);
    clearTimeout(this._bootT);
    clearTimeout(this._cursorT);
    clearTimeout(this._seedT);
    if (this._saveCtrl) { try { this._saveCtrl.abort(); } catch (e) {} }
    if (this.sync) this.sync.disconnect();
    this._handlers.forEach(function (h) {
      try { h.target.removeEventListener(h.type, h.fn); } catch (e) {}
    });
    this._handlers = [];
    this._changeCbs = [];
    this.toastEl = null;
    this.rawEl = null;
    if (this.el) this.el.innerHTML = '';
  };


  /* ================= 出口 ================= */
  var RuisiEditorStatic = RuisiEditor;
  RuisiEditorStatic.Doc = Doc;
  RuisiEditorStatic.fromMarkdown = function (md, site) { return docFromMarkdown(md, site); };
  RuisiEditorStatic.toMarkdown = function (doc) { return docToMarkdown(doc); };
  RuisiEditorStatic.mergeUpdates = mergeUpdates;
  RuisiEditorStatic.UndoManager = UndoManager;
  RuisiEditorStatic.MemoryStore = MemoryStore;
  RuisiEditorStatic.MemoryJournal = MemoryStore;      // 兼容旧名
  RuisiEditorStatic.IndexedDBJournal = IndexedDBJournal;
  RuisiEditorStatic.IndexedDBStore = IndexedDBStore;
  RuisiEditorStatic.NodeFileStore = NodeFileStore;
  RuisiEditorStatic.minVector = minVector;
  RuisiEditorStatic.vecCovers = vecCovers;
  RuisiEditorStatic.SyncClient = SyncClient;
  RuisiEditorStatic.PROTOCOL = PROTOCOL;
  RuisiEditorStatic.selfTest = selfTest;
  RuisiEditorStatic.version = VERSION;
  return RuisiEditorStatic;
}));
