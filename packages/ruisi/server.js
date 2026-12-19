/*!
 * ruisi-server — 多人协作 WebSocket 同步服务（纯 Node，零依赖）
 *
 *   npx ruisi-server          默认 8787
 *   node server.js [端口]     同上
 *   页面由你的项目自己托管，本服务只负责 /ws 的 CRDT 同步与房间持久化。
 *   环境变量：
 *     PORT=8787               端口
 *     RS_TOKEN=abc,def        允许的 token（逗号分隔）。不配 = 开发模式不鉴权（启动会告警）
 *     RS_DATA=./.ruisi-data  房间快照 / 元信息落盘目录（默认当前工作目录，不写进安装包）
 *     RS_COMPACT=200          累计多少条 update 触发一次快照 compaction
 *
 * 协议（与客户端 ruisiedito.JS 对应）：
 *   客户端 → 服务端
 *     { t:'hello', protocol, site, sv, note, name, color }
 *     { t:'update', update }      CRDT Update（增量或补齐）
 *     { t:'ack', sv }             确认已应用到哪个状态向量
 *     { t:'cursor', site, name, color, cursor }   awareness（Anchor，不进 CRDT）
 *   服务端 → 客户端
 *     { t:'hello', protocol, site:服务端标识, sv }
 *     { t:'update', update }      缺的 / 别人新的
 *     { t:'ack', sv }             已合并
 *     { t:'peer'|'bye'|'cursor' } awareness
 *     { t:'protocol-mismatch', need }  终态：客户端据此停止重连并提示升级
 *
 * 编码：源文件为 UTF-8（无 BOM），所有响应头显式声明 charset=utf-8。
 *     { t:'error', message }
 *
 * v3.1 修复：
 *   - 101 响应回写 Sec-WebSocket-Protocol（带子协议时浏览器才不会拒绝握手）
 *   - token 鉴权（配置 RS_TOKEN 才强制）+ 房间按 note 隔离
 *   - 协议不匹配 → 明确错误 + 断开，客户端不再无限重连
 *   - 房间持久化到磁盘；compaction 用"所有已知 site 的最小确认向量"，
 *     未确认的删除内容绝不回收（离线端不会丢内容）
 *   - 修正 peer/cursor 广播链路；ping→pong；分片帧正确拼接
 */
'use strict';
var http = require('http');
var crypto = require('crypto');
var path = require('path');

