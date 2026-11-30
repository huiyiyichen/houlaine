// 开发专用样例：把读博路口缓存里的 15 张真实卡片，按 docs/13 4.1 的新结构手工整理。
// 每一句都必须是这张卡来源摘要里的逐字切片，并且从句首到句末；加载时逐条核对，不过就报错。
// 图钉名和归组是人工挑的（模拟模型分组），只用于前端开发，不进正式产品。

const PUNCT = /[。！？!?…；;~～]/u;
const SPACE = /\s/u;

// 空白左边是句末标点或分隔线时算句界；左边是汉字或右引号括号时，紧挨的 3 个字里不能有否定字，右边也不能是英文字母或数字。
// 同一种分隔符号连续 3 个以上就是分隔线，分隔线之后算新句子。
const SEPARATOR_RUN = /([-=_*·—－])\1\1$/u;

function boundaryAt(text, i) {
  const ch = text[i] ?? "";
  if (PUNCT.test(ch)) return true;
  if (SEPARATOR_RUN.test(text.slice(0, i + 1))) return true;
  if (!SPACE.test(ch)) return false;
  let l = i - 1;
  while (l >= 0 && SPACE.test(text[l])) l--;
  let r = i + 1;
  while (r < text.length && SPACE.test(text[r])) r++;
  const left = text[l] ?? "";
  if (PUNCT.test(left) || SEPARATOR_RUN.test(text.slice(0, l + 1))) return true;
  const near = text.slice(0, l + 1).slice(-3);
  const leftOk = (/\p{Script=Han}/u.test(left) || /[”’」』）)】》]/u.test(left)) && !/[不没未别无非勿莫]/u.test(near);
  return leftOk && !/[A-Za-z0-9]/.test(text[r] ?? "");
}

// docs/13 4.2 的引文边界规则（参考实现；正式实现在 server/verify.js，由 BE-1 完成）。
export function sentenceAligned(excerpt, quote) {
  if (!quote) return false;
  for (let i = excerpt.indexOf(quote); i !== -1; i = excerpt.indexOf(quote, i + 1)) {
    const end = i + quote.length;
    const startOk = i === 0 || boundaryAt(excerpt, i - 1);
    const endOk = end === excerpt.length || boundaryAt(excerpt, end - 1) || boundaryAt(excerpt, end);
    if (startOk && endOk) return true;
  }
  return false;
}

export const CONCERNS = [
  { key: "money", label: "钱" },
  { key: "advisor", label: "导师" },
  { key: "fit", label: "怕不适合" },
  { key: "regret", label: "怕后悔" }
];

const c = (key, quote) => ({ key, quote });

