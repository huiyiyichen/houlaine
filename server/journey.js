import { guardAi } from "./ai-check.js";
import { alignEvidence, alignQuote } from "./aligner.js";
import { redactPii } from "./chat.js";
import { AppError } from "./errors.js";
import { buildGraph, inferOutcome, mergeGraphPatch, verifyDualTransition } from "./graph.js";
import { stageNames, undatedStageName } from "./presets.js";
import { rankSources } from "./ranker.js";
import { boundaries, enforceRisk, screenRisk } from "./risk.js";
import { attachExpansion, buildTree, groupByStage } from "./tree.js";
import {
  cutsNegationAtWhitespace, endsAtSentenceSeparator, expandToSentence, hasSkippedNegation, plainExcerpt, QUOTE_SEPARATOR, quoteContextRange,
  sentenceCount, verifiedQuote, zhihuUrl
} from "./verify.js";
import { normalizeSources } from "./zhihu.js";

const UNDATED_STAGE = 4;
const MAX_CARDS_PER_PATH = 8;
const EXTRACT_BATCH_SIZE = 8;
const VERIFY_BATCH_SIZE = 8;
const MIN_QUOTE_LENGTH = 22;
const MAX_QUOTE_LENGTH = 280;
const PRESET_QUOTE_LIMITS = { minimum: 30, maxLength: 240 };
const MIN_TRANSITION_EVIDENCE_LENGTH = 12;
const MAX_TRANSITIONS = 4;
const REFILL_MIN_PER_PATH = 5;
const REFILL_MIN_TOTAL = 10;
const RECOMMEND_SOURCE_THRESHOLD = 20;

const DEFAULT_CLARIFY_MESSAGE =
  "你的问题范围还比较宽，如果愿意顺手补充专业、城市或更看重的方向，看山能找得更准；不补充也没关系，可以先按这两条常见路逛逛。";
const DEFAULT_CLARIFY_PLACEHOLDER = "比如：补充你的专业、工作年限，或具体纠结的两个方向";

const FALLBACK_QUESTIONS = [
  {
    ask: "你更在意哪一件事？",
    options: [
      { label: "长期成长和上限", tag: "成长空间" },
      { label: "稳定和生活节奏", tag: "稳定节奏" },
      { label: "收入回报", tag: "收入" },
      { label: "说不清", tag: null }
    ]
  },
  {
    ask: "你最想先看哪一段经历？",
    options: [
      { label: "刚做决定和头两年", tag: "前期经历" },
      { label: "过几年之后的现状", tag: "长期现状" },
      { label: "都想看看", tag: null }
    ]
  }
];

const OUTER_QUOTE_PAIRS = [
  ['"', '"'],
  ["'", "'"],
  ["“", "”"],
  ["‘", "’"],
  ["「", "」"],
  ["『", "』"]
];

const QUERY_INTENT_WORDS_RE =
  /亲身经历|真实体验|真实感受|真实情况|真实经历|工作几年|干了几年|几年后|毕业后|后来怎么样|半年后|一年后|从业者|一线从业|从业|入行|值不值得|后悔|现状|怎么样|后来|经历|体验|实况|过来人|聊聊|分享|做决定|刚决定|刚选择|刚入职|刚入行|刚毕业|刚起步|刚上岸|刚出国|刚离职|第一年|第二年|头一年|头两年|备考|研一|研二|博一|博二|起步|初期|前期/gu;

const EARLY_STAGE_QUERY_RE =
  /做决定|刚决定|刚选择|刚入职|刚入行|刚毕业|刚起步|刚开学|刚搬|刚回去|刚转|刚上岸|刚出国|刚离职|第一年|第二年|头一年|头两年|半年后|备考|一战|二战|研一|研二|博一|博二|开学|入门|起步|初期|前期|新手|新人|应届|实习|入职|自学|空窗期/u;
const LATE_STAGE_QUERY_RE =
  /几年后|工作几年|干了几年|毕业后|后来|现状|半年后|一年后|回来找工作|上岸后|回国|三年|四年|五年|多年|长期|以后|之后/u;

const STUDY_PHD_RE = /读博|考博|博士/u;
const STUDY_GRAD_RE = /考研|读研|硕士|保研|研究生/u;
const STUDY_ABROAD_RE = /留学|出国|海归|申硕|申博|海外读研/u;
const EXAM_CIVIL_RE = /考公|考编|公务员|事业编|体制内|上岸|法考|教资|二战|复读/u;
const TECH_SWITCH_RE = /转码|转行|跨行|跨专业|自学编程|转开发|转算法|转前端|转后端|转产品|转运营/u;
const GAP_BREAK_RE = /gap|间隔年|裸辞|休学|歇一年|休息一年|空窗期|数字游民|旅居/iu;
const RELATIONSHIP_LIFE_RE = /分手|结婚|离婚|领证|异地恋|相亲|恋爱|复合|生娃|丁克|单身|在一起/u;
const WORK_CAREER_RE =
  /工作|就业|入职|行业|职场|大厂|国企|央企|外企|私企|互联网|制造|创业|教师|老师|医生|研发|开发|运营|产品|金融|律师|销售/u;

const safeText = (value, size) => typeof value === "string" ? value.trim().slice(0, size) : "";
const unique = (items) => [...new Set(items)];
const list = (value) => Array.isArray(value) ? value : [];

const statistical =
  /%|％|百分之|多数|大部分|大多数|绝大多数|大多|一大半|一半以上|过半(?![年天月周]|个多?(?:月|学期|小时|钟头))|半数|[二三四五六七八九十\d]+分之[一二两三四五六七八九十\d]+|大概率|概率|比例|占比|普遍|平均|均值|十有八九|胜率|成功率|更容易成功|是常态|几成|(?:\d+|[一二两三四五六七八九十]+)成(?!(?:绩|长|功|为|员|果|熟|本|家|年|都|立|就|品|分|语|交))/u;
const FORBIDDEN_COPY_RE = /答主|KOL|决策点|时间线|对比|报告|总结|已验证|可信/u;

const KEYBOARD_SMASH_RE = /(?:asdf|sdfg|dfgh|fghj|ghjk|hjkl|qwer|zxcv|xcvb|cvbn|vbnm|abcd|efgh|ijkl|mnop|qrst|uvwx)/;
const REGRET_TERM_RE = /后悔|遗憾|懊悔|悔恨|追悔|悔不当初|悔死|很悔|太悔|真悔|挺悔|悔了|肠子都悔青/gu;
const REGRET_STRONG_PHRASE_RE =
  /(?:再来一次|再选一次|重来(?:一次)?|再给我一次机会).{0,6}(?:肯定|绝对|一定|真的?)?(?:(?:绝不|决不|不会|不再)(?!后悔|遗憾|会后悔|留遗憾)|不(?!(?:会)?(?:后悔|遗憾|留遗憾))(?:选|去|读|考|干|走|留|回|做|来|辞|进))/u;
const REGRET_REVERSED_RE =
  /(?:当时|当初|那时候|一开始|起初|头(?:一|两)?年|曾经).{0,6}后悔.{0,24}(?:现在|如今|后来|现在看|回头看|今天).{0,8}(?:不|没|并不|早就不|完全不|一点也不|绝不|毫不)后悔/gu;
const REGRET_HYPOTHETICAL_CLAUSE_RE =
  /(?:怕|害怕|生怕|担心|免得|以免|省得).{0,6}(?:后悔|遗憾)|(?:如果当初|要是当初|当初|当时).{0,8}(?:觉得|以为|认为|怕|担心)?.{0,6}(?:不|没).{0,14}(?:会|就|可能)?(?:后悔|遗憾)|(?:觉得|以为)不.{0,12}(?:会|就)(?:后悔|遗憾)/u;
const REGRET_NEGATION_PREFIX_RE =
  /(?:从不|毫不|毫无|谈不上|算不上|说不上|不至于|不必|不用|未必|不一定|不留|没什么|没|不|无|未|是否|怕|担心|免得|以免|省得)(?:太|很|多|怎么|那么|这么|什么|啥|多少|一点|一丝|半点|丝毫|任何|特别|非常|觉得|感到|感觉|认为|会|能|可能|应该|要|想|值得|好|留|留下|有|是|算|过于|的){0,3}$/u;
const REGRET_QUESTION_AFTER_RE = /^(?:吗|么|呢|没|不后悔|\?|？)/u;

const SEARCH_CONCURRENCY = 3;
const FIRST_PERSON_MARKER_RE = /我|本人|鄙人|自己|咱|答主|博主|笔者/u;
const THIRD_PERSON_BIO_RE = /(?:他|她)(?:今年|当时|毕业|工作|做了|干了|成为|入职|辞职|选择|考上|进入|离开|开始|已经|目前)/u;
const SECONDHAND_LEAD_RE =
  /^(?:我身边|身边(?:的)?(?:朋友|同事|同学|人|不少)|我(?:有|认识)(?:个|一个|位|几位)?(?:朋友|同事|同学|亲戚|表[哥姐弟妹]|堂[哥姐弟妹]|闺蜜|室友|学长|学姐)|听说我|我(?:表[哥姐弟妹]|堂[哥姐弟妹]|闺蜜|朋友|同事|亲戚)|(?:宝子们|家人们|姐妹们|兄弟们).{0,16}(?:整理|汇总|盘点|分享身边)|我(?:整理|收集|汇总|盘点)了.{0,12}(?:身边|不同|多位|几个|很多))/u;
const FIRST_PERSON_ACTION_RE =
  /(?:我(?:自己)?|本人|鄙人|咱)(?:目前|现在|之前|以前|曾经|毕业|干了|做了|工作|入职|进|在|考|辞职|离开|选择|经历|待了|从事|上岸|转行|从教|也干|也做|也在)/u;
const ROLE_BAD_PUNCT_RE = /[，,。！？!?;；：:、]/u;
const ROLE_OTHER_PERSON_RE = /同事|朋友|亲戚|同学|表[哥姐弟妹]|堂[哥姐弟妹]|闺蜜|别人|室友|邻居/u;
const AD_OR_SPAM_RE =
  /私信我|关注公众号|点击(?:下方)?链接|领取(?:免费)?资料|免费试听|限时优惠|加微信|扫码领取|辅导班|保过班|咨询报价|文末福利|课程报名/u;
const COMMERCIAL_AUTHOR_RE =
  /教育|培训|留学|咨询|机构|考研|法学|平台|工作室|传媒|官方|网校|学堂|辅导|直通车|管家|小助手|百科|商学院|研究院|水木珞研|珞研|启智|考虫|新东方|文都|海文|启航|中公|粉笔|华图|跨考|尚德|高途|研途|橙啦/u;
const INSTITUTION_BADGE_RE = /机构号|企业官方|官方帐号|官方账号|机构认证/u;
const BADGE_NOISE_RE =
  /答主|开源项目|知势榜|影响力榜|盐选|专栏作者|优质创作者|优秀回答者|机构号|企业官方|官方帐号|官方账号|机构认证/u;
const READER_LETTER_ADDRESS_RE = /(?:^|[\n。！？!?])\s*[\p{Script=Han}a-zA-Z]{1,6}老师\s*[:：]/u;
const READER_LETTER_META_RE = /网友投稿|读者来信|树洞来信|粉丝投稿|粉丝来信|来信如下|以下是(?:网友|读者|粉丝)(?:投稿|来信)/u;
const READER_LETTER_SIGN_RE = /——\s*[\p{Script=Han}a-zA-Z0-9_-]{2,24}(?:\s|$)/u;
const INTRO_TEASER_TAIL_RE =
  /(?:下面(?:我)?(?:来)?(?:说说|讲讲|聊聊|分享)|分享一下我(?:的)?经历|大概就是我这样|先说一下(?:我的)?情况|一文(?:给你|带你)?讲透)[，,。！!：:]*$/u;
const UNCLEAN_QUOTE_HEAD_RE = /^[，,。！？!?;；：:、）】》」』]|^就比如/u;
const CLEAN_QUOTE_END_RE = /[。！？!?.…）】」』”]$/u;

function isGibberish(input) {
  const core = input.replace(/[\s\p{P}\p{S}]/gu, "");
  const coreChars = Array.from(core.toLowerCase());
  if (coreChars.length < 3) return true;

  const letterCount = (input.match(/\p{L}/gu) ?? []).length;
  if (letterCount < 2) return true;

  const freq = new Map();
  let maxFreq = 0;
  for (const ch of coreChars) {
    const next = (freq.get(ch) ?? 0) + 1;
    freq.set(ch, next);
    if (next > maxFreq) maxFreq = next;
  }
  if (freq.size < 2) return true;
  if (/^(.{1,2})\1{2,}$/u.test(core.toLowerCase())) return true;
  if (coreChars.length >= 4 && maxFreq / coreChars.length >= 0.75) return true;

  if (!/\p{Script=Han}/u.test(input)) {
    const words = input.toLowerCase().match(/[a-z]+/g) ?? [];
    if (words.length < 2 || new Set(words).size < 2) return true;
    for (const word of words) {
      if (KEYBOARD_SMASH_RE.test(word)) return true;
      if (word.length >= 5 && (!/[aeiouy]/.test(word) || /[bcdfghjklmnpqrstvwxz]{5,}/.test(word))) return true;
    }
  }
  return false;
}