var PORT = Number(process.argv[2] || process.env.PORT || 8787);
var PROTOCOL = 3;
var TOKENS = String(process.env.RS_TOKEN || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
var DATA_DIR = process.env.RS_DATA || path.join(process.cwd(), '.ruisi-data');
var COMPACT_EVERY = Number(process.env.RS_COMPACT || 200);
var MAX_FRAME = 8 * 1024 * 1024;
var MAX_CLOCK = Math.pow(2, 53) - 1;   // 与 ruisiedito.JS 的 MAX_CLOCK 对齐，是 sv 水位的合法上界
var MAX_ROOMS = Number(process.env.RS_MAX_ROOMS || 500);      // 房间上限，防单连接刷爆磁盘/内存
var MAX_CLIENTS = Number(process.env.RS_MAX_CLIENTS || 2000); // 连接上限
var IDLE_MS = Number(process.env.RS_IDLE_MS || 120000);       // 空闲超时（含半开连接）
var MAX_NAME = 64, MAX_SITE = 64, MAX_NOTE = 128;
var SITE_RE = /^[A-Za-z0-9_.:-]{1,64}$/;   // site 会进广播与客户端选择器，必须是可打印安全字符
// 一种更新速率上限：每连接每窗口最多 N 条 update
var RATE_MAX = Number(process.env.RS_RATE || 200), RATE_WIN = 10000;
// 单个 update 的资源配额（保守值，远大于正常编辑所需，只为拦截恶意/失控客户端）
var MAX_BLOCKS = Number(process.env.RS_MAX_BLOCKS || 5000);   // 一次 update 最多块数
var MAX_TEXT = Number(process.env.RS_MAX_TEXT || 20000);      // 单块文本最大长度
var MAX_PROPS = Number(process.env.RS_MAX_PROPS || 200);      // 单块 props/marks 键数上限

/* ---------- 加载包内自带的 Doc 内核（自包含，无需 external 依赖） ---------- */
var EditorLib = null;
try {
  EditorLib = require(path.join(__dirname, 'core.js'));
} catch (e) {
  try { EditorLib = require(path.join(__dirname, 'editor.js')); } catch (e2) {}
}
if (!EditorLib || !EditorLib.Doc) { console.error('[ruisi] 无法加载自带内核 core.js，安装包不完整'); process.exit(1); }
var Doc = EditorLib.Doc;
var minVector = EditorLib.minVector;
var NodeFileStore = EditorLib.NodeFileStore;

var store = new NodeFileStore(DATA_DIR);

/* update 包级配额校验：超限返回 false（拒收整包，但不断开连接）。
 * 只做形状与尺寸检查，不做语义校验 —— 语义错误由 doc.merge 的异常兜底。 */
function updateTooLarge(upd) {
  if (!upd || typeof upd !== 'object' || !Array.isArray(upd.blocks)) return true;
  if (upd.blocks.length > MAX_BLOCKS) return true;
  for (var i = 0; i < upd.blocks.length; i++) {
    var b = upd.blocks[i];
    if (!b || typeof b !== 'object') return true;
    if (b.text != null && String(b.text).length > MAX_TEXT) return true;
    var pr = b.props, mk = b.marks;
    if (pr != null && (typeof pr !== 'object' || Object.keys(pr).length > MAX_PROPS)) return true;
    if (mk != null && (typeof mk !== 'object' || Object.keys(mk).length > MAX_PROPS)) return true;
  }
  return false;
}

/* ---------- 房间 ---------- */
function Room(id) {
  this.id = id;
  this.doc = new Doc('srv-' + id.slice(0, 6));
  this.clients = new Set();
  this.online = {};       // site → 1，仅用于 awareness 广播（离线端不在这里）
  this.peers = {};        // site → { name, color, sv }（含离线端：GC 必须把它们算进去）
  this.pending = 0;
  this._saveT = null;
  this._loaded = false;
}
Room.prototype.load = function () {
  var self = this;
  if (this._loaded) return Promise.resolve(this);
  this._loaded = true;
  return Promise.all([store.loadSnapshot(this.id), store.loadMeta(this.id)]).then(function (r) {
    var snap = r[0], meta = r[1];
    if (meta && meta.peers) self.peers = meta.peers;
    if (snap && snap.blocks && snap.blocks.length) {
      try { self.doc.merge(snap); }
      catch (e) { console.error('[server] 快照合并失败 ' + self.id + ': ' + e.message); }
    }
    return self;
  });
};
Room.prototype.broadcast = function (msg, except) {
  var data = JSON.stringify(msg);
  this.clients.forEach(function (c) {
    if (except && c.site === except) return;
    try { if (c.ws.readyState === 1) c.ws.send(data); } catch (e) {}
  });
};
Room.prototype.recordPeer = function (site, info) {
  if (!site) return null;
  var p = this.peers[site] || (this.peers[site] = { name: '', color: '', sv: {} });
  if (info && info.name) p.name = String(info.name).slice(0, MAX_NAME);
  if (info && info.color) p.color = String(info.color).slice(0, 32);
  // sv 只能单调前进（逐 site 取 max）。整体覆盖会让"后到的旧 ack"把确认水位拉回去，
  // 或者被伪造的 sv 谎称"全收到了"，于是 minVector 把未确认的内容回收掉。
  if (info && info.sv) p.sv = maxVector(p.sv || {}, info.sv);
  return p;
};
// 只保留形状合法的向量项：site 必须是安全字符串、值必须是非负有限数且不超过 MAX_CLOCK。
function sanitizeSv(sv) {
  var out = {};
  if (!sv || typeof sv !== 'object') return out;
  for (var s in sv) {
    if (!Object.prototype.hasOwnProperty.call(sv, s)) continue;
    if (!SITE_RE.test(s)) continue;
    var v = sv[s];
    if (typeof v !== 'number' || !isFinite(v) || v < 0) continue;
    // 时钟上限与 CRDT 本体 MAX_CLOCK 一致，防止伪造 sv 把确认水位抬过真实时钟触发误回收
    if (v > MAX_CLOCK) continue;
    out[s] = Math.floor(v);
  }
  return out;
}
// 向量逐 site 取 max；非数值一律按 0（不认识 = 未确认）
function maxVector(a, b) {
  var out = {}, s;
  for (s in a) out[s] = Math.max(out[s] || 0, Number(a[s]) || 0);
  for (s in b) {
    if (!Object.prototype.hasOwnProperty.call(b, s)) continue;
    out[s] = Math.max(out[s] || 0, Number(b[s]) || 0);
  }
  return out;
}
// 最小确认向量：所有已知 site 都确认到的位置；某个 site 没覆盖到就记 0（= 不回收）
Room.prototype.confirmed = function () {
  var list = [];
  for (var s in this.peers) list.push(this.peers[s].sv || {});
  if (!list.length) return null;
  return minVector(list);
};
Room.prototype.save = function (confirmed) {
  var self = this;
  var snap = this.doc.snapshot(confirmed || null);
  return store.saveSnapshot(this.id, snap).then(function () {
    return store.saveMeta(self.id, { protocol: PROTOCOL, peers: self.peers, savedAt: Date.now() });
  }).catch(function (e) { console.error('[server] 保存失败 ' + self.id + ': ' + e.message); });
};
Room.prototype.scheduleSave = function () {
  var self = this;
  // 每个房间的第一次改动立刻同步落盘：进程被 kill（容器 OOM、Ctrl+C 抢跑）时，
  // 至少这一份内容已经在盘上。之后才用防抖，避免连续输入把磁盘打满。
  // 原先一律 600ms 防抖 —— 实测「写入后 400ms 强杀」数据目录为空，整篇笔记丢失。
  if (!this._dirtyOnce) {
    this._dirtyOnce = true;
    this.save(null);
    return;
  }
  clearTimeout(this._saveT);
  this._saveT = setTimeout(function () { self.save(null); }, 600);
};
// 显式刷盘：关闭 / 退避前调用，保证待写内容不丢
Room.prototype.flush = function () {
  clearTimeout(this._saveT);
  this._saveT = null;
  return this.save(this.confirmed());
};
Room.prototype.compact = function () {
  if (this.pending < COMPACT_EVERY) return;
  this.pending = 0;
  this.save(this.confirmed());
};

var rooms = new Map();
function room(id) {
  var r = rooms.get(id);
  if (!r) { r = new Room(id); rooms.set(id, r); }
  return r;
}

/* ---------- RFC 6455 服务端实现 ---------- */
function acceptKey(key) {
  return crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
}
function encodeFrame(str) {
  var payload = Buffer.from(str, 'utf8');
  var len = payload.length, head;
  if (len < 126) {
    head = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, payload]);
}
// 解码器：支持 continuation 分片、ping/pong、大小上限
function makeDecoder(onEvent) {
  var buf = Buffer.alloc(0), fragments = [], fragOp = 0, fragLen = 0;
  return function push(chunk) {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      var b0 = buf[0], b1 = buf[1];
      var fin = (b0 & 0x80) !== 0, op = b0 & 0x0f;
      var masked = (b1 & 0x80) !== 0, len = b1 & 0x7f, off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2); off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        var big = buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_FRAME)) { onEvent({ err: new Error('frame too large') }); return; }
        len = Number(big); off = 10;
      }
      // RFC 6455 §5.1：客户端发来的帧必须带掩码；不带就是协议错误
      if ((op === 0x1 || op === 0x2 || op === 0x0) && !masked) { onEvent({ err: new Error('unmasked client frame') }); return; }
      // 控制帧不能分片、载荷 <= 125
      if (op >= 0x8 && (!fin || len > 125)) { onEvent({ err: new Error('bad control frame') }); return; }
      var maskLen = masked ? 4 : 0;
      if (buf.length < off + maskLen + len) return;
      var payload = Buffer.from(buf.slice(off + maskLen, off + maskLen + len));
      if (masked) {
        var mask = buf.slice(off, off + 4);
        for (var i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      }
      buf = buf.slice(off + maskLen + len);
      if (op === 0x8) { onEvent({ close: true }); return; }
      if (op === 0x9) { onEvent({ ping: payload }); continue; }
      if (op === 0xA) continue;
      if (op === 0x0) {
        fragments.push(payload); fragLen += payload.length;
        if (fragLen > MAX_FRAME) { onEvent({ err: new Error('message too large') }); return; }
        if (fin) {
          var all = Buffer.concat(fragments);
          fragments = []; fragLen = 0;
          if (fragOp === 0x1 || fragOp === 0x2) onEvent({ payload: all });
        }
        continue;
      }
      if (op === 0x1 || op === 0x2) {
        if (!fin) { fragOp = op; fragments = [payload]; fragLen = payload.length; continue; }
        onEvent({ payload: payload });
      }
    }
  };
}
function pongFrame(payload) {
  if (!payload || !payload.length) return Buffer.from([0x8A, 0x00]);
  // RFC 6455 §5.5：控制帧载荷 <= 125 字节，且不回显超限载荷（解码器已拦截，这里兜底）
  if (payload.length > 125) return Buffer.from([0x8A, 0x00]);
  return Buffer.concat([Buffer.from([0x8A, payload.length]), payload]);
}

