# 跨窗口同步轮询 vs `desk-read` 限流：风险核实与修复建议

只读静态分析（未运行服务、未改动任何源码）。行号对应当前工作树：

> **注意**：分析时工作树里有一份**未提交**的"扫描件外置"重构（`git status` 显示 `lib/desk.js` / `public/assets/app.js` / `server.js` 为 M），它把提交里的 base64 扫描件抽到 `data/assets/<user>/`，新增 `GET /api/desk/asset/...`。本文所有行号按该工作树给出；同步/限流逻辑本身未变，只有两处定量结论受影响（§1.3、§3.3 已分别标注）。

---

## 0. 结论（TL;DR）

1. **`/api/desk/rev` 的 3600 次/小时限流确实会被轮询本身打满，且按账号共享。** 每个"可见"窗口仅 5 秒定时器就是 720 次/小时；**5 个可见窗口正好 3600，余量为 0**，任何一次 `focus` 触发或一次 `state` 拉取都会立刻吃到 429；10 个窗口是 2 倍超限（约 30 分钟耗尽）。
2. **`checkRemote(true)` 的 `force` 只绕过客户端的 `document.hidden` 判断，不绕过服务端任何限流**——服务端 `/api/desk/rev` 没有 force 参数，每次都计入 `desk-read`。
3. **真正的放大器是 BroadcastChannel**：一次写入会向其余 N−1 个窗口各发一条消息，每个接收方都发一次 `rev`，`rev` 不一致时**再各拉一次全量 `/api/desk/state`**。两者同属一个 `desk-read` 桶，即 **每次写入 ≈ 2(N−1) 次读配额**；隐藏标签页同样收到 BC 消息并照常发请求。
4. **超限后客户端完全静默**：`checkRemote` 对 429 只 `return`（`app.js:861`），无 toast、无 UI 提示、无退避；`pullDeskState` 的失败只写本地诊断日志（`app.js:851`）。这不是"重试风暴"（没有循环重试），而是**持续 5 秒滴漏 + 静默失同步**，同时每个窗口每 5 秒还要重写一次 localStorage 日志（`api()` 对所有 ≥400 都 `logEvent`，`app.js:120`）。
5. **最严重的后果不是同步停顿，而是数据覆盖**：刷新窗口时若 `/api/desk/state` 被 429，`loadDeskFromServer()` 返回 false → 启动逻辑 `queueSync(600)` 把**本机旧缓存当增量上传**（`app.js:3945`），而 `applySync` 对 `prompts`/`metaOverrides`/`deleted`/`usage` 是**整对象替换**（`lib/desk.js:220-237`），会抹掉其它窗口近一小时的改动。
6. 每次 `rev` 都是**全量同步读盘 + `JSON.parse`**（`lib/desk.js:175-178` → `:73-81`），阻塞事件循环。扫描件外置后 desk JSON 已不含 base64（单次约几 MB → 数百 KB），但读取方式没变、也没有缓存。
7. 429 状态会在**配额窗口边界自动解除**（`bump` 的窗口起点固定为该窗口首个请求，见 `server.js:200-208`），所以最长约 1 小时静默失同步，随后自行恢复——不会永久损坏，但每小时都会重演。

修复优先级：**P0 隐藏页不拉全量 + 429 退避 + 启动时 429 禁止上传本地缓存**；**P1 `rev` 独立配额 + 内存 rev 缓存**；**P2 SSE / long-poll**。

---

## 1. 代码事实

### 1.1 客户端触发点（`public/assets/app.js`）

| 触发源 | 位置 | 受 `document.hidden` 约束？ | 走 `force`？ |
|---|---|---|---|
| `setInterval(5000)` | `:874` | 是（`:858` `if (document.hidden && !force) return`） | 否 |
| `window focus` | `:875` | 否 | 是 |
| `visibilitychange` → 可见 | `:876-882`（`:880`） | 否 | 是 |
| `window online` | `:886` | 否 | 是 |
| `BroadcastChannel` 消息 | `:872` | 否 | 是 |

补充事实：

