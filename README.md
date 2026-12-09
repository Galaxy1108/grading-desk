# 批阅台 · Grading Desk

英语写作批改工作台：多份作文、AI 五维评分、逐句批注、学生等级分与报告导出。界面为冷灰瑞士风，浅色 / 深色同一套设计。

![工作台总览](docs/overview.png)

## 能做什么

- **多份作业**：一个账号可以有多道作文题，顶部切换；每道题独立统计、独立报告、独立提示词。
- **拍照批改**：可一次选多张作文照片（每张 = 一篇作文，批量并行识别），视觉模型逐张识别姓名与正文；姓名、学号、班级、正文都能在核对弹窗里修改，扫描件会保留在批改页可对照。每份提交只带一张原图，批改时原图与转写文本一起发给模型：**原图只用于评价字迹与卷面，转写文本是评分和引用的唯一依据**。识别是自动的，批改需要手动开始。
- **AI 批改**：按内容 6 / 逻辑 4 / 语法 5 / 词汇 3 / 标点 2 五维评分，返回逐句批注、问题清单、改法与参考改写，并附一段字迹/卷面点评（不计分）。评分口径来自可编辑的系统提示词。
- **题目图片解析**：新建和编辑作业都把题目照片作为主要入口，AI 提取标题、要求与要点；还能按这道题生成提示词初稿。题目、班级、要求、要点、提示词都能随时完整修改。
- **题目难度**：按同一道题内“本次得分 − 该生此前均分”的中位数计算静态难度指数（按样本量收缩），作业页与工作台卡片显示偏难/适中/偏易；样本不足时隐藏，不参与学生等级分。
- **学生榜**：名单里可以设班级，列表支持分班 / 总榜，整行可点进学生详情；等级分以 1000 为基准，每道题按班内表现更新一次，K 随已做作业数从 32 降到 24、16，未命名提交不计入。设置里可以关闭等级分显示，关闭后按平均分排序，后台仍计算。
- **学生数据**：分数与等级分分成两条独立曲线，各用自己的纵轴；等级分纵轴按当前窗口自动缩放，不再固定 1400–1600。超过 10 次提交时可在「近 10 / 近 20 / 全部」之间切换，横轴按日期抽稀，点显示作业、时间和分数；学生页另有分数段分布、五维均分（对照同班其他学生）和近 5 次弱点归纳。
- **登录**：服务端会话登录，账号由管理员命令行创建，**没有注册入口**；模型密钥、学生名单、作文数据都按账号隔离。
- **服务器保存**：作文、作业、批改状态、提示词与用量保存到 `data/desk/<用户名>.json`，浏览器 localStorage 只作离线缓存；同一账号换窗口、换设备会自动同步，另一窗口批改完的作文会出现在当前窗口。
- **导出**：真实 `.pdf`（服务端 Chromium 渲染，**文字可复制**）、Markdown、完整 HTML 报告；字迹点评和本次 token 估算随报告导出。
- **批改控制**：并行识别默认 10 张，并行识别与并行批改份数都可调（1 及以上）；批注可手动编辑/删除；整份作文和整个题目都可删除。
- **未命名**：识别不到姓名时自动编号“未命名#1、#2…”，详情里可改姓名/班级；未命名不计等级分，也不再出现“待核对”。
- **刷新续接**：刷新或重新打开页面时，服务端仍在批改的提交会自动续接（详情页显示「批改中」），批改完成后直接显示结果，**不会重新调用模型**。只有服务端也找不到任务（超过 7 天保留期或服务重启）才显示「批改中断」，点「重试」重新批改；并行队列里「排队中」的提交没有服务端任务，刷新后退回待批改。
- **诊断日志**：客户端日志在「设置 → 诊断 → 导出客户端日志」，记录批改开始/返回/错误、排队并发、刷新续接与中断；服务端结构化日志在 `data/logs/server.log`，带 requestId/jobId、耗时、token 与错误。
- **生产数据**：开发模式自带演示数据；`NODE_ENV=production` 首次启动为空，不注入任何伪造作业/学生，实际部署不会看到演示数据。
- **班级报告**：作为作业工作台里的「班级报告」页签，不再单独占一个顶部导航；共性问题按“跨学生出现”统计，样本少时明确提示不硬归纳。
- **用量页**：独立的「用量」页面，按日/周看 Token 柱状图，按操作和模型拆分调用与花费；按 DeepSeek 公开价与北京时间 00:30–08:30 谷时 5 折估算。每份报告底部也会显示本次消耗。

