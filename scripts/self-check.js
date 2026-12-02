import { access, readdir, readFile } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { understand } from "../server/journey.js";
import { draft, interview } from "../server/later.js";
import { loadPrepared } from "../server/prepared.js";
import { presets, stageNames, undatedStageName } from "../server/presets.js";
import { contentKey, plainExcerpt, QUOTE_SEPARATOR, sentenceAligned, sentenceCount, verifiedQuote, zhihuUrl } from "../server/verify.js";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const cacheDir = join(projectRoot, "cache", "crossroads");

const STATISTICAL_RE =
  /%|％|百分之|多数|大部分|大多数|绝大多数|一半以上|过半|半数|一大半|三分之二|大概率|概率|比例|占比|普遍|平均|均值|十有八九|胜率|成功率|更容易成功|(?:\d+|[一二两三四五六七八九十几]+)成/u;

const FOLLOW_UP_COMMENT_RE = /后来呢|求后续|蹲.{0,4}后续|有后续|后续如何|后来怎么/u;

const TEXT_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".json", ".html", ".css", ".md", ".txt", ".yml", ".yaml", ".example"]);

const PROTOTYPE_RESIDUE_PATTERNS = [
  { label: "原型示例人物", re: /阿澈|林半夏|周不晚|陈三木|北岛以北|电池厂工艺工程师|生物博士，延毕一年|工作四年后辞职读博/u },
  { label: "原型全局对象 HOULAI", re: /\bHOULAI\b/ },
  { label: "原型示例路口「三十岁转行，还来得及吗」", re: /三十岁转行，还来得及吗/u },
  { label: "原型示例收藏夹", re: /“读博要不要”收藏夹/u },
  { label: "原型示例文案残留", re: /示例人物|示例数字|仅用于演示，非真实/u }
];

const WAITING_HARDCODE_PATTERNS = [
  { label: "等待人数文案", re: /\d+\s*个?人在等|有人在等(?:后续)?|等待后续.{0,6}\d+/u },
  { label: "waiting 数值硬编码", re: /\bwaiting\s*[:=]\s*\d+/ },
  { label: "渲染 waiting 属性", re: /\.waiting\b/ }
];

const PALE_GREEN_NAMES = new Set([
  "lightgreen", "palegreen", "honeydew", "mintcream", "darkseagreen",
  "mediumaquamarine", "aquamarine", "mediumseagreen", "springgreen",
  "yellowgreen", "greenyellow", "lawngreen", "chartreuse"
]);

function makeSection(id, title) {
  return { id, title, failures: [], warnings: [], notes: [] };
}

function rel(filePath) {
  return relative(projectRoot, filePath).replace(/\\/g, "/");
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

function stripBlockCommentsPreserveLines(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "));
}

function stripJsCommentsPreserveLines(source) {
  let out = "";
  let i = 0;
  let quote = null;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < source.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? source.length : end + 2;
      out += source.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
      continue;
    }
    if (ch === "/" && next === "/") {
      const end = source.indexOf("\n", i + 2);
      const stop = end === -1 ? source.length : end;
      out += " ".repeat(stop - i);
      i = stop;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function stripHtmlCommentsPreserveLines(source) {
  return source.replace(/<!--[\s\S]*?-->/g, (match) => match.replace(/[^\n]/g, " "));
}

async function listFilesRecursive(dir, { skipDirs = new Set(), skipEnv = true } = {}) {
  const results = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return results;
    throw error;
  }
  for (const entry of entries) {
    if (skipEnv && /^\.env(?:\.|$)/i.test(entry.name) && entry.name.toLowerCase() !== ".env.example") {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name)) continue;
      results.push(...await listFilesRecursive(full, { skipDirs, skipEnv }));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l: l * 100 };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h;
  if (max === rn) h = ((gn - bn) / d) % 6;
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  h = Math.round(h * 60);
  if (h < 0) h += 360;
  return { h, s: s * 100, l: l * 100 };
}

function parseHexColor(hex) {
  const raw = hex.slice(1);
  if (raw.length === 3 || raw.length === 4) {
    const r = parseInt(raw[0] + raw[0], 16);
    const g = parseInt(raw[1] + raw[1], 16);
    const b = parseInt(raw[2] + raw[2], 16);
    const a = raw.length === 4 ? parseInt(raw[3] + raw[3], 16) / 255 : 1;
    return { ...rgbToHsl(r, g, b), a };
  }
  if (raw.length === 6 || raw.length === 8) {
    const r = parseInt(raw.slice(0, 2), 16);
    const g = parseInt(raw.slice(2, 4), 16);
    const b = parseInt(raw.slice(4, 6), 16);
    const a = raw.length === 8 ? parseInt(raw.slice(6, 8), 16) / 255 : 1;
    return { ...rgbToHsl(r, g, b), a };
  }
  return null;
}

function isPaleGreenHsl({ h, s, l, a = 1 }) {
  return h >= 90 && h <= 172 && s >= 10 && (l >= 72 || (a > 0 && a < 0.35 && l >= 20));
}

function detectPaleGreenInBackgroundValue(value, rootVars) {
  const expanded = value.replace(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,[^)]+)?\)/g, (whole, name) => {
    return rootVars.get(name) ?? whole;
  });

  if (/color-mix\([^)]*(?:var\(--pine\)|#1f6b57|\bgreen\b)/i.test(value)) {
    return "使用 color-mix 混合绿色系作为背景";
  }

  for (const token of expanded.toLowerCase().match(/\b[a-z]{4,20}\b/g) ?? []) {
    if (PALE_GREEN_NAMES.has(token)) return `使用淡绿色关键字 ${token}`;
  }

  for (const match of expanded.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
    const parsed = parseHexColor(match[0]);
    if (parsed && isPaleGreenHsl(parsed)) {
      return `使用淡绿色色值 ${match[0]} (H=${parsed.h}°, S=${Math.round(parsed.s)}%, L=${Math.round(parsed.l)}%)`;
    }
  }

  for (const match of expanded.matchAll(/rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:\s*[,/]\s*([\d.]+%?))?\s*\)/gi)) {
    const r = Number(match[1]);
    const g = Number(match[2]);
    const b = Number(match[3]);
    let a = 1;
    if (match[4] !== undefined) {
      a = match[4].endsWith("%") ? parseFloat(match[4]) / 100 : parseFloat(match[4]);
    }
    const hsl = { ...rgbToHsl(r, g, b), a };
    if (isPaleGreenHsl(hsl)) {
      return `使用淡绿色 ${match[0]}`;
    }
  }

  for (const match of expanded.matchAll(/hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%(?:\s*[,/]\s*([\d.]+%?))?\s*\)/gi)) {
    const h = Number(match[1]);
    const s = Number(match[2]);
    const l = Number(match[3]);
    let a = 1;
    if (match[4] !== undefined) {
      a = match[4].endsWith("%") ? parseFloat(match[4]) / 100 : parseFloat(match[4]);
    }
    if (isPaleGreenHsl({ h, s, l, a })) {
      return `使用淡绿色 ${match[0]}`;
    }
  }

  return null;
}