- `checkRemote`（`:856-866`）**没有任何最小间隔、去抖或单飞去重**。只有 `if (SYNC.syncing || SYNC.pulling) return;`（`:859`），所以定时器与 `focus` 可同时发出两条 `rev`；也没有 `AbortController`/超时。
- `force` 的唯一作用是跳过 `:858` 的隐藏判断，随后**无条件** `await api("/api/desk/rev")`（`:860`）。**服务端读取路径没有 force/轻量分支**（`server.js:513-518`）。
- `rev` 不一致 → `pullDeskState()`（`:864`），其中再发一次 `GET /api/desk/state`（`:836`）。有活动批改或正在输入框编辑时只置 `pendingRemote`，等下一轮再试（`:830-831`、`:863`）。
- 写成功后向 Channel 广播：`:793` `SYNC.channel.postMessage({ rev: SYNC.rev })`（发送方自己收不到）。
- 启动顺序：`loadDeskFromServer()`（`app.js:3927`）→ 失败则 `queueSync(600)`（`:3945`）→ `startDeskSync()`（`:3946`，`SYNC.started` 保证每页只启动一次，`:868`）。
- **不对称**：写入失败有退避（`1500 × failed`，上限 30s，`:802-808`），**读取失败什么也没有**。
- `api()`：401 直接跳登录（`:112-115`），其余状态码写入 `body.__status` 并对 ≥400 记诊断日志（`:118-120`）；日志 300 条封顶，每次 `logEvent` 全量 `JSON.stringify` 重写 localStorage（`:163-170`）。

### 1.2 服务端限流（`server.js`）

```js
// server.js:200-208
function bump(map, key, limit, windowMs) {
  const rec = map.get(key);
  if (!rec || rec.reset < now()) { map.set(key, { n: 1, reset: now() + windowMs }); return true; }
  rec.n++;
  return rec.n <= limit;
}
```

- `server.js:515`：`desk-read:<user>` 上限 **3600**，窗口 3600s，**`rev` 与 `state` 共用同一个 key**。
- `server.js:523`：写入是另一个桶 `desk-write:<user>`，2400/h —— **读写不同桶**，所以"读被限流"时写仍然成功，这正是 §3.2 数据覆盖路径成立的前提。
- `bump` 语义：超限请求**仍自增计数**，但窗口起点固定为"该窗口内第一个请求"，**不会因持续 429 而后延**；因此 429 在窗口边界自动恢复，不会无限累积。
- 429 响应体只有 `{ message: "读取过于频繁" }`（`server.js:516`），`json()`（`:117-125`）**不带 `Retry-After`**，客户端无从得知何时可重试。
- 上限 **硬编码 3600**，不像 `GRADE_LIMIT`/`LOGIN_LIMIT` 那样可用 `DESK_*` 环境变量调整（`server.js:76-77`）。
- 清理任务每 10 分钟删除过期桶（`:796-800`）。
- 新的 `GET /api/desk/asset/<hash>.<ext>`（`server.js:490-511`）**不计入 `desk-read`**——这是对的（否则图片加载会秒打满），但也意味着它完全没有限流保护。

### 1.3 `rev` 的实际开销（`lib/desk.js`）

- `DESK.rev()`（`:175-178`）→ `load()`（`:73-81`）：**每次 `readFileSync` 整个 `data/desk/<user>.json` 并 `JSON.parse` + `normalize`**，无内存缓存；主文件异常时还会回退读 `.bak`（多一次全量读）。
- 成本随状态文件线性增长。内存实测 `JSON.parse`：1MB≈0.5ms、5MB≈2.7ms、10MB≈4.4ms（`readFileSync` 另计）。
- **与工作树重构的关系**：扫描件外置后，desk JSON 不再内嵌 base64（原来单个提交 100–300KB，base64 后再 +33%），文件量级从"可能 10MB+"降到数百 KB，单次 `rev` 的解析开销随之下降一个量级；但 `rev` 仍然每次都读盘 + 解析，没有变轻成"内存查表"。本次检出中 `data/desk/` 为空，**未能实测真实文件大小**，上述量级按代码路径 + 存储格式推断。

---

## 2. 每小时请求量估算