export function validateSituation(situation) {
  const input = typeof situation === "string" ? situation.trim() : "";
  if (input && screenRisk(input) === "crisis") enforceRisk("crisis");
  const len = Array.from(input).length;
  if (len < 4 || len > 300 || !/\p{L}/u.test(input) || isGibberish(input)) {
    throw new AppError("SITUATION_REQUIRED", "用 4 到 300 字说说你在纠结哪两条路。");
  }
  enforceRisk(screenRisk(input));
  return input;
}

export function hasAffirmativeRegret(text) {
  if (typeof text !== "string" || !text) return false;
  const effectiveText = text.replace(REGRET_REVERSED_RE, " ");
  for (const { 0: clause, index } of effectiveText.matchAll(/[^，,。！？!?;；\n]+/gu)) {
    if (!clause.trim()) continue;
    if (REGRET_STRONG_PHRASE_RE.test(clause)) return true;
    if (REGRET_HYPOTHETICAL_CLAUSE_RE.test(clause)) continue;
    for (const match of clause.matchAll(REGRET_TERM_RE)) {
      const before = clause.slice(Math.max(0, match.index - 12), match.index);
      const after = clause.slice(match.index + match[0].length);
      const start = index + match.index;
      if (REGRET_NEGATION_PREFIX_RE.test(before) || hasSkippedNegation(effectiveText, start) ||
          cutsNegationAtWhitespace(effectiveText, start)) continue;
      if (REGRET_QUESTION_AFTER_RE.test(after)) continue;
      return true;
    }
  }
  return false;
}

export function sanitizeBadge(rawBadge) {
  if (typeof rawBadge !== "string") return "";
  const clean = rawBadge.trim();
  if (!clean) return "";
  if (Array.from(clean).length > 14) return "";
  if (BADGE_NOISE_RE.test(clean)) return "";
  return clean;
}

export function isCommercialOrAdSource(source, quote = "") {
  const author = typeof source?.author === "string" ? source.author : "";
  const badge = typeof source?.badge === "string" ? source.badge : "";
  const excerpt = typeof source?.excerpt === "string" ? source.excerpt : "";
  if (author && COMMERCIAL_AUTHOR_RE.test(author)) return true;
  if (badge && INSTITUTION_BADGE_RE.test(badge)) return true;
  if (AD_OR_SPAM_RE.test(quote) || AD_OR_SPAM_RE.test(excerpt)) return true;
  return false;
}

export function isReaderLetterOrSubmission(excerpt, quote = "") {
  const safeExcerpt = typeof excerpt === "string" ? excerpt : "";
  const safeQuote = typeof quote === "string" ? quote : "";
  const combined = `${safeExcerpt}\n${safeQuote}`;
  if (READER_LETTER_META_RE.test(combined)) return true;
  if (READER_LETTER_ADDRESS_RE.test(combined)) return true;
  if (READER_LETTER_SIGN_RE.test(safeExcerpt) && /老师|您的建议|请教您|求助|来信|匿名投稿/u.test(safeExcerpt)) {
    return true;
  }
  return false;
}

export function isIntroTeaserQuote(quote) {
  if (typeof quote !== "string") return false;
  return INTRO_TEASER_TAIL_RE.test(quote.trim());
}

export function isCleanSentenceBoundary(quote, excerpt, end) {
  if (typeof quote !== "string") return false;
  const trimmed = quote.trim();
  if (!trimmed) return false;
  if (UNCLEAN_QUOTE_HEAD_RE.test(trimmed)) return false;
  return CLEAN_QUOTE_END_RE.test(trimmed) || (excerpt !== undefined && endsAtSentenceSeparator(excerpt, end));
}

function isWrappedByPair(text, open, close) {
  if (!text.startsWith(open) || !text.endsWith(close) || text.length < open.length + close.length + 1) {
    return false;
  }
  if (open === close) return true;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === open) depth++;
    else if (text[i] === close) {
      depth--;
      if (depth === 0 && i < text.length - 1) return false;
    }
  }
  return depth === 0;
}

export function cleanModelQuote(quote) {
  if (typeof quote !== "string") return "";
  let text = quote.trim();
  for (let round = 0; round < 3; round++) {
    const prev = text;
    text = text.replace(/^(?:…+|\.{3,})\s*/u, "").replace(/\s*(?:…+|\.{3,})$/u, "").trim();
    for (const [open, close] of OUTER_QUOTE_PAIRS) {
      if (isWrappedByPair(text, open, close)) {
        text = text.slice(open.length, -close.length).trim();
        break;
      }
    }
    if (text === prev) break;
  }
  return text;
}

function matchVerifiedQuote(excerpt, quote, minimum = MIN_QUOTE_LENGTH) {
  if (typeof quote !== "string" || !quote.trim()) return null;
  const direct = verifiedQuote(excerpt, quote, minimum);
  if (direct) return direct;
  const cleaned = cleanModelQuote(quote);
  if (!cleaned || cleaned === quote.trim()) return null;
  return verifiedQuote(excerpt, cleaned, minimum);
}

