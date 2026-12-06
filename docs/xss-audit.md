# 前端 HTML 注入审计：`public/assets/app.js` 与 `public/assets/engine.js`

审计日期：2026-12-06
范围：`public/assets/app.js`、`public/assets/engine.js`（只读 + 最小修复，未改动服务端）
方法：逐个 `innerHTML` / 字符串拼接 HTML 汇点核对 → 对每个拼接表达式做污点归类（用户可控文本 / AI 返回 / 内部枚举 / 数字 / 内部 ID）→ 属性值（`data-*`、`src`、`href`、`title`、`alt`）单独核对 → 用 Node `vm` 动态跑 `engine.js` 做转义回归。

> 说明：`app.js` 行号以本次审计时的工作副本为准；另一个任务（扫描件外置）也在改 `app.js`，行号可能漂移，**以函数名为准**。

---

## 1. 结论摘要

| 项 | 数量 |
|---|---|
| `innerHTML` 汇点（app.js） | 24 |
| `innerHTML` 汇点（engine.js） | 0（engine 全部是字符串拼接后交给调用方） |
| 发现「用户/AI 可控内容未经 `esc()` 直接插入 HTML」的位置 | **11** |
| 已修复 | **11** |
| 未修复 | **0**（另有 4 条建议项，见 §5） |

- 2 处是真实的文本/HTML 注入（班级名、AI 错误类型进页面，风险等级中）；
- 9 处是属性值未转义（图片 `src`、`class`、`href`、`data-preset`，风险等级低，属纵深防御）；
- `engine.js` 报告/导出链路（`reportHTML` / `standaloneHTML` / `pdfHTML` / `mdStudent`）逐字段核对后**没有发现未转义的用户或 AI 字段**；唯一漏洞是分段 `kind` 直接拼进 `class`，已修复；
- 未发现 `<script>`、`javascript:` URL 或 `srcdoc` 注入路径；页面本身有 CSP（`script-src 'self'`，见 `server.js:110`），可拦截内联事件，但**导出的独立 HTML 文件不带 CSP**，因此转义仍是必须的。

---

## 2. 威胁模型（谁的内容不可信）

| 来源 | 进入位置 | 说明 |
|---|---|---|
| 学生姓名 / 学号 / 班级 | 名单、提交、班级下拉、班级报告 | 教师输入，且会经 `/api/roster` 与 `/api/desk/*` 落盘后重新渲染 |
| 作业标题 / 要求 / 要点 / 提示词 / due | 作业页、编辑题目、报告、导出的 HTML/PDF | 教师输入或 AI 解析题目后回填 |
| 作文正文（粘贴 / txt / OCR） | 原文面板、批注、报告 | 学生内容，本质不可信 |
| 批注 `ty` / `note` / `fix` | 批注面板、报告、导出 | AI 生成，且可被「编辑批注」改写 |
| AI 返回的其他字段（`summary`、`lever`、`handwriting`、`issues[].orig/fix/why`、`strengths`、`upgrades`、`chunks`、`merge`、`fixes`、`task[].evidence`、`evidence`） | 报告、导出 | 模型输出应视为不可信（学生作文可对模型做提示词注入） |
| 班级名（含「新建班级」） | 学生榜 eyebrow、下拉 | 教师输入 |
| `data/desk/<user>.json` 里的状态 | 所有页面 | 同账号同步数据，可能被旧版本/异常客户端写入非预期值 |

风险等级定义：**高**＝可在页面执行脚本或导出文件中执行脚本；**中**＝可注入任意 HTML/样式（改 UI、钓鱼链接、CSS 覆盖），受 CSP 限制但导出文件不受限；**低**＝属性值理论可逃逸，需要非正常数据才能触发。

---

## 3. 问题清单

### 3.1 已修复（11 项）

| # | 位置（函数 / 行） | 拼接内容 | 来源 | 风险 | 修复 |
|---|---|---|---|---|---|
| 1 | `studentsHTML()` — app.js:1867 | `'<div class="eyebrow">' + (cls \|\| "全年级")` | 班级名（筛选值） | 中 | 改为 `esc(cls \|\| "全年级")` |
| 2 | `reportHTML()`（班级报告 KPI）— app.js:1935 | `st.common.slice(0,2).map(c => c.cat).join("、")` | AI `issues[].ty` 的首段 / 批注 `ty` | 中 | 整体 `esc(...)` |
| 3 | `renderThumbs()` — app.js:2355 | `<img src="' + (im.thumb \|\| im.url) + '"` | 上传图片 data URL | 低 | `esc(im.thumb \|\| im.url)` |
| 4 | `renderThumbs()` — app.js:2356 | `class="bi-st ' + im.status + '"` | 内部枚举（pending/recognizing/done/error） | 低 | `esc(im.status)` |
| 5 | `openOCRReview()` — app.js:2429 | `<img src="' + i.url + '"` | 上传图片 data URL | 低 | `esc(i.url)` |
| 6 | `openBatchReview()` — app.js:2499 | `<img src="' + (im.thumb \|\| im.url) + '"` | 上传图片 data URL | 低 | `esc(im.thumb \|\| im.url)` |
| 7 | `confirmNewAssignment()` — app.js:2752 | `<img src="' + img + '"`（题目照片预览） | 本地 blob/data URL | 低 | `esc(img)` |
| 8 | `parseTopicFile()` — app.js:2785 | `prev.innerHTML = '<img src="' + url + '"'` | AI 解析题目用的压缩图 data URL | 低 | `esc(url)` |
| 9 | `overviewHTML()` / `detailHTML()` — app.js:989、1267 | `href="#/a/' + a.id` | 作业 ID（内部生成，但来自可持久化状态） | 低 | `esc(a.id)` |
| 10 | `settingsModal()` — app.js:2920 | `data-preset="' + p.id + '"` | `/api/ai-config` 返回的预设 ID | 低 | `esc(p.id)` |
| 11 | `engine.js`：`renderEssay()` :73、`reportQuote()` :130、`noteList()` :84 | `class="mk m-' + s.k`、`class="note note--' + a.k` | 分段 `kind`（正常路径为 `hi/del/q` 白名单，异常/旧状态可能任意） | 低 | `esc(s.k)` / `esc(a.k)` |