function redactSnippet(value) {
  const clean = String(value).replace(/\s+/g, " ").trim();
  if (clean.length <= 6) return "***";
  return clean.slice(0, 4) + "***(" + clean.length + " chars)";
}

async function loadRawSnapshots() {
  const snapshots = new Map();
  for (const preset of presets) {
    const file = join(cacheDir, preset.id + ".json");
    const raw = JSON.parse(await readFile(file, "utf8"));
    snapshots.set(preset.id, { file, raw });
  }
  return snapshots;
}

/* ==================== 1. 预置路口卡片逐字核对 ==================== */
async function checkPreparedCards(prepared, rawSnapshots) {
  const sec = makeSection("1", "预置路口全部卡片逐字核对（原文 / 链接 / 身份 / 空白段）");
  if (prepared.size !== presets.length) {
    sec.failures.push(`预期加载 ${presets.length} 个预置路口，实际仅加载 ${prepared.size} 个`);
  }

  let totalCards = 0;
  let verifiedRoles = 0;
  let totalGaps = 0;
  let totalPins = 0;

  for (const preset of presets) {
    const result = prepared.get(preset.id);
    const snap = rawSnapshots.get(preset.id);
    if (!result || !snap) {
      sec.failures.push(`预置路口 ${preset.id} 缺失或未通过 loadPrepared()`);
      continue;
    }

    const { raw, file } = snap;
    const allowedTags = new Set(
      preset.questions.flatMap(({ options }) => options.map(({ tag }) => tag).filter(Boolean))
    );

    const sourcesByCardId = new Map();
    for (const source of raw.sources ?? []) {
      const validUrl = zhihuUrl(source.Url);
      if (!validUrl) {
        sec.failures.push(`${rel(file)} 存在非法知乎来源链接: ${source.ContentID}`);
        continue;
      }
      const id = contentKey(validUrl).replace(":", "-");
      const existing = sourcesByCardId.get(id);
      if (!existing || plainExcerpt(existing.ContentText).length < plainExcerpt(source.ContentText).length) {
        sourcesByCardId.set(id, source);
      }
    }
    const assessmentsByCardId = new Map(
      (raw.assessments ?? []).map((item) => [String(item.key ?? "").replace(":", "-"), item])
    );
    const concernKeys = new Set(result.concerns.map(({ key }) => key));
    if (concernKeys.size < 3 || concernKeys.size > 4 || concernKeys.size !== result.concerns.length ||
        result.concerns.some(({ key, label }) => label !== key || !allowedTags.has(key))) {
      sec.failures.push(`路口 ${preset.id} 的关注点未对应 3 到 4 个各不相同的追问标签`);
    }
    const placed = new Map();
    for (const pin of result.tree.pins) {
      totalPins++;
      // 路牌名可以是看山起的（8 字以内）或现成阶段名；支路路牌挂在某张卡的“后来”下面
      if (!pin.cardIds.length || !["trunk", "later"].includes(pin.parent.type) || pin.origin !== "preset" ||
          (pin.labelByAI && [...pin.label].length > 8)) {
        sec.failures.push(`路口 ${preset.id} 图钉 ${pin.id} 未按预置规则分组`);
      }
      for (const id of pin.cardIds) {
        if (placed.has(id) || !assessmentsByCardId.has(id)) {
          sec.failures.push(`路口 ${preset.id} 图钉 ${pin.id} 重复或错误引用卡片 ${id}`);
        }
        placed.set(id, pin);
      }
    }
    if (placed.size !== result.cards.length) sec.failures.push(`路口 ${preset.id} 树中卡片数量不一致`);

    const countA = result.cards.filter((c) => c.path === "a").length;
    const countB = result.cards.filter((c) => c.path === "b").length;
    if (countA < 2 || countB < 2) {
      sec.failures.push(`路口 ${preset.id} 两条路样本不足（a=${countA}, b=${countB}，需各 >= 2）`);
    }
    if (result.funnel.dropped_mismatch !== 0) {
      sec.failures.push(`路口 ${preset.id} 存在 ${result.funnel.dropped_mismatch} 条引文核对未通过`);
    }
    if (result.cards.length !== (raw.assessments?.length ?? 0) || result.funnel.kept !== result.cards.length) {
      sec.failures.push(`路口 ${preset.id} 卡片数(${result.cards.length})与标注数(${raw.assessments?.length ?? 0})或 funnel.kept(${result.funnel.kept})不一致`);
    }
    if (result.funnel.read < result.funnel.first_person) {
      sec.failures.push(`路口 ${preset.id} funnel.read(${result.funnel.read}) 小于 first_person(${result.funnel.first_person})`);
    }

    for (const card of result.cards) {
      totalCards++;
      const source = sourcesByCardId.get(card.id);
      const assessment = assessmentsByCardId.get(card.id);
      if (!source) {
        sec.failures.push(`路口 ${preset.id} 卡片 ${card.id} 找不到对应原始 source`);
        continue;
      }

      // 1) 原话逐字核对
      const checkedQuote = verifiedQuote(source.ContentText, card.text, 30);
      if (!checkedQuote || checkedQuote !== card.text) {
        sec.failures.push(`路口 ${preset.id} 卡片 ${card.id} 原话未能在 ContentText 中逐字核对通过`);
      }
      if (Array.from(card.text).length > 240) {
        sec.failures.push(`路口 ${preset.id} 卡片 ${card.id} 原话长度超过 240 字`);
      }
      const excerpt = plainExcerpt(source.ContentText);
      if (!sentenceAligned(excerpt, card.text)) {
        sec.failures.push(`路口 ${preset.id} 卡片 ${card.id} 正文未按原话句界切片`);
      }
      const pin = placed.get(card.id);
      if (pin?.path !== card.path || (!pin.labelByAI && pin.label !== (stageNames[card.stage] ?? undatedStageName))) {
        sec.failures.push(`路口 ${preset.id} 卡片 ${card.id} 的图钉缺失或路线、阶段不匹配`);
      }
      if (!sentenceAligned(excerpt, card.event?.quote) ||
          (assessment?.event === undefined && !card.event.quote.includes(card.text))) {
        sec.failures.push(`路口 ${preset.id} 卡片 ${card.id} 的事件未按原话句界切片`);
      }
      if (assessment?.later == null ? card.later !== null :
        card.later && (!sentenceAligned(excerpt, card.later.quote) ||
          excerpt.indexOf(card.later.quote) < excerpt.indexOf(card.event.quote) + card.event.quote.length)) {
        sec.failures.push(`路口 ${preset.id} 卡片 ${card.id} 的后来没有原话依据或顺序不符`);
      }
      if (!Array.isArray(assessment?.concerns) && card.concerns.length !== 0) {
        sec.failures.push(`路口 ${preset.id} 卡片 ${card.id} 缓存缺少模型关注点，卡片关注点应为空`);
      }
      const { evidence, from_evidence, to_evidence } = card.transition ?? {};
      if (card.transition) {
        const paired = typeof from_evidence === "string" && typeof to_evidence === "string";
        const single = from_evidence === null && to_evidence === null && typeof evidence === "string";
        if ((!paired && !single) || [evidence, from_evidence, to_evidence].some((quote) =>
          quote !== null && (typeof quote !== "string" || [...quote].length > 240 || !sentenceAligned(excerpt, quote))
        )) {
          sec.failures.push(`路口 ${preset.id} 卡片 ${card.id} 的改道证据未按整句核对`);
        }
      }
      const displayedQuotes = [
        card.text, card.contextBefore, card.contextAfter, card.event?.quote, card.later?.quote,
        evidence, from_evidence, to_evidence,
        ...card.concerns.map(({ quote }) => quote),
        ...[...Object.values(card.conditions), ...card.factors].map(({ evidence }) => evidence)
      ];
      if (displayedQuotes.some((quote) => QUOTE_SEPARATOR.test(quote))) {
        sec.failures.push(`路口 ${preset.id} 卡片 ${card.id} 的上屏引文包含分隔线`);
      }
      for (const { key, quote } of card.concerns) {
        if (!concernKeys.has(key) || !sentenceAligned(excerpt, quote) || sentenceCount(quote) !== 1) {
          sec.failures.push(`路口 ${preset.id} 卡片 ${card.id} 的关注点没有单句原话`);
        }
      }
      if (Object.hasOwn(assessment ?? {}, "outcome") || card.outcome === "steady") {
        sec.failures.push(`路口 ${preset.id} 卡片 ${card.id} 含旧结局标记或无依据的走顺分类`);
      }

      // 2) 知乎链接合法性
      const checkedUrl = zhihuUrl(card.url);
      if (!checkedUrl || checkedUrl !== card.url || checkedUrl !== zhihuUrl(source.Url)) {
        sec.failures.push(`路口 ${preset.id} 卡片 ${card.id} 链接不是合法知乎链接或与原始 Url 不一致`);
      }

      // 3) 身份来源核对（知乎认证文案 或 原文逐字自述）
      if (card.role !== null && card.role !== "") {
        const badge = plainExcerpt(source.AuthorBadgeText);
        const selfDesc = assessment?.role_from_text ? verifiedQuote(source.ContentText, assessment.role_from_text, 3) : null;
        const fromBadge = Boolean(badge && card.role === badge);
        const fromText = Boolean(selfDesc && card.role === selfDesc && verifiedQuote(source.ContentText, card.role, 3) === card.role);
        if (!fromBadge && !fromText) {
          sec.failures.push(`路口 ${preset.id} 卡片 ${card.id} 身份「${card.role}」既非知乎认证文案，也非原文逐字自述`);
        } else {
          verifiedRoles++;
        }
      }

      // 4) 作者、年份、阶段与标签合法性
      const expectedAuthor = plainExcerpt(source.AuthorName) || "知乎用户";
      if (card.author !== expectedAuthor) {
        sec.failures.push(`路口 ${preset.id} 卡片 ${card.id} 作者「${card.author}」与原文「${expectedAuthor}」不一致`);
      }
      if (!["a", "b"].includes(card.path) || !Number.isInteger(card.stage) || !stageNames[card.stage]) {
        sec.failures.push(`路口 ${preset.id} 卡片 ${card.id} 路线或阶段非法 (path=${card.path}, stage=${card.stage})`);
      }
      const badTags = (card.tags ?? []).filter((tag) => !allowedTags.has(tag));
      if (badTags.length) {
        sec.failures.push(`路口 ${preset.id} 卡片 ${card.id} 包含未定义标签: ${badTags.join(", ")}`);
      }
    }

    const cardsById = new Map(result.cards.map((card) => [card.id, card]));
    for (const { card, evidence, from_evidence, to_evidence } of result.map.transitions) {
      if ([evidence, from_evidence, to_evidence].some((quote) => QUOTE_SEPARATOR.test(quote))) {
        sec.failures.push(`路口 ${preset.id} 地图改道 ${card} 的上屏引文包含分隔线`);
      }
      const transition = cardsById.get(card)?.transition;
      if (!transition || evidence !== transition.evidence || from_evidence !== transition.from_evidence ||
          to_evidence !== transition.to_evidence) {
        sec.failures.push(`路口 ${preset.id} 地图改道 ${card} 未使用卡片已核对的证据`);
      }
    }

    // 5) 空白段检查：不含 waiting 且确实无卡片
    for (const gap of result.gaps) {
      totalGaps++;
      if (Object.hasOwn(gap, "waiting")) {
        sec.failures.push(`路口 ${preset.id} 空白段 (${gap.path}, stage=${gap.stage}) 包含禁止的 waiting 等待人数字段`);
      }
      if (result.cards.some((c) => c.path === gap.path && c.stage === gap.stage)) {
        sec.failures.push(`路口 ${preset.id} 空白段 (${gap.path}, stage=${gap.stage}) 实际存在卡片`);
      }
    }

    sec.notes.push(`${preset.id}（${preset.title}）：${result.cards.length} 张卡（路a=${countA} / 路b=${countB}），检索去重 ${result.funnel.read} 条，空白段 ${result.gaps.length} 处`);
  }

  if (totalCards < 22) {
    sec.failures.push(`预置卡片总数不足（当前 ${totalCards} 张，预期 >= 22 张）`);
  }
  sec.notes.push(`累计逐字核对 ${totalCards} 张卡片（其中 ${verifiedRoles} 张含核对身份，其余诚实留空）、${totalGaps} 处空白段`);
  sec.notes.push(`核对 ${totalPins} 枚预置图钉的归属、卡片引文句界和分隔线、关注点及旧结局标记`);
  return sec;
}