function cleanSearchTerm(term) {
  return safeText(term, 55)
    .replace(/[“”"'「」『』《》【】]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 48);
}

function extractPathSubjects(pathName, existingQueries = []) {
  const subjects = [];
  for (const term of list(existingQueries)) {
    const stripped = cleanSearchTerm(term)
      .replace(QUERY_INTENT_WORDS_RE, " ")
      .replace(/\s+/gu, " ")
      .trim();
    if (Array.from(stripped).length >= 2) subjects.push(stripped);
  }
  const parenMatch = /[（(]([^）)]+)[）)]/u.exec(pathName);
  if (parenMatch) {
    const inner = parenMatch[1]
      .replace(/[等、,，/／]+/gu, " ")
      .replace(/\s+/gu, " ")
      .trim();
    if (Array.from(inner).length >= 2) subjects.push(inner);
  }
  const base = pathName
    .replace(/[（(][^）)]*[）)]/gu, " ")
    .replace(/^(?:进|去|选|选择)/u, "")
    .replace(/[/／、,，]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (Array.from(base).length >= 2) subjects.push(base);
  if (pathName.trim()) subjects.push(pathName.trim());
  return unique(subjects);
}

export function rewriteNegativeSubject(subject) {
  const cleaned = cleanSearchTerm(subject);
  if (!cleaned) return "";
  const negMatch = /^(?:暂不|暂时不|放弃|不)(.+)$/u.exec(cleaned);
  if (!negMatch) return cleaned;
  const target = negMatch[1].trim();
  if (!target) return cleaned;
  if (/转码|转行|跨行/u.test(target)) return cleanSearchTerm(`没${target} 留在本专业`);
  if (/分手|离婚/u.test(target)) return cleanSearchTerm(`没${target} 继续在一起`);
  if (/辞职|裸辞|gap|休学|间隔年/iu.test(target)) return cleanSearchTerm(`没${target} 继续工作`);
  if (/出国|留学/u.test(target)) return cleanSearchTerm(`没${target} 国内发展`);
  if (/考研|读研/u.test(target)) return cleanSearchTerm(`没${target} 直接工作`);
  if (/读博|考博/u.test(target)) return cleanSearchTerm(`没${target} 硕士工作`);
  if (/考公|考编/u.test(target)) return cleanSearchTerm(`没${target} 去企业工作`);
  if (/结婚/u.test(target)) return cleanSearchTerm("没结婚 单身生活");
  return cleanSearchTerm(`没${target}`);
}

function buildEarlyRefillCandidates(primary, secondary, fullText) {
  const p = rewriteNegativeSubject(primary) || primary;
  const s = rewriteNegativeSubject(secondary) || secondary;
  const candidates = [];
  if (GAP_BREAK_RE.test(fullText)) {
    candidates.push(
      cleanSearchTerm(`${p} 裸辞 休息 亲身经历`),
      cleanSearchTerm(`${s} 回来找工作 半年 感受`),
      cleanSearchTerm(`${p} 空窗期 真实体验`)
    );
  } else if (RELATIONSHIP_LIFE_RE.test(fullText)) {
    candidates.push(
      cleanSearchTerm(`${p} 半年后 后来 真实感受`),
      cleanSearchTerm(`${s} 刚决定 那段时间 亲身经历`),
      cleanSearchTerm(`${p} 一年后 怎么样 经历`)
    );
  } else if (STUDY_ABROAD_RE.test(fullText)) {
    candidates.push(
      cleanSearchTerm(`${p} 刚出国 第一年 真实经历`),
      cleanSearchTerm(`${s} 留学 适应 亲身经历`)
    );
  } else if (TECH_SWITCH_RE.test(fullText)) {
    candidates.push(
      cleanSearchTerm(`${p} 自学 刚入行 第一年 经历`),
      cleanSearchTerm(`${s} 上岸 头一年 真实感受`)
    );
  } else if (STUDY_PHD_RE.test(fullText)) {
    candidates.push(
      cleanSearchTerm(`${p} 博一 第一年 真实经历`),
      cleanSearchTerm(`${s} 刚读博 第一年 感受`)
    );
  } else if (STUDY_GRAD_RE.test(fullText)) {
    candidates.push(
      cleanSearchTerm(`${p} 备考 研一 真实经历`),
      cleanSearchTerm(`${s} 读研 第一年 第二年 感受`)
    );
  } else if (EXAM_CIVIL_RE.test(fullText)) {
    candidates.push(
      cleanSearchTerm(`${p} 备考 刚上岸 第一年`),
      cleanSearchTerm(`${s} 刚入职 第一年 真实经历`)
    );
  } else if (WORK_CAREER_RE.test(fullText)) {
    candidates.push(
      cleanSearchTerm(`${p} 刚入职 第一年 真实经历`),
      cleanSearchTerm(`${s} 第一年 第二年 真实感受`)
    );
  }
  if (!GAP_BREAK_RE.test(fullText) && !RELATIONSHIP_LIFE_RE.test(fullText)) {
    candidates.push(
      cleanSearchTerm(`${p} 第一年 第二年 真实经历`),
      cleanSearchTerm(`${s} 刚决定 初期 亲身经历`),
      cleanSearchTerm(`${p} 起步 第一年 真实感受`)
    );
  }
  return unique(candidates).filter(Boolean);
}

function buildGeneralRefillCandidates(primary, secondary, fullText, { missingLate = false } = {}) {
  const p = rewriteNegativeSubject(primary) || primary;
  const s = rewriteNegativeSubject(secondary) || secondary;
  let candidates;
  if (GAP_BREAK_RE.test(fullText)) {
    candidates = [
      cleanSearchTerm(`${p} 回来找工作 后来怎么样`),
      cleanSearchTerm(`${s} 结束 半年后 一年后 真实感受`),
      cleanSearchTerm(`${p} 值不值得 后悔 亲身经历`),
      cleanSearchTerm(`${s} 中途 提前结束 转向 经历`)
    ];
  } else if (RELATIONSHIP_LIFE_RE.test(fullText)) {
    candidates = [
      cleanSearchTerm(`${p} 半年后 一年后 后来怎么样`),
      cleanSearchTerm(`${s} 后来 真实感受 后悔吗`),
      cleanSearchTerm(`${p} 过来人 亲身经历 现状`),
      cleanSearchTerm(`${s} 后来 改变 亲身经历`)
    ];
  } else if (STUDY_ABROAD_RE.test(fullText)) {
    candidates = [
      cleanSearchTerm(`${p} 毕业后 回国 留下来 现状`),
      cleanSearchTerm(`${s} 几年后 后来怎么样 值不值得`),
      cleanSearchTerm(`${p} 过来人 真实体验 后悔`),
      cleanSearchTerm(`${s} 中途 退学 折返 经历`)
    ];
  } else if (TECH_SWITCH_RE.test(fullText)) {
    candidates = [
      cleanSearchTerm(`${p} 上岸后 几年 真实感受`),
      cleanSearchTerm(`${s} 后来怎么样 现状 值不值得`),
      cleanSearchTerm(`${p} 过来人 亲身经历 后悔`),
      cleanSearchTerm(`${s} 中途 放弃 改道 经历`)
    ];
  } else if (WORK_CAREER_RE.test(fullText)) {
    candidates = missingLate
      ? [
          cleanSearchTerm(`${p} 几年后 后来 现状`),
          cleanSearchTerm(`${s} 干了几年 真实感受`),
          cleanSearchTerm(`${p} 过来人 真实体验`),
          cleanSearchTerm(`${s} 辞职 转行 改道 亲身经历`)
        ]
      : [
          cleanSearchTerm(`${p} 干了几年 真实感受`),
          cleanSearchTerm(`${s} 过来人 真实体验`),
          cleanSearchTerm(`${p} 几年后 后来 现状`),
          cleanSearchTerm(`${s} 辞职 转行 改道 亲身经历`)
        ];
  } else {
    candidates = missingLate
      ? [
          cleanSearchTerm(`${p} 几年后 后来 现状`),
          cleanSearchTerm(`${s} 后来怎么样 真实感受`),
          cleanSearchTerm(`${p} 过来人 真实体验`),
          cleanSearchTerm(`${s} 中途 退学 改道 经历`)
        ]
      : [
          cleanSearchTerm(`${p} 后来怎么样 真实感受`),
          cleanSearchTerm(`${s} 过来人 真实体验`),
          cleanSearchTerm(`${p} 几年后 后来 现状`),
          cleanSearchTerm(`${s} 中途 退学 改道 经历`)
        ];
  }
  return unique(candidates).filter(Boolean);
}

function defaultPathQueries(pathName, existingQueries = []) {
  const subjects = extractPathSubjects(pathName, existingQueries);
  const core = rewriteNegativeSubject(subjects[0] || pathName) || subjects[0] || pathName;
  const fullText = `${pathName} ${list(existingQueries).join(" ")}`;
  const earlyQuery = buildEarlyRefillCandidates(core, core, fullText)[0] || cleanSearchTerm(`${core} 第一年 真实经历`);
  const lateQuery = (GAP_BREAK_RE.test(fullText) || RELATIONSHIP_LIFE_RE.test(fullText))
    ? cleanSearchTerm(`${core} 半年后 一年后 后来怎么样`)
    : cleanSearchTerm(`${core} 几年后 后来 现状`);
  return unique([
    earlyQuery,
    lateQuery,
    cleanSearchTerm(`${core} 亲身经历 值不值得 后悔`)
  ]).filter(Boolean);
}

function ensureStageBalancedQueries(pathName, providedQueries = []) {
  const provided = unique(list(providedQueries).map(cleanSearchTerm).filter(Boolean));
  const defaults = defaultPathQueries(pathName, provided);
  if (!provided.length) return defaults.slice(0, 3);

  const selected = provided.slice(0, 3);
  const earlyDefault = defaults[0];
  const lateDefault = defaults[1];

  if (earlyDefault && !selected.some((term) => EARLY_STAGE_QUERY_RE.test(term))) {
    if (selected.length < 3) {
      selected.unshift(earlyDefault);
    } else {
      const lateIndices = selected.map((term, index) => (LATE_STAGE_QUERY_RE.test(term) ? index : -1)).filter((i) => i >= 0);
      const dropIndex = lateIndices.length >= 2 ? lateIndices[lateIndices.length - 1] : 2;
      selected.splice(dropIndex, 1);
      selected.unshift(earlyDefault);
    }
  }

  if (lateDefault && selected.length < 3 && !selected.some((term) => LATE_STAGE_QUERY_RE.test(term))) {
    selected.push(lateDefault);
  }

  return unique([...selected, ...defaults]).slice(0, 3);
}

function buildInitialQueries(outline) {
  const perPath = ["a", "b"].map((path) => {
    const name = outline.paths[path].name;
    const provided = unique(list(outline.queries?.[path]).map(cleanSearchTerm).filter(Boolean));
    if (provided.length >= 3) return provided.slice(0, 3);
    return ensureStageBalancedQueries(name, provided);
  });
  const interleaved = [];
  for (let i = 0; i < 3; i++) {
    if (perPath[0][i]) interleaved.push(perPath[0][i]);
    if (perPath[1][i]) interleaved.push(perPath[1][i]);
  }
  return unique(interleaved).slice(0, 6);
}

export function buildRefillQueriesForPath(outline, path, executedQueries = new Set(), stats = {}) {
  const name = outline.paths[path].name;
  const subjects = extractPathSubjects(name, outline.queries?.[path]);
  const primary = subjects[0] || name;
  const secondary = subjects[1] || primary;
  const fullText = `${name} ${list(outline.queries?.[path]).join(" ")}`;
  const earlyCandidates = buildEarlyRefillCandidates(primary, secondary, fullText)
    .filter((term) => !executedQueries.has(term));
  const generalCandidates = buildGeneralRefillCandidates(primary, secondary, fullText, {
    missingLate: Boolean(stats.missingLate)
  }).filter((term) => !executedQueries.has(term));

  const picked = [];
  if (stats.missingEarly && !stats.missingLate) {
    picked.push(...earlyCandidates.slice(0, 2));
  } else if (stats.missingEarly) {
    if (earlyCandidates[0]) picked.push(earlyCandidates[0]);
    if (generalCandidates[0]) picked.push(generalCandidates[0]);
  } else {
    picked.push(...generalCandidates.slice(0, 2));
  }

  return unique([...picked, ...earlyCandidates, ...generalCandidates]).slice(0, 2);
}

function buildGlobalSearchQueryForPath(outline, path, stats = {}) {
  const name = outline.paths[path].name;
  const subjects = extractPathSubjects(name, outline.queries?.[path]);
  const primary = rewriteNegativeSubject(subjects[0] || name) || subjects[0] || name;
  const fullText = `${name} ${list(outline.queries?.[path]).join(" ")}`;
  if (stats.missingEarly) {
    return buildEarlyRefillCandidates(primary, primary, fullText)[0] || cleanSearchTerm(`${primary} 第一年 真实经历`);
  }
  return cleanSearchTerm(`${primary} 亲身经历 真实感受 后来`);
}

function isValidStage(stage) {
  return Number.isInteger(stage) && (Boolean(stageNames[stage]) || stage === UNDATED_STAGE);
}

const VAGUE_CHOICE_RE = /什么|哪[个些种条里边]|怎么|如何|干嘛|干啥|不知道|迷茫|随便|其他|别的/u;
const VAGUE_SUBJECT_ONLY_RE = /^(?:这样|那样|这个|那个|现在|以后|将来|未来|人生|生活)会?$/u;
const BINARY_SPLIT_RE = /(.+?)\s*(?:还是|或者|\bvs\.?\b)\s*(.+)/iu;
const CHOICE_LEAD_RE = /^(?:我(?:现在|目前|一直|最近)?|到底|究竟|在想|纠结|犹豫|请问|想问|打算|准备|选择|选|是|应该|要|该)+/u;
const CHOICE_SOFT_TAIL_RE = /(?:呢|呀|啊|吧)+$/u;
const CHOICE_TAIL_RE = /(?:呢|呀|啊|吗|吧|好|更好|合适|比较好)+$/u;
const YES_NO_LONG_RE =
  /(?:要不要|该不该|值不值得|适不适合|划不划算|应不应该|有没有必要)\s*([\p{Script=Han}a-zA-Z0-9][\p{Script=Han}a-zA-Z0-9\s/-]{1,24})/u;
const YES_NO_SHORT_RE =
  /(?:做不做|读不读|考不考|辞不辞|留不留|回不回|转不转|去不去|买不买|分不分|换不换)\s*([\p{Script=Han}a-zA-Z0-9][\p{Script=Han}a-zA-Z0-9\s/-]{0,20})/u;
const YES_NO_SUFFIX_RE =
  /([\p{Script=Han}a-zA-Z0-9][\p{Script=Han}a-zA-Z0-9\s/-]{1,24}?)\s*(?:值不值得|划不划算|好不好|适不适合|靠谱吗|后悔吗|值得吗|划算吗|要不要|该不该)$/u;

export function hasExplicitBinaryChoice(input) {
  if (typeof input !== "string") return false;
  const trimmed = input.trim().replace(/[？?！!。，,；;]+$/gu, "").trim();
  if (!trimmed) return false;

  const splitMatch = BINARY_SPLIT_RE.exec(trimmed);
  if (splitMatch) {
    const rawLeft = splitMatch[1].split(/[，,。；;！？!?]/u).at(-1) ?? "";
    const rawRight = splitMatch[2].split(/[，,。；;！？!?]/u)[0] ?? "";
    const left = rawLeft.trim().replace(CHOICE_LEAD_RE, "").replace(CHOICE_TAIL_RE, "").trim();
    const right = rawRight.trim().replace(CHOICE_LEAD_RE, "").replace(CHOICE_TAIL_RE, "").trim();
    if (
      Array.from(left).length >= 2 &&
      Array.from(right).length >= 2 &&
      left !== right &&
      !VAGUE_CHOICE_RE.test(left) &&
      !VAGUE_CHOICE_RE.test(right)
    ) {
      return true;
    }
  }

  const softClean = trimmed.replace(CHOICE_SOFT_TAIL_RE, "").trim();
  const lastClause = (softClean.split(/[，,。；;！？!?]/u).at(-1) ?? "").trim();
  const suffixMatch = YES_NO_SUFFIX_RE.exec(lastClause);
  if (suffixMatch) {
    const subject = suffixMatch[1].trim().replace(CHOICE_LEAD_RE, "").trim();
    if (
      Array.from(subject.replace(/\s+/gu, "")).length >= 2 &&
      !VAGUE_CHOICE_RE.test(subject) &&
      !VAGUE_SUBJECT_ONLY_RE.test(subject)
    ) {
      return true;
    }
  }

  const clean = softClean.replace(CHOICE_TAIL_RE, "").trim();
  for (const re of [YES_NO_LONG_RE, YES_NO_SHORT_RE]) {
    const match = re.exec(clean);
    const target = match?.[1]?.trim() ?? "";
    if (target && !VAGUE_CHOICE_RE.test(target) && !VAGUE_SUBJECT_ONLY_RE.test(target)) return true;
  }
  return false;
}

function normalizeSuggestion(raw) {
  return safeText(raw, 44)
    .replace(/\s*(?:vs\.?|VS\.?)\s*/gu, "，还是")
    .replace(/，+还是/gu, "，还是")
    .trim()
    .slice(0, 40);
}

function normalizeRouteSignature(text) {
  return String(text || "").replace(/[与和及、，,。！？!?\s（）()还是vsVS.]/gu, "").toLowerCase();
}

function isThirdPartyNarration(text) {
  if (!FIRST_PERSON_MARKER_RE.test(text) && THIRD_PERSON_BIO_RE.test(text)) {
    return true;
  }
  if (SECONDHAND_LEAD_RE.test(text) && !FIRST_PERSON_ACTION_RE.test(text)) {
    return true;
  }
  return false;
}

function sanitizeRoleFromText(excerpt, rawRole) {
  const matched = matchVerifiedQuote(excerpt, rawRole, 3);
  if (!matched) return null;
  if (Array.from(matched).length > 16) return null;
  if (ROLE_BAD_PUNCT_RE.test(matched)) return null;
  if (ROLE_OTHER_PERSON_RE.test(matched)) return null;
  return matched;
}

function normalizeCardId(value) {
  if (typeof value !== "string") return "";
  return value.trim().replace(/^card-/, "").replace(":", "-");
}

function normalizeFromIds(raw) {
  const items = Array.isArray(raw) ? raw : (typeof raw === "string" ? [raw] : []);
  return unique(items.map(normalizeCardId).filter(Boolean));
}

function resolvePathKey(rawPath, outline) {
  if (rawPath === "a" || rawPath === "b") return rawPath;
  if (typeof rawPath !== "string") return null;
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === "a" || lower === "path a" || trimmed === "路a" || trimmed === "路A" || trimmed === outline?.paths?.a?.name) {
    return "a";
  }
  if (lower === "b" || lower === "path b" || trimmed === "路b" || trimmed === "路B" || trimmed === outline?.paths?.b?.name) {
    return "b";
  }
  return null;
}

function buildStageMap(includeUndated = true) {
  const entries = stageNames.map((name, id) => [String(id), name]);
  if (includeUndated) entries.push([String(UNDATED_STAGE), undatedStageName]);
  return Object.fromEntries(entries);
}

