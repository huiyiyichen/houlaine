# 后来呢

知乎黑客松 S3（湾区共创季）参赛作品。赛道：AI × 知识与探索。

**一句话：** 你站在人生岔路口时，它带你去看知乎上真的走过这条路的人，以及他们后来怎么样了。等你自己走完，它再回来问你一句“后来呢？”，把你的经历留给下一个人。

## 现在做到哪了

| 部分 | 状态 |
|---|---|
| 正式网页与开场/热榜活路牌 | `web/`，纸墨徒步地图美学（蓝黄双路专色 + 松柏绿核对标记 + 刘看山动效）；首页开场优先渲染经 `verifiedQuote` 核对的真实知乎原话与「看原文」直链（平衡折行不裁切），顶部异步接入 `GET /api/hot-crossroad` 挂出「今日知乎热议岔路口」活路牌 |
| 三个预置路口（v2 完整图谱快照） | 共 **340 条**历史去重摘要、**45 段**逐字核对真经历（`phd` 15 段 `7/8`·78 条带权边·1 留白；`city` 15 段 `7/8`·81 条带权边；`exam` 15 段 `8/7`·77 条带权边；含 **22 个**核对身份、**6 条**肯定后悔、**12 条 / 24 端**双端物理切片改道、**9 个**真实知乎母问题、**45/45** 反例配对与每卡前后文切片）；追问选项零标签塌缩并对齐 4 轴图谱筹码 |
| 四层密集分岔神经拓扑图谱（`web/graph.js`） | 左侧 4 轴现实筹码滑块（`0~100`）纯前端 `< 2ms`（实测 `0.25ms`）正向前向权重传导、点击右侧结局或变数**反向溯源**、跨路虚线小径双端可点原话核验（`from_evidence`/`to_evidence`）、图上墨色弧线**「找个反例」**并排照镜子、卡片「展开上下文」、点击分支/空白格调用 `POST /api/journeys/:id/expand` 现场向知乎深挖并动画生长新节点，以及新版图谱高清 PNG 导出（`web/map-export.js`） |
| 智能实时问路与底层引擎 | 新增本地零依赖前置挑拣器（`server/ranker.js`，BM25 + 人称时间信号 + 广告剔除）、原文物理切片对齐器（`server/aligner.js`，双端 4-gram 锚点 + 有界 Levenshtein 恢复 + 前后文）与四层建图引擎（`server/graph.js`）；接入知乎 5 组独立额度（新增 `hotList` 6h 缓存与 `answers` 单题 50 答长尾召回）；SSE 新增 `phase: "card"` 首卡增量抢先预览 |
| 地图「蓝路 × 黄路 × 改道者」三视角圆桌 | `POST /api/chat/stream` 透传用户 `profile: { situation, tags, sliderWeights }`；流式状态机支持 `<<<TRACK:a|b|cross>>>` 三栏对撞推送（无改道者自动收为双栏）与行内 `[c:id]`/`[e:id]` 白名单证据胶囊（点击 `[作者名]` 联动点亮上方图谱节点）；移除无引用强塞外链兜底 |
| 动态 3 问「后来呢」+ 地图当场落桩 | 新增 `POST /api/interview/next` 实现 1→2→3 递进采访（6s 超时秒切确定性问题），`verifyDraftBody()` 锁死正文 100% 逐字保真；草稿页支持一键**「在刚才的地图上落桩看看」**当场点亮空白格并标记「你的新路标 · 待发回知乎」，再一键复制直达对口知乎母问题发布 |
| 自动化门禁、跑分与双端验真 | `npm test`（**190/190** 通过，耗时 ~2.6s）、`npm run check`（**6/6** 硬红线 0 警告）；`scripts/eval-benchmark.mjs` 18 场景实测：广告过滤率 **100%**、扰动引文物理切片恢复率 **98.22%**（100% `verifiedQuote` 通过、0% 伪造放行）、反例配对率 **100%**、本地端到端均值 **19.76 ms**；Playwright 桌面端（`1280×900`）与移动端（`375×812`）全流程零溢出、零报错并留存实图至 `output/playwright/v2-*.png` |
| 赛前材料与上线文档 | 已同步产品说明计划书（`docs/06`）、演示视频分镜脚本（`docs/07`）、上线自查清单（`docs/08`）、v2 架构与协作手册（`docs/09` / `docs/10`）、`.env.example` 与一键启动（`启动后来呢.bat` / `npm run dev`） |
| 外部待办（上线动作） | 12/4 前完成报名建队、公网部署与双端公网实机验真、12/5 领真 OAuth 凭证联调（或保持免登录）、录制上传演示视频与正式提交 |