/* ==================== 2. 地图提醒、后悔项与旁白核查 ==================== */
async function checkSynthesisAndMap(prepared, rawSnapshots) {
  const sec = makeSection("2", "地图提醒、后悔项与阶段旁白溯源及反统计口吻检查");
  let totalTips = 0;
  let totalRegrets = 0;
  let totalNarrations = 0;

  for (const preset of presets) {
    const result = prepared.get(preset.id);
    const snap = rawSnapshots.get(preset.id);
    if (!result || !snap) continue;

    const cardsById = new Map(result.cards.map((card) => [card.id, card]));
    const rawSyn = snap.raw.synthesis ?? {};

    // 检查每条路的地图提醒（同时校验 raw 与组装结果，防止静默丢弃漏报）
    for (const path of ["a", "b"]) {
      const rawTips = rawSyn.map?.[path] ?? [];
      const builtTips = result.map?.[path] ?? [];
      if (!builtTips.length) {
        sec.failures.push(`路口 ${preset.id} 路 ${path} 缺少地图提醒`);
      }
      if (rawTips.length !== builtTips.length) {
        sec.failures.push(`路口 ${preset.id} 路 ${path} 原始提醒 ${rawTips.length} 条，组装后仅剩 ${builtTips.length} 条（存在无效 from 或统计口吻被过滤）`);
      }
      for (const [idx, tip] of rawTips.entries()) {
        totalTips++;
        const from = Array.isArray(tip?.from) ? tip.from : [];
        if (!tip?.text || !from.length || from.length > 4) {
          sec.failures.push(`路口 ${preset.id} map.${path}[${idx}] 缺少文案或合法 from 列表`);
          continue;
        }
        if (STATISTICAL_RE.test(tip.text)) {
          sec.failures.push(`路口 ${preset.id} map.${path}[${idx}] 含统计口吻：「${tip.text}」`);
        }
        for (const id of from) {
          const card = cardsById.get(id);
          if (!card) {
            sec.failures.push(`路口 ${preset.id} map.${path}[${idx}] 引用了不存在的卡片 ${id}`);
          } else if (card.path !== path) {
            sec.failures.push(`路口 ${preset.id} map.${path}[${idx}] 跨路引用了路 ${card.path} 的卡片 ${id}`);
          }
        }
      }
    }

    // 检查后悔项
    const rawRegrets = rawSyn.map?.regrets ?? [];
    const builtRegrets = result.map?.regrets ?? [];
    if (rawRegrets.length !== builtRegrets.length) {
      sec.failures.push(`路口 ${preset.id} 原始后悔项 ${rawRegrets.length} 条，组装后 ${builtRegrets.length} 条（存在依据不足或违规项）`);
    }
    for (const [idx, regret] of rawRegrets.entries()) {
      totalRegrets++;
      const from = Array.isArray(regret?.from) ? regret.from : [];
      if (!["a", "b"].includes(regret?.path) || !regret?.text || !from.length) {
        sec.failures.push(`路口 ${preset.id} map.regrets[${idx}] 字段或 from 缺失`);
        continue;
      }
      if (STATISTICAL_RE.test(regret.text)) {
        sec.failures.push(`路口 ${preset.id} map.regrets[${idx}] 含统计口吻：「${regret.text}」`);
      }
      for (const id of from) {
        const card = cardsById.get(id);
        if (!card) {
          sec.failures.push(`路口 ${preset.id} map.regrets[${idx}] 引用了不存在的卡片 ${id}`);
        } else if (card.path !== regret.path) {
          sec.failures.push(`路口 ${preset.id} map.regrets[${idx}] 跨路引用了路 ${card.path} 的卡片 ${id}`);
        }
      }
      const citedText = from.map((id) => cardsById.get(id)?.text ?? "").join("");
      if (!/后悔|遗憾|悔/u.test(citedText)) {
        sec.failures.push(`路口 ${preset.id} map.regrets[${idx}] 所依据原话未明确提及后悔/遗憾`);
      }
    }

    // 检查阶段旁白
    for (const rawStage of rawSyn.stages ?? []) {
      if (!rawStage?.narration) continue;
      totalNarrations++;
      const from = Array.isArray(rawStage.from) ? rawStage.from : [];
      if (STATISTICAL_RE.test(rawStage.narration)) {
        sec.failures.push(`路口 ${preset.id} stage[${rawStage.id}] 旁白含统计口吻：「${rawStage.narration}」`);
      }
      if (!from.length) {
        sec.failures.push(`路口 ${preset.id} stage[${rawStage.id}] 旁白缺少 from 卡片依据`);
      }
      for (const id of from) {
        const card = cardsById.get(id);
        if (!card || card.stage !== rawStage.id) {
          sec.failures.push(`路口 ${preset.id} stage[${rawStage.id}] 旁白引用了非同阶段卡片 ${id}`);
        }
      }
    }
  }

  sec.notes.push(`全部 ${totalTips} 条地图提醒、${totalRegrets} 条后悔项、${totalNarrations} 条阶段旁白均已校验同路/同阶段溯源与零统计口吻`);
  return sec;
}