| 批改详情 | 学生榜 |
|---|---|
| ![批改详情](docs/detail.png) | ![学生榜](docs/students.png) |

## 快速开始

```bash
# Node 18+，不需要 npm install
npm start
# http://127.0.0.1:8781
```

开发模式首次启动会自动创建账号 `teacher / desk-demo`。**部署前务必改掉**：

```bash
node scripts/user.js passwd teacher
```

生产模式（`NODE_ENV=production`）没有账号文件时服务直接退出。详细安装（Windows / Linux / Docker）、模型配置、验收清单见 **[AGENTS.md](AGENTS.md)**。

## 账号

没有注册入口，用命令行管理：

```bash
node scripts/user.js add teacher --name 林老师
node scripts/user.js passwd teacher
node scripts/user.js rename teacher lin-laoshi
node scripts/user.js remove teacher
node scripts/user.js list
```

账号存 `data/users.json`（600，gitignore），密码使用 scrypt 加盐哈希。

登录后也可以在「设置 → 账号」自助改用户名：输入新用户名和当前密码，服务端会把 `users.json` / `ai.json` 的键、学生名单、`data/desk/<用户名>.json`（含 `.bak`）、批改任务结果与扫描件一次性迁移到新用户名，失败自动回滚；旧用户名立即失效，并为新用户名换发会话。有批改任务进行中时会拒绝（等完成再改）；其他已打开的窗口会在下一次请求时要求重新登录。管理员也可以用 `node scripts/user.js rename <旧用户名> <新用户名>`（复用同一逻辑，运行中的服务需要重启后旧会话才失效）。

## 配置模型

登录后点右上角模型标签，或「设置 → AI 模型」。预设：

| 预设 | Base URL | 默认模型 |
|---|---|---|
| DeepSeek | `https://api.deepseek.com` | `deepseek-chat` |
| OpenCode Go | `https://opencode.ai/zen/go/v1` | `deepseek-v4.1-flash` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| Ollama（本地） | `http://127.0.0.1:11434/v1` | `qwen2.5:7b` |
| 自定义 | 任意 OpenAI 兼容地址 | 任意 |

- 模型必须支持 OpenAI 兼容的 `POST /chat/completions` 与 JSON 输出；图片识别、题目解析还需要视觉输入。
- OpenCode Go 预设由服务端自动附加 `User-Agent: grading-desk/1.0` 与稳定的 `x-opencode-session`，Base URL 必须是 `/zen/go/v1`（不是 Zen）。
- 非 DeepSeek 官方的服务商若拒收 `response_format`，服务端会把该账号的 JSON 模式自动关闭（记在 `data/ai.json` 的 `jsonMode:false`），本次请求立即以纯文本模式重试一次，界面提示「已记住该设置」；DeepSeek 官方不做这个降级，报错原样返回。
- 模型输出即使不是合法 JSON，服务端也会截出 JSON 主体并修复漏逗号、尾随逗号、中英文标点、未闭合括号、代码块包裹与前后夹带的说明文字；修不好才重试。仍然建议使用支持 JSON 模式的模型，兜底只减少失败。
- 密钥 AES-256-GCM 加密存 `data/ai.json`，接口只返回掩码，浏览器不接触密钥。
- 也可以用环境变量 `LLM_BASE_URL / LLM_MODEL / LLM_API_KEY` 给所有人一个默认配置，账号配置优先。
- 服务端拒绝指向内网 / 本机的 Base URL（防 SSRF），本机 Ollama 需 `DESK_ALLOW_PRIVATE_LLM=1`。
- 保存或测试模型配置后会自动拉取该 key 的模型列表，供下拉选择；也可以手动点「获取模型」。

