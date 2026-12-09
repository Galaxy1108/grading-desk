# AGENTS.md

给接手这个仓库的编码 agent 的配置与操作说明。目标是：不读完整代码也能把项目跑起来、配好模型、验证功能，并知道哪里容易踩坑。

## 1. 项目是什么

英语写作批改工作台（单页前端 + 零依赖 Node 服务）：

- 多份作文作业，每份作业有独立的题目要求、提示词、评分与报告。
- 上传作文照片 → 视觉模型识别姓名与正文 → 人工核对 → 批改时把原图与转写一起发给模型，按五维评分并逐句批注；原图仅用于字迹/卷面点评。
- 五维：内容 6 / 逻辑 4 / 语法 5 / 词汇 3 / 标点 2，合计 20 分。
- 学生名单、班级、等级分（Elo）与跨作业横向比较。
- 导出真实 PDF（服务端 headless Chromium 渲染，文字可复制）、Markdown、独立 HTML。
- 账号登录（服务端会话），无注册入口；账号由管理员命令行创建。

技术约束：

- 前端无构建步骤，原生 JS / CSS。
- 服务端零 npm 依赖，只需 Node 18+（内置 `fetch`）。
- 不要引入打包器或框架，除非任务明确要求。
- 所有用户数据按账号隔离：AI 配置、学生名单、作文/作业/批改状态/提示词/用量都存服务端 `data/`；浏览器 `localStorage` 只作离线缓存。

## 2. 目录

```
server.js              HTTP 服务：静态文件、登录、AI 代理、学生名单、图片识别
lib/auth.js            scrypt 账号与管理
lib/ai.js              模型调用、OpenCode/DeepSeek 兼容、JSON 兜底、SSRF 防护、密钥加密
lib/roster.js          按账号隔离的学生名单
lib/desk.js            按账号保存作业/提交/提示词/用量，支持增量同步
lib/account.js         账号改名：按账号数据原子迁移，失败逆序回滚
lib/spawn.js           判断子进程启动被拒（spawn EPERM/EACCES），供 PDF 重试
scripts/user.js        账号 CLI
scripts/smoke.js       零依赖冒烟检查
public/index.html      应用外壳
public/assets/app.js   路由 / 交互 / 批改 / 图片 / PDF（页面渲染已拆到 views/）
public/assets/rubric.js 评分维度单一配置源（前端、lib/ai.js 与测试都从这里派生）
public/assets/stats.js 等级分、题目难度、分档与弱点等纯计算
public/assets/charts.js SVG 图表（分数走势、等级分走势）
public/assets/sync.js  同步与持久化入口：拉取状态、增量上传、跨窗口广播、轮询
public/assets/limits.js 并发分级阈值与提示（批改与识别共用）
public/assets/upload-limits.js 上传批量软提示（图片/文本，>50 提示一次，不截断）
public/assets/tips.js  首次使用提示：只判定「该不该显示」与文案
public/assets/batch-plan.js 名单匹配与「是否自动入库」判定（纯函数）
public/assets/help.js  站内帮助的单一内容源
public/assets/views/help.js 帮助页渲染（#/help 与 #/help/<slug>）
public/assets/views/*.js 各页面渲染：overview / students / student / assignment / detail / usage，外加 batch.js 的各弹窗
public/assets/app.css  设计系统（浅色 + 深色）
public/assets/data.js  演示作业与样文
public/assets/engine.js 报告、Markdown、PDF 文档渲染
public/assets/vendor/  html2canvas、jsPDF（旧图像 PDF 遗留，可不再使用）
design/                四套风格样张（历史参考，不参与运行）
docs/                  README 截图
data/                  运行时数据（gitignore）
```

`server.js` 已改为按模块加载前端脚本：`public/index.html` 按顺序引入上面的模块（`?v=` 只做缓存串），`app.js` 保留路由与主流程，页面、图表、统计、同步各自拆成独立文件。

## 3. 安装与启动

