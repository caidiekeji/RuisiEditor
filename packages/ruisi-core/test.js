/* ruisi-core 自测：Node 下直接运行 `node test.js` */
'use strict';
var Core = require('./ruisi-core.js');
var failures = [];
function ok(c, name) { if (!c) failures.push(name); }

// 1) 导出面完整
['Doc', 'UndoManager', 'SyncClient', 'MemoryStore', 'IndexedDBJournal', 'NodeFileStore',
  'minVector', 'vecCovers', 'mergeUpdates', 'fromMarkdown', 'toMarkdown', 'selfTest'].forEach(function (k) {
  ok(typeof Core[k] !== 'undefined', 'export:' + k);
});

// 2) 内置属性测试
var st = Core.selfTest();
ok(st && st.ok === true, 'selfTest:' + JSON.stringify(st && st.failures));

// 3) Doc 基本读写
var d = new Core.Doc('siteA');
d.transact(function () { var b = d.insertBlock(null, null, 'p', {}, []); d.insertString(b, 0, 'hello'); });
ok(d.toMarkdown() === 'hello', 'doc toMarkdown');

// 4) 两副本并发收敛
var a = Core.fromMarkdown('# 标题\n\n段落', 'siteA');
var b = new Core.Doc('siteB');
b.merge(a.diff({}));
a.merge(b.diff(a.stateVector()));
ok(a.hash() === b.hash(), 'converge');
ok(Core.toMarkdown(Core.fromMarkdown(Core.toMarkdown(a), 'siteX')) === Core.toMarkdown(a), 'md roundtrip');

// 5) 向量工具
ok(Core.vecCovers({ s1: 3 }, { s1: 3 }) === true, 'vecCovers true');
ok(Core.vecCovers({ s1: 4 }, { s1: 3 }) === false, 'vecCovers false');
ok(Core.minVector([{ s1: 5 }, { s1: 3 }]).s1 === 3, 'minVector');

// 6) UndoManager 自动捕获
var d2 = new Core.Doc('siteC');
var um = new Core.UndoManager(d2);
d2.transact(function () { var b = d2.insertBlock(null, null, 'p', {}, []); d2.insertString(b, 0, 'x'); });
ok(um.canUndo() === true, 'undo canUndo');
um.undo();
ok(d2.rootBlocks().length === 0 || d2.toMarkdown() === '', 'undo restores');

// 7) 共用装配层：freshDoc / createCollabSession（编辑器 / 表格 / 思维导图共用）
var fd = Core.freshDoc('ruisi-core-test-nonexistent');
ok(fd instanceof Core.Doc, 'freshDoc returns Doc');
var seen = null;
var fakeStore = { name: 'fake-store' };
var sess = Core.createCollabSession({
  doc: fd, url: 'ws://127.0.0.1:1/ws', noteId: 'unit-test',
  name: 'tester', color: '#3E7BC4', autoConnect: false,
  hooks: {
    token: 'tk', store: fakeStore,
    onSession: function (s) { seen = s; }
  }
});
ok(sess.doc === fd && sess.sync && sess.um, 'createCollabSession parts');
ok(sess.noteId === 'unit-test', 'createCollabSession noteId');
ok(sess.sync.token === 'tk', 'createCollabSession token');
ok(sess.sync.store === fakeStore, 'createCollabSession store');
ok(sess.sync.autoConnect === false, 'createCollabSession autoConnect');
ok(seen === sess, 'createCollabSession onSession');
sess.sync.disconnect();
// 顶层 token 与 hooks.token 均可（顶层优先）
var sess2 = Core.createCollabSession({
  doc: new Core.Doc('siteD'), url: 'ws://127.0.0.1:1/ws',
  noteId: 'unit-test-2', token: 'tk2', autoConnect: false
});
ok(sess2.sync.token === 'tk2', 'createCollabSession top-level token');
sess2.sync.disconnect();

if (failures.length) {
  console.error('FAILURES:', failures);
  process.exit(1);
}
console.log('ruisi-core test OK (' + Object.keys(Core).length + ' exports)');