// 所有文本响应统一带 charset=utf-8：源文件是 UTF-8，不声明的话部分客户端会按本地编码解析
var TEXT_HEADERS = { 'Content-Type': 'text/plain; charset=utf-8' };
var server = http.createServer(function (req, res) {
  if (req.url === '/health') {
    // 只回存活与否：房间数 / 鉴权状态对匿名扫描者没有用处，只是信息泄露
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, protocol: PROTOCOL, version: '1.0.0' }));
    return;
  }
  // 本服务只做 WebSocket 同步（/ws，见 upgrade 分支）；页面由你的项目自己托管
  res.writeHead(426, TEXT_HEADERS);
  res.end('ruisi sync server: 请用 WebSocket 连接 /ws');
});

var liveSockets = 0;
server.on('upgrade', function (req, socket) {
  if (liveSockets >= MAX_CLIENTS) {
    socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    socket.destroy();
    return;
  }
  // 计数必须在所有早退路径之后递增，否则非法 upgrade 会永久泄漏名额
  var url = req.url || '';
  var uPath = url.split('?')[0];
  if (uPath !== '/ws' && uPath !== '/ws/') { socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); socket.destroy(); return; }
  var key = req.headers['sec-websocket-key'];
  if (!key) { socket.write('HTTP/1.1 400 Bad Request\r\n\r\n'); socket.destroy(); return; }

  // 客户端把 token 放在子协议 rs.<token> 里
  var protos = String(req.headers['sec-websocket-protocol'] || '').split(',')
    .map(function (s) { return s.trim(); }).filter(Boolean);
  var token = '';
  for (var i = 0; i < protos.length; i++) {
    if (protos[i].indexOf('rs.') === 0) { token = protos[i].slice(3); break; }
  }
  if (TOKENS.length && (!token || TOKENS.indexOf(token) < 0)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    socket.destroy();
    return;
  }
  var head = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    'Sec-WebSocket-Accept: ' + acceptKey(key)
  ];
  // 回写子协议只能选客户端曾声明的之一：token 命中则优先 rs.<token>，否则回第一个
  if (protos.length) head.push('Sec-WebSocket-Protocol: ' + (token && protos.indexOf('rs.' + token) >= 0 ? 'rs.' + token : protos[0]));
  socket.write(head.join('\r\n') + '\r\n\r\n');
  socket.setNoDelay(true);
  liveSockets++;
  // 只摘 http parser 自己挂的监听（保留上游可能追加的监听），否则升级后收不到帧
  var parserErr = socket.listeners('error').slice();
  socket.removeAllListeners('data');
  socket.removeAllListeners('end');
  parserErr.forEach(function (fn) { socket.removeListener('error', fn); });
  var released = false;
  function release() { if (!released) { released = true; liveSockets--; } }
  // 空闲超时：半开连接（断电 / NAT 超时）不会永远占着 clients 与内存
  socket.setTimeout(IDLE_MS);
  socket.on('timeout', function () { try { socket.destroy(); } catch (e) {} });

  var client = {
    ws: {
      _sock: socket,
      readyState: 1,
      send: function (data) {
        try { this._sock.write(typeof data === 'string' ? encodeFrame(data) : data); } catch (e) {}
      },
      close: function () { try { this._sock.destroy(); } catch (e) {} }
    },
    site: null, name: '', color: '', room: null, alive: true
  };
  function send(obj) { client.ws.send(JSON.stringify(obj)); }
  function cleanup() {
    release();
    if (!client.alive) return;
    client.alive = false;
    if (client.room) {
      client.room.clients.delete(client);
      if (client.site) {
        // 离线端保留在 peers 里，且**保留它最后一次 ack 的 sv**：
        // 绝不能拿服务端的 sv 冒充，否则等于谎称"它已经确认了一切"，GC 会误回收
        client.room.broadcast({ t: 'bye', site: client.site });
        // 从'在线'集合里摘掉自己（免得新端收到幽灵 peer），但确认水位保留在 peers 里，
        // 继续参与 minVector：离线端不会因为下线就被当成"已确认一切"。
        delete client.room.online[client.site];
        client.room.scheduleSave();
      }
    }
    try { socket.destroy(); } catch (e) {}
  }
  var decode = makeDecoder(function (ev) {
    if (ev.ping) { try { client.ws.send(pongFrame(ev.ping)); } catch (e) {} return; }
    if (ev.close || ev.err) { cleanup(); return; }
    if (!ev.payload) return;
    var msg;
    try { msg = JSON.parse(ev.payload.toString('utf8')); } catch (e) { return; }
    Promise.resolve(handle(client, msg, send)).catch(function (e) {
      console.error('[server] handle error: ' + (e && e.message));
      send({ t: 'error', message: 'server error' });
    });
  });
  socket.on('data', decode);
  socket.on('close', cleanup);
  // Node 的 http upgrade socket 对端断开时只触发 'end' 不触发 'close'，不监听会泄漏 liveSockets
  socket.on('end', cleanup);
  socket.on('error', function () { cleanup(); });
});