export async function understand(situation, llm, signal) {
  const input = validateSituation(situation);
  const result = await llm.json(
    "你为中文产品「后来呢」识别生活与职业岔路口。输出 JSON 字段：" +
    "risk (health:就医用药, money:具体投资买卖, law:具体法律纠纷, crisis:自伤轻生, none)、" +
    "ambiguous (布尔值：仅当提问压根没说出两条具体方向，属于极宽泛的开放式迷茫提问时才为 true；只要输入已经清晰说出两条具体方向如「A 还是 B」「找工作还是考研」「读博还是工作」或「做不做 X」，即使很短、没有任何专业或背景细节，也必须返回 false，背景细节交给下方追问收集，绝不打断明确二选一)、" +
    'clarify (仅当 ambiguous=true 时输出对象 {"message":"一句温和大白话提示，邀请顺手补充细节并说明不补充也能先按默认两条路逛逛","placeholder":"贴合语境的补充示例","suggestions":["2到3条紧扣用户原提问主题、与当前默认两条路不同、更细分、用中文「还是」连接的清晰二选一岔路口"]}；当 ambiguous=false 时必须输出 null)、' +
    "title、paths {a:{name},b:{name}}、queries {a:[3条],b:[3条]}、questions [{ask,options:[{label,tag}]}]。保持这些 JSON 字段名。" +
    "重要：仅当提问极宽泛且看不出两条方向（例如「该从事什么行业」「毕业不知道做什么」「工作很迷茫不知道怎么选」）时，才设 ambiguous=true 并给出温和不强制的 clarify；此时也绝对不要留空 title、paths 或 questions，请同时智能给出一组最合理、有代表性、在知乎容易找到大量真实过来人的默认两条路，让不想打字的人点追问选项也能直接进入下一步。" +
    "suggestions 硬要求（仅 ambiguous=true 时生效）：必须紧扣用户原提问所属主题生成 2 到 3 条更细分、用中文「还是」连接的清晰二选一岔路口；严禁照抄与用户原提问无关的泛泛示例；严禁使用英文 vs/VS；严禁只写个人背景而不写两条路；严禁与当前默认两条路完全重复。" +
    "明确二选一与补充收敛硬要求：只要输入已经说出两条具体方向（如「找工作还是考研」「留大城市还是回老家」「读博还是去工作」「做不做 X」），或用户补充细节/点选建议后已能看出两条具体方向，一律必须返回 ambiguous=false 与 clarify=null，直接进入追问，绝不弹出补充卡。" +
    "追问（questions）常识与质量硬要求：" +
    "1) 必须严格符合中国学制、招考、职场、家庭与生活现实常识，且真正用来区分不同过来人的处境；" +
    "2) 严禁违背常识的伪问题或无意义废话（例如国内硕士学制基本固定为 2 到 3 年，绝不要问「如果考研，你能接受再读几年」；不要反问客观固定制度或废话）；" +
    "3) 优先围绕真正拉开过来人经历差异的维度发问：如经济独立与家庭收入压力、是否跨专业或转方向、手头已有机会或保底去向的满意度、更看重短期回报还是长期平台与城市节奏、备考或试错成本承受度、对导师或目标岗位的了解程度；" +
    '4) 共 2 到 3 道题，每题 3 到 4 个选项；选项必须互斥、具体、接地气、正面直接回答题干，绝不出现「看能不能考上」「看情况」这类答非所问的选项；中性兜底最多留 1 个（如「说不清」「还没想好」且 tag 必须为 null）。示例问题 {"ask":"家里或自己现在急着挣钱吗？","options":[' +
    '{"label":"希望尽快经济独立","tag":"经济压力"},{"label":"能支撑两三年过渡","tag":"有缓冲期"},{"label":"说不清","tag":null}]}。' +
    "tag 用于相似度排序和地图上的关注点开关（2 到 8 字），中性回答用 null。跨题尽量给出 3 个不同的具体标签，但不要为了凑数硬编标签或改题。" +
    "queries 每条路输出 3 条刻意覆盖不同时间阶段、简短接地气的知乎搜索词（每条 2 到 4 个词空格分隔，8 到 24 字，不写长句不加括号；路名抽象时落到具体常见行业/去向词）：" +
    "第 1 条偏做决定与前期（第 0 到 2 年或短周期初期）：结合该路自然搭配前期词（如 刚选择/刚决定/第一年/头两年/刚入职/备考/研一研二/裸辞休息/半年后 + 真实经历/亲身经历）；" +
    "第 2 条偏中后期（第 3 到 5 年以后，短周期如 gap 或情感话题用半年后/一年后/回来找工作）：结合该路搭配中后期词（如 毕业后/工作几年/几年后/后来怎么样/现状）；" +
    "第 3 条偏一线真实体验、复盘与中途改道线索：结合该路搭配复盘词（如 亲身经历/真实感受/值不值得/后悔，涉及学业/职业/城市迁移时可自然兼顾 退学/辞职转行/折返 经历，但不挤占主召回）。" +
    "否定路 B 搜词改写硬要求：当处境属于「做不做 X」而路 b 是「暂不做 X / 不 X」时，严禁机械搜「暂不 X」（知乎很少有人这样写），请改写为知乎真实过来人的自然表达（例如暂不转码改搜「没转码 留在本专业 现状」、不分手改搜「没分手 继续在一起 后来」、暂不辞职或 gap 改搜「没裸辞 继续工作 后来」、暂不留学改搜「没出国 国内就业 现状」）。" +
    "去除个人姓名、联系方式、地址、具体雇主等私人信息，保留公开专业或行业。" +
    "如果内容属于高风险类别，只输出 risk。‘做不做 X’本身是两个明确选项：做 X 和暂不做 X，ambiguous 应为 false。" +
    "文案禁止出现「答主」「KOL」「决策点」「时间线」「对比」「报告」「总结」等生硬词。",
    { situation: input }, signal
  );
  if (!["none", ...Object.keys(boundaries)].includes(result.risk)) {
    throw new AppError("MODEL_ERROR", "看山没能判断这个问题，请换个说法再试。", 502);
  }
  enforceRisk(result.risk);
  const rawClarifyText = typeof result.clarify === "string"
    ? safeText(result.clarify, 120)
    : safeText(result.clarify?.message, 120);
  const rawSuggestions = unique(
    list(result.clarify?.suggestions)
      .map(normalizeSuggestion)
      .filter((item) => Array.from(item).length >= 4 && !screenRisk(item))
  );
  const rawAmbiguous = typeof result.ambiguous === "boolean"
    ? result.ambiguous
    : (Boolean(rawClarifyText) || rawSuggestions.length > 0);
  const ambiguous = hasExplicitBinaryChoice(input) ? false : rawAmbiguous;

  const title = safeText(result.title, 60);
  const a = safeText(result.paths?.a?.name ?? result.paths?.a, 24);
  const b = safeText(result.paths?.b?.name ?? result.paths?.b, 24);
  if (!a || !b || a === b || !title) {
    throw new AppError("CLARIFY", rawClarifyText || "看山还没看清这两条路。可以把两个选项都说出来吗？", 422);
  }
  enforceRisk(screenRisk(a + " " + b));

  const questions = list(result.questions).slice(0, 3).map((item) => {
    const seenLabels = new Set();
    const options = [];
    for (const option of list(item?.options)) {
      const label = safeText(option?.label, 24);
      if (!label || seenLabels.has(label)) continue;
      seenLabels.add(label);
      options.push({ label, tag: safeText(option?.tag, 14) || null });
      if (options.length >= 4) break;
    }
    return { ask: safeText(item?.ask, 54), options };
  }).filter((item) => item.ask && item.options.length >= 3);

  if (questions.length < 2 && ambiguous) {
    for (const fallback of FALLBACK_QUESTIONS) {
      if (questions.length >= 2) break;
      if (!questions.some((item) => item.ask === fallback.ask)) questions.push(fallback);
    }
  }
  if (questions.length < 2) {
    throw new AppError("MODEL_ERROR", "看山这次没能整理好追问，可以重新提交这段处境。", 502);
  }

  const queries = Object.fromEntries([["a", a], ["b", b]].map(([path, name]) => [
    path,
    ensureStageBalancedQueries(name, result.queries?.[path])
  ]));

  const sigAB = normalizeRouteSignature(a) + normalizeRouteSignature(b);
  const sigBA = normalizeRouteSignature(b) + normalizeRouteSignature(a);
  const suggestions = rawSuggestions
    .filter((item) => {
      const sig = normalizeRouteSignature(item);
      return sig !== sigAB && sig !== sigBA;
    })
    .slice(0, 3);

  const clarify = ambiguous ? {
    message: rawClarifyText || DEFAULT_CLARIFY_MESSAGE,
    placeholder: safeText(result.clarify?.placeholder, 60) || DEFAULT_CLARIFY_PLACEHOLDER,
    suggestions
  } : null;

  return { title, paths: { a: { name: a }, b: { name: b } }, queries, questions, ambiguous, clarify };
}

function mapEntry(entry, cardsById, path) {
  if (!["a", "b"].includes(path)) return null;
  const value = safeText(entry?.text, 130);
  const from = normalizeFromIds(entry?.from);
  if (!value || statistical.test(value) || !from.length) return null;
  if (!from.every((id) => cardsById.has(id) && cardsById.get(id).path === path)) return null;
  return { text: value, from: from.slice(0, 4) };
}

export function verifyTransition(rawTransition, source, outline, { prepared = false } = {}) {
  if (!rawTransition || typeof rawTransition !== "object") return null;
  if (!prepared && (!rawTransition.from_evidence || !rawTransition.to_evidence)) return null;
  const from = resolvePathKey(rawTransition.from, outline);
  const to = resolvePathKey(rawTransition.to, outline);
  const summary = plainExcerpt(rawTransition.summary).slice(0, 60);
  // 预置快照里，AI 写的总结没过核对会被清成空串：换路原话照留，只是不放那一句 AI 总结。其他情况没有总结就不算换路。
  const clearedSummary = prepared && summary === "";
  if (!clearedSummary &&
      (Array.from(summary).length < 4 || statistical.test(summary) || FORBIDDEN_COPY_RE.test(summary))) return null;
  const transition = verifyDualTransition({ ...rawTransition, from, to, summary }, source.excerpt, outline,
    { minimumEvidence: MIN_TRANSITION_EVIDENCE_LENGTH, excerptIsPlain: true, allowEmptySummary: clearedSummary });
  if (!transition) return null;
  if ([transition.evidence, transition.from_evidence, transition.to_evidence]
    .some((text) => text && isThirdPartyNarration(text))) return null;
  return transition;
}

function buildMapTransitions(cards) {
  const candidates = [];
  const seen = new Set();
  for (const card of cards) {
    if (!card.transition || seen.has(card.id)) continue;
    seen.add(card.id);
    candidates.push({
      card: card.id,
      ...card.transition,
      author: card.author,
      year: card.year,
      url: card.url
    });
  }
  if (candidates.length <= MAX_TRANSITIONS) return candidates;
  const picked = [];
  const pickedIds = new Set();
  for (const dir of ["a->b", "b->a"]) {
    const firstOfDir = candidates.find((item) => `${item.from}->${item.to}` === dir);
    if (firstOfDir && !pickedIds.has(firstOfDir.card)) {
      picked.push(firstOfDir);
      pickedIds.add(firstOfDir.card);
    }
  }
  for (const item of candidates) {
    if (picked.length >= MAX_TRANSITIONS) break;
    if (!pickedIds.has(item.card)) {
      picked.push(item);
      pickedIds.add(item.card);
    }
  }
  return picked;
}

function selectCardsWithStageCoverage(verifiedCards, maxPerPath) {
  if (!Number.isFinite(maxPerPath)) return verifiedCards.slice();
  const keptIndices = new Set();
  for (const path of ["a", "b"]) {
    const pathIndices = [];
    for (let i = 0; i < verifiedCards.length; i++) {
      if (verifiedCards[i].path === path) pathIndices.push(i);
    }
    if (pathIndices.length <= maxPerPath) {
      for (const idx of pathIndices) keptIndices.add(idx);
      continue;
    }
    const chosen = new Set();
    if (maxPerPath >= stageNames.length) {
      for (let stage = 0; stage < stageNames.length; stage++) {
        const bestForStage = pathIndices.find((idx) => verifiedCards[idx].stage === stage);
        if (bestForStage !== undefined) chosen.add(bestForStage);
      }
    }
    for (const idx of pathIndices) {
      if (chosen.size >= maxPerPath) break;
      chosen.add(idx);
    }
    for (const idx of chosen) keptIndices.add(idx);
  }
  return verifiedCards.filter((_card, index) => keptIndices.has(index));
}

function quoteCharacters(value) {
  return cleanModelQuote(plainExcerpt(value)).replace(/[\p{P}\s]/gu, "");
}

function alignCardQuote(excerpt, quote, strictQuality, limits) {
  const candidate = cleanModelQuote(plainExcerpt(quote));
  const length = Array.from(candidate).length;
  if (length < limits.minimum || length > limits.maxLength) return null;
  const aligned = alignQuote(excerpt, quote, { ...limits, expandSentence: false });
  if (!aligned || aligned.score !== 1) return null;
  if (aligned.method === "exact" && (!strictQuality || isCleanSentenceBoundary(aligned.text))) return aligned;

  const expanded = alignQuote(excerpt, quote, limits);
  // 恢复标点和引号，同时保留原有的改字、拼接和半句拦截。
  return expanded?.score === 1 && quoteCharacters(expanded.text) === quoteCharacters(candidate) ? expanded : aligned;
}