设：N = 该账号同时打开的窗口数；V = 其中**可见**窗口数（隐藏页不跑 5 秒定时器，但**仍响应 BC**）；W = 每小时写入次数（`flushSync` 成功次数）。

```
desk-read/h ≈ 720·V          // 5 秒轮询，仅可见窗口
            + W·(N−1)        // 每次写入 → 其余窗口各 1 次 rev（含隐藏窗口）
            + W·(N−1)        // rev 不一致 → 各自再拉一次全量 state
            + E              // focus / visibilitychange / online，量级几十次/小时
```

即 **`≈ 720·V + 2·W·(N−1) + E`**，全部落在同一个 3600/小时 的桶里。

### 2.1 典型场景

| 场景 | V | W/h | rev/h | state/h | 合计/h | 占 3600 | 首次超限时刻 |
|---|---|---|---|---|---|---|---|
| 单窗口（正常使用） | 1 | 30 | 720 | 0 | **720** | 20% | 不会 |
| 双窗口（AGENTS.md 验收项 12） | 2 | 30 | 1470 | 30 | **1500** | 42% | 不会 |
| 三窗口 | 3 | 30 | 2220 | 60 | **2280** | 63% | 不会 |
| **五窗口、空闲阅读** | 5 | 0 | 3600 | 0 | **3600** | **100%** | 恰好卡满，第 3601 次即 429 |
| **五窗口、轻度输入**（2 次写入/分） | 5 | 120 | 4080 | 480 | **4560** | **127%** | 约第 47 分钟 |
| **十窗口、空闲** | 10 | 0 | 7200 | 0 | **7200** | **200%** | 约第 30 分钟 |
| **十窗口、轻度输入** | 10 | 120 | 8280 | 1080 | **9360** | **260%** | 约第 23 分钟 |

要点：

- **5 个可见窗口是零余量的硬阈值**（3600/720 = 5）。实际安全线取 3–4 个可见窗口（60%–80%）。
- 隐藏标签页不计入 5 秒轮询，但**计入 BC 扇出**：BC 消息会送达隐藏但仍存活的页面（被 Chrome 冻结/丢弃的标签页收不到，属缓解因素而非保证）。
- W 不需要大就会吃掉预算：扇出是 `2(N−1)` 倍，五窗口下每分钟 2 次写入就是 +480 次读/小时。
- 多设备（笔记本 + 台式 + 平板）在配额上**等价于多窗口**，且都算"可见"。
- 一次性牙签：新重构的 `applyScanRefs()`（`app.js:707-724`）在 flush 成功后调用 `saveStates()`（`:719`）→ `queueSync` → `SYNC.version++`，紧接着的成功分支检测到 version 变化又排一次 `flushSync`（120ms 后）。即**扫描件迁移期间每个窗口会额外多一轮写入 + 广播**；因资产按内容 hash 命名（`lib/desk.js` 的 `writeAsset`）幂等，多轮后会收敛，属一次性突发而非稳态。
- 与限流无关但同源的放大：`pollJob` 崩溃恢复轮询（`app.js:2063-2099`，1500ms/次、最多 100 次，`app.js:2091` 对 429 只 `sleep(3000)` 后继续）走 `job:` 桶（1200/h，`server.js:654`），约 12 个恢复任务即可打满。

---

## 3. 超限之后会发生什么

### 3.1 `rev` 429：静默失同步（不风暴，但也不退让）

```js
// public/assets/app.js:860-861
var r = await api("/api/desk/rev");
if (!r || r.__status !== 200) return;      // 429 / 断网 一律静默
```

- 没有 toast、没有状态栏提示、没有退避：**只有 localStorage 里 300 条封顶的诊断日志**（`:120`、`:163-170`）。用户看到的是"另一个窗口改了，这边不更新"，直接违反 AGENTS.md 验收项 12"约 5 秒内出现同样变化"。
- **不是重试风暴**：`rev` 没有重试循环，仍按固定 5 秒节奏发；每次 429 都被服务端计数，但窗口不前移，所以在**下一个整点窗口自动恢复**（最长约 1 小时静默）。
- 仍有放大：(a) 每窗口每 5 秒重写 localStorage 300 条日志（10 窗口 ≈ 每秒 2 次全量序列化）；(b) 无单飞，`focus` 与定时器可并发 `rev`。
- 由于 `state` 与 `rev` 共桶，**rev 一旦被限流，`state` 必然同时被限流**——同步彻底停摆，而写入（独立桶）继续成功，产生"服务器在变、窗口不知道"的偏斜。

