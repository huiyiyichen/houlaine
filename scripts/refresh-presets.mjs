import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadEnvFile } from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { alignQuote } from "../server/aligner.js";
import { buildGraph } from "../server/graph.js";
import {
  assembleJourney,
  cardQuoteContext,
  cleanModelQuote,
  guardJourneyAi,
  hasAffirmativeRegret,
  isCleanSentenceBoundary,
  isCommercialOrAdSource,
  isIntroTeaserQuote,
  isReaderLetterOrSubmission,
  sanitizeBadge,
  verifyTransition
} from "../server/journey.js";
import { createLlm } from "../server/llm.js";
import { presets, stageNames } from "../server/presets.js";
import { rankSources } from "../server/ranker.js";
import { contentKey, expandToSentence, plainExcerpt, verifiedQuote, zhihuUrl } from "../server/verify.js";
import { createZhihu, normalizeSources } from "../server/zhihu.js";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const cacheDir = join(projectRoot, "cache", "crossroads");

const MIN_PRESET_QUOTE_LEN = 30;
const MAX_PRESET_QUOTE_LEN = 240;
const TARGET_PER_PATH = 7;
const MAX_PER_PATH = 8;
const EXTRACT_BATCH_SIZE = 8;
const VERIFY_BATCH_SIZE = 8;
const SEARCH_CONCURRENCY = 2;
const PREFILTER_LIMIT = 28;

// Align strictly with both server/journey.js and scripts/self-check.js redlines.
const STATISTICAL_RE =
  /%|％|百分之|多数|大部分|大多数|绝大多数|大多|一半以上|过半(?![年天月周]|个多?(?:月|学期|小时|钟头))|半数|一大半|[二三四五六七八九十\d]+分之[一二两三四五六七八九十\d]+|大概率|概率|比例|占比|普遍|平均|均值|十有八九|胜率|成功率|更容易成功|是常态|(?:\d+|[一二两三四五六七八九十几]+)成/u;
const FORBIDDEN_COPY_RE = /答主|KOL|决策点|时间线|对比|报告|总结|已验证|可信|是常态|是常事/u;
const ROLE_BAD_PUNCT_RE = /[，,。！？!?;；：:、]/u;
const ROLE_OTHER_PERSON_RE = /同事|朋友|亲戚|同学|表[哥姐弟妹]|堂[哥姐弟妹]|闺蜜|别人|室友|邻居/u;
const FIRST_PERSON_MARKER_RE = /我|本人|鄙人|自己|咱|笔者|博主/u;
const THIRD_PERSON_BIO_RE =
  /(?:他|她)(?:今年|当时|毕业|工作|做了|干了|成为|入职|辞职|选择|考上|进入|离开|开始|已经|目前)/u;
const SECONDHAND_LEAD_RE =
  /^(?:我身边|身边(?:的)?(?:朋友|同事|同学|人|不少)|我(?:有|认识)(?:个|一个|位|几位)?(?:朋友|同事|同学|亲戚|表[哥姐弟妹]|堂[哥姐弟妹]|闺蜜|室友|学长|学姐)|听说我|我(?:表[哥姐弟妹]|堂[哥姐弟妹]|闺蜜|朋友|同事|亲戚)|(?:宝子们|家人们|姐妹们|兄弟们).{0,16}(?:整理|汇总|盘点|分享身边)|我(?:整理|收集|汇总|盘点)了.{0,12}(?:身边|不同|多位|几个|很多))/u;
const FIRST_PERSON_ACTION_RE =
  /(?:我(?:自己)?|本人|鄙人|咱)(?:目前|现在|之前|以前|曾经|毕业|干了|做了|工作|入职|进|在|考|辞职|离开|选择|经历|待了|从事|上岸|转行|从教|也干|也做|也在)/u;

const PRESET_SEARCH_PLAN = {
  phd: {
    topicHint:
      "聚焦「选择读博（路 a）」与「放弃读博/硕士毕业直接工作/博士退学去工作（路 b）」的真实亲身经历。" +
      "路 b 必须是当事人明确面临过读博与工作的取舍（如硕士毕业不读博去工作、放弃直博/转博、退出硕博连读或退学工作），排除仅本科毕业没考研/没读研的普通求职贴。",
    primary: {
      a: [
        "读博 第一年 博一 博二 真实经历",
        "硕博连读 读博 刚入学 亲身经历",
        "博士毕业 三年 四年 读博 后来",
        "读博 五年 毕业多年 博士 现状",
        "后悔读博 读博后悔 亲身经历 真实感受"
      ],
      b: [
        "硕士毕业 不读博 去工作 第一年 真实经历",
        "放弃读博 退出硕博 工作 感受",
        "硕士毕业 工作 三年 四年 不读博 后来",
        "没读博 工作 五年 几年后 现状",
        "没读博 后悔 硕士毕业 工作 遗憾"
      ]
    },
    backup: {
      a: [
        "决定读博 刚读博 申请读博 那年 亲身经历",
        "读博 博三 博四 延毕 真实经历",
        "博士毕业 五年 高校 企业 现状",
        "读博 很后悔 退学 真实经历"
      ],
      b: [
        "放弃读博 去企业 工作 两年 感受",
        "硕士毕业 没读博 三年 四年 体验",
        "放弃读博 后悔 工作 亲身经历"
      ]
    }
  },
  city: {
    topicHint:
      "聚焦「留在一线/大城市打拼（路 a）」与「离开大城市回老家/小城/省会家乡生活工作（路 b）」的真实亲身经历。",
    primary: {
      a: [
        "留在北京 上海 深圳 第一年 第二年 真实经历",
        "毕业 留在大城市 刚工作 一两年 感受",
        "北上广深 工作 三年 四年 留在 现状",
        "留在大城市 五年 十年 后来 现状",
        "后悔留在大城市 北漂 沪漂 后悔 亲身经历"
      ],
      b: [
        "回老家 工作 第一年 第二年 真实感受",
        "逃离北上广 回老家 一年 两年 亲身经历",
        "回老家 工作 三年 四年 后来 现状",
        "回老家 五年 几年后 真实经历 现状",
        "后悔回老家 辞职回老家 后悔 遗憾 亲身经历"
      ]
    },
    backup: {
      a: [
        "毕业 决定留在大城市 留在北京 上海 刚入职",
        "沪漂 北漂 第一年 第二年 租房 工作 经历",
        "留在深圳 上海 两年 真实感受",
        "留在大城市 很后悔 买不起房 亲身经历"
      ],
      b: [
        "从一线城市 回老家 一年 两年 真实体验",
        "回老家小县城 五年 六年 后来",
        "回老家 工作 后悔了 真实经历"
      ]
    }
  },
  exam: {
    topicHint:
      "聚焦「考研失利后选择二战/再考一次（路 a）」与「考研失利后放弃再考、先就业去工作（路 b）」的真实亲身经历。" +
      "路 a 包含考研一战失利后选择二战、在职再考、乃至二战后再战或上岸读研毕业后的全周期亲身经历（包括再考上岸后觉得不值或后悔的讲述）；" +
      "路 b 必须是当事人明确经历考研失利/落榜/二战失败后转去就业或找工作的亲身讲述。",
    primary: {
      a: [
        "考研失利 二战 备考 第一年 亲身经历",
        "在职考研 脱产 二战 备考 真实感受",
        "二战 上岸 毕业 三年 五年 感受",
        "考研二战 上岸 毕业 三年 后来",
        "考研二战 后悔 真实经历"
      ],
      b: [
        "考研失利 直接工作 第一年 第二年 真实经历",
        "考研失败 放弃二战 工作 一年 两年 感受",
        "考研失败 直接工作 三年 四年 后来 现状",
        "考研没考上 工作 两三年 五年 真实经历",
        "考研失败 直接工作 后悔了 亲身经历"
      ]
    },
    backup: {
      a: [
        "二战上岸 读研 毕业 工作 几年 经历",
        "考研二战 上岸 研二 研三 毕业 经历",
        "二战考研 后悔了 亲身经历"
      ],
      b: [
        "考研落榜 去工作 三年 四年 后来 怎么样",
        "放弃考研 工作 五年 几年后 现状",
        "考研没考上 工作 几年 后悔 遗憾"
      ]
    }
  }
};