export function cardQuoteContext(excerpt, aligned) {
  const { text, span, contextBefore, contextAfter } = aligned;
  if (!QUOTE_SEPARATOR.test(excerpt)) return { contextBefore, contextAfter };

  // 限定在完整分隔线之间，再交给对齐器截取相邻上下文。
  const range = quoteContextRange(excerpt, span);
  const section = excerpt.slice(range.start, range.end);
  const sectionStart = range.end - section.trimStart().length;
  const local = alignQuote(section, text, { expandSentence: false });
  if (local?.text !== text || sectionStart + local.span.start !== span.start) {
    return { contextBefore: "", contextAfter: "" };
  }
  return {
    contextBefore: range.before ? local.contextBefore : "",
    contextAfter: range.after ? local.contextAfter : ""
  };
}

function journeyConcerns(outline, tags) {
  const rows = list(outline.questions).map(({ options }) => list(options).map(({ tag }) => tag)
    .filter((tag) => typeof tag === "string" && tag.trim()));
  if (!rows.length && Array.isArray(outline.concerns)) {
    const seen = new Set();
    const result = [];
    for (const item of outline.concerns) {
      const key = typeof item?.key === "string" ? item.key.trim() : "";
      if (!key || seen.has(key)) continue;
      seen.add(key);
      result.push({ key, label: safeText(item?.label, 24) || key });
      if (result.length >= 4) break;
    }
    return result;
  }
  const options = Array.from({ length: Math.max(0, ...rows.map(({ length }) => length)) },
    (_, index) => rows.map((row) => row[index])).flat();
  const preferred = list(outline.conditions).map(({ mappedTag }) => mappedTag);
  return unique([...preferred, ...tags, ...options]).filter((tag) => tag && options.includes(tag))
    .slice(0, 4).map((tag) => ({ key: tag, label: tag }));
}

function alignedSentence(excerpt, candidate) {
  const quote = candidate?.quote ?? candidate;
  if (typeof quote !== "string" || !/[\p{L}\p{N}]/u.test(quote)) return null;
  const aligned = alignEvidence(excerpt, quote, { minimum: 1, maxLength: excerpt.length });
  if (aligned?.score !== 1) return null;
  const span = expandToSentence(plainExcerpt(excerpt), aligned.text, aligned.span.start);
  return span && verifiedQuote(excerpt, span.quote, 1) === span.quote ? span : null;
}

function cardTreeFields(excerpt, assessment, aligned, concernDefs) {
  const candidate = alignedSentence(excerpt, assessment.event);
  const event = candidate && sentenceCount(candidate.quote) <= 2
    ? candidate : { quote: aligned.text, ...aligned.span };
  const later = alignedSentence(excerpt, assessment.later);
  const concerns = [];
  const evidence = list(assessment.concerns);
  for (const { key } of concernDefs) {
    for (const item of evidence) {
      if (item?.key !== key) continue;
      const span = alignedSentence(excerpt, item.quote);
      if (!span || sentenceCount(span.quote) !== 1) continue;
      concerns.push({ key, quote: span.quote });
      break;
    }
  }
  return {
    event: { quote: event.quote },
    later: later && later.start >= event.end ? { quote: later.quote } : null,
    concerns
  };
}

function collectVerifiedCards(
  outline, sources, assessments, tags,
  { maxPerPath = MAX_CARDS_PER_PATH, strictQuality = false, prepared = false } = {}
) {
  const byKey = new Map(sources.map((source) => [source.key, source]));
  const concernDefs = journeyConcerns(outline, tags);
  const quoteLimits = prepared ? PRESET_QUOTE_LIMITS : { minimum: MIN_QUOTE_LENGTH, maxLength: MAX_QUOTE_LENGTH };
  const seen = new Set();
  const funnel = {
    read: sources.length,
    first_person: 0,
    excluded: 0,
    dropped_no_story: 0,
    dropped_mismatch: 0,
    trimmed: 0,
    kept: 0
  };
  const verifiedCards = [];
  for (const assessment of assessments) {
    const source = byKey.get(assessment?.key);
    if (!source || seen.has(source.key)) continue;
    seen.add(source.key);
    if (assessment.is_first_person === false) funnel.excluded++;
    if (assessment.is_first_person !== true) continue;
    funnel.first_person++;
    const { path, stage } = assessment;
    if (!["a", "b"].includes(path) || !isValidStage(stage)) {
      funnel.dropped_no_story++;
      continue;
    }
    const excerpt = plainExcerpt(source.excerpt);
    let aligned = alignCardQuote(source.excerpt, assessment.quote, strictQuality, quoteLimits);
    const whole = aligned && expandToSentence(excerpt, aligned.text, aligned.span.start);
    if (!whole || (strictQuality && !isCleanSentenceBoundary(aligned.text, excerpt, whole.end))) {
      funnel.dropped_mismatch++;
      continue;
    }
    if (whole.quote !== aligned.text) {
      aligned = alignQuote(source.excerpt, whole.quote, { ...quoteLimits, expandSentence: false });
      if (aligned?.score !== 1 || aligned.text !== whole.quote || aligned.span.start !== whole.start ||
          (strictQuality && !isCleanSentenceBoundary(aligned.text, excerpt, aligned.span.end))) {
        funnel.dropped_mismatch++;
        continue;
      }
    }
    const { text, span } = aligned;
    if (
      isThirdPartyNarration(text) ||
      isCommercialOrAdSource(source, text) ||
      isIntroTeaserQuote(text) ||
      (strictQuality && isReaderLetterOrSubmission(source.excerpt, text))
    ) {
      funnel.dropped_no_story++;
      continue;
    }
    const role = sanitizeBadge(source.badge) || sanitizeRoleFromText(source.excerpt, assessment.role_from_text);
    const clippedTags = unique(list(assessment.tags).filter((tag) => tags.includes(tag)));
    const transition = verifyTransition(assessment.transition, source, outline, { prepared });
    verifiedCards.push({
      id: source.key.replace(":", "-"), path, stage, text, span,
      ...cardQuoteContext(excerpt, aligned),
      role, author: source.author,
      votes: source.votes, year: source.year, url: source.url, tags: clippedTags,
      ...cardTreeFields(source.excerpt, assessment, aligned, concernDefs),
      conditions: assessment.conditions,
      factors: assessment.factors,
      ...(transition ? { transition } : {})
    });
  }
  verifiedCards.sort((left, right) => right.tags.length - left.tags.length || (right.votes ?? 0) - (left.votes ?? 0));

  const cards = selectCardsWithStageCoverage(verifiedCards, maxPerPath);
  funnel.trimmed = verifiedCards.length - cards.length;
  funnel.kept = cards.length;
  return { cards, funnel };
}

function buildGaps(cards) {
  return ["a", "b"].flatMap((path) => stageNames.map((text, stage) => ({ path, stage, text })))
    .filter((gap) => !cards.some((card) => card.path === gap.path && card.stage === gap.stage));
}

function indexSourcesByCardId(sources) {
  return new Map(sources.map((source) => [source.key.replace(":", "-"), source]));
}

function omitEmptyTransitions(cards) {
  return cards.map(({ transition, ...card }) => transition ? { ...card, transition } : card);
}

export function assembleJourney(
  outline,
  sources,
  assessments,
  synthesis = {},
  tags = [],
  generatedAt = new Date().toISOString(),
  options
) {
  const { cards, funnel } = collectVerifiedCards(outline, sources, assessments, tags, options);
  const perPath = {
    a: cards.filter((card) => card.path === "a").length,
    b: cards.filter((card) => card.path === "b").length
  };

  const countA = perPath.a;
  const countB = perPath.b;
  const coverage = {
    a: countA,
    b: countB,
    sparse: countA < 2 && countB < 2,
    singlePath: (countA > 0) !== (countB > 0) ? (countA > 0 ? "a" : "b") : null
  };
  const cardsById = new Map(cards.map((card) => [card.id, card]));
  const gaps = buildGaps(cards);
  const map = Object.fromEntries(["a", "b"].map((path) => [
    path, list(synthesis.map?.[path]).map((entry) => mapEntry(entry, cardsById, path)).filter(Boolean).slice(0, 3)
  ]));
  map.regrets = list(synthesis.map?.regrets).flatMap((entry) => {
    const resolvedPath = resolvePathKey(entry?.path, outline);
    const item = resolvedPath ? mapEntry(entry, cardsById, resolvedPath) : null;
    return item && item.from.some((id) => hasAffirmativeRegret(cardsById.get(id).text))
      ? [{ path: resolvedPath, ...item }] : [];
  }).slice(0, 4);

  const stageDefs = stageNames.map((name, id) => ({ id, name }));
  if (cards.some((card) => card.stage === UNDATED_STAGE)) {
    stageDefs.push({ id: UNDATED_STAGE, name: undatedStageName });
  }
  const stages = stageDefs.map(({ id, name }) => {
    const note = list(synthesis.stages).find((stage) =>
      stage?.id !== "" && stage?.id !== null && stage?.id !== undefined && Number(stage.id) === id
    );
    const narration = safeText(note?.narration, 150);
    const from = normalizeFromIds(note?.from);
    const supported = from.length && from.every((key) => cardsById.get(key)?.stage === id);
    return { id, name, narration: supported && !statistical.test(narration) ? narration : "", from: supported ? from : [] };
  });
  const sourcesById = indexSourcesByCardId(sources);
  const { graph, cards: enriched } = buildGraph({ outline, cards, rawGraph: synthesis.graph ?? null, sourcesById, tags });
  map.transitions = buildMapTransitions(enriched);
  return {
    title: outline.title, paths: outline.paths, funnel, coverage, stages,
    cards: omitEmptyTransitions(enriched), graph, gaps, map, generated_at: generatedAt,
    concerns: journeyConcerns(outline, tags),
    tree: buildTree({ cards: enriched, groups: options?.groups, origin: options?.prepared ? "preset" : "live" })
  };
}