说明：

- #1 的触发路径：学生榜右上角班级筛选的 `data-value` → `S.classFilter` → `studentsHTML()` 的 eyebrow。正常数据无 `<`，但班级名可由「新建班级」自由输入，且名单来自服务端，属真实可控文本。
- #2 的触发路径：AI `issues[].ty`（`"语法 · 主谓一致"` 这类字符串的首段）或批注 `ty`（可在「编辑批注」里改）→ `E.stats().common[].cat` → 班级报告 KPI 副标题。这是唯一一个 AI 文本进入 `innerHTML` 且未转义的位置；其余 AI 字段（见 §4）均已转义。
- #3–#8 都是 `src` 属性。当前值都是浏览器本地生成的 `data:image/...;base64,...` 或 `blob:` URL，字符集不含引号，实际不可利用；按「属性值同样要转义」的要求补齐，避免将来换成服务端 URL/第三方 URL 时被利用。
- #11 已用动态测试验证：构造 `k = 'q" onmouseover="alert(1)'`，修复前输出
  `class="note note--q" onmouseover="alert(1)"`（属性逃逸成功），修复后输出
  `class="note note--q&quot; onmouseover=&quot;alert(1)"`（不再逃逸）；`hi/del/q` 三种正常值的 class 输出保持不变。

### 3.2 未修复

无。需要说明的遗留建议见 §5。

---

## 4. 已核对为「安全」的汇点（避免重复排查）

### 4.1 `app.js` 的 `innerHTML` 汇点

| 行 | 汇点 | 结论 |
|---|---|---|
| 95 | `toast()` | `head`/`msg` 均 `esc()` |
| 508 | 主题图标 | 静态 `ICON.sun/moon` |
| 1172 | `refreshRow` → `subRowHTML()` | 行内字段（姓名/学号/时间/状态）全部 `esc()` |
| 1967–1994 | `render()` → `detailHTML/studentHTML/usageHTML/studentsHTML/deskHTML/overviewHTML` | 见 4.2 逐函数核对 |
| 2322 | `renderFileList()` | 文件名 `esc()`；大小是数字 |
| 2351 | `renderThumbs()` | 已按 §3.1 #3/#4 修复，其余字段 `esc()` |
| 2454–2464 | `updateRosterNote()` | 姓名/班级/学号均 `esc()` |
| 2679/2686 | `renderNewTopic()` | `NEW_TOPIC.preview`（blob URL）已 `esc()` |
| 2785 | `parseTopicFile()` | 已修复（#8） |
| 2890 | `openModal(html)` | `html` 由调用方构造，全部调用点已核对；`cls` 只传字面量 |
| 2905 | `closeModal()` | 清空 |
| 3003 | `fetchModels()` | 模型名走 `ddHTML()`（内部对 `v`/`label` `esc()`） |
| 3075 | `paintPDF()` | `E.pdfHTML()` 输出（engine 已转义，见 4.3） |
| 3232 | `toggleMenu(html)` | `exportMenu` 静态；`userMenu` 对用户名 `esc()` |
| 3274 | lightbox 骨架 | 静态 HTML；`img.src/alt` 走 DOM 属性赋值 |
| 3896 | `showPop()` | `ty/note/fix` 均 `esc()` |

### 4.2 `app.js` 各 HTML 构造函数逐字段核对

已确认所有用户/AI 文本均经 `esc()`（或经 `encodeURIComponent` 用于 URL path、经 DOM `textContent`/属性赋值）：