### 3.2 最危险路径：刷新 + 429 → 用旧缓存覆盖服务器

```
刷新页面 → boot: loadDeskFromServer()             // app.js:725-730
        → GET /api/desk/state 返回 429 → false    // app.js:727  (!=200 或 !rev 即 false)
        → if (!remoteLoaded) queueSync(600)       // app.js:3945  ← 把本机 localStorage 缓存当"新数据"上传
        → POST /api/desk/sync                     // desk-write 桶未满，成功
        → lib/desk.js:220-237 整对象替换 prompts / metaOverrides / deleted / deletedAssignments / usage
```

后果：这个窗口的本地缓存最多已陈旧一小时，其 `prompts`、`metaOverrides`（题目覆盖）、`deleted`（删除墓碑）、`usage`（用量）会**整体覆盖**服务器上更新的版本，并 `rev++` 广播，所有窗口一起回退；被旧墓碑覆盖的删除项还会**复活**。

这是限流引发的**数据丢失**，不是可用性问题，应作为 P0 单独修复。

### 3.3 广播扇出的带宽问题

每次写入，其余 N−1 个窗口 `rev` 不一致 → **各下载一次完整 `/api/desk/state`**。

- 扫描件仍内嵌（重构回退或未迁移的旧账号）：单次状态可达数 MB～十数 MB，10MB × 4 窗口 × 120 写入/h ≈ **4.8GB/小时**，其中大部分是隐藏标签页的无谓下载。
- 扫描件已外置（当前工作树）：状态降到数百 KB 量级，同类场景约几十～几百 MB/小时，属"浪费但不致命"。
- 两种情况下这部分都**先于** 429 发生，并计入同一个桶，会加速打满；隐藏标签页在看不到更新的情况下持续下载，是纯损失。

---

## 4. 建议修复方案

### P0（改动小、收益最大）

1. **隐藏页不拉全量，只置脏**。把"隐藏即跳过"从 `rev` 检查延伸到整条拉取路径：
   ```js
   // pullDeskState() 开头，紧跟 :831 的守卫
   if (document.hidden) { SYNC.pendingRemote = true; return; }
   ```
   配合 `visibilitychange → checkRemote(true)`（`:880`）在窗口可见时一次性对齐，语义不变。隐藏标签页本来看不到更新，却每秒级发请求 + 下全量，是纯浪费。
2. **`checkRemote` 单飞 + 最小间隔 + BC 去抖**：记录 `SYNC.lastCheck`，事件型调用在 <1500–2000ms 内合并；BC 消息用 300–500ms `setTimeout` 合并（一次连续输入只触发一次检查）；加 `SYNC.checking` 阻止并发 `rev`。可直接把基线 720/h/窗口 拉低到接近真实需求。
3. **429 显式退避**：`rev`/`state` 失败与写入路径对称，做 `5s → 10s → 20s → … → 5min` 退避，成功清零；连续失败 ≥3 次在顶栏显示"跨窗口同步已暂停（服务器限流）"。服务端同时补 `Retry-After`（`json()` 的 `extra` 参数已支持传 header，`server.js:117-124`），客户端优先取它。
4. **启动时禁止用缓存覆盖**：`:3945` 改为仅在"首次迁移 / 远端确认为空"时上传。区分两类失败——429 或网络错误 → 放弃本次上传（本地保持离线缓存语义）；200 但 `rev=0` → 才做迁移。这一条同时修复 §3.2 的数据丢失。

### P1（服务端，消除结构性冲突）