### 不装任何依赖

```bash
node -v          # 需要 >= 18
npm start        # 或 node server.js
# http://127.0.0.1:8781
```

开发模式首次启动自动创建账号 `teacher / desk-demo`。

### Windows

```powershell
winget install --id OpenJS.NodeJS.LTS -e
node -v
cd <repo>
npm start
```

- 端口占用：`netstat -ano | findstr :8781`，然后 `taskkill /PID <pid> /F`。
- 中文乱码：`chcp 65001`，或使用 Windows Terminal；`.env` 用 UTF-8 保存（不要带 BOM）。
- 临时环境变量（当前 PowerShell 窗口）：
  ```powershell
  $env:PORT="8781"; $env:HOST="0.0.0.0"; $env:NODE_ENV="production"
  ```
- 作为服务常驻（[NSSM](https://nssm.cc/) 首选）：Application `node.exe`、AppParameters `server.js`、AppDirectory 仓库根目录、AppStdout / AppStderr 指向 `data\logs\svc_*.log`、启动类型 Automatic；服务账户（含 LocalSystem）需要对项目目录有修改权限，否则 `data/` 写不进去、`/healthz` 返回 503。
- 部署更新用 `npm run deploy`（=`scripts/deploy.sh`）：服务器侧 `git fetch` + `git reset --hard` 只更新跟踪文件，先备份 `data/`、再重启 NSSM、轮询 `/healthz`、跑 `scripts/smoke.js`，失败自动回滚；`data/`、`.env`、`backups/` 不参与更新，绝不使用 `git clean` / `robocopy /MIR` 这类删除式同步。回滚用 `npm run deploy -- <旧 commit>`（只能回滚已 push 的提交）。
- 浏览器内核：以服务身份（LocalSystem）运行时 Edge / WebView2 拉不起来——`--version` 都返回退出码 1002、无任何输出，加 `--no-sandbox` 也无效；换成 Google Chrome（企业版 MSI 静默安装）后 SYSTEM 下 headless 打印正常，`--headless --print-to-pdf` 退出码 0 且产物以 `%PDF-` 开头。因此 `DESK_CHROME_PATH` 指向 `C:\Program Files\Google\Chrome\Application\chrome.exe`，**不要**指向 `msedge.exe`。
- 公网部署建议前面放 Caddy / IIS ARR / nginx，并启用 HTTPS；反向代理或隧道（如 Cloudflare Tunnel，TLS 在隧道侧终止、origin 是 http）必须同时设 `DESK_TRUST_PROXY=1` 与 `DESK_SECURE=1`，否则 Secure cookie 与同源校验会失效。

### Linux

Debian/Ubuntu：

```bash
sudo apt update
sudo apt install -y nodejs npm chromium fonts-noto-cjk
node -v            # 若低于 18，用 NodeSource 或 nvm 安装 LTS
npm start
```

systemd：

```ini
[Unit]
Description=Grading Desk
After=network.target

[Service]
WorkingDirectory=/opt/grading-desk
ExecStart=/usr/bin/node server.js
Environment=NODE_ENV=production
Environment=PORT=8781
Environment=HOST=127.0.0.1
Environment=DESK_TRUST_PROXY=1
Environment=DESK_CHROME_PATH=/usr/bin/chromium
Restart=always
User=www-data

[Install]
WantedBy=multi-user.target
```

Docker（仓库自带 Dockerfile）：挂载 `/app/data`，生产环境必须提供 `DESK_ADMIN_PASSWORD` 或提前放入 `data/users.json`。

### .env

可复制 `.env.example` 为 `.env`，服务启动时会读取（零依赖解析）。`.env` 不会被提交。

## 4. 账号

没有注册接口。

```bash
node scripts/user.js add teacher --name 林老师
node scripts/user.js passwd teacher
node scripts/user.js rename teacher lin-laoshi
node scripts/user.js remove teacher
node scripts/user.js list
```

也可以 `printf 'pass\npass\n' | node scripts/user.js add ...`（非 TTY 会顺序读取 stdin）。

登录用户也可以在「设置 → 账号」自助改用户名（`POST /api/account/rename`，需要当前密码、同源校验与限流）：`lib/account.js` 把这名用户的全部数据（`users.json` / `ai.json` 的键、`rosters`、`desk` 主文件与 `.bak`、`jobs`、`assets`）用 rename 原子迁移到新用户名，失败按逆序回滚；成功后旧用户名的会话全部失效，并为新用户名签发新会话（`Set-Cookie`）。有进行中的批改（`ACTIVE_JOBS`）时返回 409，等批改完成再改。命令行 `rename` 复用同一迁移逻辑，但不会动运行中进程的内存会话，改完请重启服务。

生产模式（`NODE_ENV=production`）没有账号文件时服务直接退出。可用 `DESK_ADMIN_PASSWORD` 在首次启动时自动创建 `teacher`。

## 5. 配置模型

优先级：账号配置 > 环境变量。

### UI（推荐）

登录 → 右上角模型标签 / 设置 → AI 模型。预设：

| 预设 | Base URL | 默认模型 |
|---|---|---|
| DeepSeek | `https://api.deepseek.com` | `deepseek-chat` |
| OpenCode Go | `https://opencode.ai/zen/go/v1` | `deepseek-v4.1-flash` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| Ollama（本地） | `http://127.0.0.1:11434/v1` | `qwen2.5:7b` |
| 自定义 | 任意 OpenAI 兼容地址 | 任意 |

填 Base URL、模型名、API Key → 测试连接 → 保存。密钥 AES-256-GCM 加密存 `data/ai.json`，只按账号返回掩码。

**重要**：批改和图片识别都走服务端代理。浏览器不持有密钥。批改请求会带转写文本，若提交有扫描件还会带 image_url；模型必须支持：

- `POST {base}/chat/completions`（OpenAI 兼容）；
- JSON 输出（`response_format: {"type":"json_object"}`）；
- 视觉输入（图片识别、题目解析、带扫描件的批改需要，格式为 OpenAI 的 `image_url` content block）。

**JSON 模式的自动降级**：非 DeepSeek 官方服务商若 4xx 拒收 `response_format`，服务端会把这名账号的 JSON 模式**永久关闭**（写 `data/ai.json` 的 `jsonMode:false`，之后不再带该字段），并在同一请求内以纯文本模式重试一次，前端提示「已记住该设置」。DeepSeek 官方（`api.deepseek.com` 及其子域，或 `preset=deepseek`）不会自动降级，错误原样返回——它的 JSON Output 是文档化能力，命中这类报错说明另有问题。判定在 `lib/ai.js` 的 `shouldDisableJsonMode()`，执行在 `server.js` 的 `runWithJsonFallback()`。

**JSON 兜底**：模型输出即使不是合法 JSON，服务端也会用 `extractJSONBody()` 截出 JSON 主体、再用 `repairJSON()` 修复——漏逗号、尾随逗号、中英文标点混用、未闭合括号、代码围栏包裹、前后夹说明文字都能处理；修不好才算失败并触发一次重试。仍建议用支持 JSON 模式的模型：兜底只减少失败，不保证语义正确。

### OpenCode Go 的特殊要求

服务端在 `lib/ai.js` 里自动附加：

- `User-Agent: grading-desk/1.0`
- `x-opencode-session: <每个账号稳定的 id>`
- `Authorization: Bearer <key>`

Base URL 必须是 `https://opencode.ai/zen/go/v1`，不是 `/zen/v1`（那是 Zen，扣费口径不同）。Go 的模型 id 例如 `deepseek-v4.1-flash`。

### 环境变量

```bash
LLM_BASE_URL=https://opencode.ai/zen/go/v1
LLM_MODEL=deepseek-v4.1-flash
LLM_API_KEY=...
```

### 安全

- Base URL 不允许内网/本机地址，除非 `DESK_ALLOW_PRIVATE_LLM=1`（本机 Ollama 时需要）。
- 不允许重定向；请求超时默认 180s。
- 密钥不进日志、不进浏览器、不进 git。

## 6. 冒烟检查

服务启动后：

```bash
npm run smoke
# 或
BASE_URL=http://127.0.0.1:8781 SMOKE_USER=teacher SMOKE_PASS=desk-demo node scripts/smoke.js
```

会检查登录、会话、名单、模型配置、首页、未登录拦截。加 `--grade` 会真的调一次模型（耗时约 1–2 分钟，会消耗额度）：

```bash
node scripts/smoke.js --grade
```

### 手工验收清单

1. 未登录访问 `/` → 跳 `/login`；错误密码被限流。
2. 登录后 `/` 是总览：作业卡片、最近批改、学生榜。
3. 点作业 → 表格；点学生名 → 学生页；点行 → 批改详情（未批改也能看到正文与扫描件）。
4. 详情左侧队列显示状态（已批/批改中/待批），不是分数。
5. 上传作文照片（可多选，每张各成一份）→ 逐张自动识别姓名与正文 → 名单内且正文完整的自动加入（toast「已自动加入 N 份（名单内）」）→ 批量核对只列名单外 / 姓名未识别 / 正文为空的，可改名、补学号、选班级 → 确认加入；批改需手动点「并行批改」或“开始批改”，状态变“批改中”→ 1–2 分钟后“已批改”。带扫描件的批改请求应同时包含文本与一张 image_url，报告里出现“字迹与卷面”点评。未识别姓名的提交自动编号为“未命名#1、#2…”，可在详情“姓名/班级”里改名，不进入等级分。
6. 新建题目先上传题目照片 → AI 解析标题/要求/要点并自动生成提示词初稿 → 进入“请确认自动识别结果是否正确” → 班级默认“混合班级（不指定）”（`a.cls` 为空字符串），也可以指定一个班 → 创建。
7. 学生榜：班级筛选（切到班内等级分）、最近变化；添加学生；学生页可直接改班级。学生页分数与等级分各自独立成图，等级分纵轴随窗口缩放；超过 10 次提交时切换近 10 / 近 20 / 全部，横轴日期应自动抽稀、悬停有标题/日期/分数。下方分数段、五维均分（同班竖线）、近期弱点应使用全部历史，不随图表窗口变化。作业页的难度标签用静态残差统计（同一道题 n≥8 且至少 5 人有历史分才显示），不参与学生 Elo。设置里关闭等级分后，学生榜/学生页按平均分排序，不出现 Elo 字样，走势区只保留分数图。
8. 作业页签有「作业列表 / 班级报告」；班级报告不再单独占顶部导航。编辑题目可改标题、班级、要求、要点、提示词，也可重传题目照片。导出 PDF（真实 `.pdf`，文字可复制）、MD、完整 HTML；批注可编辑/删除，整份作文可删除。
9. 用第二个账号登录：名单、模型配置、上传作文互不可见。同名学生在不同班级应保留为两条记录。
10. 批改/识别后，顶部「用量」页的调用、Token、花费应增加；报告底部出现本次消耗。
11. 删除整份作文/整个题目：刷新后保持删除；重置演示数据可恢复。
12. 同一账号开两个窗口（或两个浏览器配置）：A 窗口修改题目/分数/批改完成后，B 窗口应在约 5 秒内出现同样变化；刷新 A 后数据不丢。服务端状态在 `data/desk/<用户名>.json`。
13. 刷新正在批改的页面：仍处于「批改中」的提交会在启动后自动续接（详情页显示「批改中」），服务端完成后自动显示结果，**不会重新调用模型**（同一份只产生一次模型调用与一次用量）；服务端任务不存在时（超保留期 / 服务重启）显示「批改中断」并保留手动「重试」；排队中的提交退回待批改，可用「重试失败项」继续。

### Playwright / CSP 注意

服务端 CSP 禁止 `unsafe-eval`，所以 Playwright 的 `page.waitForFunction` 会报 CSP 错误。测试时改成在 Node 侧轮询：

```js
for (let i = 0; i < 60; i++) {
  const v = await page.inputValue(selector);
  if (v) break;
  await page.waitForTimeout(1000);
}
```

`page.evaluate` 本身可用，`waitForFunction` 里的 `eval` 不可用。

## 7. 数据与隔离

| 数据 | 位置 | 隔离 |
|---|---|---|
| 账号 | `data/users.json`（600） | 全局 |
| 模型配置 | `data/ai.json`（加密，600） | 按账号 |
| 学生名单 | `data/rosters/<user>.json` | 按账号 |
| 会话 | 内存 Map，72h | 按浏览器 cookie |
| 作文/自建作业/批改状态/提示词/用量/题目覆盖/用量事件 | `data/desk/<user>.json`（600，`.bak` 备份） | 按账号 |
| 浏览器离线缓存 | `localStorage: desk:<user>:*` | 按账号 |
| 客户端诊断日志 | `localStorage: desk:<user>:logs.v1` | 按账号 |
| 服务端日志 | `data/logs/server.log`（600，5MB 轮转） | 全局，可由管理员查看 |
| 批改任务结果 | `data/jobs/<user>/<jobId>.json`（600，gitignore） | 按账号 |
| 主题 | `localStorage: desk.theme` | 设备级 |

`data/` 下除 `.gitkeep` 外全部 gitignore。不要提交 `users.json`、`ai.json`、`.secret`、`rosters/`、`.env`。

用户名是上表「按账号」那些数据的隔离键：改名（设置 → 账号，或 `node scripts/user.js rename <旧> <新>`）由 `lib/account.js` 一次性迁移 `users.json` / `ai.json` 的键、`rosters/<user>.json`、`desk/<user>.json` 与 `.bak`、`jobs/<user>/`、`assets/<user>/`，失败按逆序回滚；成功后旧用户名的内存会话全部失效、`ocSessions`（`x-opencode-session`）与限流键迁到新用户名。有进行中的批改时改名返回 409；其他已打开窗口的旧 cookie 在下一次请求时收到 401，需要重新登录。

## 8. 代码导览

- `public/assets/app.js`
  - 路由：`#/` 总览，`#/a/:id` 作业（内含「作业列表 / 班级报告」页签），`#/s/:id` 批改，`#/students` 学生榜，`#/student/<姓名|班级>` 学生页，`#/usage` 用量；旧的 `#/report` 会跳到当前作业的班级报告页签。旧的无班级 key 会按姓名回退。
  - `studentIndex(scope)` 同时算等级分与跨作业数据；Elo，初始 1000，每道题更新一次，K 随已做作业数 32→24→16；传班级则只在该班内比较（班级为空的提交只进全年级口径，不参与班内等级分）；不传时算全年级混合口径，仅用于跨班排序。`refreshClasses()` 会把提交对齐到名单班级。`S.showElo` 为 false 时只隐藏显示，排序改用 `rankedByAvg()`。`S.chartRange`（近 10 / 近 20 / 0=全部）只影响学生页走势窗口；`scoreChartSVG` 固定 0–20，`ratingChartSVG` 用 `ratingScale()` 按窗口最小值/最大值取整缩放，最小跨度 30 避免放大噪声。`bandPanel` / `dimsPanel` / `weakPanel` 使用全部历史。
  - `assignmentDifficulty(a)`：静态题目难度。只用这道题之前、同班的已完成提交，算“本次得分 − 该生此前均分（向全局均分收缩）”的中位数，再按 n/(n+8) 收缩；要求 n≥8 且至少 5 人有历史分，否则返回 null。`difficultyTag()` 给作业页标签，`overviewHTML()` 给工作台卡片加一行难度文字；不参与学生 Elo。
  - `loadDeskFromServer()` / `flushSync()` / `pullDeskState()` / `startDeskSync()`：启动或轮询时拉取服务器状态；本地保存函数调用 `queueSync()` 防抖增量上传；BroadcastChannel + 5 秒轮询做跨窗口同步。首次启动服务器为空时把 localStorage 数据迁到服务器。
  - `gradeSubmission()` 调 `/api/grade`，请求带 `paras` 与 1 张 `images`（扫描件 1200px JPEG）；`applyResult()` 把模型 JSON 落成段落片段并保存 `handwriting`，`recordUsage()` 记录 token 与估算花费。识别完成后不自动批改，进入 pending。
  - `ocrStart()` / `openBatchReview()` / `confirmBatch()`：每张图按 `S.ocrConc`（默认 10）并行 `/api/ocr` → 名单匹配规则与“是否自动入库”的判定在 `public/assets/batch-plan.js`（`rosterMatch` / `planRow`）→ 名单内且正文完整的先自动入库（`createSubmission`）→ 剩下的进批量核对弹窗（一张 = 一篇）→ 逐份建提交（带一张扫描件）→ 等用户手动批改。
  - `editAssignmentModal()` / `save-assignment`：完整编辑题目并把演示作业的覆盖存到 `meta.v1`；新建/编辑的题目照片都走 `parseTopicFile()`。题目删除用 `deleted-assignments.v1` tombstone，作文删除用 `deleted.v1`。
  - `exportPDF()`：把 `E.pdfHTML()` + 当前 `app.css` 发到 `/api/pdf`，服务端 Chromium 打成文字可复制的 A4 PDF。
- `public/assets/engine.js`
  - `reportHTML()` 生成六段式报告；`classSummary()` / `stats()` 按“跨学生出现”生成共性问题；`pdfHTML()` 生成 PDF 文档。
  - `segmentsFromAnnotations()` 把模型返回的 `quote` 精确落回原文，避免模型改写原文。
  - `mdAll()` / `standaloneHTML()` 导出。
- `lib/ai.js`
  - `chat()`：请求、超时、错误、OpenCode 请求头。
  - `grade()` / `ocr()` / `parseTopic()` / `promptDraft()`：各自的消息与 JSON 校验。
  - `validateBaseUrl()`：SSRF 防护；`normalize()` 夹紧分数、补全字段。
- `server.js`
  - `/api/login`、`/api/logout`、`/api/me`
  - `/api/ai-config`、`/api/ai-test`
  - `/api/grade`（可带 1 张 images，20MB 上限；返回 token usage）、`/api/ocr`、`/api/parse-topic`、`/api/prompt-draft`（三者都返回 usage）、`/api/models`（按 key 拉模型列表）、`/api/pdf`（Chromium 渲染，返回可复制文字的 PDF）
  - `/api/roster`（GET/POST/PATCH/DELETE）
  - `/api/desk/state`、`/api/desk/rev`（GET）、`/api/desk/sync`、`/api/desk/reset`（POST）：按账号读写服务端批阅数据；`sync` 只接收变更的作业/提交（含扫描件），按用户串行合并并原子落盘
  - `logEvent()`：服务端写 `data/logs/server.log`，记录 grade/OCR/topic/prompt/pdf 的 requestId/jobId、耗时、usage 与错误，不记录密钥/正文。
  - `handleJob()`：GET `/api/job/:id`，只读本账号 `data/jobs/<账号>/<jobId>.json`，客户端刷新后用来自动续接批改；任务进行中返回 202、完成返回 200、找不到（含他人 jobId）返回 404，响应不缓存。
  - 静态文件与登录拦截；限流；安全头。

## 9. 常见改动

**加模型预设**：在 `lib/ai.js` 的 `PRESETS` 加一条；如果是特殊鉴权，在 `chat()` 的 headers 分支里加。前端会自动读到。

**改评分维度**：同步改 `public/assets/data.js` 的 `rubric`、`lib/ai.js` 的 `MAX/KEYS/FORMAT`、`engine.js` 的展示。五维满分目前写死为 6/4/5/3/2。

**让模型多返回一个字段**：在 `lib/ai.js` 的 `FORMAT` 加字段 → `normalize()` 白名单透传 → 前端 `applyResult()` 接收 → `engine.js` 报告里渲染。

**改报告样式**：`public/assets/app.css` 的 `.report` 段与 `engine.js` 的 `DOC_CSS`（PDF/独立 HTML）要一起改。

**加一条 API**：`server.js` 的 `handle()` 路由 + `sameOrigin` + `bump` 限流 + 会话校验，错误统一 `json(res, 50x, {message})`。

## 10. 已知限制

- 模型批改 60–120 秒，前端要显示“批改中”，不要设置过短的 fetch 超时。
- 刷新/重新打开页面会自动续接服务端仍在进行的批改：客户端轮询 `GET /api/job/:id`（1.5s 起指数退避、可见状态下最多等 5 分钟），完成后写回结果并记录用量，**不会重新调用模型**。只有服务端也找不到任务（超过 `DESK_JOB_RETENTION_DAYS` 或服务重启）时才标记「批改中断」，手动「重试」才会再次消耗额度。
- 并行批改的「排队中」提交没有对应的服务端任务（队列只存在于发起批改的那个页面），刷新后退回「待批改」，需要用「重试失败项」或单份「开始批改」重新开始。
- 同一账号多窗口续接同一份批改时，两个窗口都会轮询并各自记录一次用量展示；模型只被调用一次。
- 会话在内存，重启后重新登录。
- 作文数据主副本在服务端 `data/desk/`，浏览器 localStorage 仅作缓存；同一账号多窗口/多设备会自动同步。
- PDF 由服务端 Chromium 生成，部署机必须安装 Chromium / Chrome / Edge；`DESK_CHROME_PATH` 可指定路径。
- PDF 目标版面是单份 2 面以内：导出时前端读取响应头 `X-Pdf-Pages` 的实际页数，超过 2 面会自动换更紧的 `.pdf-tight` 行距重渲一次，并采用页数确实更少的那份；仍超出只如实提示。PDF 的字号 / 行距比网页更紧（正文 12.5px、常规行距 1.55、`.pdf-tight` 收到 1.42），这是为把一份报告压进两面有意为之。全班报告每份单独起页、页数天然多，不做压缩。
- 无注册、无找回密码；账号只能由有服务器权限的人创建。
- 等级分只是相对排序，不是官方分数；界面已注明。
- 图片只接受 png/jpg/webp，单张 ≤ 12MB（客户端识别压缩到 1600px，存到提交里的扫描件是 1200px JPEG）。
- 题目难度目前是静态残差指数（作业页标签），不是在线 Elo；题目校准与跨班难度锚定尚未实现。
- 识别与批改的并行份数都是 1 及以上可调（默认 10），没有 20 的硬上限：>20 且非 DeepSeek 官方给「可能触发服务商并发限制」警告，>100 给「数值过大且未测试」警告，>2500 且 DeepSeek 官方直接报错并阻止保存。阈值与文案在 `public/assets/limits.js`，批改与识别共用。
- `data/` 与 `.env` 不参与部署更新：用 `npm run deploy`（`scripts/deploy.sh`）只更新跟踪文件，先备份 `data/`、重启服务、轮询 `/healthz`、跑冒烟，任一步失败自动回滚，回滚目标只能是已 push 的提交。不要用 `git clean` / `robocopy /MIR` 这类删除式同步。

## 11. 提交前

```bash
node --check server.js
node --check lib/ai.js
node --check lib/roster.js
node --check lib/desk.js
node --check public/assets/app.js
node --check public/assets/engine.js
npm run smoke
git status --short   # 确认没有 data/、.env、密钥
```