## 批改流程

1. 工作台选一份作业 → 导入学生作文 → 图片（可多选，每张一篇）。
2. 新建题目时先上传题目照片，AI 识别后进入“请确认自动识别结果是否正确”，班级默认「混合班级（不指定）」，也可以指定一个班；评分标准自动生成初稿。
3. 客户端压缩作文图片，服务端调用视觉模型识别姓名与正文。
4. 识别完成后，名单内能对上的作文直接加入作业；核对弹窗里只留名单外、姓名未识别或正文为空的作文，可改名、补学号、选班级。
5. 确认加入后是「待批改」；手动点「并行批改」或单份「开始批改」，并发位满的会显示「排队中」，轮到后变为「批改中」，模型返回评分、批注、问题清单与改写，通常 1–2 分钟。
6. 详情页可微调五维分数、写总评、生成报告，导出 PDF / Markdown / HTML。

## 学生名单与等级分

- 名单按账号隔离，存在服务端，可跨设备；从「学生榜 → 添加学生」或识别弹窗加入。
- 班级统一用下拉选择（学生页、添加学生、新建/编辑题目、批量核对都一样），学生页也可以直接切换；题目班级可以为空，表示面向多个班。
- 等级分：以 1000 为基准，每道题按班内表现更新一次（先算对全场的期望胜率与实际胜率，再统一落分），K 随已做作业数从 32 降到 24、16；未批改和未命名提交不参与排名。班级筛选会切到班内等级分。多班账号的「等级分 · 全年级混合」是跨班混合口径，只用于跨班排序；学生页走势默认使用班内等级分。没有班级的提交只进全年级混合口径，不参与班内等级分。设置里可关闭全部等级分显示，改为按平均分排序，后台计算不变。
- 学生页显示分开的分数走势与等级分走势、总榜 / 班内排名、历次作业；超过 10 次提交时可切换近 10 / 近 20 / 全部，等级分纵轴随窗口数据缩放。下方提供分数段分布、五维均分（竖线为同班其他学生均分）与近 5 次弱点，原始扫描件可在批改页点开。

## 数据与多用户隔离

| 数据 | 位置 | 隔离 |
|---|---|---|
| 账号 | `data/users.json` | 全局 |
| 模型配置 | `data/ai.json`（加密） | 按账号 |
| 学生名单 | `data/rosters/<用户名>.json` | 按账号 |
| 会话 | 内存，默认 72h | 按浏览器 |
| 作文、自建作业、批改状态、提示词、用量 | `data/desk/<用户名>.json`（600；自动 `.bak` 备份） | 按账号 |
| 批改任务结果 | `data/jobs/<用户名>/<jobId>.json`（600；按 `DESK_JOB_RETENTION_DAYS` 清理） | 按账号 |
| 服务端日志 | `data/logs/server.log`（600；超过 5MB 轮转） | 全局，管理员可查看 |
| 浏览器离线缓存 | `localStorage: desk:<用户名>:*` | 按账号 |

账号之间看不到对方的名单、模型配置与上传的作文。`data/`、`.env` 全部 gitignore。

用户名就是这些数据的隔离键：改名（设置 → 账号 或 `node scripts/user.js rename`）会由 `lib/account.js` 统一迁移上表里所有「按账号」的数据，完成后旧用户名不能再登录，新用户名下的数据与原账号完全一致。

## 导出与 PDF

