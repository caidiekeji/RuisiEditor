# ruisi-core

Ruisi Editor 的 CRDT 协作内核，从 `ruisiedito.JS` 抽离的纯 JS 包：**零依赖、零 DOM**，可在 Node / 浏览器 / Tauri 桌面复用。

## 安装

```bash
npm install ./packages/ruisi-core        # 本地路径
# 或发布后： npm install ruisi-core
```

## 使用（Node / CommonJS）

```js
const Core = require('ruisi-core');

const doc = new Core.Doc('my-site');
doc.transact(() => {
  const b = doc.insertBlock(null, null, 'p', {}, []);
  doc.insertString(b, 0, 'hello');
});
console.log(doc.toMarkdown()); // "hello"
```

## 使用（浏览器 / UMD）

```html
<script src="ruisi-core.js"></script>
<script>
  const doc = new RuisiCore.Doc('my-site');
</script>
```

页面里若同时加载编辑器 / 表格 / 思维导图，**core 必须排在最前面**：

```html
<script src="packages/ruisi-core/ruisi-core.js"></script>
<script src="ruisiedito.JS"></script>
<script src="sheet/ruisi-sheet.core.js"></script>
<script src="sheet/ruisi-sheet.js"></script>
```

顺序反了会在编辑器初始化时抛 `RuisiEditor 缺少内核依赖`。

## 导出成员

| 成员 | 说明 |
|---|---|
| `freshDoc(storageKey)` | 新建 Doc，并从 `localStorage[storageKey]` 恢复 site/clock（浏览器无存储时安全降级） |
| `createCollabSession(opts)` | 一次性装配 `Doc + SyncClient + UndoManager`，统一接好 token / 离线 store / 会话钩子 |
| `Doc` | CRDT 文档：块序列 RGA + 块内字符 RGA，`insertBlock/insertString/remove/format/merge/diff/stateVector/snapshot/toMarkdown` |
| `UndoManager` | 按事务捕获的撤销/重做（自动监听 `doc` 的 `tx` 事件） |
| `SyncClient` | 协作同步客户端（WebSocket，协议 `PROTOCOL`） |
| `MemoryStore` / `IndexedDBJournal` / `IndexedDBStore` / `NodeFileStore` | 本地持久化实现（测试 / 浏览器 / Node） |
| `minVector` / `vecCovers` | 状态向量工具（快照 GC 的确认裁决） |
| `mergeUpdates` | 两个 Update 求并（不依赖任一端文档） |
| `fromMarkdown` / `toMarkdown` | Markdown ↔ Doc 转换（确定性） |
| `selfTest` | 内置属性测试，返回 `{ ok, failures }` |
| `PROTOCOL` / `VERSION` | 协议版本与内核版本 |

## 共用装配层：createCollabSession

编辑器、表格、思维导图三处原本各自写了一遍「建 Doc → 建 SyncClient → 建 UndoManager → 接钩子」，现统一收拢到 `createCollabSession`：

```js
const Core = require('ruisi-core');

const sess = Core.createCollabSession({
  doc: Core.freshDoc('my-app-id'),     // 可选；不传则内部 freshDoc(storageKey)
  url: 'ws://localhost:8787/ws',
  noteId: 'note-123',                 // 每个文档/房间必须唯一，避免串房
  name: '张三', color: '#3E7BC4',
  autoConnect: false,                 // 需要时再 sess.sync.connect()
  hooks: {                            // 宿主注入（浏览器里通常是 window.XxxCollab）
    token: 'bearer-xxx',              // 可选：RS_TOKEN 鉴权
    store: myOfflineStore,            // 可选：实现 attachStore 的离线日志存储
    onSession: (s) => console.log(s.noteId, s.doc, s.sync, s.um)
  }
});

sess.sync.connect();
```

返回 `{ doc, sync, um, noteId }`。`token` 也可以直接放在顶层（顶层优先于 `hooks.token`）；`autoConnect` 默认 `true`。

## 与 UI 包的关系

`ruisiedito.JS`（编辑器 UI）与 `ruisiedito.server.js`（同步服务端）复用本包，不再各自维护内核副本。
`ruisiedito.JS` 在浏览器中仍通过 `window.RuisiEditor` 暴露同一套静态成员以保持向后兼容。

## 测试

```bash
node test.js
```