function chunkList(items, size) {
  const chunks = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

async function runBatches(batches, fn, signal) {
  if (!batches.length) return [];
  if (batches.length === 1) return [await fn(batches[0])];
  const settled = await Promise.allSettled(batches.map((batch) => fn(batch)));
  if (signal?.aborted) {
    throw settled.find((item) => item.status === "rejected")?.reason ?? signal.reason;
  }
  const fulfilled = settled.filter((item) => item.status === "fulfilled").map((item) => item.value);
  if (fulfilled.length) return fulfilled;
  throw settled.find((item) => item.status === "rejected")?.reason;
}

async function extractExperiences(outline, sources, tags, llm, signal, { onBatch, focus } = {}) {
  if (!sources.length) return [];
  const chunks = chunkList(sources, EXTRACT_BATCH_SIZE);
  const stageMap = buildStageMap(true);
  const { graph: { conditions } } = buildGraph({ outline, cards: [], tags });
  const instructions =
    "挑选真正走过两条路之一、或正在对应行业/岗位一线亲身从业的人写下的真实经历与处境。" +
    "符合以下任一情形即算 is_first_person=true：" +
    "1) 作者亲身做选择后的具体经过、感受或后来的故事；" +
    "2) 作者明确以一线亲身从业者/当事人身份，讲述自己在该行业或方向里的真实工作体验、收入成长、日常节奏、压力与取舍（例如「我在芯片/制造业/国企/互联网干了几年，说下真实情况……」）。" +
    "严格排除 is_first_person=false：媒体人物特稿或第三人称人物传记（如「1992年，某人毕业成为老师，他今年56岁…」）、" +
    "读者来信或网友投稿答疑专栏（如「XX老师：我去年毕业……——署名」「网友投稿/读者来信」）、" +
    "「我身边/我朋友/我同事」或营销合集（如「宝子们我整理了身边不同选择的经历」）等转述他人经历、纯外行纸上谈兵、毫无亲身背景的泛泛说教、培训机构/卖课/招生引流广告、纯新闻转述。" +
    '输出 {items:[{key,is_first_person,path,stage,quote,event,later,concerns,role_from_text,tags,conditions,factors,transition}]}。每个输入 key 都返回一个 item。' +
    "path 只能是 a/b/null：只要作者真实走过对应路线或在路线涵盖的行业/岗位一线亲身从业就归入对应 a 或 b（正文未重复路名时可结合同条 title 问题语境判断路线），实在无法判断才填 null。" +
    "stage 严格按 stageMap 的数字键填写：0=做决定那年/备考起步/刚入职入学不到1年，1=第1到2年（如工作一两年、研一研二、博一博二、走上这条路头两年），2=第3到4年（如工作三四年、研三或毕业前后），3=5年以后，4=没提具体年份的讲述，null=不是亲身经历或路线不清。" +
    "关键规则：不能根据文章发布年份或问题 title 推算工龄或阶段；如果作者确实是一线从业者或亲身走过该路，但 excerpt 正文里没写具体干了几年，请诚实填 stage=4，不要因为没写年份就填 null 丢掉！" +
    "quote 从同一个 excerpt 逐字复制连续的 1 到 3 句完整话（25-240字，必须以完整句末标点如。！？结尾，绝不截断在半句话里），不改字、不拼接、不自己加引号或省略号。" +
    "严禁只截取开篇导语或广告话术（如「作为XX我想说说亲身感受，下面我来聊聊…」），必须提取讲具体亲身经历、日常处境或得失的实质片段；若摘要全篇只有导语无实质内容则填 is_first_person=false。" +
    "role_from_text 仅限原文明确自述的 3 到 14 字简短身份短语（如「十年乡镇公务员」「小学美术老师」「芯片制造一线」），严禁提取完整句子、带标点感叹句或他人身份（如同事/朋友），找不到就填 null。tags 从输入标签选择。" +
    'event 是作者在这条路上实际碰到的事，用同一 excerpt 的 1 到 2 句连续原话。later 是同一作者接着发生的事，必须在 event 之后且不重叠；原文没写后来就填 null。两项用 {quote:原话}。' +
    'concerns 用 [{key,quote}]，key 从输入 concerns 选择。每项只抄同一 excerpt 中确切提到这件事的一句，禁止整段重贴。没有证据用空数组。' +
    'conditions 用输入的条件 id 做键，值为 {weight:0到1之间的数字,evidence:原文连续片段}，没有证据的轴省略。' +
    'factors 填最多三项 [{id,label,evidence}]，用简短、可复用的 id 和具体中文标签，每项须有同一条 excerpt 中的连续原文。' +
    'transition 仅在同一位作者亲身走过一条路后又转向另一条路时填写：{from:"a"或"b",to:"b"或"a",summary:"8到30字客观改道经过",from_evidence:"证明起点路的连续原话",to_evidence:"证明转向终点路的连续原话",evidence:"若有能证明整个改道的≥12字连续原话则附上"}。缺少任一端证据则填 null。' +
    (focus ? "优先抽取与 focus 指定的路线和起点经历相关的真实讲述，按原文独立判断路线和阶段。" : "");
  const sections = await runBatches(chunks, async (batch) => {
    const inputSources = batch.map(({ key, title, excerpt }) => ({ key, title, excerpt: excerpt.slice(0, 1800) }));
    const section = await llm.json(instructions, {
      paths: outline.paths, stageMap, tags, conditions, concerns: journeyConcerns(outline, tags),
      sources: inputSources, ...(focus ? { focus } : {})
    }, signal);
    signal?.throwIfAborted();
    const batchKeys = new Set(batch.map(({ key }) => key));
    const items = list(section?.items).filter((item) => batchKeys.has(item?.key));
    onBatch?.(batch, items);
    return items;
  }, signal);
  return sections.flat();
}

async function groupPathCards(path, routeCards, llm, signal) {
  if (!routeCards.length) return [];
  try {
    const response = await llm.json(
      '把同一路上碰到相近事情的卡片分组。只用输入的 id 和 event 原话归纳，输出 {"groups":[{"label":"最多8个字","cardIds":["卡片id"]}]}。' +
      "同一张卡最多进一组；不确定的卡不要硬分；组名只概括原话里的事。",
      { path, events: routeCards.map(({ id, event }) => ({ id, event })) },
      signal
    );
    signal?.throwIfAborted();
    const groups = list(Array.isArray(response) ? response : response?.groups)
      .map(({ label, cardIds }) => ({ path, label: typeof label === "string" ? label.trim() : label, cardIds }));
    const assigned = new Set(groups.flatMap(({ cardIds }) => list(cardIds)));
    const complete = [...groups, ...groupByStage(routeCards.filter(({ id }) => !assigned.has(id)))];
    buildTree({ cards: routeCards, groups: complete });
    return complete;
  } catch {
    signal?.throwIfAborted();
    return groupByStage(routeCards);
  }
}

async function groupJourneyCards(cards, llm, signal) {
  const routes = await Promise.all(["a", "b"].map((path) =>
    groupPathCards(path, cards.filter((card) => card.path === path), llm, signal)
  ));
  return routes.flat();
}

function journeyPathLabels(journey) {
  const rawA = journey?.paths?.a?.name ?? (typeof journey?.paths?.a === "string" ? journey.paths.a : "");
  const rawB = journey?.paths?.b?.name ?? (typeof journey?.paths?.b === "string" ? journey.paths.b : "");
  return [rawA, rawB]
    .map((label) => typeof label === "string" ? label.trim() : "")
    .filter(Boolean);
}

async function runAiGuardIds(items, ctx, { llm, signal } = {}) {
  const keptIds = new Set();
  if (!items.length) return keptIds;
  signal?.throwIfAborted();
  try {
    const result = await guardAi(items, ctx, { llm, signal });
    signal?.throwIfAborted();
    if (!result || typeof result !== "object" || !Array.isArray(result.kept) || !Array.isArray(result.dropped)) {
      return keptIds;
    }
    const droppedIds = new Set();
    for (const entry of result.dropped) {
      if (typeof entry === "string" && entry) {
        droppedIds.add(entry);
      } else if (entry && typeof entry === "object") {
        if (typeof entry.id === "string" && entry.id) droppedIds.add(entry.id);
        if (typeof entry.item?.id === "string" && entry.item.id) droppedIds.add(entry.item.id);
      }
    }
    for (const entry of result.kept) {
      const id = typeof entry?.id === "string" ? entry.id : "";
      if (id && !droppedIds.has(id)) keptIds.add(id);
    }
  } catch (error) {
    if (signal?.aborted) throw error;
    return new Set();
  }
  return keptIds;
}

export async function guardJourneyAi(journey, { llm, userText = "", signal } = {}) {
  signal?.throwIfAborted();
  const rawCards = list(journey?.cards);
  const rawStages = Array.isArray(journey?.stages) ? journey.stages : null;
  const rawRegrets = Array.isArray(journey?.map?.regrets) ? journey.map.regrets : null;
  const items = [];

  if (rawStages) {
    for (let i = 0; i < rawStages.length; i++) {
      const stage = rawStages[i];
      if (typeof stage?.narration !== "string" || !stage.narration.trim()) continue;
      const from = normalizeFromIds(stage.from);
      items.push({
        id: `stage:${i}`,
        text: stage.narration,
        refs: from,
        scope: from,
        requireRefs: true,
        maxChars: 90
      });
    }
  }

  if (rawRegrets) {
    for (let i = 0; i < rawRegrets.length; i++) {
      const regret = rawRegrets[i];
      const from = normalizeFromIds(regret?.from);
      items.push({
        id: `regret:${i}`,
        text: typeof regret?.text === "string" ? regret.text : "",
        refs: from,
        scope: from,
        requireRefs: true,
        maxChars: 90
      });
    }
  }

  for (let i = 0; i < rawCards.length; i++) {
    const card = rawCards[i];
    if (!card?.transition || typeof card.transition !== "object") continue;
    if (typeof card.transition.summary !== "string" || !card.transition.summary.trim()) continue;
    const cardId = typeof card.id === "string" ? card.id : "";
    items.push({
      id: `transition:${i}`,
      text: card.transition.summary,
      refs: cardId ? [cardId] : [],
      scope: cardId ? [cardId] : [],
      requireRefs: true,
      maxChars: 90
    });
  }

  const ctx = {
    cards: rawCards,
    userText: typeof userText === "string" ? userText : "",
    labels: journeyPathLabels(journey)
  };
  const keptIds = await runAiGuardIds(items, ctx, { llm, signal });

  const stages = rawStages
    ? rawStages.map((stage, i) => {
        if (!stage || typeof stage !== "object") return stage;
        const hasNarration = typeof stage.narration === "string" && stage.narration.trim().length > 0;
        if (!hasNarration || !keptIds.has(`stage:${i}`)) {
          return { ...stage, narration: "", from: [] };
        }
        return { ...stage, from: Array.isArray(stage.from) ? [...stage.from] : [] };
      })
    : journey?.stages;

  const clearedTransitionCardIds = new Set();
  const cards = Array.isArray(journey?.cards)
    ? rawCards.map((card, i) => {
        if (!card?.transition || typeof card.transition !== "object") return card;
        const hasSummary = typeof card.transition.summary === "string" && card.transition.summary.trim().length > 0;
        if (!hasSummary || keptIds.has(`transition:${i}`)) return card;
        if (typeof card.id === "string" && card.id) clearedTransitionCardIds.add(card.id);
        return { ...card, transition: { ...card.transition, summary: "" } };
      })
    : journey?.cards;

  const map = journey?.map && typeof journey.map === "object"
    ? {
        ...journey.map,
        ...(rawRegrets ? { regrets: rawRegrets.filter((_, i) => keptIds.has(`regret:${i}`)) } : {}),
        ...(Array.isArray(journey.map.transitions)
          ? {
              transitions: journey.map.transitions.map((entry) =>
                entry && clearedTransitionCardIds.has(entry.card) ? { ...entry, summary: "" } : entry
              )
            }
          : {})
      }
    : journey?.map;

  return {
    ...journey,
    ...(rawStages ? { stages } : {}),
    ...(Array.isArray(journey?.cards) ? { cards } : {}),
    ...(map !== undefined ? { map } : {})
  };
}

async function guardAddedCardTransitions(cards, addedIds, journey, { llm, userText = "", signal } = {}) {
  const items = [];
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    if (!addedIds.has(card?.id)) continue;
    if (!card.transition || typeof card.transition !== "object") continue;
    if (typeof card.transition.summary !== "string" || !card.transition.summary.trim()) continue;
    items.push({
      id: `transition:${i}`,
      text: card.transition.summary,
      refs: [card.id],
      scope: [card.id],
      requireRefs: true,
      maxChars: 90
    });
  }
  if (!items.length) return cards;
  const keptIds = await runAiGuardIds(items, {
    cards,
    userText: typeof userText === "string" ? userText : "",
    labels: journeyPathLabels(journey)
  }, { llm, signal });
  return cards.map((card, i) => {
    if (!addedIds.has(card?.id) || !card.transition || typeof card.transition !== "object") return card;
    if (typeof card.transition.summary !== "string" || !card.transition.summary.trim()) return card;
    if (keptIds.has(`transition:${i}`)) return card;
    return { ...card, transition: { ...card.transition, summary: "" } };
  });
}

async function runSearchBatch(
  queries,
  zhihu,
  executedQueries,
  signal,
  { allowEmptyError = false, hasPriorRaw = false, onStep = null, seenKeys = null, concurrency = SEARCH_CONCURRENCY } = {}
) {
  const activeQueries = [];
  for (const query of queries) {
    if (!query || executedQueries.has(query)) continue;
    executedQueries.add(query);
    activeQueries.push(query);
  }
  const total = activeQueries.length;
  if (!total) return { items: [], hitLimit: false };

  const items = [];
  const keySet = seenKeys ?? new Set();
  let hitLimit = false;
  let limitError = null;
  let fatalError = null;
  let lastError = null;
  let nextIndex = 0;
  let done = 0;

  async function worker() {
    while (!fatalError && !hitLimit && !signal?.aborted) {
      const currentIndex = nextIndex++;
      if (currentIndex >= total) return;
      const query = activeQueries[currentIndex];
      try {
        const batch = await zhihu.search(query, signal);
        if (Array.isArray(batch) && batch.length) {
          items.push(...batch);
          for (const source of normalizeSources(batch)) keySet.add(source.key);
        }
      } catch (error) {
        if (signal?.aborted || error?.code === "ZHIHU_AUTH") {
          fatalError = error;
          return;
        }
        if (error?.code === "ZHIHU_LIMIT") {
          hitLimit = true;
          if (!limitError) limitError = error;
          return;
        }
        lastError = error;
      }
      done++;
      if (onStep && !fatalError && !signal?.aborted) {
        onStep({ done, total, count: keySet.size, query });
      }
    }
  }

  const workerCount = Math.max(1, Math.min(concurrency, total));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (fatalError) throw fatalError;
  if (signal?.aborted) throw signal.reason;
  if (hitLimit && !hasPriorRaw && !items.length && !allowEmptyError && limitError) throw limitError;
  if (!items.length && !hasPriorRaw && !allowEmptyError && lastError) throw lastError;
  return { items, hitLimit };
}

function mergeAssessments(primary, secondary) {
  const merged = [];
  const seen = new Set();
  for (const item of [...primary, ...secondary]) {
    if (typeof item?.key !== "string" || seen.has(item.key)) continue;
    seen.add(item.key);
    merged.push(item);
  }
  return merged;
}

