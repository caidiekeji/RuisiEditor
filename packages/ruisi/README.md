# ruisi

多人实时协作组件库：**零 DOM 的 CRDT 内核** + **三个可直接挂载到你容器里的 UI 组件**（文档编辑器 / 在线表格 / 思维导图）。

- 安装后 `import` 即用，不需要拷贝任何 HTML 或样式文件
- 三个组件内部自带所需 DOM 骨架与样式，你只提供一个容器元素
- 内核零依赖、零 DOM，Node / 浏览器 / 桌面端通用
- 配套一个零依赖的 WebSocket 同步服务，可选启用

## 安装

```bash
npm install ruisi
```

## 一、在无 DOM 的 Node / 逻辑层使用内核

```js
const { Doc, fromMarkdown, toMarkdown, createCollabSession } = require('ruisi')

const doc = fromMarkdown('# 标题\n\n段落', 'site-a')
console.log(toMarkdown(doc))

// 统一装配 Doc + SyncClient + UndoManager
const sess = createCollabSession({
  doc, url: 'ws://localhost:8787/ws', noteId: 'note-1',
  name: '张三', color: '#3E7BC4', autoConnect: false
})
sess.sync.connect()
```

## 二、在浏览器里挂载 UI 组件

组件只需要一个容器；DOM 与样式由组件注入，页面结构完全由你决定。

```html
<div id="editor" style="height:500px"></div>
<div id="sheet"  style="height:500px"></div>
<div id="mind"   style="height:500px"></div>
```

```js
import { RuiSheet, RuiMindmap } from 'ruisi'
// 或 CommonJS: const { RuiSheet, RuiMindmap } = require('ruisi')

const sheet = RuiSheet('#sheet', {
  room: 'demo',                                  // 协作房间（相同房间实时同步）
  name: '张三',
  url: 'ws://localhost:8787/ws',                 // 不传则用当前域名 /ws
  hooks: { onSession: ({ doc, sync }) => {} }    // 可选：权限/审计/历史钩子
})

const mind = RuiMindmap('#mind', { room: 'demo', name: '张三' })

// 释放：清空容器并解绑
sheet.destroy()
mind.destroy()
```

编辑器组件单独引入（它本就是库形态，样式自注入）：

```js
const { RuisiEditor } = require('ruisi/editor')
const ed = new RuisiEditor('#editor', {
  value: '# 你好',
  collab: { url: 'ws://localhost:8787/ws', noteId: 'doc-1', autoConnect: true }
})
```

### 组件 API

| 组件 | 返回句柄 |
|---|---|
| `RuiSheet(container, opts)` | `getDoc() / getSync() / getUndo() / switchSheet(i) / destroy()` |
| `RuiMindmap(container, opts)` | `getDoc() / getSync() / getUndo() / fit() / exportOutline() / destroy()` |
| `new RuisiEditor(el, opts)` | `crdt / sync / undoManager / connect() / destroy()` |

`opts` 通用字段：`room`、`name`、`color`、`url`、`hooks`（`token` / `store` / `onSession` / `canEdit`）。

### 主题定制（theme / css）

三个组件都支持按实例定制样式，**互不干扰，无需 `!important`**。

- `theme`：语义化的 CSS 变量，写到该实例根元素的内联 style 上。
- `css`：该实例专属的补充样式，`:self` 代表组件根元素，会被替换成实例唯一类。

```js
const sheet = RuiSheet('#sheet', {
  room: 'demo',
  theme: { accent: '#e11', ink: '#111', border: '#ddd' }, // 主色 / 文字 / 边框
  css: `
    :self .grid td { font-size: 15px; }
    :self .rs-toolbar { padding: 8px 0; }
  `
})

new RuisiEditor('#editor', {
  theme: { paper: '#fff', ink: '#222', accent: '#07c', lh: 1.9 },
  css: ':self .rs-body { font-size: 18px; }'
})

RuiMindmap('#mind', {
  theme: { accent: '#07c', bg: '#fafafa' },
  css: ':self .tbtn { border-radius: 10px; }'
})
```

各组件可用的 `theme` 语义键（也接受原生变量名，如 `--accent` / `--rs-accent`）：

| 组件 | 语义键 |
|---|---|
| 编辑器 | `paper` `ink` `ink2` `ink3` `accent` `accentSoft` `line` `caret` `codeBg` `codeFg` `lh` `gap` |
| 表格 | `border`(line) `ink` `ink2`(muted) `accent`(primary) |
| 思维导图 | `bg` `panel` `line` `line2` `ink` `ink2` `ink3` `accent` `accentSoft` `ok` `warn` `bad` `radius` `shadow` |

`destroy()` 会一并移除该实例的补充样式，不影响其他实例。组件的默认样式做了作用域隔离（思维导图不会污染宿主的 `body`/全局类）。

### 纯 `<script>` 引入（不用打包器）

按顺序加载，全局对象为 `window.RuisiCore / RuisiEditor / RuiSheetCore / RuiSheet / RuiMindmap`：

```html
<script src="node_modules/ruisi/core.js"></script>
<script src="node_modules/ruisi/editor.js"></script>
<script src="node_modules/ruisi/sheet.core.js"></script>
<script src="node_modules/ruisi/sheet.js"></script>
<script src="node_modules/ruisi/mindmap.js"></script>
<script>
  RuiSheet('#sheet', { room: 'demo' })
</script>
```

## 三、启动协作服务（可选）

```bash
npx ruisi-server          # 或 npm start
```

默认监听 8787，数据落在当前目录的 `.ruisi-data`。环境变量：`PORT`、`RS_TOKEN`、`RS_DATA`、`RS_MAX_ROOMS` 等。服务只提供 `/ws` 同步和 `/health`，**不托管页面**——页面由你的项目自己提供。

## 导出一览

- 内核：`Core`、`Doc`、`SyncClient`、`UndoManager`、`MemoryStore`、`NodeFileStore`、`IndexedDBJournal`、`minVector`、`vecCovers`、`fromMarkdown`、`toMarkdown`、`freshDoc`、`createCollabSession`
- 组件：`RuisiEditor`、`RuiSheet`、`RuiMindmap`、`SheetCore`
- 子路径：`ruisi/core`、`ruisi/editor`、`ruisi/sheet`、`ruisi/sheet-core`、`ruisi/mindmap`、`ruisi/server`

## 测试

```bash
npm test
```