`prototype/` 目录下的原型仍保留作对照，里面的人物、回答和数字均为早期示例，不是正式网页卡片与地图使用的真实知乎内容。

## 本地体验

需要 Node.js 22 或更新版本（零外部 npm 依赖、零数据库写入）。

- **最快方式（Windows 双击）**：直接双击根目录的 `启动后来呢.bat`，会自动启动服务、复用或避开端口冲突并弹出浏览器。
- **命令行一键启动**（执行 `scripts/quick-start.mjs`）：

```bash
npm run dev                  # 启动服务并自动打开浏览器（支持 --port / --host / --no-open / --check）
npm start                    # 纯前台启动服务（不自动开浏览器）
```

首页沿用原型单行居中开场钩子（`“我决定再考一年。”` + 评论区追问气泡 + 两幕缩屏，经 `cqi` 容器比例自适应 320–1920px 全宽单行不溢出）；三个预置路口（**340 条**去重摘要、**45 段**真实核对经历、**12 条**双向改道经历与 **9 个**真实知乎母问题）和免登录「后来呢」采访开箱可用。首页输入（含明确二选一与含糊/开放提问）和预置路牌都会进入「说处境 → 找过来人 → 走一遍 → 岔路口地图」，支持 URL Hash 与 `sessionStorage` 刷新/前进后退状态恢复。预置路口播的是 2026 年 11 月 23 日通过 `scripts/refresh-presets.mjs` 从知乎检索并经二轮独立复核、程序逐条核对的实际数字，追问答案只用来把和你相似的过来人排在前面（可在「走一遍」顶部一键切换 `全部经历 / 只看和我相似` 或按阶段快跳，地图页同步标注 `本次关注` 与 `贴近你在意的`）。

本地验收与评测命令：

```bash
npm test                        # 190/190 单元测试与 HTTP/SSE/Graph/Ranker/Aligner/Chat/Later 集成测试
npm run check                   # 6/6 上线前硬红线自动化自查（node scripts/self-check.js，不触碰 .env）
node scripts/eval-benchmark.mjs # 18 场景本地对比跑分并输出 output/eval-benchmark.json
```

其中 `npm test` 覆盖 9 份测试套件：`server/verify.test.js`（4）、`server/risk.test.js`（5，覆盖职业/求学语境消歧、个人高风险拦截与隐晦心理危机兜底）、`server/zhihu.test.js`（21，覆盖 4 额度组独立错峰限速、并发共享缓存取消隔离、先清过期 LRU、`hasCachedZhida`、`globalSearch` + `normalizeWebSources`、`zhida` HTTP/CLI `zhihu-cli answer` 与独立耗尽隔离）、`server/journey.test.js`（31，含地图「横穿小径」`transition` 逐字证据核对、`hasAffirmativeRegret` 双向纠偏、`hasExplicitBinaryChoice`、`sanitizeBadge`/防广告与读者来信门禁、非传统领域搜词与否定路改写、常识追问约束、全阶段均衡 3+3 检索、前期缺口补捞与 `stage: 4`）、`server/chat.test.js`（29，覆盖地图页「和看山接着聊」`zhida` 5s 动态宽限窗与后台暖缓存、反统计口吻与 §8 禁用词全路径净化、纯本页及页内作者优先 `page_only` 智能分流、`onEvent` + `<<<META>>>` 防泄露切分、`page_only` 文本证据来源兜底、出处防编造与同题作者区分）、`server/llm.test.js`（9，覆盖 `llm.json` 18s 与 `llm.streamText` 24s 流式解析/跨 chunk UTF-8/取消保护）、`server/later.test.js`（22，含过往回忆不误杀、草稿正文 100% 逐字保真与对口知乎母问题推荐）、`server/auth.test.js`（12，含并行线索拉取、单收藏夹 403 跳过保活、LLM 8s 软超时静默回退与 `logAuthStage` 脱敏诊断日志）与 `server/index.test.js`（27，含 `GET /healthz`、`POST /api/later/questions`、`POST /api/chat/stream` SSE 与预置首轮 6h 缓存、命中直答缓存零扣次、有界内存容器、`redirect()` 带 `Vary: Cookie`、回调 20s 与零密钥泄露校验）；`npm run check` 逐项核对 **45 张**预置卡片原话与链接、地图提醒/后悔/旁白依据与反统计口吻、`web/` 静态禁忌与减弱动效、分层高风险与异常输入拦截以及全仓零明文密钥。此外，本地已通过 Playwright 无头浏览器完成桌面端（1280×900）与移动端（375×812、390×844）全流程、45 段预置与「横穿小径」/ PNG 导出、5s 宽限窗与预置缓存流式对话、重塑「后来呢」空心大年份与对口母问题、风控职业消歧与危机拦截、375px 全景地图、刷新与前进后退恢复、OAuth Mock 闭环、键盘焦点与 `prefers-reduced-motion` 自动化验真，截图留存于 `output/playwright/`（公网线上环境与真实 OAuth 凭证联调仍待部署与赛事发钥后完成）。