`overviewHTML`（作业标题/学期/班级/类型/截止日）、`ddHTML`（label/value）、`deskHTML`（标题、`aMeta`、要求、要点、截止、摘要条目、班级筛选）、`subRowHTML`、`nameLink`（姓名与 `data-key`）、`detailHTML`（姓名、学号、班级、时间、`gradedBy`、`comment`、`essay.title`、历史标题、扫描件 `data-src/src`）、`studentHTML`（姓名、学号、班级、作业标题/学期、图表 tooltip 与轴标签）、`usageHTML`（操作名、模型名；`x.label` 为内部日期标签）、`studentsHTML`（姓名/班级/`data-key`）、`reportHTML`（标题、班级、`summary`、共性问题 `cat`/`orig`/`fix`）、`editSubMeta`/`openBatchReview`/`openOCRReview`（OCR 姓名/学号/班级/正文）、`confirmNewAssignment`/`editAssignmentModal`/`promptModal`（标题、要求、要点、提示词）、`settingsModal`（Base URL、模型名、掩码 key、用户名）。

属性值专项：`data-id`、`data-key`、`data-cls`、`data-src`、`data-tip`、`data-value`、`data-base`、`data-model`、`data-preset`、`data-dd`、`data-n`、`data-idx`、`data-k`、`data-d`、`title`、`alt`、`value` 全部核对；用户可控的均已 `esc()`，其余为数字或内部 ID。

### 4.3 `engine.js`（无 `innerHTML`，全部字符串拼接）

- `renderEssay` / `reportQuote` / `noteList`：正文片段 `esc()`；批注 `ty/note/fix` `esc()`；`kind` 按 §3.1 #11 修复。
- `taskTable` / `scoreTable` / `issueTable` / `practiceHTML`：要点文字、证据、issue 的 `orig/ty/fix/why`、`merge`、`chunks` 均 `esc()`；`state` 是内部枚举。
- `reportHTML`：`essay.title`、`name`、`no`、`cls`、`submitted`、`summary`、`handwriting`、`lever`、`bandReason`、`fixes`、`rewrite`、`strengths`、`upgrades`、`chunks`、`usage` 均 `esc()`/数字。
- `classSummary` 产出的字符串（含学生姓名）在 `app.js` 与 `engine.js` 的所有渲染点都经 `esc()`。
- `standaloneHTML` / `pdfCoverHTML` / `pdfHTML`：封面标题、班级、学期、摘要条目 `esc()`；正文复用 `reportHTML`。
- `difficultyMeta()` 的 `d.level` 已 `esc()`；`d.elo` / `d.n` 是 `assignmentDifficulty()` 计算的数字。
- Markdown 导出（`mdStudent` / `mdAll`）不做 HTML 转义是**正确**的：输出是 `.md` 文件，不是 HTML。

### 4.4 动态验证（engine.js）

用 `node:vm` 加载 `public/assets/engine.js`，把所有可写字段替换为
`<img src=x onerror=alert(1)>`、`<b>T</b>`、`<i>C</i>`、`<u>P</u>` 后运行
`reportHTML / noteList / renderEssay / standaloneHTML / pdfHTML / pdfCoverHTML`：

```
PASS engine outputs escape all text fields
kind classes: unchanged OK
noteList valid kinds: unchanged OK
```

即输出中不存在未转义的 `<img`、`<b>`、`<i>`、`<u>`；正常 `hi/del/q` 的 class 与修复前一致。

---

## 5. 未实施的建议（不属于本次写入范围，或会改变行为）

1. **导出的独立 HTML 没有 CSP**：`server.js` 的 `/api/pdf` 会注入 CSP meta，但「导出 HTML」下载的文件没有。本次已把所有报告字段转义，故当前无脚本注入面；后续可在 `engine.standaloneHTML()` 的 `<head>` 加一条只允许内联样式的 CSP meta（会改变导出文件内容，故未做）。
2. **`esc()` 只处理 HTML 实体，不校验 URL scheme**：目前所有 `href`/`src` 都来自内部 ID、`#/` 路由、`data:`/`blob:`/同源资源，没有用户可控的 `javascript:` 路径。扫描件改为 `/api/desk/asset/...` 引用后，建议在 `showLightbox()`/渲染处加白名单（`data:image/`、`blob:`、`/api/`）作为纵深防御。
3. **服务端兜底**：可在 `lib/ai.js` 的 `normalize()` 对模型文本字段做标签剥离或长度限制，降低「AI 输出 → 前端」链路对转义的依赖（属服务端改动，本任务未做）。
4. **`data/desk` 状态文件的历史数据**：旧版本可能已写入含 `<` 的班级名/姓名；本次修复后渲染安全，但不会清洗存量数据，属预期。

---

## 6. 验收记录

| 检查 | 结果 |
|---|---|
| `node --check public/assets/app.js` | 通过 |
| `node --check public/assets/engine.js` | 通过 |
| `npm run smoke`（沿用已运行在 `127.0.0.1:8781` 的服务） | 7/7 全通过：登录、`/api/me`、名单、模型配置、首页、登录页、未登录拦截 |
| engine 动态转义回归（`vm` + 恶意 payload） | 通过（§4.4） |
| 可见行为/样式 | 正常数据下 `esc()` 不改变输出（实体在解析后还原）；仅异常 `kind` 的 class 从无效值变为转义值，属修复预期 |
| `git commit` | 未执行（按任务要求） |

运行服务说明：审计期间 8781 已有其他成员启动的服务（pid 237192，10:53 启动），本次只对它执行了只读的 `npm run smoke`，**没有启动或关闭任何进程**。
