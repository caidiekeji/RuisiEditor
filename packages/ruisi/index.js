/*!
 * ruisi — 多人协作组件库（零 DOM 内核 + 三个可直接挂载到容器的 UI 组件）
 *
 *   const { Core, RuisiEditor, RuiSheet, RuiMindmap, createCollabSession } = require('ruisi')
 *
 * 浏览器（UMD，按顺序引入 core.js / editor.js / sheet.core.js / sheet.js / mindmap.js）：
 *   window.RuisiCore / window.RuisiEditor / window.RuiSheet / window.RuiMindmap
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./core.js'),
      require('./editor.js'),
      require('./sheet.core.js'),
      require('./sheet.js'),
      require('./mindmap.js')
    );
  } else {
    root.Ruisi = factory(
      root.RuisiCore,
      root.RuisiEditor,
      root.RuiSheetCore,
      root.RuiSheet,
      root.RuiMindmap
    );
  }
}(typeof self !== 'undefined' ? self : this, function (Core, Editor, SheetCore, Sheet, Mindmap) {
  'use strict';
  return {
    version: '1.0.0',
    // 无 DOM 内核（Node / 浏览器通用）
    Core: Core,
    Doc: Core.Doc,
    SyncClient: Core.SyncClient,
    UndoManager: Core.UndoManager,
    MemoryStore: Core.MemoryStore,
    NodeFileStore: Core.NodeFileStore,
    IndexedDBJournal: Core.IndexedDBJournal,
    minVector: Core.minVector,
    vecCovers: Core.vecCovers,
    fromMarkdown: Core.fromMarkdown,
    toMarkdown: Core.toMarkdown,
    freshDoc: Core.freshDoc,
    createCollabSession: Core.createCollabSession,
    // UI 组件（挂载到你的容器，无需外部 HTML）
    RuisiEditor: Editor,
    RuiSheet: Sheet,
    RuiMindmap: Mindmap,
    SheetCore: SheetCore
  };
}));