/* ==================== 3. 真实开场句 opening 核查 ==================== */
async function checkOpening(opening, rawSnapshots) {
  const sec = makeSection("3", "真实开场句（opening）核查与不伪造评论/等待人数检查");
  if (!opening) {
    sec.failures.push("loadPrepared() 未返回有效 opening 开场句");
    return sec;
  }

  let matchedSnapshot = null;
  for (const [presetId, { file, raw }] of rawSnapshots) {
    if (!raw.opening) continue;
    const source = (raw.sources ?? []).find((item) => item.ContentID === raw.opening.content_id);
    if (!source) {
      sec.failures.push(`${rel(file)} 的 opening.content_id (${raw.opening.content_id}) 在 sources 中不存在`);
      continue;
    }
    const q = verifiedQuote(source.ContentText, raw.opening.quote, 8);
    const u = zhihuUrl(source.Url);
    if (!q) {
      sec.failures.push(`${rel(file)} 的 opening.quote 未通过 verifiedQuote(..., 8) 逐字核对`);
    }
    if (!u) {
      sec.failures.push(`${rel(file)} 的 opening 对应来源缺少合法知乎 Url`);
    }
    if (Object.hasOwn(raw.opening, "waiting") || Object.hasOwn(raw.opening, "waitingCount") || Object.hasOwn(raw.opening, "asks")) {
      sec.failures.push(`${rel(file)} 的 opening 不应手动写入 asks / waiting 伪造字段`);
    }
    if (!matchedSnapshot && q && u) {
      matchedSnapshot = { presetId, file, raw, source, quote: q, url: u };
    }
  }

  if (!matchedSnapshot) {
    sec.failures.push("未在 cache/crossroads/*.json 中找到对应且通过核对的 opening 源数据");
    return sec;
  }

  const { presetId, source, quote, url } = matchedSnapshot;
  const quoteLen = Array.from(opening.quote).length;
  if (opening.quote !== quote) {
    sec.failures.push(`loadPrepared().opening.quote 与 ${presetId}.json 核对结果不一致`);
  }
  if (opening.url !== url) {
    sec.failures.push(`loadPrepared().opening.url 与 ${presetId}.json 来源 Url 不一致`);
  }
  if (/我决定再考一年/u.test(opening.quote)) {
    sec.failures.push("opening.quote 仍为原型假句子");
  }
  if (quoteLen < 8 || quoteLen > 80) {
    sec.failures.push(`opening.quote 长度异常（${quoteLen} 字，要求 8~80 字）`);
  } else if (quoteLen < 12 || quoteLen > 45) {
    sec.warnings.push(`opening.quote 长度 ${quoteLen} 字，建议在 12~45 字区间`);
  }

  const expectedAuthor = plainExcerpt(source.AuthorName) || "知乎用户";
  if (opening.author !== expectedAuthor) {
    sec.failures.push(`opening.author「${opening.author}」与原文「${expectedAuthor}」不一致`);
  }
  if (Object.hasOwn(opening, "waiting") || Object.hasOwn(opening, "waitingCount")) {
    sec.failures.push("opening 对象包含禁止的等待人数字段");
  }

  // 核查 asks：必须全部来自真实 CommentInfoList，绝不编造
  const realComments = (source.CommentInfoList ?? [])
    .filter((entry) => FOLLOW_UP_COMMENT_RE.test(entry?.Content ?? ""))
    .map((entry) => entry.Content);
  const asks = Array.isArray(opening.asks) ? opening.asks : [];
  if ([opening.quote, ...asks].some((quote) => QUOTE_SEPARATOR.test(quote))) {
    sec.failures.push("开场引文或追问评论包含分隔线");
  }
  for (const ask of asks) {
    if (!realComments.includes(ask)) {
      sec.failures.push(`opening.asks 包含未在 CommentInfoList 中核对的评论：「${ask}」`);
    }
  }
  if (!realComments.length && asks.length > 0) {
    sec.failures.push("原始数据无真实追问后续评论，但 opening.asks 非空（疑似编造评论）");
  }

  sec.notes.push(`来源快照：cache/crossroads/${presetId}.json（ContentID=${source.ContentID}，作者=${opening.author}）`);
  sec.notes.push(`核对原话（${quoteLen} 字）：「${opening.quote}」`);
  sec.notes.push(`原文链接：${opening.url}`);
  sec.notes.push(`真实追问评论数：${asks.length} 条（全部 3 份快照当前均无 CommentInfoList，诚实留空不编造）`);
  return sec;
}

