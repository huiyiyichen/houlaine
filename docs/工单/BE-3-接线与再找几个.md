# BE-3：修好“再找几个”，圆桌和问看山接上网页

- 执行：后端乙（agy，新会话）。
- 先读：本工单；`docs/工单/通用要求.md`；`docs/13` 第 4.1、4.3、4.4、4.5 节；`server/index.js`、`journey.js`、`tree.js`、`debate.js`、`guide.js`、`ai-check.js` 里的 `guardAi`；网页怎么调深挖看 `web/walk-view.js`、`web/walk.js`（只读）。
- 工作目录：`.worktrees/be-3`，一律用相对路径。
- 可改：`server/index.js`、`index.test.js`、`journey.js`、`journey.test.js`、`tree.js`、`tree.test.js`、`scripts/precompute.js`、`scripts/refresh-presets.mjs`；`scripts/self-check.js` 只在原有检查因为本单的行为变化而过时时改。不能改 `web/**`、`ai-check.js`、`debate.js`、`guide.js`、`ai-roles.js`、`docs/**`。
- 你没有终端权限，测试由总控跑。不执行任何 git 命令。
- **先让功能能用。** 不新增内容核对规则，不做工单以外的加固和重构；旧聊天接口 `/api/chat`、`/api/chat/stream` 和旧 `graph` 字段这张单不动。

## 现在坏在哪

网页点“再找几个”发的是 `{ from: { type, ... } }`，后端只认旧的 `targetType`，直接回 400。另外三处会让页面显示错内容：深挖跳过了首轮的二次复核；现场找人时在二次复核之前就把人推上页面；旅程里 AI 写的字没过 AI 内容核对。圆桌和问看山模块写好了，还没有网页能调的接口。

## 1. 深挖接口换新

`POST /api/journeys/:id/expand`，约定见 `docs/13` 4.3（表格和“深挖”那段）。

- 请求 `{ from: { type: "pin", pinId } | { type: "later", cardId }, hint? }`。形状不对、图钉或卡片不存在、`later` 起点那张卡没有 `later` → 400 `INVALID_INPUT`，带中文提示。
- `hint`：可选，去首尾空白后超过 300 字就截到 300。只用来多搜一路，不出现在任何返回里。
- 搜索词用路名加起点（`pin`：图钉名；`later`：父卡 `later.quote` 的要点）加“亲身经历”；`hint` 单独多搜一路。所有搜索词沿用现在的 `screenRisk` / `enforceRisk`。
- 新卡的装配和首轮一样：抽取 → `collectVerifiedCards`（`strictQuality`）→ **二次复核**（`verifyExperiencePlacement`，现在深挖没走）→ 只留目标那条路的卡。
- **确实走到过这一步：** 二次复核时把起点的说法（图钉名，或父卡 `later` 原话）一起给模型，让它逐张判断这个人的 `event` 原话能不能说明本人走到过这一步。没明确回“能”的不收。
- 挂树用 `attachExpansion`：`pin` 追加进那个图钉；`later` 在父卡下面开新图钉，分组和起名沿用现有做法。同一旅程的深挖继续排队，一次一个，挂到最新保存的树上，图钉编号不能撞。
- 返回 `{ status: "grown" | "none", addedCards, tree, remainingToday }`。`none`：`addedCards` 是空数组，`tree` 是现在的树；起点是 `later` 时给那张卡标 `laterSearch: "none"`，存进旅程，之后 `GET` 带着。
- 删掉每个旅程 3 次的限制；保留每个访客每天 20 次。
- 只服务旧 `targetType` 接口的代码删掉，相关测试改成新接口。

## 2. 现场找人：复核过了才推

`buildJourney` 现在在抽取批次回调里就发 `phase: "card"`，那时还没做二次复核，页面可能把人放错路。改成二次复核之后再发（首轮和补捞各发一次，发过的不重发）。

## 3. 旅程里 AI 写的字过核对

- 在 `journey.js` 新增导出 `guardJourneyAi(journey, { llm, userText, signal })`，返回处理过的新旅程。`stages[].narration`、`map.regrets[]`、`cards[].transition.summary` 合成一批过 `guardAi`（`docs/13` 4.4、4.5）。
  - `ctx`：`{ cards: journey.cards, userText, labels: [路名 a, 路名 b] }`。
  - 旁白和后悔：`refs` 和 `scope` 都用它的 `from`，`requireRefs: true`，`maxChars: 90`。改道总结：`refs` 和 `scope` 只放本卡，`maxChars: 90`。
  - 没过的：旁白改成 `""`、`from` 改成 `[]`；后悔整条删掉；改道总结改成 `""`（换路原话照留）。核对整批跑不起来也按没过处理，不显示。
- `buildJourney` 装配完调一次（`userText` 用提问者的处境）；深挖新增卡带改道总结时也过一次。
- `scripts/precompute.js`、`scripts/refresh-presets.mjs` 写预置数据前调同一个函数。你不运行它们，总控用真实钥匙跑。
- 旁白提示词加一句：不用“我、我们”，不装成过来人。

## 4. 圆桌和问看山接口

`POST /api/debate`、`POST /api/guide`，按 `docs/13` 4.3 的请求格式和“圆桌、带路的路由”那段做。

- `guard` 传 `(items, ctx) => guardAi(items, ctx, { llm, signal })`。
- 输入不合格在开流前返回 JSON 错误（`guide` 的问题字数不对要在写响应头之前挡住）。开流前挡掉的请求不扣次数。
- 限流用现有的 `count()`：每访客每天圆桌 10 次、带路 40 次，做成 `createApp` 参数。
- SSE 每 15 秒发心跳；客户端断开就中止；总超时圆桌 180 秒、带路 60 秒。
- 日志不打印请求内容、处境、模型回答和任何钥匙。

## 顺手

`journey.js` 里统计口吻的“过半”改成 `过半(?![年天月周]|个多?(?:月|学期|小时|钟头))`，和 `ai-check.js` 一样。

## 验收

测试用假知乎、假模型。每条测试都要能在实现造假时失败。

- [ ] 网页发的两种 `from` 都走得通：`index.test.js` 里 `grown` 和 `none` 各一条；`later` 回 `none` 后 `GET` 到那张卡有 `laterSearch: "none"`。
- [ ] 深挖里二次复核没过的人、没确认走到这一步的人，都不进树（各一条测试）。
- [ ] 同一旅程同时发两次深挖，图钉编号不撞。
- [ ] 现场进度里的 `card` 事件只有复核过的人。
- [ ] `guardJourneyAi` 没过的 AI 字段不出现在结果里。
- [ ] 两个新接口各有一条走完整个流程的测试，另有 404、429、坏输入各一条。
- [ ] `npm test`、`npm run check` 通过（总控跑）。交付报告按《通用要求》的格式，没做到、没验证的如实写。