// key 是卡片 id
export const CARD_SPEC = {
  "answer-38606421868": { // 汤圆子
    event: "我博二退学参加工作才知道。",
    later: "原来老板是有人管着的，遇到不合理的事儿劳动监察大队真管啊！",
    concerns: [c("money", "原来我不止值两千二，原来我也是有价值的！")]
  },
  "answer-5039888346": { // 仙女医生想躺平
    event: "我三年前硕士毕业，当时铁了心不读博，一毕业就进了三甲医院当牛马。",
    later: "硕士在我们这种科室现在就是最底层了，干最累的活，拿最少的钱，编制不给，晋升轮不上，愿意干就干，不干有的是人干。",
    concerns: [c("money", "硕士在我们这种科室现在就是最底层了，干最累的活，拿最少的钱，编制不给，晋升轮不上，愿意干就干，不干有的是人干。")]
  },
  "answer-98507822942": { // 混吃等死咸鱼木木
    event: "首先，我选了一个看起来很新，很交叉学科，很有意思的领域的题目，虽然我博导也劝过我，不过我头铁，坚持着没有换。",
    later: "结果就是博三快结束的时候，博士论文都写完了，结果小论文一篇都发不出来，期刊编辑拒稿的理由基本都是“找不到合适的审稿人”，最后硬生生整到博四结束的那个暑假才发表出来，然后第五年上半年跑路，总共读了四年半。",
    concerns: [c("advisor", "首先，我选了一个看起来很新，很交叉学科，很有意思的领域的题目，虽然我博导也劝过我，不过我头铁，坚持着没有换。")]
  },
  "article-140535484": { // 角落里
    event: "当时读硕士是保送的，还可以直博，导师也很器重，但不知道当时怎么想的，一门心思想毕业，不想读博。",
    later: "所以就这样进入了社会 但现在我又很后悔，主要是工作没有达到自己的要求吧，浑浑噩噩，没什么拼劲。",
    concerns: [
      c("advisor", "当时读硕士是保送的，还可以直博，导师也很器重，但不知道当时怎么想的，一门心思想毕业，不想读博。"),
      c("regret", "但现在我又很后悔，主要是工作没有达到自己的要求吧，浑浑噩噩，没什么拼劲。")
    ]
  },
  "answer-2938121080": { // 周波
    event: "目前33，没读博挺后悔的。",
    later: null,
    concerns: [c("regret", "目前33，没读博挺后悔的。")]
  },
  "answer-3569027654": { // 米果果米
    event: "但是最后在百般犹豫之下我还是退出了硕博连读，有对毕不了业的恐惧，也有对年龄的焦虑，有对目前学校水平的不信任，有对自己抗压能力的不自信，本着保守安全的考虑还是选择了走向工作岗位。",
    later: "但实际工作之后并不开心，看到男朋友博士毕业入职高校还是挺羡慕的。",
    concerns: [c("fit", "但是最后在百般犹豫之下我还是退出了硕博连读，有对毕不了业的恐惧，也有对年龄的焦虑，有对目前学校水平的不信任，有对自己抗压能力的不自信，本着保守安全的考虑还是选择了走向工作岗位。")]
  },
  "article-1917231790097137936": { // coooool
    event: "看着父母辛苦地做着苦力活，我很后悔自己读博。",
    later: null,
    concerns: [
      c("regret", "看着父母辛苦地做着苦力活，我很后悔自己读博。"),
      c("money", "也许我早点打工，家里会有所不同。")
    ]
  },
  "answer-2169547849": { // 很菜的鸟
    event: "最近两年的遭遇彻彻底底地打醒了我，我就不是读博的料，可能我写代码是有一套，但是在科研上真的是一点idea都没有，面对愈发内卷的人工智能领域，我更是无力回天。",
    later: "明年眼看就要毕业了，现在手头上基本上什么offer都没有，没办法，就这履历谁要啊。",
    concerns: [c("fit", "最近两年的遭遇彻彻底底地打醒了我，我就不是读博的料，可能我写代码是有一套，但是在科研上真的是一点idea都没有，面对愈发内卷的人工智能领域，我更是无力回天。")]
  },
  "answer-2459451820": { // 啊啦啦
    event: "研二硕博连读失败，家里也在那年出事，转变态度不想读博只想最低标准毕业回家工作。",
    later: "工作两年后辞职读博，现在博二。",
    concerns: []
  },
  "article-265450867": { // 知乎用户
    event: "在完成硕士学业以后，我不顾身边人的反对，毅然决然的放弃了继续读博的机会，选择离开。",
    later: "放弃的那一刻最容易，而接下来要面对的却比坚持下去更难。",
    concerns: []
  },
  "answer-1452553288": { // 文史著作郎
    event: "所以，当时也没有再继续读，就选择了工作。",
    later: "就我个人来讲，工作之后才发现，研究生学历，即使是名牌985的研究生学历，在社会上仍然不能随心所欲地选择你喜欢的职业和公司，竞争的压力仍然存在，而且不小。",
    concerns: [c("regret", "现在为什么后悔了呢？")]
  },
  "answer-2099269123393983265": { // 嗯嗯
    event: "就这样，我继续回到这个学校读博。",
    later: "可惜，三年前的我哪知道以后会卷成这样，至于文章更是一篇没有。",
    concerns: []
  },
  "answer-2054183918853788008": { // clausius
    event: "2021年下半年，因为一篇paper投了半年仍未接收，我的焦虑直接转化成了身体上的斑秃和失眠。",
    later: "当时我正回复第三轮审稿意见，发烧三四天都硬扛着没去医院，直到凌晨一点多体温烧到41.3℃，我独自打车去急诊。",
    concerns: []
  },
  "answer-1972321391626940673": { // 夏庆
    event: "开始读博一个学期就想到了退学，然后再纠结了一个学期就退学了。",
    later: "当年一起读书的同学大部分当了教授，还有一个成为杰青，但我并不后悔当初退学的决定。",
    concerns: [c("regret", "当年一起读书的同学大部分当了教授，还有一个成为杰青，但我并不后悔当初退学的决定。")]
  },
  "article-2101690060118701531": { // 带娃读博日记本
    event: "这一年无数次后悔来读博士，很多个夜晚在崩溃再自愈中度过。",
    later: "现在我在努力的调整自己的情绪，希望从压抑的情绪中走出来。",
    concerns: [c("regret", "这一年无数次后悔来读博士，很多个夜晚在崩溃再自愈中度过。")]
  }
};