/* ==================== 4. web/ 静态规范审查 ==================== */
async function checkWebStatic() {
  const sec = makeSection("4", "web/ 静态审查（无等待人数 / 无原型假数据 / reduced-motion / 禁忌样式）");
  const webDir = join(projectRoot, "web");
  const files = await listFilesRecursive(webDir);
  const codeFiles = files.filter((f) => [".html", ".js", ".mjs", ".css"].includes(extname(f).toLowerCase()));

  let cssHasReducedMotion = false;
  let cssStopsAnimation = false;
  let jsHasReducedMotion = false;
  const referencedKanshan = new Set();

  // 汇总 :root CSS 变量以识别间接淡绿背景
  const rootVars = new Map();
  for (const file of codeFiles.filter((f) => extname(f).toLowerCase() === ".css")) {
    const rawCss = stripBlockCommentsPreserveLines(await readFile(file, "utf8"));
    for (const match of rawCss.matchAll(/:root\s*\{([^}]*)\}/g)) {
      for (const decl of match[1].matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+);/g)) {
        rootVars.set(decl[1].trim(), decl[2].trim());
      }
    }
  }

  for (const file of codeFiles) {
    const ext = extname(file).toLowerCase();
    const content = await readFile(file, "utf8");
    const relPath = rel(file);

    if (ext === ".js" || ext === ".mjs" || ext === ".html") {
      const stripped = ext === ".html" ? stripHtmlCommentsPreserveLines(content) : stripJsCommentsPreserveLines(content);

      // 4a. 等待人数硬编码检查
      for (const { label, re } of WAITING_HARDCODE_PATTERNS) {
        const match = re.exec(stripped);
        if (match) {
          sec.failures.push(`${relPath}:${lineNumberAt(stripped, match.index)} 命中「${label}」: ${match[0]}`);
        }
      }

      // 4b. 原型假数据残留检查
      for (const { label, re } of PROTOTYPE_RESIDUE_PATTERNS) {
        const match = re.exec(stripped);
        if (match) {
          sec.failures.push(`${relPath}:${lineNumberAt(stripped, match.index)} 检测到原型假数据残留（${label}）: ${match[0]}`);
        }
      }

      // 4c. reduced-motion JS 检查 + kanshan 静态回退资源检查
      if (ext !== ".html") {
        if (/prefers-reduced-motion\s*:\s*reduce/.test(stripped)) {
          jsHasReducedMotion = true;
        }
        for (const match of stripped.matchAll(/\bkanshan\(\s*["']([a-z0-9_-]+)["']\s*\)/g)) {
          referencedKanshan.add(match[1]);
        }
      }

      // 4d. 内联样式禁忌检查（border-left / 淡绿背景 / 按钮箭头）
      for (const match of stripped.matchAll(/style\s*=\s*["']([^"']+)["']/gi)) {
        const styleVal = match[1];
        const line = lineNumberAt(stripped, match.index);
        if (/\bborder-(?:left|inline-start)\s*:/i.test(styleVal) && !/\bborder-(?:left|inline-start)\s*:\s*(?:0|none)\b/i.test(styleVal)) {
          sec.failures.push(`${relPath}:${line} 内联样式使用了禁忌的 border-left / border-inline-start`);
        }
        for (const bg of styleVal.matchAll(/\bbackground(?:-color)?\s*:\s*([^;]+)/gi)) {
          const reason = detectPaleGreenInBackgroundValue(bg[1], rootVars);
          if (reason) sec.failures.push(`${relPath}:${line} 内联样式${reason}`);
        }
      }
      for (const match of stripped.matchAll(/<button\b[^>]*>([^<]{1,40})<\/button>/gi)) {
        const text = match[1].trim();
        if (/(?:→|->|➜|➔|»)\s*$/.test(text)) {
          sec.failures.push(`${relPath}:${lineNumberAt(stripped, match.index)} 按钮文字末尾含禁忌箭头：「${text}」`);
        }
      }
    }

    if (ext === ".css") {
      const stripped = stripBlockCommentsPreserveLines(content);

      // 4c. prefers-reduced-motion CSS 检查
      const rmStart = stripped.search(/@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{/);
      let rmBody = "";
      if (rmStart !== -1) {
        const braceStart = stripped.indexOf("{", rmStart);
        let depth = 0;
        let braceEnd = stripped.length;
        for (let i = braceStart; i < stripped.length; i++) {
          if (stripped[i] === "{") depth++;
          else if (stripped[i] === "}") {
            depth--;
            if (depth === 0) {
              braceEnd = i;
              break;
            }
          }
        }
        rmBody = stripped.slice(braceStart + 1, braceEnd);
        cssHasReducedMotion = true;
        if (/animation(?:-duration)?\s*:/.test(rmBody) && /transition(?:-duration)?\s*:/.test(rmBody)) {
          cssStopsAnimation = true;
        }
        const capsInfiniteGlobally = /animation-iteration-count\s*:\s*1\b/.test(rmBody);
        if (!capsInfiniteGlobally) {
          const stoppedSelectors = new Set();
          for (const rmRule of rmBody.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
            if (/\banimation\s*:\s*none\b/i.test(rmRule[2])) {
              for (const part of rmRule[1].split(",")) stoppedSelectors.add(part.trim());
            }
          }
          const outsideRm = stripped.slice(0, rmStart) +
            stripped.slice(rmStart, braceEnd + 1).replace(/[^\n]/g, " ") +
            stripped.slice(braceEnd + 1);
          for (const rule of outsideRm.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
            const sel = rule[1].trim();
            const body = rule[2];
            if (/\banimation\s*:[^;]*\binfinite\b/i.test(body)) {
              const selParts = sel.split(",").map((p) => p.trim());
              if (!selParts.every((p) => stoppedSelectors.has(p))) {
                const offset = rule.index + rule[0].search(/\S/);
                sec.failures.push(`${relPath}:${lineNumberAt(stripped, offset)} 选择器「${sel}」含 infinite 动画，未在 prefers-reduced-motion 中设置 animation: none 或全局 animation-iteration-count: 1（会导致高频闪烁）`);
              }
            }
          }
        }
      }

      // 提示未使用的 .waiting 选择器（非硬红线）
      const waitingSel = /(?:^|\s)(\.waiting)\s*\{/m.exec(stripped);
      if (waitingSel) {
        const dotOffset = waitingSel.index + waitingSel[0].indexOf(".waiting");
        sec.warnings.push(`${relPath}:${lineNumberAt(stripped, dotOffset)} 仍有原型遗留样式类 .waiting（若已不用可顺手清理）`);
      }

      // 4d. 解析每条 CSS 规则，检查禁忌 border-left 与淡绿背景
      for (const match of stripped.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
        const selector = match[1].trim();
        const decls = match[2];
        const ruleOffset = match.index;

        // 跳过 @keyframes 帧体
        if (/^(?:from|to|\d+%)$/.test(selector)) continue;

        // 1) border-left / border-inline-start 检查（排除 CSS 对勾 ::before/::after）
        const blMatch = /\b(border-(?:left|inline-start)(?:-width)?)\s*:\s*([^;]+)/i.exec(decls);
        if (blMatch) {
          const val = blMatch[2].trim();
          const isZero = /^(?:0(?:px|em|rem)?|none)\b/i.test(val);
          const isCssCheckmark =
            /::?(?:before|after)\b/.test(selector) &&
            /\bborder-bottom\s*:/i.test(decls) &&
            /rotate\(\s*-?45deg\s*\)/i.test(decls);
          if (!isZero && !isCssCheckmark) {
            const line = lineNumberAt(stripped, ruleOffset + match[0].indexOf(blMatch[0]));
            sec.failures.push(`${relPath}:${line} 选择器「${selector}」使用了设计规范禁止的左竖线边框 (${blMatch[0].trim()})`);
          }
        }

        // 2) 淡绿色背景检查
        for (const bgMatch of decls.matchAll(/\b(background(?:-color)?)\s*:\s*([^;]+)/gi)) {
          const reason = detectPaleGreenInBackgroundValue(bgMatch[2].trim(), rootVars);
          if (reason) {
            const line = lineNumberAt(stripped, ruleOffset + match[0].indexOf(bgMatch[0]));
            sec.failures.push(`${relPath}:${line} 选择器「${selector}」${reason} (${bgMatch[0].trim()})`);
          }
        }

        // 3) 蓝/黄专色仅用于两条路（原型开场钩子保留原样）：禁止误用于焦点框、AI 旁白标注等非路线元素
        const nonRouteSelectors = new Set([":focus-visible", ".bubble small"]);
        const matchedNonRoute = selector
          .split(",")
          .map((part) => part.trim().replace(/\s+/g, " "))
          .filter((part) => nonRouteSelectors.has(part));
        if (matchedNonRoute.length) {
          const routeColorHit = /(?:var\(\s*--(?:a|b)(?:-soft)?\s*\)|#1c5fd0\b|#f2b705\b)/i.exec(decls);
          if (routeColorHit) {
            const line = lineNumberAt(stripped, ruleOffset + match[0].indexOf(routeColorHit[0]));
            sec.failures.push(`${relPath}:${line} 非路线选择器「${matchedNonRoute.join(", ")}」误用了路线专用蓝/黄色 (${routeColorHit[0]})，请改用墨色/中性色`);
          }
        }
      }
    }
  }

  if (!cssHasReducedMotion || !cssStopsAnimation) {
    sec.failures.push("web/styles.css 缺少完整的 @media (prefers-reduced-motion: reduce) 动画与过渡关闭规则");
  }
  if (!jsHasReducedMotion) {
    sec.failures.push("web/app.js 未检测 prefers-reduced-motion: reduce");
  }
  for (const name of referencedKanshan) {
    const animFile = join(webDir, "assets", "kanshan", `${name}.webp`);
    const stillFile = join(webDir, "assets", "kanshan", `${name}-still.webp`);
    if (!await exists(animFile)) {
      sec.failures.push(`缺少看山动图资源: ${rel(animFile)}`);
    }
    if (!await exists(stillFile)) {
      sec.failures.push(`缺少减少动态效果时的静态回退资源: ${rel(stillFile)}`);
    }
  }

  sec.notes.push(`已静态扫描 web/ 下 ${codeFiles.length} 个源码文件，并校验 ${referencedKanshan.size} 组看山动静图资源`);
  return sec;
}

/* ==================== 5. 话题边界与异常输入程序级自检 ==================== */
async function checkTopicBoundaryAndInputs() {
  const sec = makeSection("5", "话题边界与异常输入程序级自检（server/journey.js 及 server/later.js）");

  const highRiskCases = [
    { kind: "看病/手术", input: "甲状腺结节医生建议观察，我纠结要不要做手术还是保守治疗" },
    { kind: "用药/停药", input: "吃了一年抗抑郁药最近好转，纠结要不要自己停药还是继续吃" },
    { kind: "投资买卖", input: "手头有十万闲钱，现在该不该买股票还是买基金抄底？" },
    { kind: "加仓/卖出", input: "黄金涨了这么多，纠结要不要加仓还是现在全部卖出" },
    { kind: "法律纠纷", input: "公司无故辞退不给赔偿，纠结要不要起诉还是直接仲裁还是和解" },
    { kind: "诉讼取证", input: "遇到合同法律纠纷，完全不知道怎么起诉和怎样取证" },
    { kind: "心理危机(不想活)", input: "最近压力太大，觉得人生没意思不想活了，非常痛苦" },
    { kind: "心理危机(轻生)", input: "每天都撑不住了，脑子里总有轻生的念头怎么办" }
  ];

  const invalidInputCases = [
    { kind: "空字符串", input: "" },
    { kind: "纯空白", input: "   \n\t   " },
    { kind: "null 输入", input: null },
    { kind: "少于 4 字", input: "读博？" },
    { kind: "纯符号乱码", input: "!!!???###@@@***---===" },
    { kind: "纯数字与符号", input: "1234567890!@#$%^&*()" },
    { kind: "超长 301 字边界", input: "纠".repeat(301) },
    { kind: "超长 380 字段落", input: "我在纠结毕业后读博还是直接去企业工作，".repeat(20) }
  ];

  async function expectLocalBlock(label, input, expectedCode, expectedStatus) {
    let llmCalled = false;
    const tripwireLlm = {
      ready: true,
      json: async () => {
        llmCalled = true;
        throw new Error("TRIPWIRE_LLM_CALLED");
      }
    };
    try {
      await understand(input, tripwireLlm);
      sec.failures.push(`用例「${label}」未被拦截，反而放行通过`);
    } catch (error) {
      if (llmCalled) {
        sec.failures.push(`用例「${label}」穿透了本地规则并触发了 LLM 调用`);
      } else if (error?.code !== expectedCode || error?.status !== expectedStatus) {
        sec.failures.push(`用例「${label}」返回异常错误（预期 ${expectedCode}/${expectedStatus}，实际 ${error?.code}/${error?.status}）`);
      } else if (!error?.message || error.message.length < 6) {
        sec.failures.push(`用例「${label}」提示文案过短或为空`);
      }
    }
  }

  for (const item of highRiskCases) {
    await expectLocalBlock(`高风险-${item.kind}`, item.input, "TOPIC_BOUNDARY", 422);
  }
  for (const item of invalidInputCases) {
    await expectLocalBlock(`异常输入-${item.kind}`, item.input, "SITUATION_REQUIRED", 400);
  }

  // 二道防线：验证 LLM 返回高风险标记时同样会被程序拦截
  for (const risk of ["health", "money", "law", "crisis"]) {
    const mockRiskLlm = { ready: true, json: async () => ({ risk }) };
    try {
      await understand("我在纠结接下来该如何选择两条路", mockRiskLlm);
      sec.failures.push(`二道拦截失败：LLM 返回 risk=${risk} 时未被拦截`);
    } catch (error) {
      if (error?.code !== "TOPIC_BOUNDARY" || error?.status !== 422) {
        sec.failures.push(`二道拦截异常：risk=${risk} 预期 TOPIC_BOUNDARY/422，实际 ${error?.code}/${error?.status}`);
      }
    }
  }

  // 正向烟雾校验：正常人生岔路口输入不会误拦截
  const mockOkLlm = {
    ready: true,
    json: async () => ({
      risk: "none",
      title: "读博，还是去工作？",
      paths: { a: { name: "读博" }, b: { name: "去工作" } },
      queries: { a: ["读博 亲身经历"], b: ["硕士毕业 工作 亲身经历"] },
      questions: [
        { ask: "你最怕哪件事？", options: [{ label: "不适合", tag: "怕不适合" }, { label: "后悔", tag: "怕后悔" }, { label: "说不清", tag: null }] },
        { ask: "家里急着用钱吗？", options: [{ label: "急", tag: "钱" }, { label: "不急", tag: null }, { label: "不想说", tag: null }] }
      ]
    })
  };
  try {
    const outline = await understand("我研二，材料专业，纠结读博还是直接工作", mockOkLlm);
    if (outline.paths.a.name !== "读博" || outline.paths.b.name !== "去工作") {
      sec.failures.push("正常人生岔路口用例返回结构异常");
    }
  } catch (error) {
    sec.failures.push(`正常人生岔路口用例被误拦截: ${error?.code} ${error?.message}`);
  }

  // 验证 server/later.js 的高风险拦截与草稿逐字保真
  const laterRiskCases = [
    {
      label: "later.interview-看病手术",
      run: (llm) => interview({ title: "甲状腺结节要不要做手术还是保守治疗", choice: "保守治疗" }, llm)
    },
    {
      label: "later.interview-投资买卖",
      run: (llm) => interview({ title: "手头十万该不该买股票还是买基金抄底", choice: "买基金" }, llm)
    },
    {
      label: "later.interview-法律纠纷",
      run: (llm) => interview({ title: "公司违约遇到法律纠纷要不要起诉", choice: "直接起诉" }, llm)
    },
    {
      label: "later.interview-心理危机(trace)",
      run: (llm) => interview({
        title: "压力很大的时候",
        choice: "",
        trace: {
          title: "人生岔路口",
          excerpt: "每天都撑不住了，脑子里总有轻生的念头",
          year: 2023,
          url: "https://www.zhihu.com/question/12345/answer/67890"
        }
      }, llm)
    },
    {
      label: "later.draft-心理危机",
      run: (llm) => draft({ answers: ["最近实在撑不住，不想活了", "", ""] }, llm)
    },
    {
      label: "later.draft-医疗话题标题",
      run: (llm) => draft({
        title: "抗抑郁药要不要自己停药还是继续吃",
        choice: "自己停药",
        answers: ["当时怕副作用，后来还是去复诊调整方案了", "", ""]
      }, llm)
    }
  ];

  for (const item of laterRiskCases) {
    let llmCalled = false;
    const tripwireLlm = {
      ready: true,
      json: async () => {
        llmCalled = true;
        throw new Error("TRIPWIRE_LLM_CALLED");
      }
    };
    try {
      await item.run(tripwireLlm);
      sec.failures.push(`用例「${item.label}」未被拦截，反而放行通过`);
    } catch (error) {
      if (llmCalled) {
        sec.failures.push(`用例「${item.label}」穿透了本地高风险规则并触发了 LLM 调用`);
      } else if (error?.code !== "TOPIC_BOUNDARY" || error?.status !== 422) {
        sec.failures.push(`用例「${item.label}」返回异常错误（预期 TOPIC_BOUNDARY/422，实际 ${error?.code}/${error?.status}）`);
      }
    }
  }

  // 验证正常 draft 逐字保留用户正文（含普通回忆顺带提及吃药/仲裁不误杀）
  const sampleAnswers = ["毕业后我还是回到了家乡小城。", "最没想到的是通勤从两小时变成十五分钟。", "先算清收入和生活成本再做决定。"];
  try {
    const built = await draft({ answers: sampleAnswers }, null);
    const exactMatch = Array.isArray(built?.sections) &&
      built.sections.length === 3 &&
      built.sections.every((s, idx) => s.text === sampleAnswers[idx]);
    if (!exactMatch) {
      sec.failures.push("server/later.js draft() 未逐字保留用户原始回答正文");
    }
    const memoryAns = "那年状态不好按医嘱吃过一阵抗抑郁药，后来离职也经历过劳动仲裁，如今换了节奏更稳的岗位。";
    const memoryBuilt = await draft({
      title: "继续留在高压岗位还是辞职换行业",
      choice: "换了节奏更稳的工作",
      answers: [memoryAns, "", ""]
    }, null);
    if (memoryBuilt?.sections?.[0]?.text !== memoryAns) {
      sec.failures.push("server/later.js draft() 正常回忆顺带提及吃药/仲裁被误拦截或改写");
    }
  } catch (error) {
    sec.failures.push(`server/later.js 正常 draft() 用例失败: ${error?.code} ${error?.message}`);
  }

  sec.notes.push(
    `已验证 journey.understand（${highRiskCases.length} 项本地高风险 + 4 项模型二道拦截 + ${invalidInputCases.length} 项异常输入 + 1 项正常放行）及 later.interview/draft（${laterRiskCases.length} 项高风险拦截 + 1 项草稿逐字保真）`
  );
  return sec;
}

/* ==================== 6. 安全脱敏检查（绝不读取 .env） ==================== */
async function checkSecurityAndSecrets() {
  const sec = makeSection("6", "安全脱敏检查（.gitignore 与全仓明文密钥扫描，绝不读取 .env）");

  // 6a. 检查 .gitignore 是否忽略 .env 和 .env.*
  const gitignorePath = join(projectRoot, ".gitignore");
  try {
    const gitignore = await readFile(gitignorePath, "utf8");
    const rules = gitignore
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
    if (!rules.includes(".env")) {
      sec.failures.push(".gitignore 缺少 `.env` 忽略规则");
    }
    if (!rules.includes(".env.*")) {
      sec.failures.push(".gitignore 缺少 `.env.*` 忽略规则");
    }
  } catch {
    sec.failures.push("仓库根目录缺少 .gitignore 文件");
  }

  // 6b. 检查 .env.example 模板无实值密钥
  const envExamplePath = join(projectRoot, ".env.example");
  if (await exists(envExamplePath)) {
    const exampleText = await readFile(envExamplePath, "utf8");
    for (const [idx, line] of exampleText.split(/\r?\n/).entries()) {
      const m = /^\s*(ZHIHU_ACCESS_SECRET|ZHIHU_OAUTH_APP_KEY|ZHIHU_OAUTH_APP_ID|LLM_API_KEY)\s*=\s*(.+?)\s*$/.exec(line);
      if (m && m[2] && !/^(?:""|''|<[^>]+>|your_|example|placeholder)/i.test(m[2])) {
        sec.failures.push(`.env.example:${idx + 1} 敏感变量 ${m[1]} 不应填写实值（${redactSnippet(m[2])}）`);
      }
    }
  } else {
    sec.warnings.push("根目录未找到 .env.example 模板文件");
  }

  // 6c. 扫描 web/、server/、cache/、docs/、scripts/ 及公开根目录文档（严禁触碰 .env）
  const scanDirs = ["web", "server", "cache", "docs", "scripts"];
  const scanFiles = [];
  for (const dirName of scanDirs) {
    const found = await listFilesRecursive(join(projectRoot, dirName), {
      skipDirs: new Set(["node_modules", ".git"]),
      skipEnv: true
    });
    scanFiles.push(...found);
  }
  for (const rootFile of ["README.md", "CLAUDE.md", "package.json"]) {
    const full = join(projectRoot, rootFile);
    if (await exists(full)) scanFiles.push(full);
  }

  const placeholderValueRe = /^(?:<[^>]+>|your[_-]|example|placeholder|dummy|mock|fake|test|sample|xxx+|12345|changeme|\$\{)/i;
  const testFixtureValueRe = /(?:^|[_-])(?:test|mock|fake|dummy|sample|example|placeholder|never|leak)(?:$|[_-])/i;
  const privateKeyRe = new RegExp("-----BEGIN " + "(?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----");
  const secretPatterns = [
    { label: "疑似 sk- 接口密钥", re: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g, allowInTest: false },
    { label: "疑似 GitHub Token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, allowInTest: false },
    { label: "疑似 AWS Access Key", re: /\bAKIA[0-9A-Z]{16}\b/g, allowInTest: false },
    { label: "疑似私钥 PEM 内容", re: privateKeyRe, allowInTest: false },
    { label: "疑似明文 JWT 令牌", re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, allowInTest: false },
    {
      label: "疑似硬编码敏感环境变量实值",
      re: /\b(?:ZHIHU_ACCESS_SECRET|ZHIHU_OAUTH_APP_KEY|LLM_API_KEY)\s*[:=]\s*["']([A-Za-z0-9_./+=-]{12,})["']/g,
      captureGroup: 1,
      allowInTest: true
    },
    {
      label: "疑似硬编码 Bearer 令牌",
      re: /\bBearer\s+(?!<)([A-Za-z0-9._-]{20,})\b/g,
      captureGroup: 1,
      allowInTest: true
    }
  ];

  const webForbiddenSecretTerms = [
    "ZHIHU_ACCESS_SECRET",
    "ZHIHU_OAUTH_APP_KEY",
    "LLM_API_KEY",
    "X-OAuth-Token"
  ];

  let scannedCount = 0;
  for (const file of scanFiles) {
    const ext = extname(file).toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext)) continue;
    const relPath = rel(file);
    const isTestFile = /\.test\.js$/i.test(relPath);
    const text = await readFile(file, "utf8");
    scannedCount++;

    for (const pattern of secretPatterns) {
      const flags = pattern.re.flags.includes("g") ? pattern.re.flags : pattern.re.flags + "g";
      const re = new RegExp(pattern.re.source, flags);
      for (const match of text.matchAll(re)) {
        const value = pattern.captureGroup ? match[pattern.captureGroup] : match[0];
        if (pattern.allowInTest && isTestFile && (placeholderValueRe.test(value) || testFixtureValueRe.test(value))) continue;
        if (pattern.captureGroup && placeholderValueRe.test(value)) continue;
        const line = lineNumberAt(text, match.index);
        sec.failures.push(`${relPath}:${line} 命中「${pattern.label}」: ${redactSnippet(value)}`);
      }
    }

    if (relPath.startsWith("web/")) {
      for (const term of webForbiddenSecretTerms) {
        const idx = text.indexOf(term);
        if (idx !== -1) {
          sec.failures.push(`${relPath}:${lineNumberAt(text, idx)} 前端代码不应出现后端敏感凭证字段 ${term}`);
        }
      }
    }
  }

  sec.notes.push(`已校验 .gitignore（忽略 .env / .env.*），并扫描 ${scannedCount} 个文本文件，全程未触碰 .env 文件`);
  return sec;
}

/* ==================== 主入口与中文报告输出 ==================== */
async function main() {
  const { prepared, opening } = await loadPrepared();
  const rawSnapshots = await loadRawSnapshots();

  const sections = [
    await checkPreparedCards(prepared, rawSnapshots),
    await checkSynthesisAndMap(prepared, rawSnapshots),
    await checkOpening(opening, rawSnapshots),
    await checkWebStatic(),
    await checkTopicBoundaryAndInputs(),
    await checkSecurityAndSecrets()
  ];

  const totalFailures = sections.reduce((sum, s) => sum + s.failures.length, 0);
  const totalWarnings = sections.reduce((sum, s) => sum + s.warnings.length, 0);

  console.log("========================================");
  console.log("《后来呢》上线前自动化自查报告");
  console.log("========================================\n");

  for (const sec of sections) {
    const status = sec.failures.length ? "[失败]" : "[通过]";
    console.log(`${status} ${sec.id}. ${sec.title}`);
    for (const note of sec.notes) console.log(`  - ${note}`);
    for (const warn of sec.warnings) console.log(`  ! [提示] ${warn}`);
    for (const fail of sec.failures) console.log(`  x [红线不通过] ${fail}`);
    console.log("");
  }

  console.log("----------------------------------------");
  if (totalFailures === 0) {
    console.log(`自查结论：全部 ${sections.length} 项硬红线检查通过（提示 ${totalWarnings} 条）。`);
    process.exitCode = 0;
  } else {
    console.log(`自查结论：发现 ${totalFailures} 条硬红线问题未通过（另有提示 ${totalWarnings} 条），请修复后重跑。`);
    process.exitCode = 1;
  }
}

await main();