- **PDF**：服务端用 headless Chromium 把报告 HTML 打成 A4 PDF，**文字可选中、可复制**，分页由 Chromium 处理。部署机需要 Chromium / Chrome / Edge；可用 `DESK_CHROME_PATH` 指定路径。
- **单份报告按两面以内排版**：服务端在响应头 `X-Pdf-Pages` 回传实际页数，超过 2 面时客户端会自动换更紧的行距重渲一次，并采用页数确实更少的那份；仍超出会如实提示。PDF 的字号与行距比网页更紧，这是为了压进两页有意为之；全班报告每份单独起页，不做压缩。
- **Windows 上请用 Google Chrome，不要用 Edge**：以服务身份（LocalSystem）运行时 Edge / WebView2 无法启动——连 `--version` 都返回退出码 1002、无任何输出，`--no-sandbox` 也无效。改装 Google Chrome（企业版 MSI 静默安装）后，SYSTEM 身份下 headless 打印正常（`--print-to-pdf` 退出码 0，产物以 `%PDF-` 开头）。`DESK_CHROME_PATH` 指向 `C:\Program Files\Google\Chrome\Application\chrome.exe`。
- **Markdown**：六段式报告，便于二次编辑。
- **HTML**：单文件合集，可直接发同事或打印。

## 部署

### 一条命令部署（Windows 服务器 + NSSM）

在能 `ssh server` 的开发机上（Windows 用 Git Bash / WSL 提供的 POSIX `sh`）：

```bash
npm run deploy                  # 部署 origin/main
npm run deploy -- ba7cd69       # 回滚或部署指定 commit / 分支
./scripts/deploy.sh --dry-run    # 只打印计划，不连接服务器
./scripts/deploy.sh --preflight  # 只做只读检查：不改服务器，确认能不能部署
```

一条命令在服务器侧完成：

1. **只读预检**：git、仓库、`data/users.json`、NSSM 服务状态、`/healthz`、磁盘余量；数据缺失或服务已挂时直接拒绝部署（服务器不被修改）。
2. **备份 `data/`**：`node scripts/backup.js --include-secret --keep 30`（含 `data/.secret`，否则备份里的加密模型密钥无法还原）；备份失败即中止，代码一个字节都不改。
3. **更新代码**：`git fetch --depth=1 origin <ref>` + `git reset --hard <commit>`，**只动 Git 跟踪的文件**。
4. **路径保护**：目标提交若跟踪或会删除 `data/`、`.env`、`backups/`（`data/.gitkeep` 除外），直接拒绝更新。
5. **重启并探活**：`nssm restart EssayMarking`，轮询 `http://127.0.0.1:8781/healthz` 直到 200（默认最多 60 秒）。
6. **冒烟检查**：`node scripts/smoke.js`（默认 `teacher/desk-demo`，可用 `DEPLOY_SMOKE_USER` / `DEPLOY_SMOKE_PASS` 覆盖；`node` 以 0xC0000409 退出但断言全过时视为通过）。
7. **失败自动回滚**：任一步失败都会 `git reset --hard` 回部署前 commit 并重启服务，退出码非 0，并打印远端最后 30 行输出。

`data/`、`.env`、`backups/` 不参与代码更新，也不会被清理：脚本禁用 `git clean`、`robocopy /MIR`、`rsync --delete` 等一切删除式同步，并对 `data/`（递归，`logs/` 除外）与 `.env` 做 SHA256 清单比对——更新后、重启后各比一次，出现差异立即中止并回滚。真实用户在这期间写入 `data/` 只会打印 WARN，不会误判为事故。

**首次准备（每台服务器一次）**

Node 已随服务安装，SSH 免密可登录，`EssayMarking` 已由 NSSM 配成 Automatic 且处于 Running，`data/`（含 `data/logs`，NSSM 的 AppStdout 指向它）与 `.env` 完好；再装一次 Git（服务器上没有 Git 时脚本会提示）：

```powershell
ssh server "winget install --id Git.Git -e --silent"
ssh server "git --version"
```