// Relevance signals for the exact option tags in presets.js. Prefer evidence in the card quote.
const TAG_SIGNALS = {
  phd: [
    ["家庭有缓冲", /家里.{0,12}(?:不缺钱|有积蓄|能负担)|父母.{0,10}(?:经济支持|资助)|不缺钱/u],
    ["博士期间收入", /奖学金|博士.{0,12}(?:津贴|补助|收入)|读博.{0,12}(?:收入|没钱)|两千二/u],
    ["钱", /工资|薪资|年薪|挣钱|家里条件|苦力活|最少的钱|收入|待遇/u],
    ["熟悉课题组", /(?:原来|原先|原本|之前|现在|一直)(?:就在|留在|在).{0,6}(?:课题组|这个组)|同一个课题组/u],
    ["初步了解导师", /打听.{0,8}导师|问过.{0,8}(?:师兄|师姐)|联系过.{0,6}(?:导师|博导)/u],
    ["导师", /导师|博导|课题组|组会|横向|老板|老师没要求进组/u],
    ["怕后悔", /后悔.{0,5}(?:没有|没|不).{0,3}读博|没读博.{0,6}后悔|没有再继续读|还可以直博|(?:硕士|学历|学位).{0,12}(?:编制|晋升|待遇)|招聘都要博士|男朋友博士毕业入职高校|错过.{0,8}科研/u],
    ["怕不适合", /读博的料|不适合读博|没兴趣|发不出来|没进展|拒稿|审稿|论文.{0,10}(?:没|未|不)|paper.{0,10}(?:没|未|不)|延毕|退学|毕不了业|抗压|崩溃|放弃了继续读博|后悔(?:自己|来)?读博/u]
  ],
  city: [
    ["已有返乡岗位", /考上.{0,12}(?:老师|教师|农商行)|回.{0,6}(?:家|城).{0,10}入职|工作在乡镇体制内|五月入职铁岭/u, "b"],
    ["返乡岗位待定", /回(?:来|去|乡).{0,8}面试|面试4家公司|最高的一家给我开|回去.{0,8}投简历/u, "b"],
    ["返乡岗位不明", /找了.{0,6}(?:个月|几周)的工作，?没有合适|不知道.{0,10}(?:做什么|找工作)|没有一技之长/u, "b"],
    ["工作机会", /岗位|找工作|面试|入职|晋升|提拔|转岗|应聘|裁了|农商行|考上了老师|offer|编制/u],
    ["收入开销", /[薪工]资|房租|租房|通勤|房贷|买.{0,5}房|每个月.{0,6}(?:能存|剩|开销)|月薪|待遇/u],
    ["离家远近", /父母|爸妈|我爸|我妈|离家|孩子|老大上初中|陪产|照顾|举家|异地|女朋友回家/u],
    ["刚做决定", /刚.{0,5}(?:回来|回家|入职)|刚毕业|来北京了|回来.{0,6}个月|找了.{0,4}个月的工作/u, null, [0]],
    ["长期生活", /近两年|(?:[二两三四五六七八九十]|[2-9])年.{0,4}(?:过去|生活|了|后)|来北京马上就8年|五年|生活{0,1}过得|回到.{0,8}家乡三年|近几年|从业多年/u, null, [1, 2, 3]]
  ],
  exam: [
    ["脱产备考", /脱产|辞职.{0,8}(?:在家考研|备考|复习|准备二战)|租下了一个单间|可以安心二战/u, "a"],
    ["边工作边准备", /在职.{0,8}(?:考研|继续考)|边工作边|工作边考|工作之余|工作期间.{0,5}考|下班.{0,8}(?:学习|刷题)|白天上班|一边考研一遍工作/u],
    ["备考工作冲突", /(?:上班|工作|加班).{0,12}(?:没时间|顾不上|备考的窒息)|考研一遍工作|在职继续考.{0,34}很辛苦|又要准备毕业论文|既要.{0,10}工作.{0,10}又要/u],
    ["再考结果", /(?:二|三)战.{0,6}(?:上岸|失败|失利|成绩)|读了又感觉|盼毕业|上岸[。！!]|落榜|拟录取|没有考上|没过线|不幸下岸|调剂通知/u],
    ["行业岗位筛选", /要么去做.{0,12}要么去做|去哪个城市工作，做什么样的|公司.{0,10}offer|职业发展|行业|研究所|学开发/u],
    ["第一份工作", /第一份工作|春招|外包员工|(?:实习|兼职)干成了全职|入职.{0,8}(?:小公司|公司)|找了一个还算安稳的工作|月薪|应届.{0,8}(?:就业|工作)/u, "b"],
    ["求职方向", /岗位|求职|投简历|面试|入职|找工作|选择工作|什么样的|找了一个|offer|当码农|放弃二战/u]
  ]
};

// The legacy annotations contain a single excerpt. These are the actual endpoint
// substrings for the 12 reviewed transitions, including cases whose destination
// is established elsewhere in the same source. They must still pass both gates.
const LOCAL_TRANSITION_ENDPOINTS = {
  "answer:2169547849": ["硕士毕业后当码农", "辞职去海外某个水国家拿奖学金读了人工智能相关博士。"],
  "answer:2459451820": ["工作两年后辞职", "辞职读博，现在博二。"],
  "answer:38606421868": ["我博二退学参加工作才知道。", "原来上班是有假期的，下班不用随叫随到呀。"],
  "answer:1972321391626940673": ["开始读博一个学期就想到了退学，然后再纠结了一个学期就退学了。", "今天中午刚和几个和我差不多，职业生涯已经到头，就等着到时间就退休的同事打完气排球。坐在工位"],
  "answer:3344793452": ["17年到内地二线城市，经历6年", "在23年的10月份，坚定决心，再次回到上海。"],
  "answer:2010712229671096443": ["告别十年的南宁，奔赴帝都。", "终于在2025年，我们买入了在北京的第一套房子。"],
  "answer:2082208493252227852": ["从上海老东家辞职", "回到自己老家开始找工作，考上了老家的农商行"],
  "article:1926207513411424927": ["我分别在成都和深圳上过班，但都是从事的是跨境电商", "如今，我已回到我的家乡三年，今年刚结婚，工作在乡镇体制内"],
  "answer:1981820963457893468": ["后面2021年到2023年在工作。", "2025年也就是今年又辞职了，在家考研"],
  "article:1942771441096459323": ["最终选择入职了一家不到50人的小公司，开始了长达半年的工作时期。", "我决定在职继续考一次"],
  "article:2011112902350874326": ["我被家人说动，辞职准备二战，果然还是失败了。", "再从考研二战再失败到现在成功入职"],
  "article:1898068744355439528": ["于是在工作之余，我会用尽时间学习，我报考了一所211", "所以三战，我放弃了。"]
};

function unique(items) {
  return [...new Set(items)];
}