export async function buildJourney(outline, tags, zhihu, llm, progress = () => {}, signal) {
  if (!llm.ready) throw new AppError("MODEL_SETUP", "实时问路正在等待模型配置，可以先看看准备好的路口。", 503);
  const names = [outline.paths.a.name, outline.paths.b.name];
  const initialQueries = buildInitialQueries(outline);
  const executedQueries = new Set();
  const seenSearchKeys = new Set();

  progress({ phase: "searching", done: 0, total: initialQueries.length, count: 0 });
  const initialSearch = await runSearchBatch(initialQueries, zhihu, executedQueries, signal, {
    seenKeys: seenSearchKeys,
    onStep: ({ done, total, count, query }) => {
      progress({ phase: "searching", done, total, count, query });
    }
  });
  let hitZhihuLimit = initialSearch.hitLimit;
  const initialSources = normalizeSources(initialSearch.items);
  const initialCount = initialSources.length;
  let sources = initialCount > 28 ? rankSources(initialSources, {
    title: outline.title, situation: outline.situation ?? "", paths: outline.paths, tags, queries: initialQueries, maxKeep: 28
  }).kept : initialSources;
  progress({ phase: "read", count: initialCount });

  const pushedCardIds = new Set();
  const pushVerifiedCards = (cards) => {
    for (const { conditions, factors, ...card } of cards) {
      if (pushedCardIds.has(card.id)) continue;
      pushedCardIds.add(card.id);
      progress({ phase: "card", card: { ...card, outcome: inferOutcome(card) } });
    }
  };
  if (sources.length) progress({ phase: "extracting", count: sources.length });
  const assessments = await extractExperiences(outline, sources, tags, llm, signal);
  const candidates = collectVerifiedCards(outline, sources, assessments, tags, {
    maxPerPath: Infinity,
    strictQuality: true
  });
  progress({ phase: "first_person", count: candidates.funnel.first_person, excluded: candidates.funnel.excluded });

  if (candidates.cards.length) progress({ phase: "verifying", count: candidates.cards.length });
  let grounded = await verifyExperiencePlacement(outline, sources, assessments, candidates.cards, llm, signal);
  let checked = collectVerifiedCards(outline, sources, grounded, tags, { strictQuality: true });
  pushVerifiedCards(checked.cards);

  const pathStats = Object.fromEntries(["a", "b"].map((path) => {
    const pathCards = checked.cards.filter((card) => card.path === path);
    return [path, {
      count: pathCards.length,
      missingEarly: !pathCards.some((card) => card.stage === 0 || card.stage === 1),
      missingLate: !pathCards.some((card) => card.stage === 2 || card.stage === 3)
    }];
  }));
  const deficitPaths = ["a", "b"].filter((path) =>
    pathStats[path].count < REFILL_MIN_PER_PATH || pathStats[path].missingEarly
  );
  const canUseSearchRefill = !hitZhihuLimit && !zhihu.quotaExhausted;
  const canUseGlobalSearch = typeof zhihu.globalSearch === "function" && !zhihu.globalSearchExhausted;
  const needsRefill = (canUseSearchRefill || canUseGlobalSearch) && !signal?.aborted &&
    (deficitPaths.length > 0 || checked.cards.length < REFILL_MIN_TOTAL);

  if (needsRefill) {
    progress({ phase: "refilling", count: checked.cards.length });
    const targetPaths = deficitPaths.length ? deficitPaths : ["a", "b"];
    const perDeficit = targetPaths.map((path) =>
      buildRefillQueriesForPath(outline, path, executedQueries, pathStats[path])
    );
    const refillQueries = [];
    for (let i = 0; i < 2; i++) {
      for (const group of perDeficit) {
        if (group[i]) refillQueries.push(group[i]);
      }
    }

    const refillRaw = [];
    if (canUseSearchRefill && refillQueries.length) {
      const refillSearch = await runSearchBatch(refillQueries, zhihu, executedQueries, signal, {
        allowEmptyError: true,
        hasPriorRaw: true
      });
      refillRaw.push(...refillSearch.items);
      if (refillSearch.hitLimit) hitZhihuLimit = true;
    }

    const knownKeys = seenSearchKeys;
    let incrementalSources = normalizeSources(refillRaw).filter((source) => !knownKeys.has(source.key));

    // 若补捞增量仍偏少（或站内受限）且全网搜索可用，补充 1-2 次全网搜索，仅纳入 zhihuUrl 通过的知乎结果
    if (
      canUseGlobalSearch &&
      !signal?.aborted &&
      (hitZhihuLimit || incrementalSources.length < targetPaths.length * 6 || (knownKeys.size + incrementalSources.length) < RECOMMEND_SOURCE_THRESHOLD)
    ) {
      const globalQueries = unique(
        targetPaths.map((path) => buildGlobalSearchQueryForPath(outline, path, pathStats[path])).filter(Boolean)
      ).slice(0, 2);
      if (globalQueries.length) {
        const settledGlobal = await Promise.allSettled(
          globalQueries.map((query) => zhihu.globalSearch(query, signal, { count: 10 }))
        );
        if (signal?.aborted) throw signal.reason;
        for (const item of settledGlobal) {
          if (item.status === "fulfilled" && Array.isArray(item.value)) {
            refillRaw.push(...item.value);
          }
        }
        incrementalSources = normalizeSources(refillRaw).filter((source) => !knownKeys.has(source.key));
      }
    }

    // 严格保护 100 次/天的问题发现额度：仅当当前去重源总数 < 20 时才最多调 1 次 recommend 找母问题，并用 search 抓取
    if (!hitZhihuLimit && !zhihu.quotaExhausted && !zhihu.questionDiscoveryExhausted &&
      !signal?.aborted && (knownKeys.size + incrementalSources.length) < RECOMMEND_SOURCE_THRESHOLD &&
      typeof zhihu.recommend === "function") {
      try {
        const recommendQuery = targetPaths.length === 1
          ? `${outline.paths[targetPaths[0]].name} 亲身经历 真实体验`
          : names.join(" 还是 ");
        const questions = await zhihu.recommend(recommendQuery, signal);
        const mother = list(questions).find((question) => zhihuUrl(question?.Url, "question"));
        if (mother) {
          const motherTitle = plainExcerptTitle(mother.Title);
          if (motherTitle && !executedQueries.has(motherTitle)) {
            executedQueries.add(motherTitle);
            refillRaw.push(...await zhihu.search(motherTitle, signal));
            incrementalSources = normalizeSources(refillRaw).filter((source) => !knownKeys.has(source.key));
          }
        }
      } catch (error) {
        if (signal?.aborted) throw error;
      }
    }

    if (incrementalSources.length) {
      try {
        const incAssessments = await extractExperiences(outline, incrementalSources, tags, llm, signal);
        const incCandidates = collectVerifiedCards(
          outline,
          incrementalSources,
          incAssessments,
          tags,
          { maxPerPath: Infinity, strictQuality: true }
        );
        const incGrounded = await verifyExperiencePlacement(
          outline,
          incrementalSources,
          incAssessments,
          incCandidates.cards,
          llm,
          signal
        );
        sources = [...sources, ...incrementalSources];
        for (const { key } of incrementalSources) knownKeys.add(key);
        grounded = mergeAssessments(grounded, incGrounded);
        checked = collectVerifiedCards(outline, sources, grounded, tags, { strictQuality: true });
        pushVerifiedCards(checked.cards);
      } catch (error) {
        if (signal?.aborted || !checked.cards.length) throw error;
      }
    }
  }

  progress({
    phase: "context",
    count: Math.max(0, checked.funnel.first_person - checked.funnel.dropped_no_story),
    dropped: checked.funnel.dropped_no_story
  });
  progress({
    phase: "verified",
    count: checked.funnel.kept,
    dropped: checked.funnel.dropped_mismatch,
    trimmed: checked.funnel.trimmed,
    a: checked.cards.filter((card) => card.path === "a").length
  });
  const finish = (synthesis, groups) => {
    const journey = assembleJourney(outline, sources, grounded, synthesis, tags, undefined, { strictQuality: true, groups });
    journey.funnel.read = seenSearchKeys.size;
    // 首轮排序前的规模，用来区分首轮预筛和后续补捞。
    journey.funnel.pre_filtered = initialCount;
    return journey;
  };
  if (!checked.cards.length) return finish({});

  progress({ phase: "synthesizing", count: checked.cards.length });
  const hasUndated = checked.cards.some((card) => card.stage === UNDATED_STAGE);
  const stageMap = buildStageMap(hasUndated);
  const { graph: synthesisGraph, cards: synthesisCards } = buildGraph({
    outline, cards: checked.cards, sourcesById: indexSourcesByCardId(sources), tags
  });
  const [synthesis, groups] = await Promise.all([llm.json(
    "根据已核对的原话和卡片 id 写中文岔路口经验地图。严格输出以下 JSON 结构示例：" +
    '{"stages":[{"id":1,"narration":"第三人称简短旁白，只概括 id=1 这一阶段的讲述。","from":["answer-101"]}],' +
    '"map":{"a":[{"text":"来自路a亲身讲述的具体提醒或值得提前想清的问题。","from":["answer-101","answer-102"]}],' +
    '"b":[{"text":"来自路b亲身讲述的具体提醒。","from":["answer-201"]}],' +
    '"regrets":[{"path":"b","text":"有过来人明确提到后悔没有更早离开。","from":["answer-202"]}]},' +
    '"graph":{"conditions":[],"factors":[{"id":"因子id","label":"具体变数","cardIds":["answer-101"],"expandQuery":"用于继续找经历的搜词"}]}}。' +
    "强制规则：" +
    "1) stages：id 严格按输入 stageMap 的数字键对应（0=做决定那年，1=第 1 到 2 年，2=第 3 到 4 年，3=5 年以后，4=没提具体年份的讲述），严禁把 id 当作从 1 开始的序号导致时间错位！只为有卡片的 id 写旁白，from 必须是该同一 stage 卡片的 id 数组；写 id=4 时绝不编造年份；旁白 70 字以内，用第三人称，不用「我、我们」，不装成过来人。" +
    "2) map.a 与 map.b：只要该路有至少 1 张卡片，就给出 2 到 3 条具体提醒（每条 18 到 80 字，叙述个体经历里暴露的具体取舍、坑或值得提前核实的细节）。每条 from 必须是 1 到 3 个且全部属于该同一条路的真实卡片 id 数组（原样抄输入里的 id 字段，绝不跨路、绝不编造）。" +
    '3) map.regrets：逐条检查输入卡片原话，只要有卡片明确表达后悔、遗憾或悔意（排除「不后悔」「没后悔」「无遗憾」等否定句），就写进 regrets；path 只能填字符串 "a" 或 "b"（不要写路名），from 填 1 到 3 个该路明确表达后悔的卡片 id 数组。确实没有才留空数组 []。' +
    "4) 严格反统计红线：所有 narration、map.a、map.b、regrets 中严禁出现任何统计、比例或以偏概全词（禁用：%、百分之、多数、大部分、大多数、大多、往往、基本都、通常、常常、几乎都、很多人、是常态、普遍、平均、均值、大概率、概率、比例、占比、一半以上、过半、半数、几成、十有八九、胜率、成功率，也禁止替读者做选择），只说「有过来人提到」「几位讲述者谈到」。" +
    "5) graph.conditions 原样复制输入的条件轴；graph.factors 汇总卡片已核对的变数，仅引用原文支持该变数的卡片 id，并为每项提供一条定向搜索词。",
    {
      paths: outline.paths,
      stageMap,
      conditions: synthesisGraph.conditions,
      cards: synthesisCards.map(({ id, path, stage, text, factors }) => ({ id, path, stage, text, factors }))
    },
    signal
  ), groupJourneyCards(checked.cards, llm, signal)]);
  const journey = finish(synthesis, groups);
  const userText = typeof outline.situation === "string" ? redactPii(outline.situation) : "";
  return await guardJourneyAi(journey, { llm, userText, signal });
}