要离线自动刷新并扩容预置路口，可运行 `node scripts/refresh-presets.mjs [phd|city|exam]`（合并新旧摘要、二轮独立复核、防广告过滤并调用 `scripts/precompute.js` 原子写入）；手工写入单个已整理 JSON 快照仍可使用 `npm run precompute -- <phd|city|exam> <整理好的数据 JSON>`，更新前均会逐字核对每条引文、标签与 `opening` 开场句，并检查两条路各有至少两段经历。

实时问路、知乎 OAuth 与公网部署配置见 `.env.example` 和 `docs/08-上线部署与提交自查清单.md`。模型使用 OpenAI 兼容的 Chat Completions 接口；Windows 本地可借用已配置的官方知乎 CLI，公网部署通过环境变量注入 `ZHIHU_ACCESS_SECRET`（配齐 `ZHIHU_OAUTH_*` 即自动开启知乎登录，留空则自动隐藏走免登录采访）。当前部署形态为常驻的单个 Node 22+ 进程。

## 查看原型

在本文件夹里执行：

```bash
python -m http.server 5178 --directory prototype
```

然后打开 [原型](http://localhost:5178/)。如果正式版已经运行，给原型换一个端口。

## 文件夹里有什么

```
知乎黑客松/
├── README.md                    你正在看的这份
├── CLAUDE.md                    给 AI 编程助手的工作规则
├── package.json                 Node >=22 声明与 start / dev / check / test 命令（零外部依赖）
├── 启动后来呢.bat                Windows 一键快速启动脚本（自动开浏览器）
├── .env.example                 环境变量模板（11 项配置说明，不含任何密钥）
├── web/                         正式网页（原生 HTML/CSS/ESM，零框架）
│   ├── index.html               页面外壳与无障碍入口（无同步阻塞字体外链）
│   ├── graph.js                 四层密集分岔神经拓扑图谱 SVG 引擎（<2ms 正反向传导、反例弧线、生长与落桩动画）
│   ├── styles.css               徒步地图视觉、神经图谱滑块、三栏圆桌、行内胶囊、空心大年份与 375px 移动适配
│   ├── app.js                   六屏交互、热榜活路牌、SSE 首卡抢推、上下文/反例、三轨圆桌、动态 3 问与地图落桩
│   ├── map-export.js            新版神经分岔图谱 PNG 导出（含当前权重、反例摘要、双路提醒与来源底栏）
│   └── assets/kanshan/          轻量化刘看山动态/静态 WebP 素材
├── server/                      单进程 Node 22+ 后端与 190 项自动化测试
│   ├── index.js                 19 条 HTTP 路由（含 /api/hot-crossroad、/api/journeys/:id/expand、/api/interview/next、/api/chat/stream）、访客深挖隔离、有界容器与 OAuth
│   ├── ranker.js                本地零依赖 BM25 + 人称时间锚点前置挑拣器（剔除广告/机构/来信）
│   ├── aligner.js               原文物理切片对齐器（双端 4-gram 锚点 + 有界 Levenshtein + 句界扩展与前后文）
│   ├── graph.js                 四层分岔图谱构建器（条件轴、变数、结局、双端改道核验、余弦+Jaccard 反例配对与增量合并）
│   ├── auth.js                  知乎 OAuth 换令牌、无损 uid、并行线索拉取与脱敏诊断日志
│   ├── risk.js                  四类高风险分层共享拦截模块（职业/求学语境消歧 + 隐晦危机热线）
│   ├── journey.js               智能问路管道（接入 ranker/aligner/graph、SSE 首卡推流、`expandBranch` 定向深挖与 `answers` 召回）
│   ├── chat.js                  三视角圆桌流式引擎（`<<<TRACK:a|b|cross>>>` + 行内 `[c:id]`/`[e:id]` 白名单胶囊 + `profile` 透传）
│   ├── later.js                 动态 1→2→3 递进采访（`nextQuestion` 6s 软超时回退）、正文 100% 逐字保真草稿与对口母问题
│   ├── verify.js                纯程序原话逐字子串核对与知乎链接白名单校验
│   ├── prepared.js / presets.js 预置路口消标签塌缩、启动图谱与前后文补全、母问题透传
│   ├── zhihu.js / llm.js        知乎 5 组独立限速（含 `hotList` 6h 缓存与 `answers` 50 答）与大模型封装
│   ├── errors.js                统一公开错误映射与超时兜底
│   └── *.test.js                12 份测试套件共 190 项高信号测试
├── cache/crossroads/            三个预置路口完整图谱快照（phd / city / exam，45 段经历 / 236 条带权边 / 24 端改道切片）
├── scripts/
│   ├── quick-start.mjs          一键快速启动脚本（端口复用/顺延 + 自动打开浏览器）
│   ├── refresh-presets.mjs      离线原地升级（--upgrade-local）与联网刷新 3 份完整图谱快照脚本
│   ├── eval-benchmark.mjs       18 场景自动化正面对比跑分脚本（输出 output/eval-benchmark.json）
│   ├── precompute.js            校验并原子写入预置路口（含引文、标签与开场句核对）
│   └── self-check.js            6 项上线前硬红线自动化自查脚本（npm run check）
├── docs/
│   ├── 01-产品说明.md            做什么、给谁用、每一屏干什么、用词表与诚实原则
│   ├── 02-技术方案.md            怎么搭、AI 每一步干什么、前后端怎么对接
│   ├── 03-知乎接口备忘.md         知乎开放接口实测事实、坑点与待验证边界
│   ├── 04-设计规范.md            颜色、字体、动效、不许用的样式
│   ├── 05-开发计划.md            当前完成进度、到截止日剩余动作与验收清单
│   ├── 06-产品说明计划书.md       面向初审六大维度的正式产品说明计划书
│   ├── 07-演示视频分镜与录制脚本.md 2 分钟真机录屏分镜、口播稿与脱敏检查清单
│   └── 08-上线部署与提交自查清单.md AI Works / CloudBase / Nginx 部署、OAuth 联调与终检
└── prototype/                   早期前端原型（仅作对照，内含示例数据）
    ├── index.html
    ├── styles.css
    ├── app.js
    ├── data.js
    └── assets/kanshan/          刘看山官方原始素材（6 个动图、3 张三视图）
```

## 关键日期（2026 年）

| 时间 | 事情 |
|---|---|
| 12 月 4 日 23:59 | 报名截止 |
| 12 月 5 日 10:00 | 线上开幕式、接口讲解、提交入口开放 |
| **12 月 7 日 10:00** | **提交截止，之后不能改任何材料** |
| 12 月 11 日上午 | 公布前 15 名 |
| 12 月 19 日 | 决赛路演（深圳线下或线上连线） |

## 必须交什么

1. 评委能直接打开体验的公网链接（必交）。
2. 产品说明计划书（必交，初审重点）。
3. 代码仓库链接（选交，加分）。
4. 演示视频（选交，加分）。

## 评分看什么

初审：AI 场景价值 40%，创新度 25%，完成度 25%，体验与设计 10%。

“AI 场景价值”的官方解释是三问：是否构建了有意义的 AI 场景；是否解决真实用户或业务痛点；能否在知乎生态内产生实际价值。

## 三条不能碰的线

1. **不编造。** 页面上任何一句“某人说过的话”，都必须能在知乎返回的原文里逐字找到。找不到就不显示。
2. **AI 说的话要标出来。** 旁白、归纳、小标题这些由 AI 写的内容，样子上要和真人原话明显不同。
3. **不碰高风险话题。** 看病、投资、法律纠纷、心理危机不做“过来人经验”，改为提示去找专业帮助。

## 先读哪份

- 想知道产品是什么：`docs/01-产品说明.md`
- 准备写代码或看架构：`docs/02-技术方案.md`，再看 `docs/03-知乎接口备忘.md`
- 要改界面：`docs/04-设计规范.md`
- 想知道进度和剩余动作：`docs/05-开发计划.md`
- 要看提交材料与上线流程：`docs/06-产品说明计划书.md`、`docs/07-演示视频分镜与录制脚本.md`、`docs/08-上线部署与提交自查清单.md`