`winget` 不可用时，下载 [MinGit](https://github.com/git-for-windows/git/releases) 的 `MinGit-x.y.z-64-bit.zip` 解压到 `C:\data\web\tools\mingit`，脚本会自动探测 `C:\data\web\tools\mingit\cmd\git.exe`。

首次部署会自动 `git init` + `git remote add origin https://github.com/Galaxy1108/grading-desk.git`；`data/` 与 `.env` 本来就在 `.gitignore` 里，`reset --hard` 不会碰未跟踪/被忽略的文件。之后每次都是同一条命令，重复部署同一 commit 幂等（只多花一次健康检查的时间）。

**回滚**：`npm run deploy -- <旧 commit>`。服务器直接从 GitHub 拉取，所以只能回滚到**已经 push 到 origin/main** 的 commit；本地未推送的提交会在本地就被拦下（提示先 `git push`）。

**SSH 被重置**（主机侧限流，8–12 分钟自愈）：脚本整体重跑远端脚本，最多 4 次尝试，退避 10/20/40 秒（`DEPLOY_BACKOFF` 可调），不会停在"更新到一半"的状态。中断的那次会把部署前 commit 记在 `%TEMP%\grading-desk-deploy-prevhead.txt`，重试仍能回滚到真正的旧版本。

**并发部署**：服务器上用 `%TEMP%\grading-desk-deploy.lock` 串行化，第二个部署会等待重试后以退出码 16 失败，不会同时改同一棵工作树。

常用开关：`--preflight`（只读检查：不装 git、不 init/fetch/reset、不备份、不重启、不写 `data/`，仅报告数据/服务/healthz/git 是否满足部署条件）、`--force-start`（服务已停时仍部署）、`--no-smoke`（跳过冒烟）、`--no-rollback`（失败不回滚）、`--health-seconds N`；退出码见 `scripts/deploy.sh` 顶部注释。

### 手工部署

```bash
export NODE_ENV=production
export PORT=8781
export HOST=127.0.0.1
export DESK_SECRET=$(openssl rand -hex 32)
node server.js
```

反向代理（nginx）：

```nginx
server {
  listen 443 ssl;
  server_name desk.example.com;

  location / {
    proxy_pass http://127.0.0.1:8781;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  }
}
```

同时设置 `DESK_TRUST_PROXY=1`；生产默认给 cookie 加 `Secure`，请走 HTTPS。纯 HTTP 调试可用 `DESK_SECURE=0`。

反过来，反向代理或隧道（如 Cloudflare Tunnel）在代理侧终止 TLS、origin 是 http，就必须同时设 `DESK_TRUST_PROXY=1` 与 `DESK_SECURE=1`，否则 Secure cookie 与同源校验会出问题。

Docker：

```bash
docker build -t grading-desk .
docker run -d -p 8080:8080 \
  -e DESK_SECRET=... \
  -e DESK_ADMIN_PASSWORD=... \
  -v $(pwd)/data:/app/data \
  grading-desk
```

### Cloudflare Tunnel

```bash
cloudflared tunnel --config <config.yml> run <tunnel>
cloudflared tunnel route dns <tunnel> desk.example.com   # 自动建 CNAME，免手工配 DNS
```

在 `config.yml` 的 ingress 里加一条，**必须放在末尾 catch-all（`- service: http_status:404`）之前**；改完 ingress 要重启 cloudflared 服务：

```yaml
ingress:
  - hostname: desk.example.com
    service: http://127.0.0.1:8781
  - service: http_status:404
```

TLS 在隧道侧终止、origin 是 http，所以服务端要设 `DESK_TRUST_PROXY=1` 与 `DESK_SECURE=1`。

### Windows 服务（NSSM）

Application 填 `node.exe`、AppParameters 填 `server.js`、AppDirectory 填仓库根目录、AppStdout / AppStderr 指到 `data\logs\svc_*.log`、启动类型 Automatic。服务账户（含 LocalSystem）必须对项目目录有修改权限，否则 `data/` 写不进去、`/healthz` 返回 503。PDF 用的浏览器见上文「导出与 PDF」：Windows 服务身份下选 Chrome。

### 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` / `HOST` | 8781 / 127.0.0.1 | 监听地址 |
| `NODE_ENV` | development | production 强制安全 cookie、禁止默认账号 |
| `DESK_USERS_FILE` | `data/users.json` | 账号文件 |
| `DESK_SECRET` | 自动生成 `data/.secret` | 模型密钥加密 |
| `DESK_SESSION_HOURS` | 72 | 登录有效期 |
| `DESK_SECURE` | 生产为开 | cookie 加 `Secure` |
| `DESK_TRUST_PROXY` | 0 | 信任 `X-Forwarded-*` |
| `DESK_LOGIN_LIMIT` | 10 | 每 IP 每 10 分钟登录尝试 |
| `DESK_GRADE_LIMIT` | 120 | 每账号每小时批改次数 |
| `DESK_DESK_READ_LIMIT` | 3600 | 每账号每小时 `desk/state` 全量读次数 |
| `DESK_REV_LIMIT` | 12000 | 每账号每小时 `desk/rev` 轮询次数 |
| `DESK_JOB_RETENTION_DAYS` | 7 | 批改任务结果保留天数（≤0 不清理） |
| `DESK_BACKUP_KEEP` | 14 | `scripts/backup.js` 保留的备份份数 |
| `DESK_LOG_DIR` | `data/logs` | 服务端日志目录（`server.log`，超 5MB 轮转为 `.1`） |
| `DESK_ALLOW_PRIVATE_LLM` | 0 | 允许内网模型地址 |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | — | 服务端默认模型 |
| `LLM_JSON_MODE` | 1 | 是否发送 `response_format: json_object` |
| `LLM_TIMEOUT_MS` | 180000 | 模型请求超时 |
| `LLM_GRADE_MAX_TOKENS` | 按预设 | 批改输出预算；OpenCode Go 默认 32768 |
| `LLM_OCR_MAX_TOKENS` | 按预设 | 识别输出预算；OpenCode Go 默认 32768 |
| `DESK_CHROME_PATH` | 自动探测 | Chromium / Chrome 可执行文件路径，PDF 导出用 |

也可复制 `.env.example` 为 `.env`，服务启动时自动读取。

### 健康检查

```bash
curl -s http://127.0.0.1:8781/healthz
# {"ok":true,"uptime":3721,"version":"1.0.0","sessions":3,"dataDirWritable":true}
```

- `GET /healthz` 不需要登录，也不校验 Origin（GET 无副作用）；只返回布尔值、计数与版本号，**不包含用户名、路径、模型配置或密钥**。
- `ok` 为 `true` 返回 200；`data/` 不可写（或探测异常）返回 503，便于反向代理 / systemd / 容器探针摘掉写不了盘的实例。
- `version` 取自 `package.json`，`uptime` 是进程运行秒数，`sessions` 是未过期会话数量。
- 探测会在 `data/` 下写一个临时文件再删掉，结果缓存 5 秒，1 秒级探针也不会放大磁盘写入。
- 其它方法返回 405，`HEAD` 只返回头部。

### 备份

```bash
npm run backup                        # → backups/20261206-120423.tar.gz
node scripts/backup.js --keep 30      # 保留最近 30 份
node scripts/backup.js --data /srv/desk/data --out /srv/backups
node scripts/backup.js --quiet        # 只输出错误，适合 cron
node scripts/backup.js --include-secret  # 连同 data/.secret 一起打包（整机迁移用）
```

- 打包内容：`users.json`、`ai.json`、`rosters/`、`desk/`、`assets/`（不含日志与 `jobs/`，后者是可重建的批改缓存）。归档内是相对 `data/` 的路径，直接 `tar -xzf 20261206-120423.tar.gz` 即可还原。
- `ai.json` 里的模型密钥用 `data/.secret` 加密。默认备份不含 `.secret`（它是单独的服务端密钥），**恢复到另一台机器且需要保留已配置的模型密钥时**，加 `--include-secret`，或手工把原机的 `data/.secret` 一起带过去；否则重新在设置里填一次 API Key 即可。
- **跨平台**：归档用 Node 内置 `zlib` 生成 POSIX ustar + gzip，不调用系统 `tar`，所以 Linux / macOS / Windows（包括没有 bsdtar 的旧版 Windows）行为一致；单个文件读完再写，内存峰值约为最大的那个文件。
- 写出时先写临时文件再改名，失败不会留下半个归档；归档以 0600 写出、目录 0700 创建。
- 只保留最近 `DESK_BACKUP_KEEP`（默认 14）份，文件名形如 `YYYYMMDD-HHmmss.tar.gz`；只清理这种命名的文件，手工放进去的东西不会被删。`backups/` 已在 `.gitignore` 里。
- 备份里有加密的模型密钥和作文正文，请放在访问受控的位置，不要提交进 git。

### 保留与清理策略

| 数据 | 策略 |
|---|---|
| `data/jobs/<用户名>/*.json` | 启动时扫一次、之后每 24 小时扫一次，删除 mtime 超过 `DESK_JOB_RETENTION_DAYS`（默认 7）天的文件；只删 `.json`，不碰其他数据；保留期 ≤ 0 表示永久保留 |
| `data/desk/<用户名>.json.bak` | 每次保存前保留上一版，只留 1 份；主文件不会被清理 |
| `data/logs/server.log` | 超过 5MB 轮转为 `server.log.1`（只留 1 份历史），当前主文件不删除 |
| `data/assets/<用户名>/` | 扫描件属于用户数据，不自动删除，请随备份一起归档 |
| 内存会话 | 每 10 分钟清扫过期会话（定时器 unref，不阻止进程退出） |

### 定时任务

Linux / macOS（crontab）：

```cron
# 每天 03:20 备份；日志追加到单独文件
20 3 * * * cd /opt/grading-desk && /usr/bin/node scripts/backup.js >> /var/log/grading-desk-backup.log 2>&1
```

Windows（任务计划程序）：

```powershell
schtasks /Create /SC DAILY /ST 03:20 /TN "GradingDesk backup" /TR "cmd /c cd /d C:\grading-desk && node scripts\backup.js"
```

服务本身建议用 systemd 常驻（见上），`Restart=always`，并把 `/healthz` 配成探活地址；容器部署同理（镜像默认监听 8080）。

## 安全

- 登录：scrypt 哈希、HttpOnly + SameSite=Lax cookie、登录与批改分别限流、POST 校验 Origin。
- 无注册路由；账号只能由有服务器权限的人创建。
- 模型密钥加密落盘；接口只返回掩码。
- Base URL 做协议、凭据、DNS 私网检查；不允许重定向。
- 用户输入渲染前转义；CSP 只允许同源脚本。

## 目录

```
server.js            零依赖 HTTP 服务
lib/                 账号、模型代理、学生名单
scripts/             账号 CLI、冒烟检查、备份
public/              前端（无构建）
design/              四套风格样张
docs/                README 截图
AGENTS.md            agent / 运维配置指南
```

## 已知限制

- 模型批改 60–120 秒；界面显示“批改中”，请耐心等待。
- 刷新/重开页面会自动续接服务端仍在进行的批改：客户端按 `jobId` 轮询 `GET /api/job/:id`（退避、最多等 5 分钟），不重新调用模型；只有服务端任务已不存在（超过 `DESK_JOB_RETENTION_DAYS` 或服务重启）才显示「批改中断」，需手动「重试」。并行队列中的「排队中」提交没有服务端任务，刷新后退回待批改。
- 会话在内存，重启后需要重新登录。
- 作文数据主副本在服务端 `data/desk/`，浏览器 localStorage 仅作缓存；部署时请把 `data/` 放在持久卷上。
- PDF 需要部署机安装 Chromium / Chrome / Edge；未安装时导出会返回 503，并提示设置 `DESK_CHROME_PATH`。
- 题目难度是静态残差指数（作业页标签，需同一道题至少 8 人、其中 5 人有历史分）；题目校准与跨班难度锚定尚未实现。识别和批改的并发份数都可调（识别默认 10，两者都是 1 及以上，没有 20 的硬上限）。
- 花费是按 DeepSeek 公开 token 价估算；OpenCode Go 订阅不按 token 计费，数字只作参考。
- 本评分为教学参考，不代表官方阅卷结果。