function handle(client, msg, send) {
  switch (msg.t) {
    case 'hello': {
      if (msg.protocol !== PROTOCOL) {
        send({ t: 'protocol-mismatch', need: PROTOCOL });
        client.ws.close();
        return Promise.resolve();
      }
      var note = String(msg.note == null ? 'default' : msg.note).slice(0, MAX_NOTE);
      if (rooms.size >= MAX_ROOMS && !rooms.has(note)) {
        send({ t: 'error', message: 'too many rooms' });
        client.ws.close();
        return Promise.resolve();
      }
      var r = room(note || 'default');
      return r.load().then(function () {
        client.room = r;
        // site 只接受白名单字符：它会广播给所有人并进客户端 CSS 选择器
        var wantSite = typeof msg.site === 'string' && SITE_RE.test(msg.site) ? msg.site : null;
        client.site = wantSite || ('anon-' + Date.now().toString(36));
        client.name = String(msg.name == null ? '' : msg.name).slice(0, MAX_NAME);
        client.color = String(msg.color == null ? '' : msg.color).slice(0, 32);
        r.clients.add(client);
        r.online[client.site] = 1;
        r.recordPeer(client.site, { name: client.name, color: client.color, sv: sanitizeSv(msg.sv) });
        // first：房间为空且没有其他在线端 → 只有它可以拿本地 value 播种，
        // 否则（并发首连）两端都播种会产生同文不同 id，正文翻倍
        var first = r.clients.size === 1 && r.doc.rootBlocks().length === 0;
        send({ t: 'hello', protocol: PROTOCOL, site: r.doc.site, sv: r.doc.stateVector(), first: first });
        var diff = r.doc.diff(sanitizeSv(msg.sv));
        if (diff.blocks.length) send({ t: 'update', update: diff });
        // awareness：告诉其它端有新成员，也把已有成员告诉新端
        r.broadcast({ t: 'peer', site: client.site, name: client.name, color: client.color }, client.site);
        Object.keys(r.online).forEach(function (s) {
          if (s === client.site) return;
          var pp = r.peers[s];
          if (pp) send({ t: 'peer', site: s, name: pp.name, color: pp.color });
        });
        // hello 之前到达的 update 不能丢：客户端已经把水位推前了，丢了就永久缺失
        if (client.queued && client.queued.length) {
          var q = client.queued; client.queued = null;
          q.forEach(function (m) {
            Promise.resolve(handle(client, m, send)).catch(function (e) {
              console.error('[server] replay error: ' + (e && e.message));
            });
          });
          // 只有真的回放过改动的消息才需要落盘；hello 本身不改内容，
          // 无条件 save 会把"首次改动立刻落盘"的名额用在一份空文档上。
          r.scheduleSave();
        }
      });
    }
    case 'update': {
      if (!msg.update) return Promise.resolve();
      if (updateTooLarge(msg.update)) {
        send({ t: 'error', message: 'update rejected: 超出单次更新配额（块数/文本/属性过大）' });
        return Promise.resolve();
      }
      // 限流：单连接滑动窗口，超限直接断开（防止一条连接打满 CPU/磁盘）
      var now = Date.now();
      if (!client.rateStart || now - client.rateStart > RATE_WIN) { client.rateStart = now; client.rateCount = 0; }
      if (++client.rateCount > RATE_MAX) {
        send({ t: 'error', message: 'rate limited' });
        client.ws.close();
        return Promise.resolve();
      }
      // hello 尚未处理完（房间还在从磁盘加载）：先排队，load 完再回放
      if (!client.room) {
        (client.queued || (client.queued = [])).push(msg);
        if (client.queued.length > 1000) { client.ws.close(); }
        return Promise.resolve();
      }
      var r2 = client.room;
      try { r2.doc.merge(msg.update); }
      catch (e) {
        send({ t: 'error', message: 'update rejected: ' + e.message });
        return Promise.resolve();
      }
      var sv = r2.doc.stateVector();
      r2.recordPeer(client.site, { sv: sv });
      r2.broadcast({ t: 'update', update: msg.update, from: client.site }, client.site);
      send({ t: 'ack', sv: sv });
      r2.pending++;
      if (r2.pending >= COMPACT_EVERY) r2.compact();
      else r2.scheduleSave();
      return Promise.resolve();
    }
    case 'ack': {
      if (!client.room) return Promise.resolve();
      client.room.recordPeer(client.site, { sv: sanitizeSv(msg.sv) });
      return Promise.resolve();
    }
    case 'cursor': {
      if (!client.room) return Promise.resolve();
      if (msg.name) client.name = String(msg.name).slice(0, MAX_NAME);
      if (msg.color) client.color = String(msg.color).slice(0, 32);
      client.room.recordPeer(client.site, { name: client.name, color: client.color });
      client.room.broadcast({
        t: 'cursor', site: client.site, name: client.name, color: client.color, cursor: msg.cursor || null
      }, client.site);
      return Promise.resolve();
    }
    case 'ping':
      send({ t: 'pong', t0: msg.t0 || null });
      return Promise.resolve();
  }
  return Promise.resolve();
}

