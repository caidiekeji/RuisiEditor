/* ruisi 自测：node test.js */
'use strict';
var R = require('./index.js');
var failures = [];
function ok(c, n) { if (!c) failures.push(n); }

// 1) 内核导出完整（Node 环境，无 DOM）
['Core', 'Doc', 'SyncClient', 'UndoManager', 'MemoryStore', 'NodeFileStore',
  'minVector', 'vecCovers', 'fromMarkdown', 'toMarkdown',
  'freshDoc', 'createCollabSession'].forEach(function (k) {
  ok(typeof R[k] !== 'undefined', 'export:' + k);
});

// 2) 三个 UI 组件可被 require（不实例化，因此不碰 DOM）
ok(typeof R.RuisiEditor === 'function', 'export:RuisiEditor');
ok(typeof R.RuiSheet === 'function', 'export:RuiSheet');
ok(typeof R.RuiMindmap === 'function', 'export:RuiMindmap');
ok(typeof R.SheetCore === 'object' || typeof R.SheetCore === 'function', 'export:SheetCore');
ok(R.version === '1.0.0', 'version');

// 3) 内核属性测试
var st = R.Core.selfTest();
ok(st && st.ok === true, 'selfTest:' + JSON.stringify(st && st.failures));

// 4) 文档读写 + Markdown 往返
var d = new R.Doc('siteA');
d.transact(function () { var b = d.insertBlock(null, null, 'p', {}, []); d.insertString(b, 0, 'hello'); });
ok(d.toMarkdown() === 'hello', 'doc.toMarkdown');
ok(R.toMarkdown(R.fromMarkdown(R.toMarkdown(d), 'siteX')) === R.toMarkdown(d), 'md roundtrip');

// 5) 会话装配（autoConnect=false，不触网）
var sess = R.createCollabSession({
  doc: new R.Doc('siteB'), url: 'ws://127.0.0.1:1/ws', noteId: 't', autoConnect: false
});
ok(sess && sess.doc && sess.sync && sess.um, 'createCollabSession');
sess.sync.disconnect();

// 6) 三个组件都支持 theme/css 定制（浏览器行为由 jsdom 测试覆盖，这里做静态防回归）
var fs = require('fs'), path = require('path');
['editor.js', 'sheet.js', 'mindmap.js'].forEach(function (f) {
  var src = fs.readFileSync(path.join(__dirname, f), 'utf8');
  ok(/options\.theme|opt\.theme/.test(src), f + ':theme');
  ok(/options\.css|opt\.css/.test(src), f + ':css');
  ok(/applyTheme/.test(src) && /applyCustomCSS/.test(src), f + ':theme-helpers');
});

if (failures.length) { console.error('FAILURES:', failures); process.exit(1); }
console.log('ruisi test OK — 内核与三个组件导出均正常');