5. **`rev` 独立配额**：`desk-read` 桶只留给 `state`；`rev` 用单独 key（如 `desk-rev:<user>`，上限 12000/h）或干脆不计配额（它本质是轻量元数据查询）。上限改为 `DESK_DESK_READ_LIMIT` 环境变量可调，与 `GRADE_LIMIT` 一致。
6. **`rev` 内存缓存**：`lib/desk.js` 为每个账号维护内存 `rev`/`updatedAt`，启动时 `load` 一次、`applySync`/`reset` 时更新、外部改动失效。避免每次轮询都 `readFileSync` + `JSON.parse`（`:175-178`、`:73-81`）。
7. **`rev` 支持条件请求**：响应带 `ETag`/`Last-Modified`，客户端 `If-None-Match` 得 304；或 `GET /api/desk/rev?since=<rev>`，一致时 304/204。当前 `Cache-Control: no-store`（`server.js:121`）让浏览器无法复用。

### P2（架构，彻底消除轮询）

8. **SSE**：`GET /api/desk/events`，服务端在每个 `applySync` 后向该账号所有连接推 `rev`；客户端收到不一致再 `GET /api/desk/state`。零依赖 Node 即可（`res.write("data: ...\n\n")`），CSP 已允许（`connect-src 'self'`，`server.js:110-113`），跨窗口不再需要轮询，`BroadcastChannel` 退化为同机低延迟提示。稳态从 720 次/h/窗口 降到**每窗口 1 条长连接**。
9. 过渡方案：**long-poll** `GET /api/desk/rev?wait=25`，一致时挂起 25 秒 → 144 次/h/窗口（约为现状 1/5），实现成本低于 SSE，仍保持无状态语义。
10. 若短期都不做，至少按可见性自适应轮询（可见 5s / 失焦 15s / 隐藏停表），并把广播从"信号"升级为"携带 patch"，让接收方无需下载全量。

---

## 5. 如何验证（不改代码也能复现）

1. 单账号开 5 个**可见**窗口（多屏或平铺），前台保持约 1 小时，看 `data/logs/server.log` 与浏览器 Network：`/api/desk/rev` 约 1 次/5 秒/窗口，第 3600 次后开始返回 `429 {"message":"读取过于频繁"}`。
2. 五窗口 + 少量编辑约第 47 分钟、十窗口约第 30 分钟即可复现；此时在任一窗口修改题目，其余窗口不再在 5 秒内更新，界面无任何提示（只能从 `localStorage: desk:<user>:logs.v1` 看到 `api.error status:429`）。
3. 复现 §3.2：在 429 期间刷新第二个窗口，该窗口会立刻 `POST /api/desk/sync`（Network 可见），随后第一个窗口的提示词/题目覆盖被回退、`rev` 自增。
4. 需要更快复现可临时改小 `server.js:515` 的上限（属改代码，不在本任务范围，仅提示路径）。

---

## 6. 证据索引

| 结论 | 证据 |
|---|---|
| 5 秒轮询 + 五类触发源，无任何冷却 | `public/assets/app.js:872-886` |
| `force` 只绕过 hidden 判断 | `public/assets/app.js:856-866`（`:858`、`:860`） |
| 429 时 rev 静默返回 | `public/assets/app.js:861` |
| rev 不一致 → 每次全量 state | `public/assets/app.js:862-864`、`:836` |
| 写入成功即广播（扇出源） | `public/assets/app.js:793` |
| 读取无退避 / 写入有退避 | `public/assets/app.js:802-808` vs `:850-851` |
| 启动读失败就上传缓存 | `public/assets/app.js:725-730`、`:3945` |
| 整对象替换 prompts/meta/usage/deleted | `lib/desk.js:220-237` |
| `desk-read` 3600/h，rev 与 state 共桶 | `server.js:515`、`:729-730` |
| 读写不同桶（写仍成功） | `server.js:523` |
| 429 无 `Retry-After`、上限硬编码 | `server.js:117-125`、`:515`、`:76-77` |
| 资产路由不计数（无保护） | `server.js:490-511` |
| `rev` 每次全量读盘 + parse | `lib/desk.js:175-178`、`:73-81` |
| 迁移期额外一轮写 + 广播 | `public/assets/app.js:707-724`（`:719`） |