server.on('error', function (e) {
  if (e && e.code === 'EADDRINUSE') {
    console.error('[server] 端口 ' + PORT + ' 已被占用，换端口启动：node ruisiedito.server.js ' + (PORT + 1));
    process.exit(1);
  }
  console.error('[server] 启动失败：' + (e && e.message));
  process.exit(1);
});
server.listen(PORT, function () {
  console.log('[ruisi sync] ws://localhost:' + PORT + '/ws  protocol ' + PROTOCOL);
  console.log('[ruisi sync] data: ' + DATA_DIR +
    (TOKENS.length ? '  auth: token' : '  auth: DISABLED（设置 RS_TOKEN 开启）'));
});

var closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  var all = [];
  rooms.forEach(function (r) { all.push(r.flush()); });
  Promise.all(all).then(function () { process.exit(0); }, function () { process.exit(0); });
  // 兜底：3 秒内没写完也强制退出，避免挂死不退
  setTimeout(function () { process.exit(0); }, 3000);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// 未捕获异常 / 未处理 rejection：先刷盘再退出，不让内存里的笔记随进程消失
function fatalFlush(err) {
  if (err && console.error) console.error('[server] 致命错误：' + (err && err.message || err));
  if (closing) { process.exit(1); return; }
  closing = true;
  try { rooms.forEach(function (r) { r.flush(); }); } catch (e) {}
  setTimeout(function () { process.exit(1); }, 300);
}
process.on('uncaughtException', fatalFlush);
process.on('unhandledRejection', fatalFlush);