function chunkList(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function isThirdPartyNarration(text) {
  if (!FIRST_PERSON_MARKER_RE.test(text) && THIRD_PERSON_BIO_RE.test(text)) return true;
  if (SECONDHAND_LEAD_RE.test(text) && !FIRST_PERSON_ACTION_RE.test(text)) return true;
  return false;
}

export function sanitizeRawSource(item, { keepComments = false } = {}) {
  const raw = {
    ContentID: String(item.ContentID ?? ""),
    Title: typeof item.Title === "string" ? item.Title : "",
    AuthorName: typeof item.AuthorName === "string" ? item.AuthorName : "",
    AuthorBadgeText: typeof item.AuthorBadgeText === "string" ? item.AuthorBadgeText : "",
    EditTime: Number.isFinite(Number(item.EditTime)) ? Number(item.EditTime) : 0,
    VoteUpCount: Number.isSafeInteger(item.VoteUpCount) && item.VoteUpCount >= 0 ? item.VoteUpCount : 0,
    Url: typeof item.Url === "string" ? item.Url : "",
    ContentType: typeof item.ContentType === "string"
      ? item.ContentType
      : (String(item.Url || "").includes("zhuanlan.zhihu.com") ? "Article" : "Answer"),
    ContentText: typeof item.ContentText === "string" ? item.ContentText : ""
  };
  if (keepComments && Array.isArray(item.CommentInfoList) && item.CommentInfoList.length) {
    raw.CommentInfoList = item.CommentInfoList;
  }
  return raw;
}

export function alignPresetQuote(contentText, candidate, recover = true) {
  const limits = { minimum: MIN_PRESET_QUOTE_LEN, maxLength: MAX_PRESET_QUOTE_LEN, expandSentence: false };
  let aligned = alignQuote(contentText, candidate, limits);
  if (aligned?.score !== 1 || verifiedQuote(contentText, aligned.text, MIN_PRESET_QUOTE_LEN) !== aligned.text) return null;
  if (!recover && aligned.method !== "exact") return null;

  // Fuzzy anchors ignore punctuation. Restore the adjacent terminator without
  // carrying an unrelated lead-in into a quote that starts mid-sentence.
  const excerpt = plainExcerpt(contentText);
  if (aligned.method !== "exact") {
    const { start, end } = aligned.span;
    const ending = /^[。！？.!?]+[”’」』）】》"']*/u.exec(excerpt.slice(end));
    if (ending) aligned = alignQuote(contentText, excerpt.slice(start, end + ending[0].length), limits) ?? aligned;
  }
  if (recover) {
    const whole = expandToSentence(excerpt, aligned.text, aligned.span.start);
    if (!whole) return null;
    if (whole.quote !== aligned.text) {
      aligned = alignQuote(contentText, whole.quote, limits);
      if (aligned?.score !== 1 || aligned.text !== whole.quote || aligned.span.start !== whole.start) return null;
    }
  }
  return { ...aligned, ...cardQuoteContext(excerpt, aligned) };
}

function presetTags(preset) {
  return unique(preset.questions.flatMap(({ options }) => options.map(({ tag }) => tag).filter(Boolean)));
}

function refineTags(preset, assessment, source, aligned, allowedTags) {
  const clauses = (text) => text.split(/(?<=[，,。！？!?；;])/u);
  const quoteClauses = clauses(assessment.quote);
  const adjacentClauses = [...clauses(aligned.contextBefore), ...clauses(aligned.contextAfter)];
  const sourceClauses = clauses(source.excerpt);
  const previousTags = assessment.tags.filter((tag) => allowedTags.includes(tag));
  const ranked = [];
  for (const [tag, signal, path, stages] of TAG_SIGNALS[preset.id]) {
    if (!allowedTags.includes(tag) || (path && path !== assessment.path) ||
        (stages && !stages.includes(assessment.stage))) continue;
    const matches = (part) => signal.test(part) && verifiedQuote(source.excerpt, part, 6);
    const local = quoteClauses.find(matches) ?? (matches(assessment.quote) ? assessment.quote : null);
    const nearby = adjacentClauses.find(matches);
    const evidence = (local ?? nearby ?? sourceClauses.find(matches))?.trim();
    if (!evidence) continue;
    ranked.push({ tag, evidence, score: local ? 3 : nearby ? 2 : 1 });
  }
  ranked.sort((a, b) => b.score - a.score);
  const selected = ranked.filter(({ score }) => score === ranked[0].score).slice(0, ranked[0]?.score === 1 ? 1 : 3);
  const tags = selected.length ? selected.map(({ tag }) => tag) : previousTags.slice(0, 1);
  return {
    tags,
    conditions: Object.fromEntries(preset.conditions.flatMap(({ id, mappedTag }) => {
      const match = ranked.find(({ tag }) => tag === mappedTag);
      return match ? [[id, { weight: match.score === 3 ? 0.85 : 0.65, evidence: match.evidence }]] : [];
    }))
  };
}

function sanitizeRoleFromText(contentText, rawRole) {
  if (typeof rawRole !== "string" || !rawRole.trim()) return null;
  const direct = verifiedQuote(contentText, rawRole, 3);
  const matched = direct || verifiedQuote(contentText, cleanModelQuote(rawRole), 3);
  if (!matched) return null;
  const len = Array.from(matched).length;
  if (len < 3 || len > 14) return null;
  if (ROLE_BAD_PUNCT_RE.test(matched)) return null;
  if (ROLE_OTHER_PERSON_RE.test(matched)) return null;
  return matched;
}

export function buildRecommendedQuestions(primarySources, fallbackSources = [], maxCount = 3) {
  const seen = new Set();
  const candidates = [];
  for (const [tier, list] of [[0, primarySources], [1, fallbackSources]]) {
    for (const item of Array.isArray(list) ? list : []) {
      const rawUrl = item?.Url ?? item?.url ?? "";
      const match = /^https:\/\/www\.zhihu\.com\/question\/(\d+)/u.exec(rawUrl);
      if (!match) continue;
      const validUrl = zhihuUrl(`https://www.zhihu.com/question/${match[1]}`, "question");
      if (!validUrl) continue;
      const parsed = new URL(validUrl);
      if (parsed.hostname !== "www.zhihu.com") continue;
      const dedupKey = `${parsed.origin}${parsed.pathname.replace(/\/$/, "")}`;
      if (seen.has(dedupKey)) continue;
      const title = plainExcerpt(item?.Title ?? item?.title ?? "")
        .replace(/\s*[-－]\s*知乎$/u, "")
        .trim()
        .slice(0, 80);
      if (!title || Array.from(title).length < 6) continue;
      seen.add(dedupKey);
      const votes = Number.isFinite(Number(item?.VoteUpCount)) ? Number(item.VoteUpCount) : 0;
      candidates.push({ title, url: validUrl, tier, votes });
    }
  }
  candidates.sort((a, b) => (a.tier - b.tier) || (b.votes - a.votes));
  return candidates.slice(0, maxCount).map(({ title, url }) => ({ title, url }));
}

function hasStageQuoteConflict(quote, stage) {
  // Catch obvious contradictions between the quote's own time marker and assigned stage.
  if (stage >= 1 && /(?:已经回来|回来|入职|开学|辞职回老家|过了)[一二两三四五六半\d]{1,2}个月/u.test(quote) &&
      !/(?:[一二两三四五六七八九十\d]+年|博[一二三四五]|研[一二三])/u.test(quote)) {
    return true;
  }
  if (stage >= 2 && /^(?:博一|博二|研一|研二|第一年|第二年)[：:，,]/u.test(quote) &&
      !/(?:博[三四五]|第[三四五六七八九十]年|[三四五六七八九十]年)/u.test(quote)) {
    return true;
  }
  if (stage <= 1 && /(?:三年后|四年后|这三年|这四年|已经三年|已经四年|回来三年|回来四年|工作三年|工作四年)/u.test(quote) &&
      !/(?:第一年|第二年|一年半|一两年|半年)/u.test(quote)) {
    return true;
  }
  return false;
}

function hasViolationText(text) {
  if (!text || typeof text !== "string") return "文本为空";
  const statMatch = STATISTICAL_RE.exec(text);
  if (statMatch) return `含统计口吻「${statMatch[0]}」`;
  const copyMatch = FORBIDDEN_COPY_RE.exec(text);
  if (copyMatch) return `含禁用词「${copyMatch[0]}」`;
  return null;
}

async function runSearchQueries(queries, zhihu, executedQueries) {
  const active = [];
  for (const q of queries) {
    const trimmed = typeof q === "string" ? q.trim() : "";
    if (!trimmed || executedQueries.has(trimmed)) continue;
    executedQueries.add(trimmed);
    active.push(trimmed);
  }
  if (!active.length) return [];

  const collected = [];
  let cursor = 0;
  async function worker() {
    while (cursor < active.length) {
      const idx = cursor++;
      const query = active[idx];
      try {
        const items = await zhihu.search(query, { count: 10 });
        if (Array.isArray(items)) collected.push(...items);
      } catch (error) {
        console.warn(`  [search 跳过] "${query}"`);
        if (error?.code === "ZHIHU_AUTH" || zhihu.quotaExhausted) return;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(SEARCH_CONCURRENCY, active.length) }, () => worker()));
  return collected;
}

function mergeRawItems(rawByKey, items, pinnedOpeningId = null) {
  for (const rawItem of items) {
    const validUrl = zhihuUrl(rawItem?.Url);
    const excerpt = plainExcerpt(rawItem?.ContentText);
    if (!validUrl || Array.from(excerpt).length < MIN_PRESET_QUOTE_LEN) continue;
    const key = contentKey(validUrl);
    const keepComments = Boolean(pinnedOpeningId && String(rawItem?.ContentID ?? "") === pinnedOpeningId);
    const clean = sanitizeRawSource(rawItem, { keepComments });
    const existing = rawByKey.get(key);
    if (existing && pinnedOpeningId && existing.ContentID === pinnedOpeningId) {
      continue;
    }
    if (!existing || plainExcerpt(existing.ContentText).length < excerpt.length) {
      rawByKey.set(key, clean);
    }
  }
}

async function runBatches(items, size, fn, concurrency = 3) {
  const chunks = chunkList(items, size);
  const out = [];
  let cursor = 0;
  async function worker() {
    while (cursor < chunks.length) {
      const idx = cursor++;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          out[idx] = await fn(chunks[idx]);
          break;
        } catch {
          if (attempt === 0) {
            await delay(1500);
            continue;
          }
          console.warn("  [LLM 批次警告] 重试后仍未完成");
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, () => worker()));
  return out.filter(Boolean);
}

async function extractCandidates(preset, sources, allowedTags, topicHint, llm) {
  if (!sources.length) return [];
  const stageMap = Object.fromEntries(stageNames.map((name, idx) => [String(idx), name]));
  const sections = await runBatches(sources, EXTRACT_BATCH_SIZE, (batch) =>
    llm.json(
      "你是中文产品「后来呢」的预置路口精选编辑，从知乎原文中严格挑选真正亲身走过两条路之一的一手经历。" +
      topicHint +
      "严格要求：" +
      "1) 仅当作者亲身经历或亲身做出该选择并讲述真实经过、处境、得失或后来变化时，设 is_first_person=true；" +
      "2) 严禁收录（一律 is_first_person=false）：媒体报道/人物特稿/第三人称故事、「我朋友/我同事/我同学/身边人」二手转述、培训卖课/招生引流/公众号广告、泛泛鸡汤说教、与本岔路口无关的泛职场/泛求学贴、仅有开篇导语无实质经历的内容；" +
      "3) path 只能是 \"a\"、\"b\" 或 null；" +
      "4) stage 严格只取 0/1/2/3（对应 stageMap：0=做决定那年/备考起步/刚入职入学或刚回老家不到1年含几个月，1=走上该路第1到2年，2=走上该路第3到4年，3=走上该路5年以后）。关键：只计算作者走上当前所选路线（path）之后经过的时间（例如「深漂10年后刚回老家一个月」属于路 b 的 stage=0，绝不是 stage=1 或 3！）；必须依据 excerpt 正文里明确出现的时间线索判断（绝不能根据发布时间或问题标题推算）；如果正文完全没提具体阶段或持续时间，必须填 null；" +
      "5) quote 必须从同一条 excerpt 中逐字复制连续的 1 到 3 句完整话（必须以完整句末标点如。！？结尾，绝不截断在半句话里），长度严格控制在 40 到 210 字（至少 30 字、不超过 240 字），绝不改字、不拼接、不加引号或省略号；严禁只截开篇导语/背景铺垫/引子（如「大概就是我这样」「下面我说说原因」「分享一下我的经历」），必须直接截取具体讲述亲身处境、真实细节、情绪转折或后来结果的核心段落！且如果 quote 里自带阶段词（如「博二：」「回来一个月」），必须与 stage 严格一致；" +
      "6) 如果原文真诚表达了作者对自己这条路选择的肯定后悔或遗憾（例如「后悔了」「很后悔」「挺遗憾的」，排除「不后悔/没后悔/无遗憾」等否定句），请优先把包含该后悔/遗憾表达的连续原话选进 quote，并设 expresses_regret=true，否则设 false；" +
      "7) role_from_text 仅限正文里作者明确自述的 3 到 14 字无标点简短身份短语（如「商学院副教授」「小学美术老师」「芯片研发工程师」），绝不能带标点或提他人身份，找不到就填 null；" +
      '8) transition 只标记亲身从一条路改道走向另一条路。对象包含 from、to（不同的 a 或 b，to 等于 path）、summary（8 到 40 字客观概述）、from_evidence、to_evidence。两段证据要从同一条 excerpt 各自逐字复制 12 到 120 字，分别证明作者走过原路线和已走上新路线，可不相邻。缺任一端、只有计划或设想时填 null，禁用统计词。' +
      "9) tags 必须从输入 allowedTags 中选择 1 到 3 个最贴合该段经历的标签（至少选 1 个）。" +
      '输出 JSON：{"items":[{"key":"...","is_first_person":true,"path":"a","stage":1,"quote":"...","role_from_text":null,"transition":null,"tags":["..."],"expresses_regret":false}]}。每个输入 key 返回一条。',
      {
        title: preset.title,
        paths: preset.paths,
        stageMap,
        allowedTags,
        sources: batch.map(({ key, title, excerpt }) => ({
          key,
          title,
          excerpt: excerpt.slice(0, 2400)
        }))
      }
    )
  );
  const items = [];
  for (const section of sections) {
    if (Array.isArray(section?.items)) items.push(...section.items);
  }
  return items;
}

async function verifyCandidates(preset, rawByKey, candidates, allowedTags, topicHint, llm) {
  if (!candidates.length) return new Map();
  const stageMap = Object.fromEntries(stageNames.map((name, idx) => [String(idx), name]));
  const reviewInput = candidates.map((c) => {
    const raw = rawByKey.get(c.key);
    return {
      key: c.key,
      title: plainExcerpt(raw.Title),
      quote: c.quote,
      proposed_path: c.path,
      proposed_stage: c.stage,
      proposed_tags: c.tags,
      excerpt: plainExcerpt(raw.ContentText).slice(0, 2400)
    };
  });

  const sections = await runBatches(reviewInput, VERIFY_BATCH_SIZE, (batch) =>
    llm.json(
      "你是独立终审编辑，严格复核每一条知乎引文是否够格放进《后来呢》首页预置路口。" +
      topicHint +
      "只返回完全通过核对的高质量条目，不符合的直接不放进 items。" +
      "严格丢弃：二手转述（我朋友/我同事/我同学/身边人）、第三人称传记、广告卖课/引流/资料领取、空洞说教、纯开篇铺垫或以「下面说说原因/分享一下经历」收尾却没讲具体后来的内容、与两条路核心取舍脱节、正文缺少明确时间阶段依据的条目。" +
      "对每条通过的条目输出：" +
      '- key: 原样返回；path: "a" 或 "b"；stage: 0/1/2/3（严格按 stageMap，只计算走上当前所选路线 path 之后经过的时间！例如「在大城市10年后刚回老家一个月/四个月」属于路 b 的 stage=0，绝不是 stage=1 或 3；仅看 excerpt 正文证据，绝不按 title 或发帖年份推算）；' +
      "- better_quote: 如果原 quote 只是开头铺垫、截断在半句话没有完整句末标点、或者 quote 里写的阶段（如「博二：」）与 stage 不一致，而同一条 excerpt 中有更具体生动、句尾完整且与 stage 严格一致的连续片段（40 到 210 字，逐字复制、不改字、不拼接），请填在这里；如果原 quote 已经完整精彩且与 stage 一致则填 null；" +
      "- path_evidence: 从同一条 excerpt（或正文未重复路名时从 title）逐字复制 ≥3 字的连续片段，证明作者真实走了该路；" +
      "- stage_evidence: 必须从同一条 excerpt 正文逐字复制 ≥3 字的连续片段，明确证明该 stage（如「博二」「工作第一年」「回老家三年」「来上海九年」「放弃读博五年」「刚回来4个月」）；找不到就丢弃该条；" +
      "- tags: 从 allowedTags 精选 1 到 3 个最贴合的标签（至少 1 个）；" +
      "- expresses_path_regret: 仅当最终 quote（better_quote 优先，否则原 quote）本身明确、肯定地表达了作者对所选这条路（或放弃另一条路）的后悔/遗憾时为 true（严禁把「不后悔」「没后悔」「无遗憾」或与路线选择无关的普通遗憾判为 true）；" +
      "- quality: 1 到 5 的整数评分（5=故事具体生动、细节真切、句子完整自然、对纠结者极具参考价值；1=勉强及格）。" +
      '输出 JSON：{"items":[{"key":"...","path":"a","stage":1,"better_quote":null,"path_evidence":"...","stage_evidence":"...","tags":["..."],"expresses_path_regret":false,"quality":4}]}。',
      {
        title: preset.title,
        paths: preset.paths,
        stageMap,
        allowedTags,
        candidates: batch
      }
    )
  );

  const verifiedMap = new Map();
  for (const section of sections) {
    for (const item of Array.isArray(section?.items) ? section.items : []) {
      if (typeof item?.key !== "string" || verifiedMap.has(item.key)) continue;
      verifiedMap.set(item.key, item);
    }
  }
  return verifiedMap;
}

function filterAndGroundCandidates(preset, rawByKey, extracted, verifiedMap, allowedTags) {
  const byKey = new Map();
  for (const item of extracted) {
    if (!item || item.is_first_person !== true || typeof item.key !== "string") continue;
    if (byKey.has(item.key)) continue;
    const raw = rawByKey.get(item.key);
    if (!raw) continue;
    const excerpt = plainExcerpt(raw.ContentText);
    const title = plainExcerpt(raw.Title);
    const review = verifiedMap.get(item.key);
    if (!review) continue;
    if (!["a", "b"].includes(review.path)) continue;
    if (!Number.isInteger(review.stage) || review.stage < 0 || review.stage >= stageNames.length) continue;

    const preferred = alignPresetQuote(raw.ContentText, review.better_quote, true);
    const recovered = preferred ?? alignPresetQuote(raw.ContentText, item.quote, true);
    const quote = recovered?.text;
    if (!quote || isThirdPartyNarration(quote)) continue;
    if (isIntroTeaserQuote(quote) || !isCleanSentenceBoundary(quote, excerpt, recovered.span.end)) continue;
    if (hasStageQuoteConflict(quote, review.stage)) continue;

    // Guarantee 100% round-trip compatibility with both normalizeSources/assembleJourney(strictQuality) and self-check.js.
    const normSource = normalizeSources([raw])[0];
    if (!normSource) continue;
    if (isCommercialOrAdSource(normSource, quote) || isReaderLetterOrSubmission(normSource.excerpt, quote)) {
      continue;
    }
    if (
      verifiedQuote(raw.ContentText, quote, MIN_PRESET_QUOTE_LEN) !== quote ||
      verifiedQuote(normSource.excerpt, quote, MIN_PRESET_QUOTE_LEN) !== quote
    ) {
      continue;
    }

    const hasPathEvidence = Boolean(
      (typeof review.path_evidence === "string" &&
        (verifiedQuote(excerpt, cleanModelQuote(review.path_evidence), 3) ||
          verifiedQuote(title, cleanModelQuote(review.path_evidence), 3)))
    );
    const hasStageEvidence = Boolean(
      typeof review.stage_evidence === "string" &&
      verifiedQuote(excerpt, cleanModelQuote(review.stage_evidence), 3)
    );
    if (!hasPathEvidence || !hasStageEvidence) continue;

    const tags = unique(
      [...(Array.isArray(review.tags) ? review.tags : []), ...(Array.isArray(item.tags) ? item.tags : [])]
        .filter((tag) => allowedTags.includes(tag))
    ).slice(0, 3);
    if (!tags.length) continue;

    const cleanBadge = sanitizeBadge(normSource.badge);
    const roleFromText = cleanBadge ? null : sanitizeRoleFromText(raw.ContentText, item.role_from_text);
    const rawTransition = item.transition;
    const probeAssessment = {
      key: item.key,
      is_first_person: true,
      path: review.path,
      stage: review.stage,
      quote,
      tags,
      ...(roleFromText ? { role_from_text: roleFromText } : {}),
      ...(rawTransition ? { transition: rawTransition } : {})
    };
    const probe = assembleJourney(
      preset,
      [normSource],
      [probeAssessment],
      {},
      allowedTags,
      undefined,
      { strictQuality: true }
    );
    if (probe.funnel.dropped_mismatch !== 0 || probe.cards.length !== 1 || probe.cards[0].text !== quote) {
      continue;
    }
    const transition = probe.cards[0].transition;
    const affirmativeRegret = Boolean(review.expresses_path_regret) && hasAffirmativeRegret(quote);
    const quality = Number.isInteger(review.quality) ? Math.min(5, Math.max(1, review.quality)) : 3;

    byKey.set(item.key, {
      key: item.key,
      is_first_person: true,
      path: review.path,
      stage: review.stage,
      quote,
      role_from_text: roleFromText,
      transition: transition?.to === review.path ? transition : null,
      tags,
      expresses_path_regret: affirmativeRegret,
      quality,
      cleanBoundary: isCleanSentenceBoundary(quote),
      hasRole: Boolean(cleanBadge || roleFromText),
      author: plainExcerpt(raw.AuthorName) || "",
      votes: raw.VoteUpCount || 0,
      contentId: raw.ContentID
    });
  }
  return [...byKey.values()];
}

function rankCard(a, b) {
  return (
    (b.quality - a.quality) ||
    (Number(b.votes > 0) - Number(a.votes > 0)) ||
    (Number(b.cleanBoundary) - Number(a.cleanBoundary)) ||
    (Number(b.hasRole) - Number(a.hasRole)) ||
    (b.tags.length - a.tags.length) ||
    (b.votes - a.votes)
  );
}

function selectBalancedCards(grounded, { pinnedOpeningId = null } = {}) {
  const selected = [];
  const usedAuthors = new Set();

  for (const path of ["a", "b"]) {
    const pool = grounded.filter((c) => c.path === path).sort(rankCard);
    const picked = [];
    const pickedKeys = new Set();

    const tryPick = (card) => {
      if (!card || pickedKeys.has(card.key) || picked.length >= MAX_PER_PATH) return false;
      picked.push(card);
      pickedKeys.add(card.key);
      if (card.author) usedAuthors.add(card.author);
      return true;
    };

    // 1) Pin the opening card if it belongs to this path (keeps phd opening inside timeline).
    if (pinnedOpeningId) {
      const opener = pool.find((c) => c.contentId === pinnedOpeningId);
      if (opener) tryPick(opener);
    }

    // 2) Guarantee up to 2 genuine affirmative-regret cards per path (spreading stages if possible).
    const regretPool = pool.filter((c) => c.expresses_path_regret && !pickedKeys.has(c.key));
    for (const card of regretPool) {
      if (picked.filter((p) => p.expresses_path_regret).length >= 2) break;
      const alreadySameStageRegret = picked.some((p) => p.expresses_path_regret && p.stage === card.stage);
      if (!alreadySameStageRegret || regretPool.length <= 2) tryPick(card);
    }

    // 3) Round-robin stage coverage across 0, 1, 2, 3 so early & late stages are well balanced.
    for (let perStageCap = 1; perStageCap <= 3 && picked.length < TARGET_PER_PATH; perStageCap++) {
      for (let stage = 0; stage < stageNames.length && picked.length < TARGET_PER_PATH; stage++) {
        const currentInStage = picked.filter((c) => c.stage === stage).length;
        if (currentInStage >= perStageCap) continue;
        const candidate =
          pool.find((c) => c.stage === stage && !pickedKeys.has(c.key) && (!c.author || !usedAuthors.has(c.author))) ||
          pool.find((c) => c.stage === stage && !pickedKeys.has(c.key));
        if (candidate) tryPick(candidate);
      }
    }

    // 4) Fallback fill if a path is still under TARGET_PER_PATH (e.g. when verified cards cluster in fewer stages).
    for (const card of pool) {
      if (picked.length >= TARGET_PER_PATH) break;
      if (!pickedKeys.has(card.key) && (!card.author || !usedAuthors.has(card.author))) tryPick(card);
    }
    for (const card of pool) {
      if (picked.length >= TARGET_PER_PATH) break;
      if (!pickedKeys.has(card.key)) tryPick(card);
    }

    // 5) If still under MAX_PER_PATH and we have a high-quality (quality >= 4) card filling a 1-card stage, add 1 more up to 8.
    for (let stage = 0; stage < stageNames.length && picked.length < MAX_PER_PATH; stage++) {
      const currentInStage = picked.filter((c) => c.stage === stage).length;
      if (currentInStage >= 2) continue;
      const bonus = pool.find(
        (c) =>
          c.stage === stage &&
          !pickedKeys.has(c.key) &&
          c.quality >= 4 &&
          (!c.author || !usedAuthors.has(c.author))
      );
      if (bonus) tryPick(bonus);
    }

    selected.push(...picked);
  }

  return selected;
}

export function validateSynthesis(preset, sources, assessments, synthesis, allowedTags, regretCardIds) {
  const errors = [];
  const assembled = assembleJourney(
    preset,
    normalizeSources(sources),
    assessments,
    synthesis,
    allowedTags,
    undefined,
    { strictQuality: true }
  );
  if (assembled.funnel.dropped_mismatch !== 0 || assembled.cards.length !== assessments.length) {
    errors.push(`卡片核对异常（dropped_mismatch=${assembled.funnel.dropped_mismatch}, cards=${assembled.cards.length}/${assessments.length}）`);
  }
  const cardsById = new Map(assembled.cards.map((card) => [card.id, card]));

  const populatedStages = unique(assembled.cards.map((card) => card.stage)).sort((a, b) => a - b);
  const rawStages = Array.isArray(synthesis?.stages) ? synthesis.stages : [];
  for (const stageId of populatedStages) {
    const rawStage = rawStages.find((s) => Number(s?.id) === stageId);
    const builtStage = assembled.stages.find((s) => s.id === stageId);
    if (!rawStage?.narration) {
      errors.push(`stage[${stageId}] 缺少 narration`);
      continue;
    }
    const violation = hasViolationText(rawStage.narration);
    if (violation) errors.push(`stage[${stageId}] 旁白${violation}: "${rawStage.narration}"`);
    const from = Array.isArray(rawStage.from) ? rawStage.from : [];
    if (!from.length) {
      errors.push(`stage[${stageId}] 缺少 from`);
    } else {
      for (const id of from) {
        const card = cardsById.get(id);
        if (!card || card.stage !== stageId) {
          errors.push(`stage[${stageId}] 引用了非同阶段或无效卡片 ${id}`);
        }
      }
    }
    if (!builtStage?.narration && !violation && from.length) {
      errors.push(`stage[${stageId}] 未通过 assembleJourney 核对: "${rawStage.narration}"`);
    }
  }
  for (const rawStage of rawStages) {
    if (!populatedStages.includes(Number(rawStage?.id))) {
      errors.push(`stage[${rawStage?.id}] 没有卡片，不应输出该阶段旁白`);
    }
  }

  for (const path of ["a", "b"]) {
    const rawTips = Array.isArray(synthesis?.map?.[path]) ? synthesis.map[path] : [];
    const builtTips = assembled.map?.[path] ?? [];
    if (rawTips.length !== 3 || builtTips.length !== 3) {
      errors.push(`map.${path} 需要恰好 3 条全部通过核对的提醒（原始=${rawTips.length}, 通过=${builtTips.length}）`);
    }
    for (const [idx, tip] of rawTips.entries()) {
      const violation = hasViolationText(tip?.text);
      if (violation) errors.push(`map.${path}[${idx}] ${violation}: "${tip?.text}"`);
      if (!Array.isArray(tip?.from) || !tip.from.length || tip.from.length > 3) {
        errors.push(`map.${path}[${idx}] from 必须是 1~3 个有效卡片 id`);
      } else {
        for (const id of tip.from) {
          const card = cardsById.get(id);
          if (!card || card.path !== path) {
            errors.push(`map.${path}[${idx}] 引用了无效或跨路卡片 ${id}`);
          }
        }
      }
    }
  }

  const rawRegrets = Array.isArray(synthesis?.map?.regrets) ? synthesis.map.regrets : [];
  const builtRegrets = assembled.map?.regrets ?? [];
  if (rawRegrets.length !== builtRegrets.length) {
    errors.push(`map.regrets 有未通过核对的条目（原始=${rawRegrets.length}, 通过=${builtRegrets.length}）`);
  }
  if (regretCardIds.size > 0 && rawRegrets.length === 0) {
    errors.push(`存在明确表达后悔的卡片（${[...regretCardIds].join(", ")}），map.regrets 不应为空`);
  }
  for (const [idx, regret] of rawRegrets.entries()) {
    const violation = hasViolationText(regret?.text);
    if (violation) errors.push(`map.regrets[${idx}] ${violation}: "${regret?.text}"`);
    const from = Array.isArray(regret?.from) ? regret.from : [];
    if (!["a", "b"].includes(regret?.path) || !from.length) {
      errors.push(`map.regrets[${idx}] 缺少合法 path 或 from`);
      continue;
    }
    for (const id of from) {
      const card = cardsById.get(id);
      if (!card || card.path !== regret.path) {
        errors.push(`map.regrets[${idx}] 引用了无效或跨路卡片 ${id}`);
      } else if (!hasAffirmativeRegret(card.text)) {
        errors.push(`map.regrets[${idx}] 引用的卡片 ${id} 未通过肯定后悔核对`);
      }
    }
  }

  return { ok: errors.length === 0, errors, assembled };
}

export async function generateVerifiedSynthesis(preset, sources, assessments, selectedCards, allowedTags, llm) {
  const normalizedSources = normalizeSources(sources);
  const titleById = new Map(normalizedSources.map((s) => [s.key.replace(":", "-"), s.title]));
  const assembledBase = assembleJourney(preset, normalizedSources, assessments, {}, allowedTags);
  const regretCardIds = new Set(
    selectedCards
      .filter((c) => c.expresses_path_regret && hasAffirmativeRegret(c.quote))
      .map((c) => c.key.replace(":", "-"))
  );
  const populatedStages = unique(assembledBase.cards.map((c) => c.stage)).sort((a, b) => a - b);
  const stageMap = Object.fromEntries(populatedStages.map((id) => [String(id), stageNames[id]]));

  // Assign short unambiguous aliases (A1..A8, B1..B8) so the LLM never mistypes 19-digit IDs.
  const refToId = new Map();
  const idToRef = new Map();
  let countA = 0;
  let countB = 0;
  for (const card of assembledBase.cards) {
    const ref = card.path === "a" ? `A${++countA}` : `B${++countB}`;
    refToId.set(ref, card.id);
    idToRef.set(card.id, ref);
  }
  const resolveRef = (value) => {
    const str = String(value ?? "").trim();
    if (refToId.has(str)) return refToId.get(str);
    if (idToRef.has(str)) return str;
    return str;
  };

  const validRefsByStage = Object.fromEntries(
    populatedStages.map((stageId) => [
      String(stageId),
      assembledBase.cards.filter((c) => c.stage === stageId).map((c) => idToRef.get(c.id))
    ])
  );
  const validRefsByPath = {
    a: assembledBase.cards.filter((c) => c.path === "a").map((c) => idToRef.get(c.id)),
    b: assembledBase.cards.filter((c) => c.path === "b").map((c) => idToRef.get(c.id))
  };
  const regretRefsByPath = {
    a: assembledBase.cards.filter((c) => c.path === "a" && regretCardIds.has(c.id)).map((c) => idToRef.get(c.id)),
    b: assembledBase.cards.filter((c) => c.path === "b" && regretCardIds.has(c.id)).map((c) => idToRef.get(c.id))
  };

  const stagesInput = populatedStages.map((stageId) => ({
    id: stageId,
    name: stageNames[stageId],
    cards: assembledBase.cards
      .filter((c) => c.stage === stageId)
      .map(({ id, path, text }) => ({ ref: idToRef.get(id), path, text }))
  }));

  let feedback = "";
  for (let attempt = 1; attempt <= 4; attempt++) {
    const synthesis = await llm.json(
      "你为中文产品「后来呢」撰写首页预置路口的经验地图，语言温和、克制、具体、忠于原文事实（绝不脑补、绝不串台、绝不歪曲卡片原意）。" +
      '严格输出 JSON：{"stages":[{"id":0,"narration":"...","from":["A1","B1"]}],"map":{"a":[{"text":"...","from":["A1"]}],"b":[{"text":"...","from":["B1"]}],"regrets":[{"path":"b","text":"...","from":["B2"]}]}}。' +
      "强制规则：" +
      "1) 所有 from 数组都填写卡片的短编号 ref（如 \"A1\"、\"B2\"），严格从对应的 validRefsByStage / validRefsByPath / regretRefsByPath 中选取，绝不编造、绝不跨阶段、绝不跨路；" +
      "2) stages：严格按照 stagesInput 中的每个阶段写一条旁白（25 到 70 字，不超过 90 字，第三人称，不用「我、我们」，不装成过来人）。写 stage[id] 旁白时，只能引用和概括 stagesInput 里该 id 下面自己的 cards，严禁把其他阶段的经历混写进来！旁白中提到的每一件事，都必须出现在对应 from 数组列出的卡片里；如果旁白概括了该阶段 4 张或 5 张卡片，from 必须如实列出全部被提及的卡片 ref（不要截断）！" +
      "3) map.a 和 map.b：每条路必须恰好输出 3 条具体、可落地的提醒或值得提前核实的细节（每条 28 到 80 字，紧扣所引卡片的真实经历）。严禁把两张不同卡片的数字或细节拼凑成同一个人的经历（例如不能把甲的月薪和乙的房租写成「有人月薪X租Y的房」），严禁两条不同提醒只引用完全相同的同一张单卡，每条 from 填写 1 到 3 个属于 validRefsByPath 对应路的 ref，尽量分散覆盖不同卡片；" +
      "4) map.regrets：只从 regretRefsByPath 里的卡片提炼真实后悔/遗憾（若两条路均为空则输出 []；若非空则输出 1 到 4 条，有后悔卡片的路每路至少写 1 条）。path 只能是 \"a\" 或 \"b\"，from 只能填写 regretRefsByPath[path] 中的 ref；" +
      "5) 严格反统计与反禁用词红线：所有文字严禁出现任何统计/比例或以偏概全字眼（禁用：%、％、`百分之`、`多数`、`大部分`、`大多数`、`绝大多数`、`大多`、`一半以上`、`过半`、`半数`、`一大半`、`几分之几`、`大概率`、`概率`、`比例`、`占比`、`普遍`、`平均`、`均值`、`十有八九`、`胜率`、`成功率`、`更容易成功`、`是常态`、`是常事`、以及任何「数字/汉字数字+成」如「一成/三成/几成」，哪怕是「一成不变」也别用！），只用「有位过来人提到」「几位讲述者谈到」这类诚实的个体口吻，严禁替读者下结论做选择，也严禁出现「答主」「KOL」「决策点」「时间线」「对比」「报告」「总结」「已验证」「可信」等生硬词。" +
      (feedback ? `\n上次输出存在以下问题，请逐条彻底修正：\n${feedback}` : ""),
      {
        title: preset.title,
        paths: preset.paths,
        stageMap,
        stagesInput,
        validRefsByStage,
        validRefsByPath,
        regretRefsByPath,
        cards: assembledBase.cards.map(({ id, path, stage, text }) => ({
          ref: idToRef.get(id),
          path,
          stage,
          isRegretCandidate: regretCardIds.has(id),
          title: titleById.get(id) || "",
          text
        }))
      }
    );

    const normalizedSynthesis = {
      stages: Array.isArray(synthesis?.stages)
        ? synthesis.stages
            .filter((s) => populatedStages.includes(Number(s?.id)))
            .map((s) => ({
              id: Number(s.id),
              narration: typeof s.narration === "string" ? s.narration.trim() : "",
              from: Array.isArray(s.from) ? unique(s.from.map(resolveRef)) : []
            }))
        : [],
      map: {
        a: (Array.isArray(synthesis?.map?.a) ? synthesis.map.a : []).slice(0, 3).map((t) => ({
          text: typeof t?.text === "string" ? t.text.trim() : "",
          from: Array.isArray(t?.from) ? unique(t.from.map(resolveRef)).slice(0, 3) : []
        })),
        b: (Array.isArray(synthesis?.map?.b) ? synthesis.map.b : []).slice(0, 3).map((t) => ({
          text: typeof t?.text === "string" ? t.text.trim() : "",
          from: Array.isArray(t?.from) ? unique(t.from.map(resolveRef)).slice(0, 3) : []
        })),
        regrets: (Array.isArray(synthesis?.map?.regrets) ? synthesis.map.regrets : []).slice(0, 4).map((r) => ({
          path: r?.path,
          text: typeof r?.text === "string" ? r.text.trim() : "",
          from: Array.isArray(r?.from) ? unique(r.from.map(resolveRef)).slice(0, 3) : []
        }))
      }
    };

    const check = validateSynthesis(preset, sources, assessments, normalizedSynthesis, allowedTags, regretCardIds);
    if (check.ok) return normalizedSynthesis;
    feedback = check.errors
      .map((e, i) => {
        let readable = e;
        for (const [id, ref] of idToRef) readable = readable.replaceAll(id, ref);
        return `${i + 1}. ${readable}`;
      })
      .join("\n");
    console.warn(`  [synthesis 第 ${attempt} 次校验未通过]\n${feedback}`);
  }
  throw new Error(`路口 ${preset.id} 地图文案多次生成后仍未通过红线校验：\n${feedback}`);
}

async function writeSnapshot(presetId, payload) {
  // Same-directory rename keeps the previously validated snapshot intact on write failure.
  await mkdir(cacheDir, { recursive: true });
  const temporary = join(cacheDir, `${presetId}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, JSON.stringify(payload, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
    await rename(temporary, join(cacheDir, `${presetId}.json`));
  } finally {
    await rm(temporary, { force: true });
  }
}

function rankCandidates(preset, sources, tags, queries, maxKeep = PREFILTER_LIMIT) {
  return rankSources(sources, { ...preset, tags, queries, maxKeep });
}

function funnelCounts(scope, searchKeys, rounds, verified, kept) {
  const count = (key) => rounds.reduce((sum, { stats }) => sum + stats[key], 0);
  return {
    scope,
    read: new Set(searchKeys).size,
    pre_filtered: count("total"),
    prefilter_kept: count("keptCount"),
    prefilter_dropped: count("droppedCount"),
    prefilter_ads_dropped: count("adDropped"),
    verified,
    kept
  };
}

export function enrichSnapshot(preset, payload, allowedTags, { local = false } = {}) {
  const sources = normalizeSources(payload.sources);
  const sourcesById = new Map(sources.map((source) => [source.key.replace(":", "-"), source]));
  const cards = payload.assessments.map((assessment) => {
    const { key, quote, path, stage } = assessment;
    const id = key.replace(":", "-");
    const source = sourcesById.get(id);
    const aligned = alignPresetQuote(source?.excerpt, quote, false);
    if (!aligned || aligned.text !== quote) throw new Error(`${preset.id}/${key} 原话未通过逐字核对`);

    const previous = assessment.transition;
    const endpoints = local && previous && previous.from_evidence == null && previous.to_evidence == null
      && LOCAL_TRANSITION_ENDPOINTS[key];
    const transitionInput = endpoints && endpoints.every((quote) => source.excerpt.includes(quote))
      ? { ...previous, from_evidence: endpoints[0], to_evidence: endpoints[1] } : previous;
    const transition = verifyTransition(transitionInput, source, preset, { prepared: local });
    if (transition && transition.to !== path) throw new Error(`${preset.id}/${key} 改道终点与路线不一致`);

    return {
      id, path, stage, text: quote, transition,
      span: aligned.span, contextBefore: aligned.contextBefore, contextAfter: aligned.contextAfter,
      ...refineTags(preset, assessment, source, aligned, allowedTags)
    };
  });
  const { graph, cards: enriched } = buildGraph({ outline: preset, cards, sourcesById, tags: allowedTags });
  const next = {
    ...payload,
    assessments: payload.assessments.map(({ outcome: _outcome, ...assessment }, index) => {
      const { tags, span, contextBefore, contextAfter, transition, conditions, factors, counterExampleId } = enriched[index];
      return { ...assessment, tags, span, contextBefore, contextAfter, transition, conditions, factors, counterExampleId };
    }),
    graph
  };
  const checked = assembleJourney(preset, sources, next.assessments, next.synthesis, allowedTags, undefined, { prepared: true });
  const checkedById = new Map(checked.cards.map((card) => [card.id, card]));
  if (checked.funnel.dropped_mismatch || checked.cards.length !== cards.length ||
      ["a", "b"].some((path) => checked.coverage[path] < 2) || enriched.some((card) =>
    checkedById.get(card.id)?.text !== card.text ||
    (card.transition && ["evidence", "from_evidence", "to_evidence"].some((field) =>
      checkedById.get(card.id)?.transition?.[field] !== card.transition[field]
    ))
  )) throw new Error(`${preset.id} 快照渲染前的卡片核对失败`);
  const layers = new Set(graph.edges.map(({ layer }) => layer));
  const outcomeEdges = graph.edges.filter(({ layer }) => layer === "card_to_outcome");
  if (graph.conditions.length !== 4 || graph.factors.length < 5 || graph.factors.length > 8 ||
      graph.outcomes.length !== 4 || !layers.has("cond_to_factor") || !layers.has("factor_to_card") ||
      layers.size !== (outcomeEdges.length ? 3 : 2) ||
      outcomeEdges.length !== enriched.filter(({ outcome }) => outcome !== null).length ||
      new Set(outcomeEdges.map(({ source }) => source)).size !== outcomeEdges.length ||
      outcomeEdges.some(({ source, target }) => checkedById.get(source)?.outcome !== target) ||
      enriched.some(({ tags, counterExampleId }) => !tags.length || !counterExampleId)) {
    throw new Error(`${preset.id} 图谱层、标签或反例配对不完整`);
  }
  if (next.opening !== undefined) {
    const opening = next.opening;
    const source = payload.sources.find(({ ContentID }) => ContentID === opening?.content_id);
    const checkedQuote = verifiedQuote(source?.ContentText, opening?.quote, 8);
    if (!opening || ["asks", "waiting", "waitingCount"].some((field) => Object.hasOwn(opening, field)) ||
        !zhihuUrl(source?.Url) || !checkedQuote || checkedQuote !== opening.quote) {
      throw new Error(`${preset.id} 开场句未通过逐字核对`);
    }
  }
  return next;
}

function printSnapshotStats(id, { graph, assessments, funnel_raw: funnel }) {
  const dual = assessments.filter(({ transition }) => transition?.from_evidence && transition?.to_evidence).length;
  const classified = graph.edges.filter(({ layer }) => layer === "card_to_outcome").length;
  console.log(`${id}：${assessments.length} 张卡，${graph.conditions.length} 个条件轴，${graph.factors.length} 个变数，` +
    `${graph.edges.length} 条带权边（${classified} 条旧图结局连线），${dual} 条双端改道（${dual * 2} 段切片）。`);
  console.log(`  去重检索 ${funnel.read}，预筛 ${funnel.pre_filtered} → ${funnel.prefilter_kept}，` +
    `核对通过 ${funnel.verified}，保留 ${funnel.kept}（${funnel.scope}）。`);
}

export async function guardPresetSnapshot(preset, snapshot, allowedTags, { llm, signal } = {}) {
  const assembled = assembleJourney(
    preset,
    normalizeSources(snapshot.sources),
    snapshot.assessments,
    snapshot.synthesis,
    allowedTags,
    snapshot.generated_at,
    { prepared: true }
  );
  const guarded = await guardJourneyAi(assembled, { llm, userText: "", signal });
  const guardedCardsById = new Map(guarded.cards.map((card) => [card.id, card]));
  const assessments = snapshot.assessments.map((assessment) => {
    if (!assessment?.transition || typeof assessment.transition !== "object") return assessment;
    const card = guardedCardsById.get(String(assessment.key ?? "").replace(":", "-"));
    if (!card?.transition) return assessment;
    return {
      ...assessment,
      transition: { ...assessment.transition, summary: card.transition.summary }
    };
  });
  const synthesis = snapshot.synthesis && typeof snapshot.synthesis === "object"
    ? {
        ...snapshot.synthesis,
        stages: guarded.stages
          .filter((stage) => stage.narration)
          .map(({ id, narration, from }) => ({ id, narration, from })),
        map: {
          ...(snapshot.synthesis.map ?? {}),
          regrets: guarded.map.regrets.map(({ path, text, from }) => ({ path, text, from }))
        }
      }
    : snapshot.synthesis;
  return { ...snapshot, assessments, ...(synthesis !== undefined ? { synthesis } : {}) };
}

async function upgradeLocal(targets) {
  const llm = createLlm(process.env, { timeoutMs: 45000 });
  const updates = await Promise.all(targets.map(async (preset) => {
    const input = JSON.parse(await readFile(join(cacheDir, `${preset.id}.json`), "utf8"));
    const sources = normalizeSources(input.sources);
    const searchKeys = unique([...(input.search_keys ?? []), ...sources.map(({ key }) => key)]);
    const tags = presetTags(preset);
    const rank = rankCandidates(preset, sources, tags, [], sources.length);
    // Only saved sources are available to the ranker. search_keys records the historical retrieval volume.
    const funnel = funnelCounts("saved_sources", searchKeys, [rank], input.assessments.length, input.assessments.length);
    const enriched = enrichSnapshot(preset, { ...input, search_keys: searchKeys, funnel_raw: funnel }, tags, { local: true });
    return [preset.id, await guardPresetSnapshot(preset, enriched, tags, { llm })];
  }));
  for (const [id, payload] of updates) {
    await writeSnapshot(id, payload);
    printSnapshotStats(id, payload);
  }
}

async function refreshPreset(preset, zhihu, llm) {
  const plan = PRESET_SEARCH_PLAN[preset.id];
  if (!plan) throw new Error(`未配置路口 ${preset.id} 的检索方案`);
  const allowedTags = presetTags(preset);

  const snapshotPath = join(cacheDir, `${preset.id}.json`);
  let prior = null;
  try {
    prior = JSON.parse(await readFile(snapshotPath, "utf8"));
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const pinnedOpeningId = prior?.opening?.content_id ?? null;

  console.log(`\n========== 刷新预置路口：${preset.id}（${preset.title}）==========`);

  const rawByKey = new Map();
  if (Array.isArray(prior?.sources)) {
    mergeRawItems(rawByKey, prior.sources, pinnedOpeningId);
  }
  const priorCount = rawByKey.size;

  const executedQueries = new Set();
  const primaryQueries = [];
  const maxPrimaryLen = Math.max(plan.primary.a.length, plan.primary.b.length);
  for (let i = 0; i < maxPrimaryLen; i++) {
    if (plan.primary.a[i]) primaryQueries.push(plan.primary.a[i]);
    if (plan.primary.b[i]) primaryQueries.push(plan.primary.b[i]);
  }

  const fetchedRound1 = await runSearchQueries(primaryQueries, zhihu, executedQueries);
  mergeRawItems(rawByKey, fetchedRound1, pinnedOpeningId);
  console.log(`  首轮检索完成：原有源 ${priorCount} 条 -> 合并去重共 ${rawByKey.size} 条`);

  const rankingRounds = [];
  const reviewRound = async (raw, queries) => {
    const rank = rankCandidates(preset, normalizeSources(raw), allowedTags, queries);
    rankingRounds.push(rank);
    const extracted = await extractCandidates(preset, rank.kept, allowedTags, plan.topicHint, llm);
    const byKey = new Map(rank.kept.map((source) => [source.key, source]));
    const drafts = extracted.flatMap((item) => {
      const source = byKey.get(item?.key);
      if (!source || item.is_first_person !== true || !["a", "b"].includes(item.path) ||
          !Number.isInteger(item.stage) || item.stage < 0 || item.stage >= stageNames.length) return [];
      const aligned = alignPresetQuote(source.excerpt, item.quote, true);
      return aligned ? [{ ...item, quote: aligned.text }] : [];
    });
    const reviewed = await verifyCandidates(preset, rawByKey, drafts, allowedTags, plan.topicHint, llm);
    return filterAndGroundCandidates(preset, rawByKey, drafts, reviewed, allowedTags);
  };
  const grounded = await reviewRound([...rawByKey.values()], primaryQueries);

  const summarize = (list) => ({
    total: list.length,
    a: list.filter((c) => c.path === "a").length,
    b: list.filter((c) => c.path === "b").length,
    stagesA: [0, 1, 2, 3].map((s) => list.filter((c) => c.path === "a" && c.stage === s).length),
    stagesB: [0, 1, 2, 3].map((s) => list.filter((c) => c.path === "b" && c.stage === s).length),
    regrets: list.filter((c) => c.expresses_path_regret).length
  });
  let stats = summarize(grounded);
  console.log("  首轮二轮复核通过：", stats);

  // If either path is short (< TARGET_PER_PATH), missing any stage 0..3, or regrets are sparse, run targeted refill.
  const needBackupPaths = ["a", "b"].filter((path) => {
    const pathCards = grounded.filter((c) => c.path === path);
    const missingAnyStage = [0, 1, 2, 3].some((stage) => !pathCards.some((c) => c.stage === stage));
    return pathCards.length < TARGET_PER_PATH || missingAnyStage;
  });
  const needRegretBackup = stats.regrets < 2;

  if ((needBackupPaths.length > 0 || needRegretBackup) && !zhihu.quotaExhausted) {
    const refillQueries = [];
    for (const path of needBackupPaths.length ? needBackupPaths : ["a", "b"]) {
      refillQueries.push(...(plan.backup[path] ?? []));
    }
    const priorKeys = new Set(rawByKey.keys());
    const fetchedRound2 = await runSearchQueries(refillQueries, zhihu, executedQueries);
    mergeRawItems(rawByKey, fetchedRound2, pinnedOpeningId);

    // Also try globalSearch for any still-sparse path/regret (strictly Zhihu URLs only).
    if (typeof zhihu.globalSearch === "function" && !zhihu.globalSearchExhausted && (rawByKey.size - priorKeys.size) < 10) {
      const globalTargets = (needBackupPaths.length ? needBackupPaths : ["a", "b"]).map((p) => plan.backup[p]?.[0]).filter(Boolean);
      for (const gq of globalTargets) {
        try {
          const gItems = await zhihu.globalSearch(gq, { count: 10 });
          if (Array.isArray(gItems)) mergeRawItems(rawByKey, gItems, pinnedOpeningId);
        } catch {
          console.warn(`  [globalSearch 跳过] "${gq}"`);
        }
      }
    }

    const incrementalRaw = [...rawByKey.entries()]
      .filter(([key]) => !priorKeys.has(key))
      .map(([, val]) => val);

    if (incrementalRaw.length) {
      console.log(`  补捞增量新源 ${incrementalRaw.length} 条（累计去重 ${rawByKey.size} 条）`);
      grounded.push(...await reviewRound(incrementalRaw, refillQueries));
      stats = summarize(grounded);
      console.log("  补捞后累计复核通过：", stats);
    }
  }

  const selected = selectBalancedCards(grounded, { pinnedOpeningId });
  const selectedKeys = new Set(selected.map((c) => c.key));

  // Ensure the pinned opening source is always retained in sources (even if not chosen as a card).
  const finalSources = selected.map((c) => rawByKey.get(c.key));
  if (pinnedOpeningId) {
    const openingSource = [...rawByKey.values()].find((s) => s.ContentID === pinnedOpeningId);
    if (openingSource && !selectedKeys.has(contentKey(zhihuUrl(openingSource.Url)))) {
      finalSources.push(openingSource);
    }
  }

  const finalAssessments = selected.map((c) => {
    const out = {
      key: c.key,
      is_first_person: true,
      path: c.path,
      stage: c.stage,
      quote: c.quote,
      tags: c.tags
    };
    if (c.role_from_text) out.role_from_text = c.role_from_text;
    if (c.transition) out.transition = c.transition;
    return out;
  });

  const synthesis = await generateVerifiedSynthesis(
    preset,
    finalSources,
    finalAssessments,
    selected,
    allowedTags,
    llm
  );

  const searchKeys = [...rawByKey.keys()].sort();
  const recommendedQuestions = buildRecommendedQuestions(finalSources, [...rawByKey.values()], 3);
  const payload = {
    generated_at: new Date().toISOString(),
    sources: finalSources,
    assessments: finalAssessments,
    synthesis
  };
  if (recommendedQuestions.length) payload.recommended_questions = recommendedQuestions;
  if (prior?.opening) payload.opening = prior.opening;
  payload.search_keys = searchKeys;

  payload.funnel_raw = funnelCounts("refresh_candidates", searchKeys, rankingRounds, grounded.length, selected.length);
  const enriched = enrichSnapshot(preset, payload, allowedTags);
  const guarded = await guardPresetSnapshot(preset, enriched, allowedTags, { llm });
  await writeSnapshot(preset.id, guarded);
  printSnapshotStats(preset.id, guarded);

  const finalStats = summarize(selected);
  console.log(`  最终入选：total=${finalStats.total} (a=${finalStats.a}, b=${finalStats.b}), stagesA=${JSON.stringify(finalStats.stagesA)}, stagesB=${JSON.stringify(finalStats.stagesB)}, regrets=${guarded.synthesis?.map?.regrets?.length ?? 0}, questions=${recommendedQuestions.length}, read=${searchKeys.length}`);
}

async function main() {
  try { loadEnvFile(); } catch (error) { if (error.code !== "ENOENT") throw error; }
  const args = process.argv.slice(2).map((s) => s.trim()).filter(Boolean);
  const local = args.includes("--upgrade-local");
  const validIds = new Set(presets.map((p) => p.id));
  const requested = unique(args.filter((arg) => arg !== "--upgrade-local"));
  const targetIds = requested.length ? requested : [...validIds];
  for (const id of targetIds) {
    if (!validIds.has(id)) {
      console.error(`未知预置路口: ${id}。可选值：${[...validIds].join(" | ")}`);
      process.exitCode = 1;
      return;
    }
  }
  const targets = targetIds.map((id) => presets.find((preset) => preset.id === id));
  if (local) {
    await upgradeLocal(targets);
    return;
  }

  const zhihu = createZhihu();
  const llm = createLlm(process.env, { timeoutMs: 45000 });
  if (!zhihu.ready) {
    console.error("知乎接口未就绪，请先配置环境变量。");
    process.exitCode = 1;
    return;
  }
  if (!llm.ready) {
    console.error("大模型接口未就绪，请先配置环境变量。");
    process.exitCode = 1;
    return;
  }

  for (const preset of targets) {
    try {
      await refreshPreset(preset, zhihu, llm);
    } catch {
      console.error(`路口 ${preset.id} 刷新失败（检索、模型或快照校验未完成）。`);
      process.exitCode = 1;
      break;
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