function laterQueryFocus(quote) {
  const cleaned = plainExcerpt(quote)
    .replace(/[“”"'「」『』《》【】]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  const clauses = cleaned.split(/[。！？!?；;，,]/u).map((part) => part.trim()).filter(Boolean);
  const picked = (clauses.find((part) => Array.from(part).length >= 4) ?? cleaned)
    .replace(/^(?:后来|之后|然后|结果|最后|现在|如今)?(?:我就?|我也|我)?/u, "")
    .trim() || cleaned;
  return Array.from(picked).slice(0, 18).join("").trim();
}

function buildPrimaryExpandQuery(pathName, stepFocus) {
  const cleanPath = cleanSearchTerm(pathName);
  const cleanStep = cleanSearchTerm(stepFocus);
  const suffix = "亲身经历";
  const maxBase = 48 - suffix.length - 1;
  const combinedBase = unique([cleanPath, cleanStep].filter(Boolean)).join(" ");
  const base = Array.from(combinedBase).slice(0, maxBase).join("").trim();
  return cleanSearchTerm([base, suffix].filter(Boolean).join(" "));
}

export function resolveExpansionTarget(journey, request) {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw new AppError("INVALID_INPUT", "请指定要继续深挖的路牌或后来。", 400);
  }
  const from = request.from;
  if (!from || typeof from !== "object" || Array.isArray(from)) {
    throw new AppError("INVALID_INPUT", "请指定要继续深挖的路牌或后来。", 400);
  }
  const pins = list(journey?.tree?.pins);
  const cards = list(journey?.cards);
  const placed = new Set(pins.flatMap((pin) => list(pin?.cardIds)));

  let normalizedFrom;
  let path;
  let stepText;
  let stepFocus;

  if (from.type === "pin") {
    const pinId = typeof from.pinId === "string" ? from.pinId.trim() : "";
    const pin = pinId ? pins.find((item) => item?.id === pinId) : null;
    if (!pin || !["a", "b"].includes(pin.path)) {
      throw new AppError("INVALID_INPUT", "找不到要继续深挖的路牌，请刷新页面后再试。", 400);
    }
    normalizedFrom = { type: "pin", pinId: pin.id };
    path = pin.path;
    stepText = typeof pin.label === "string" ? pin.label.trim() : "";
    stepFocus = stepText;
  } else if (from.type === "later") {
    const cardId = typeof from.cardId === "string" ? from.cardId.trim() : "";
    const card = cardId ? cards.find((item) => item?.id === cardId) : null;
    if (!card || !["a", "b"].includes(card.path) || !placed.has(card.id)) {
      throw new AppError("INVALID_INPUT", "找不到这段经历，请刷新页面后再试。", 400);
    }
    const laterQuote = typeof card.later?.quote === "string" ? card.later.quote.trim() : "";
    if (!laterQuote) {
      throw new AppError("INVALID_INPUT", "这段经历没有写到后来，换一段试试吧。", 400);
    }
    normalizedFrom = { type: "later", cardId: card.id };
    path = card.path;
    stepText = laterQuote;
    stepFocus = laterQueryFocus(laterQuote);
  } else {
    throw new AppError("INVALID_INPUT", "请指定要继续深挖的路牌或后来。", 400);
  }

  let hint = "";
  if (request.hint !== undefined && request.hint !== null) {
    if (typeof request.hint !== "string") {
      throw new AppError("INVALID_INPUT", "补充问题格式不正确。", 400);
    }
    const rawHint = request.hint.trim();
    if (rawHint) {
      enforceRisk(screenRisk(rawHint));
      hint = Array.from(rawHint).slice(0, 300).join("").trim();
    }
  }

  const pathName = journey?.paths?.[path]?.name ?? (typeof journey?.paths?.[path] === "string" ? journey.paths[path] : "");
  const primaryQuery = buildPrimaryExpandQuery(pathName, stepFocus);
  const hintQuery = hint
    ? cleanSearchTerm([cleanSearchTerm(pathName), Array.from(hint).slice(0, 28).join("").trim()].filter(Boolean).join(" "))
    : "";
  const queries = unique([primaryQuery, hintQuery].filter(Boolean));
  for (const query of queries) enforceRisk(screenRisk(query));

  return {
    from: normalizedFrom,
    path,
    step: { type: normalizedFrom.type, text: stepText },
    hint,
    queries
  };
}

export async function expandBranch(journey, request, { zhihu, llm, signal } = {}) {
  signal?.throwIfAborted();
  const target = resolveExpansionTarget(journey, request);
  if (!llm || llm.ready === false) throw new AppError("MODEL_SETUP", "实时问路正在等待模型配置，可以先看看准备好的路口。", 503);
  if (zhihu?.ready === false) throw new AppError("ZHIHU_AUTH", "实时问路正在等待知乎数据连接。", 503);
  if (zhihu?.quotaExhausted) throw new AppError("ZHIHU_LIMIT", "今天问路的人太多了，先看看这几个准备好的路口。", 429);

  const existingCards = list(journey.cards);
  const noneResult = () => {
    if (target.from.type === "later") {
      const nextCards = existingCards.map((card) =>
        card.id === target.from.cardId ? { ...card, laterSearch: "none" } : card
      );
      const nextJourney = { ...journey, cards: nextCards };
      return {
        status: "none",
        addedCards: [],
        tree: journey.tree,
        cards: nextCards,
        graph: journey.graph,
        map: journey.map,
        gaps: journey.gaps,
        journey: nextJourney
      };
    }
    return {
      status: "none",
      addedCards: [],
      tree: journey.tree,
      cards: existingCards,
      graph: journey.graph,
      map: journey.map,
      gaps: journey.gaps,
      journey
    };
  };

  const executedQueries = new Set();
  const { items } = await runSearchBatch(target.queries, zhihu, executedQueries, signal, { allowEmptyError: false });
  const existingIds = new Set(existingCards.map(({ id }) => normalizeCardId(id)));
  const freshSources = normalizeSources(items).filter(({ key }) => !existingIds.has(normalizeCardId(key)));
  if (!freshSources.length) return noneResult();

  const outline = { ...journey, conditions: journey.graph?.conditions ?? journey.conditions };
  const tags = unique([...list(journey.tags), ...existingCards.flatMap((card) => list(card.tags)),
    ...list(outline.conditions).map(({ mappedTag }) => mappedTag)].filter(Boolean));
  const { kept: sources } = rankSources(freshSources, {
    title: journey.title, situation: journey.situation ?? "", paths: journey.paths, tags, queries: target.queries, maxKeep: 12
  });
  if (!sources.length) return noneResult();

  const focus = { type: target.from.type, path: target.path, step: target.step.text };
  const assessments = await extractExperiences(outline, sources, tags, llm, signal, { focus });
  const candidates = collectVerifiedCards(outline, sources, assessments, tags, { maxPerPath: Infinity, strictQuality: true });
  if (!candidates.cards.length) return noneResult();

  const grounded = await verifyExperiencePlacement(
    outline, sources, assessments, candidates.cards, llm, signal, { step: target.step }
  );
  const checked = collectVerifiedCards(outline, sources, grounded, tags, { maxPerPath: Infinity, strictQuality: true });
  const added = checked.cards.filter((card) => card.path === target.path);
  if (!added.length) return noneResult();

  const merged = mergeGraphPatch({
    outline, existingCards, addedCards: added, existingGraph: journey.graph, sourcesById: indexSourcesByCardId(sources), tags
  });
  let mergedCards = omitEmptyTransitions(merged.cards);
  const addedIds = new Set(merged.addedCardIds);
  if (!addedIds.size) return noneResult();

  const userText = typeof journey.situation === "string" ? redactPii(journey.situation) : "";
  mergedCards = await guardAddedCardTransitions(mergedCards, addedIds, journey, { llm, userText, signal });
  if (target.from.type === "later") {
    mergedCards = mergedCards.map((card) =>
      card.id === target.from.cardId && Object.hasOwn(card, "laterSearch")
        ? (({ laterSearch: _laterSearch, ...rest }) => rest)(card)
        : card
    );
  }

  const addedCards = mergedCards.filter(({ id }) => addedIds.has(id));
  const tree = target.from.type === "later"
    ? attachExpansion(journey.tree, target.from, mergedCards, await groupPathCards(target.path, addedCards, llm, signal))
    : attachExpansion(journey.tree, target.from, mergedCards);
  const nextMap = { ...journey.map, transitions: buildMapTransitions(mergedCards) };
  const nextGaps = buildGaps(mergedCards);
  const nextJourney = {
    ...journey,
    cards: mergedCards,
    tree,
    graph: merged.graph,
    map: nextMap,
    gaps: nextGaps
  };
  return {
    status: "grown",
    addedCards,
    tree,
    cards: mergedCards,
    graph: merged.graph,
    map: nextMap,
    gaps: nextGaps,
    journey: nextJourney
  };
}

async function verifyExperiencePlacement(outline, sources, assessments, cards, llm, signal, { step } = {}) {
  if (!cards.length) return assessments;

  const sourcesById = indexSourcesByCardId(sources);
  const batch = cards.map(({ id, text, event, transition }) => {
    const source = sourcesById.get(id);
    return {
      id,
      title: source.title,
      quote: text,
      ...(step ? { event: event?.quote ?? text } : {}),
      ...(transition ? { proposed_transition: transition } : {}),
      excerpt: source.excerpt.slice(0, 1800)
    };
  });
  const chunks = chunkList(batch, VERIFY_BATCH_SIZE);
  const stepInstruction = step
    ? "额外必查（确实走到过这一步）：输入里的 step 是当前深挖的起点（路牌名或前一个人的后来原话）。" +
      "逐张核对卡片的 event 原话能否明确说明作者本人确实走到过 step 这一步；每条必须返回布尔字段 reached_step，" +
      "只有 event 原话能明确说明本人走到过这一步时才填 true，不能说明或不确定一律填 false。"
    : "";
  const reviews = await runBatches(chunks, (part) => llm.json(
    '独立复核知乎引文是否真正属于这两条路之一的亲身经历或一线从业实况。只返回通过核对的项目，示例 JSON ' +
    (step
      ? '{"items":[{"id":"卡片id","path":"a","stage":1,"path_evidence":"原文连续片段","stage_evidence":"原文连续片段或null","transition":null,"reached_step":true}]}。'
      : '{"items":[{"id":"卡片id","path":"a","stage":1,"path_evidence":"原文连续片段","stage_evidence":"原文连续片段或null","transition":null}]}。') +
    "逐条检查 quote 与 excerpt：正文（quote/excerpt）必须证明作者真实走过对应路线，或明确以一线从业者/当事人身份讲述自己在该行业或方向里的真实经历、工作体验、收入成长或取舍。" +
    "严格丢掉（不要放进 items）：媒体人物特稿或第三人称人物传记（如「1992年，某人毕业成为老师，他今年56岁…」）、" +
    "读者来信或网友投稿答疑专栏（如「XX老师：我去年毕业……——署名」「网友投稿/读者来信」）、" +
    "「我身边/我朋友/我同事」或营销合集转述他人、纯开篇导语/广告话术（「作为XX我想说说感受，一文讲透…」无实质内容）、半句话截断无句末标点、纯外行说教、广告卖课、仅有申请意向而未走过的。" +
    "只有明确走上对应路线或正在对应行业一线亲身从业才能取 a 或 b。path_evidence 优先从同一条 excerpt 逐字复制 ≥3 字的连续片段；若正文未重复路名/行业名，可从同一条 title 逐字复制 ≥3 字的连续片段。找不到就丢掉该项。" +
    "时间阶段判断（严格 0-based）：0 是做决定那年/备考起步/刚入职入学不到 1 年，1 是第 1 到 2 年（如工作一两年、研一研二、博一博二、头两年），2 是第 3 到 4 年（如工作三四年、研三或毕业前后），3 是第 5 年以后；‘工作两年’归 1。绝不能用问题 title 或文章发布时间推算阶段。" +
    "若 excerpt 正文明确写了时间阶段（0..3），必须从同一条 excerpt 逐字复制 ≥3 字的连续片段作为 stage_evidence；" +
    "若作者确实是亲身经历或一线从业者，但 excerpt 压根没提具体年份或工龄，请诚实填 stage: 4、stage_evidence: null，绝不编造年份，也不要因此丢掉真实经历。" +
    'transition 独立核对：只有当同一位作者亲身走过一条路后又转向另一条路，才返回 {from,to,summary,from_evidence,to_evidence,evidence}。from 与 to 为不同的 a/b，双端证据分别逐字复制自同一 excerpt；另有覆盖整个改道的 ≥12 字连续原话时可放在 evidence。缺少任一端证据则填 null。' +
    stepInstruction,
    { paths: outline.paths, ...(step ? { step } : {}), cards: part }, signal
  ), signal);

  const reviewed = new Map();
  for (const review of reviews) {
    for (const item of list(review?.items)) {
      if (typeof item?.id === "string" && !reviewed.has(item.id)) reviewed.set(item.id, item);
    }
  }
  const candidatesById = new Map(cards.map((card) => [card.id, card]));
  return assessments.map((item) => {
    if (typeof item?.key !== "string") return item;
    const id = item.key.replace(":", "-");
    const candidate = candidatesById.get(id);
    if (!candidate) return item;
    const accepted = reviewed.get(id);
    const source = sourcesById.get(id);
    const validPath = ["a", "b"].includes(accepted?.path);
    const hasPathEvidence = validPath && Boolean(
      matchVerifiedQuote(source.excerpt, accepted.path_evidence, 3) ||
      matchVerifiedQuote(source.title, accepted.path_evidence, 3)
    );
    if (!hasPathEvidence) return { ...item, stage: null, transition: null };
    if (step && accepted?.reached_step !== true) return { ...item, stage: null, transition: null };

    const rawStage = accepted.stage;
    let finalStage = UNDATED_STAGE;
    if (Number.isInteger(rawStage) && rawStage >= 0 && rawStage < stageNames.length) {
      const hasStageEvidence = Boolean(matchVerifiedQuote(source.excerpt, accepted.stage_evidence, 3));
      finalStage = hasStageEvidence ? rawStage : UNDATED_STAGE;
    }
    const transition = Object.hasOwn(accepted, "transition")
      ? verifyTransition(accepted.transition, source, outline) : candidate.transition;
    return { ...item, path: accepted.path, stage: finalStage, transition };
  });
}

function plainExcerptTitle(title) {
  return safeText(title, 65).replace(/\s*[-－]\s*知乎$/, "");
}