const trunk = { type: "trunk" };
const after = (cardId) => ({ type: "later", cardId });
const pin = (id, path, label, parent, cardIds) => ({ id, path, label, parent, cardIds });

// 三层示例：回去读博 → 文章发不出来 → 身心扛不住
export const PINS = [
  pin("pin-a-return", "a", "回去读博", trunk, ["answer-2459451820", "answer-2099269123393983265"]),
  pin("pin-a-paper", "a", "论文发不出", after("answer-2099269123393983265"), ["answer-2054183918853788008", "answer-98507822942"]),
  pin("pin-a-body", "a", "身心扛不住", after("answer-2054183918853788008"), ["article-2101690060118701531"]),
  pin("pin-a-regret", "a", "读得后悔了", trunk, ["article-1917231790097137936"]),
  pin("pin-a-fit", "a", "怀疑不适合", trunk, ["answer-2169547849"]),
  pin("pin-b-give-up", "b", "放弃直博", trunk, ["article-140535484", "answer-3569027654", "article-265450867"]),
  pin("pin-b-gap", "b", "工作后的落差", after("answer-3569027654"), ["answer-1452553288", "answer-2938121080"]),
  pin("pin-b-quit", "b", "读到一半退学", trunk, ["answer-1972321391626940673", "answer-38606421868"]),
  pin("pin-b-hospital", "b", "硕士毕业就工作", trunk, ["answer-5039888346"])
];

const urlKey = (url) => String(url).split("?")[0];

export function applyPhdFixture(journey, excerptByUrl) {
  const fail = (msg) => { throw new Error("样例数据核对失败：" + msg); };
  const cards = journey.cards.map((card) => {
    const spec = CARD_SPEC[card.id] ?? fail("缺少卡片 " + card.id);
    const excerpt = excerptByUrl.get(urlKey(card.url)) ?? fail("找不到摘要 " + card.id);
    const check = (q, where) => sentenceAligned(excerpt, q) || fail(`${card.id} ${where} 不是整句原话：${q.slice(0, 16)}`);
    check(spec.event, "event");
    if (spec.later) {
      check(spec.later, "later");
      if (excerpt.indexOf(spec.later) < excerpt.indexOf(spec.event) + spec.event.length) fail(card.id + " later 不在 event 之后");
    }
    spec.concerns.forEach(({ quote }) => check(quote, "concern"));
    return { ...card, event: { quote: spec.event }, later: spec.later ? { quote: spec.later } : null, concerns: spec.concerns };
  });

  const byId = new Map(cards.map((card) => [card.id, card]));
  const placed = new Set();
  for (const p of PINS) {
    if (!p.cardIds.length) fail("空图钉 " + p.id);
    if ([...p.label].length > 8) fail("图钉名超过 8 字 " + p.id);
    if (p.parent.type === "later") {
      const parent = byId.get(p.parent.cardId) ?? fail("父卡不存在 " + p.id);
      if (!parent.later) fail("父卡没有 later " + p.id);
      if (parent.path !== p.path || p.cardIds.includes(parent.id)) fail("父卡跨路或在子图钉里 " + p.id);
    }
    for (const id of p.cardIds) {
      const card = byId.get(id) ?? fail("图钉引用了不存在的卡 " + id);
      if (card.path !== p.path || placed.has(id)) fail("跨路或重复放置 " + id);
      placed.add(id);
    }
  }
  if (placed.size !== cards.length) fail("有卡片没放进任何图钉");

  const pins = PINS.map((p) => ({ ...p, labelByAI: true, origin: "preset" }));
  const switches = cards.filter((card) => card.transition).map((card) => ({ cardId: card.id }));
  return { ...journey, cards, concerns: CONCERNS, tree: { pins, switches } };
}

// 模拟旧缓存（没有 event/later）的兜底：按阶段名分组。
export function applyStageFallback(journey, stageNames, undatedStageName) {
  const cards = journey.cards.map((card) => ({ ...card, event: { quote: card.text }, later: null, concerns: [] }));
  const groups = new Map();
  for (const card of cards) {
    const label = stageNames[card.stage] ?? undatedStageName;
    const key = `${card.path}:${card.stage ?? "x"}`;
    if (!groups.has(key)) groups.set(key, pin(`pin-${card.path}-s${card.stage ?? "x"}`, card.path, label, trunk, []));
    groups.get(key).cardIds.push(card.id);
  }
  const pins = [...groups.values()].map((p) => ({ ...p, labelByAI: false, origin: "preset" }));
  const switches = cards.filter((card) => card.transition).map((card) => ({ cardId: card.id }));
  return { ...journey, cards, concerns: [], tree: { pins, switches } };
}
