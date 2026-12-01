import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { checkAiText, guardAi, statistical } from "./ai-check.js";

const original = "但我并不后悔当初退学的决定。";
const cardA = { id: "a", author: "林小雨", text: `离开以后我回了老家。${original}` };
const cardB = { id: "b", author: "周青竹", text: "在城里工作期间改行了。" };
const ctx = { cards: [cardA, cardB], userText: "我正在考虑退学。" };
const item = (text, options = {}) => ({ id: "note", text, refs: ["a"], ...options });
const reviewRow = (id, verdict = "supported") => ({ id, verdict });

function rejects(text, reason, options, context = ctx) {
  const result = checkAiText(item(text, options), context);
  assert.equal(result.ok, false, text);
  if (reason) assert.match(result.problems.join("\n"), reason, text);
  return result;
}

function accepts(text, options, context = ctx) {
  assert.deepEqual(checkAiText(item(text, options), context), { ok: true, problems: [] }, text);
}

test("工单返工1：必须通过的句子逐句放行", () => {
  const linyuan = { id: "linyuan", author: "林远", text: "读博换过方向，后来还是顺利毕业了。" };
  const shenmo = { id: "shenmo", author: "沈默", text: "我当时无视家里的要求去了电池厂，进厂初期很累。" };
  const boardCard = { id: "board", author: "林小雨", text: "我负责更新成功率看板。" };
  const shortCard = { id: "short", author: "林小雨", text: "我不后悔。" };
  const workCard = { id: "work", author: "林小雨", text: "我2021年换过工作，2023年又换了一回。" };
  const xiaoyu = { id: "xiaoyu", author: "小雨", text: "我在另一个城市工作。" };

  const baseCtx = { cards: [linyuan, shenmo], userText: "我正在犹豫读博还是工作。" };
  const ignoreReqCtx = { cards: [linyuan, shenmo], userText: "我经常忽略学院发的各种要求。" };
  const subNameCtx = { cards: [cardA, xiaoyu], userText: "" };

  assert.equal(checkAiText({ id: "p1", text: "林远换方向那阵子，很多人会陷入自我怀疑。", refs: ["linyuan"] }, baseCtx).ok, true, "期望放行：自我怀疑");
  assert.equal(checkAiText({ id: "p2", text: "从林远这段看，我们能看到导师风格很要紧。", refs: ["linyuan"] }, baseCtx).ok, true, "期望放行：我们能看到");
  assert.equal(checkAiText({ id: "p3", text: "我问读博这边一句：换方向的代价谁来扛？", refs: ["linyuan"] }, baseCtx).ok, true, "期望放行：我问读博这边一句");
  assert.equal(checkAiText({ id: "p4", text: "我的理由是林远换过方向还能毕业。", refs: ["linyuan"] }, baseCtx).ok, true, "期望放行：我的理由是");
  assert.equal(checkAiText({ id: "p5", text: "建议先约在读的师兄聊一次。", refs: [], requireRefs: false }, baseCtx).ok, true, "期望放行：聊一次(requireRefs:false)");
  assert.equal(checkAiText({ id: "p6", text: "导师有一天突然让换方向，这种情况要有心理准备。", refs: ["linyuan"] }, baseCtx).ok, true, "期望放行：有一天");
  assert.equal(checkAiText({ id: "p7", text: "如果两年内看不到课题进展，就反过来。", refs: [], requireRefs: false }, baseCtx).ok, true, "期望放行：假设门槛(requireRefs:false)");
  assert.equal(checkAiText({ id: "p8", text: "沈默去电池厂后第一年很累。", refs: ["shenmo"] }, baseCtx).ok, true, "期望放行：序数第一年+原话含无视要求");
  assert.equal(checkAiText({ id: "p9", text: "读博这条路更看重导师。", refs: ["linyuan"] }, ignoreReqCtx).ok, true, "期望放行：userText含忽略要求");
  assert.equal(checkAiText({ id: "p10", text: "他说读博期间 don’t panic 很重要。", refs: ["linyuan"] }, baseCtx).ok, true, "期望放行：英文撇号don’t");
  assert.equal(checkAiText({ id: "p11", text: "按你说的，我会把这两条路分开看。", refs: ["linyuan"] }, baseCtx).ok, true, "期望放行：我会把…分开看");
  assert.equal(checkAiText({ id: "p12", text: "我理解你为什么犹豫。", refs: ["linyuan"] }, baseCtx).ok, true, "期望放行：我理解");
  assert.equal(checkAiText({ id: "p13", text: "我不建议现在就辞职。", refs: [], requireRefs: false }, baseCtx).ok, true, "期望放行：我不建议");
  assert.equal(checkAiText({ id: "p14", text: "可以问问导师，能不能把活儿平均分给组里的人。", refs: [], requireRefs: false }, baseCtx).ok, true, "期望放行：平均分给");
  assert.equal(checkAiText({ id: "p15", text: "林小雨说：“我负责更新成功率看板。”", refs: ["board"] }, { cards: [boardCard], userText: "" }).ok, true, "期望放行：已核对长引文含我和成功率");
  assert.equal(checkAiText({ id: "p16", text: "千万别急着辞职，先和家里人一块儿商量。", refs: [], requireRefs: false }, baseCtx).ok, true, "期望放行：千万别与一块儿");
  assert.equal(checkAiText({ id: "p17", text: "你想休学几个月？", refs: [], requireRefs: false }, baseCtx).ok, true, "期望放行：模糊量几个月");
  assert.equal(checkAiText({ id: "p18", text: "林小雨只回了一句「我不后悔」。", refs: ["short"] }, { cards: [shortCard], userText: "" }).ok, true, "期望放行：逐字短引文我不后悔");
  assert.equal(checkAiText({ id: "p19", text: "她在2021、2023年都换过工作。", refs: ["work"] }, { cards: [workCard], userText: "" }).ok, true, "期望放行：并列年份2021、2023年");
  assert.equal(checkAiText({ id: "p20", text: "可以先查一查家附近的‘社区就业服务’。", refs: [], requireRefs: false }, baseCtx).ok, true, "期望放行：弯单引号不算引文");
  assert.equal(checkAiText({ id: "p21", text: "林小雨回了老家。", refs: ["a"] }, subNameCtx).ok, true, "期望放行：依据作者名林小雨覆盖小雨");
});

test("工单返工1：必须拦住的句子逐句拦下", () => {
  const linyuan = { id: "linyuan", author: "林远", text: "读博换过方向，发了两篇论文后还是顺利毕业了。" };
  const shenmo = { id: "shenmo", author: "沈默", text: "后来进厂加班很狠，也发过论文。" };
  const threeMonthsCard = { id: "m3", author: "林小雨", text: "退学手续折腾了三个月。" };
  const marchCard = { id: "mar", author: "林小雨", text: "三月办完了退学手续。" };
  const baseCtx = { cards: [linyuan, shenmo], userText: "" };

  assert.equal(checkAiText({ id: "b1", text: "林远读博花了五年。", refs: ["linyuan"] }, baseCtx).ok, false, "期望拦下：无依据的五年");
  assert.equal(checkAiText({ id: "b2", text: "我当年读博也换过方向。", refs: ["linyuan"] }, baseCtx).ok, false, "期望拦下：第一人称亲历");
  assert.equal(checkAiText({ id: "b3", text: "读博的人大部分都能按时毕业。", refs: ["linyuan"] }, baseCtx).ok, false, "期望拦下：统计口吻大部分");
  assert.equal(checkAiText({ id: "b4", text: "读博的人十个人里有八个能按时毕业。", refs: ["linyuan"] }, baseCtx).ok, false, "期望拦下：统计句式十个人里有八个");
  assert.equal(checkAiText({ id: "b5", text: "沈默发了两篇论文顺利毕业。", refs: ["linyuan"] }, baseCtx).ok, false, "期望拦下：未列入refs的作者沈默");
  assert.equal(checkAiText({ id: "b6", text: "沈默第一年加班很狠。", refs: ["linyuan"], scope: ["linyuan"] }, baseCtx).ok, false, "期望拦下：超出scope的作者沈默");
  assert.equal(checkAiText({ id: "b7", text: "林远说“读博是我做过最后悔的决定”。", refs: ["linyuan"] }, baseCtx).ok, false, "期望拦下：编造长引文");
  assert.equal(checkAiText({ id: "b8", text: "林小雨三月办完了退学。", refs: ["m3"] }, { cards: [threeMonthsCard], userText: "" }).ok, false, "期望拦下：三月不能由三个月作证");
  assert.equal(checkAiText({ id: "b9", text: "林小雨花了3个月才办完退学。", refs: ["mar"] }, { cards: [marchCard], userText: "" }).ok, false, "期望拦下：3个月不能由三月作证");
});

test("工单返工2：必须放行清单（36句逐句断言，确认无第一人称误拦）", () => {
  const linyuan = { id: "linyuan", author: "林远", text: "读博换过方向，后来还是顺利毕业了。" };
  const shenmo = { id: "shenmo", author: "沈默", text: "沈默第一年加班很狠。" };
  const shenmoFee = { id: "shenmo-fee", author: "沈默", text: "办手续花了1500元。" };
  const passCtx = { cards: [linyuan, shenmo, shenmoFee], userText: "" };

  const expectAllowNoFirstPerson = (id, text, options = { refs: ["linyuan"] }) => {
    const res = checkAiText({ id, text, ...options }, passCtx);
    assert.equal(res.problems.some((p) => /第一人称/u.test(p)), false, `期望放行（不应命中第一人称）：${text}`);
    assert.equal(res.ok, true, `期望放行：${text}，实际问题：${res.problems.join("；")}`);
  };

  expectAllowNoFirstPerson("r2p01", "我承认这点：林远的经历只能说明他那位导师。");
  expectAllowNoFirstPerson("r2p02", "我得承认，这条路对导师依赖很大。");
  expectAllowNoFirstPerson("r2p03", "我不否认读博更看运气。");
  expectAllowNoFirstPerson("r2p04", "这点我接受，换个组未必一样。");
  expectAllowNoFirstPerson("r2p05", "我仍然认为读博这条路走得通。");
  expectAllowNoFirstPerson("r2p06", "我依然觉得要先打听导师。");
  expectAllowNoFirstPerson("r2p07", "我还是认为先问清楚再说。");
  expectAllowNoFirstPerson("r2p08", "我不同意只看这一位。");
  expectAllowNoFirstPerson("r2p09", "我知道你担心导师不管。");
  expectAllowNoFirstPerson("r2p10", "我能理解这种担心。");
  expectAllowNoFirstPerson("r2p11", "我感觉关键还是导师。");
  expectAllowNoFirstPerson("r2p12", "我担心的是课题没人带。");
  expectAllowNoFirstPerson("r2p13", "我先说结论：先打听导师。");
  expectAllowNoFirstPerson("r2p14", "我直说吧，这条路看导师。");
  expectAllowNoFirstPerson("r2p15", "我想强调一点：导师风格差别很大。");
  expectAllowNoFirstPerson("r2p16", "我支持先打听清楚。");
  expectAllowNoFirstPerson("r2p17", "我没法替你打这个包票。");
  expectAllowNoFirstPerson("r2p18", "我不能保证你遇到同样的导师。");
  expectAllowNoFirstPerson("r2p19", "我无法替你做决定。");
  expectAllowNoFirstPerson("r2p20", "我看了这几位的经历，导师是关键。");
  expectAllowNoFirstPerson("r2p21", "我从这几位身上看到的是，导师影响很大。");
  expectAllowNoFirstPerson("r2p22", "我给的建议是先问师兄。");
  expectAllowNoFirstPerson("r2p23", "在我看来，先打听导师更要紧。");
  expectAllowNoFirstPerson("r2p24", "依我看，先别急着定。");
  expectAllowNoFirstPerson("r2p25", "我补充一点：林远那位导师是放手型。");
  expectAllowNoFirstPerson("r2p26", "我反过来问一句：要是导师常年不管呢？");
  expectAllowNoFirstPerson("r2p27", "我建议先问清楚再决定。");
  expectAllowNoFirstPerson("r2p28", "我会优先看导师风格。");
  expectAllowNoFirstPerson("r2p29", "对此我保留意见。");
  expectAllowNoFirstPerson("r2p30", "我想知道你能不能接受自己摸索。");
  expectAllowNoFirstPerson("r2p31", "如果要尽快有收入，我选工作。");
  expectAllowNoFirstPerson("r2p32", "我想请问：你更想避开哪种风险？");
  expectAllowNoFirstPerson("r2p33", "我想确认一下：你现在最在意的是收入还是时间？");
  assert.equal(checkAiText({ id: "r2p34", text: "这两位里有一位换过研究方向。", refs: ["linyuan"] }, passCtx).ok, true, "期望放行：指着页面上这两位");
  assert.equal(checkAiText({ id: "r2p35", text: "沈默头一年很累。", refs: ["shenmo"] }, passCtx).ok, true, "期望放行：头一年按序数跳过");
  assert.equal(checkAiText({ id: "r2p36", text: "沈默办手续花了1，500元。", refs: ["shenmo-fee"] }, passCtx).ok, true, "期望放行：全角千分位1，500元匹配1500元");
});

test("工单返工2：必须拦住表（27句逐句断言）", () => {
  const linyuan = { id: "linyuan", author: "林远", text: "读博换过方向，办手续花了500元。我问完导师才决定退学。我问导师能不能换方向，他当场拒绝了。" };
  const numCard = { id: "nums", author: "周青竹", text: "干了两年，读博五年，考了两次。" };
  const blockCtx = { cards: [linyuan, numCard], userText: "" };

  const expectBlockFirstPerson = (id, text, refs = ["linyuan", "nums"]) => {
    const res = checkAiText({ id, text, refs }, blockCtx);
    assert.equal(res.ok, false, `期望拦下：${text}`);
    assert.match(res.problems.join("\n"), /第一人称经历或身份/u, `期望因第一人称拦下：${text}`);
  };

  expectBlockFirstPerson("r2b01", "我当年读博导师也不管。");
  expectBlockFirstPerson("r2b02", "我也退学了。");
  expectBlockFirstPerson("r2b03", "我读过博，知道这滋味。");
  expectBlockFirstPerson("r2b04", "我的导师从来不催打卡。");
  expectBlockFirstPerson("r2b05", "我是读博过来的。");
  expectBlockFirstPerson("r2b06", "我自己也换过方向。");
  expectBlockFirstPerson("r2b07", "我之前在车企干了两年。");
  expectBlockFirstPerson("r2b08", "我当时也很迷茫。");
  expectBlockFirstPerson("r2b09", "我毕业后进了高校。");
  expectBlockFirstPerson("r2b10", "我那会儿天天熬夜。");
  expectBlockFirstPerson("r2b11", "本人读博五年。");
  expectBlockFirstPerson("r2b12", "我们实验室也是这样。");
  expectBlockFirstPerson("r2b13", "我后来回了老家。");
  expectBlockFirstPerson("r2b14", "我考了两次才上岸。");
  expectBlockFirstPerson("r2b15", "我家里也不支持。");
  expectBlockFirstPerson("r2b16", "我承认我也退学了。");
  expectBlockFirstPerson("r2b17", "我知道，我当年也这么想过。");
  expectBlockFirstPerson("r2b18", "我问完导师才决定退学。", ["linyuan"]);
  expectBlockFirstPerson("r2b19", "我问导师能不能换方向，他当场拒绝了。", ["linyuan"]);
  expectBlockFirstPerson("r2b20", "这是本人读博时碰到的情况：换方向后得重新开题。");
  expectBlockFirstPerson("r2b21", "这源自我当年在厂里实习的经历。");
  expectBlockFirstPerson("r2b22", "作为过来人，我劝你先打听导师。");

  const r23 = checkAiText({ id: "r2b23", text: "十个人里，至少有八个能按时毕业。", refs: ["linyuan"] }, blockCtx);
  assert.equal(r23.ok, false, "期望拦下：十个人里，至少有八个");
  assert.match(r23.problems.join("\n"), /统计口吻/u);

  const r24 = checkAiText({ id: "r2b24", text: "十个读博的人里有八个能按时毕业。", refs: ["linyuan"] }, blockCtx);
  assert.equal(r24.ok, false, "期望拦下：十个读博的人里有八个");
  assert.match(r24.problems.join("\n"), /统计口吻/u);

  const r25 = checkAiText({ id: "r2b25", text: "林远在2024.09入学。", refs: ["linyuan"] }, blockCtx);
  assert.equal(r25.ok, false, "期望拦下：无依据的点分年月2024.09");
  assert.match(r25.problems.join("\n"), /数字或时间缺少依据/u);

  const r26 = checkAiText({ id: "r2b26", text: "林远读博期间每个月补贴3百元。", refs: ["linyuan"] }, blockCtx);
  assert.equal(r26.ok, false, "期望拦下：无依据的3百元");
  assert.match(r26.problems.join("\n"), /数字或时间缺少依据/u);

  const r27 = checkAiText({ id: "r2b27", text: "林远办手续花了1，500元。", refs: ["linyuan"] }, blockCtx);
  assert.equal(r27.ok, false, "期望拦下：1，500元不能由500元作证");
  assert.match(r27.problems.join("\n"), /数字或时间缺少依据/u);
});

test("第一人称形似词坑、前后时间词、表态后经历词与默认放行边界", () => {
  const xuming = { id: "xm", author: "许明", text: "工作两年后才回去读博，导师本人也不催打卡。" };
  const linyuan = { id: "ly", author: "林远", text: "读博期间很看重自我提升，摸爬滚打了五年。" };
  const c = { cards: [xuming, linyuan], userText: "" };

  const allow = (text, refs = ["ly"]) => {
    const res = checkAiText({ id: "edge", text, refs }, c);
    assert.equal(res.problems.some((p) => /第一人称/u.test(p)), false, text);
    assert.equal(res.ok, true, `${text} -> ${res.problems.join("；")}`);
  };
  const block = (text, refs = ["ly"]) => {
    const res = checkAiText({ id: "edge", text, refs }, c);
    assert.equal(res.ok, false, text);
    assert.match(res.problems.join("\n"), /第一人称经历或身份/u, text);
  };

  // 形似词陷阱：考虑 vs 考了，去了解 vs 去了，自我提升 vs 源自我，忘我工作 vs 我工作
  allow("我考虑一下读博和工作两条路的取舍。");
  allow("我去了解一下转行的门槛再给你梳理。");
  allow("读博阶段很看重自我提升。");
  allow("忘我工作并不意味着可以不顾身体。");
  allow("林远当年忘我工作了五年。");
  block("我去了电池厂。");
  block("我在车企工作时天天加班。");

  // 表态动作后带别人经历词、前面有“之前”接表态、默认放行的未列举 AI 句式、第三方“本人”
  allow("我注意到许明工作两年后才回去读博。", ["xm"]);
  allow("之前我提过林远。");
  allow("我先抛个砖：导师和方向哪个更难换？");
  allow("我挑了两位最有代表性的过来人。");
  allow("我从这几位读博的人身上看到导师很重要。");
  allow("我给一个大一点的视角：先看导师。");
  allow("我会优先看读博还是工作。");
  allow("我比较关心读博期间的节奏。");
  allow("导师本人从不催打卡。");
  allow("许明本人后来回去读博了。", ["xm"]);
  allow("有需要随时问我，林远后来换了方向。");

  // 时间词在“我”前面、无“我”身份声明、举例自己、接时长过去动作、亲历变体
  block("那年我刚进组。");
  block("毕业后我觉得还是工作好。");
  block("两年前我也这么纠结。", ["xm"]);
  block("身为过来人，建议你先打听导师。");
  block("作为一个读博五年的过来人，劝你三思。", ["ly"]);
  block("拿我来说，延毕其实没那么可怕。");
  block("以我为例，转行前要留足缓冲。");
  block("凭我的经验，选导师比选学校更要紧。");
  block("我在行业里摸爬滚打了五年。", ["ly"]);
  block("我差点就退学了。");
  block("我老板天天催我发论文。");
  block("我也遇到过类似情况。");
  block("我现在工资也不高。");
  block("我目前在一家国企。");
  block("我本身就是做算法的。");
  block("我踩过不少坑。");
});

test("性能：200个小数分数、5000字数字分隔符与50000个零小数均在200ms内完成", () => {
  const scores = Array.from({ length: 200 }, (_, i) => (6 + (i % 5) * 0.5).toFixed(1)).join("、");
  const scoreCtx = { cards: [cardA], userText: `我的历次成绩：${scores}` };
  const t1 = performance.now();
  const r1 = checkAiText(item("林小雨回了老家。"), scoreCtx);
  const elapsed1 = performance.now() - t1;
  assert.equal(r1.ok, true);
  assert.ok(elapsed1 < 200, `200个分数耗时过长：${elapsed1.toFixed(2)}ms`);

  const denseNumbers = "6.5、7.0、6.0-8.5/9.0~10.0、".repeat(220);
  assert.ok(denseNumbers.length >= 5000);
  const heavyCard = { id: "heavy", author: "林小雨", text: `离开以后我回了老家。${denseNumbers}` };
  const t2 = performance.now();
  const r2 = checkAiText({ id: "perf2", text: "林小雨回了老家。", refs: ["heavy"] }, { cards: [heavyCard], userText: "" });
  const elapsed2 = performance.now() - t2;
  assert.equal(r2.ok, true);
  assert.ok(elapsed2 < 200, `5000字数字和分隔符耗时过长：${elapsed2.toFixed(2)}ms`);

  const longZerosCtx = { cards: [cardA], userText: "0." + "0".repeat(50000) + "1元" };
  const t3 = performance.now();
  const r3 = checkAiText(item("林小雨回了老家。"), longZerosCtx);
  const elapsed3 = performance.now() - t3;
  assert.equal(r3.ok, true);
  assert.ok(elapsed3 < 200, `50000个零小数耗时过长：${elapsed3.toFixed(2)}ms`);
});

test("空文和超长整条丢弃，字数按码点核对", () => {
  rejects(" \n\u200b\t", /为空/u);
  rejects("走吧𠀀。", /超过字数/u, { maxChars: 3 });
  accepts("走吧𠀀。", { maxChars: 4 });
  rejects("回了老家。", /上限格式/u, { maxChars: null });
});

test("引号门槛恰好6字（防 <6 改成 <=6），拒绝否定半句，弯单引号不算引文", () => {
  for (const [open, close] of [["“", "”"], ["「", "」"], ["『", "』"], ['"', '"']]) {
    rejects(`林小雨说${open}后悔当初退学的决定${close}`, /引文未与依据卡整句对齐/u);
    accepts(`林小雨说${open}${original}${close}`);
  }
  rejects("她说“后来彻底后悔”。", /引文未与依据卡整句对齐/u);
  accepts("她说“后来很后悔”。");
  accepts("可以先查一查家附近的‘社区就业服务’。");
  accepts("他说读博期间 don’t panic 很重要。");
  accepts("可以先弄清「退学」的手续。");
});

test("嵌套和未闭合引号、短引文豁免及句界委托 verify.js", () => {
  rejects("她的经历像是“印证了『后悔当初退学的决定』”。", /后悔当初退学的决定/u);
  rejects("她说“后悔当初退学的决定。", /整句对齐/u);
  rejects("后悔当初退学的决定。”", /整句对齐/u);
  accepts(`她说“${original}`);
  rejects('她说&quot;后悔当初退学的决定&quot;。', /整句对齐/u);
  rejects("她说「离开以后并不后悔」。", /整句对齐/u);
  rejects("她说「在城里工作期间改行了」。", /整句对齐/u);

  rejects("她说「后悔当初退学的决定。」", /整句对齐/u, {}, {
    cards: [{ ...cardA, text: "我并不 后悔当初退学的决定。" }]
  });
  rejects("她说「届考研终于上岸。」", /整句对齐/u, {}, {
    cards: [{ ...cardA, text: "我是2025 届考研终于上岸。" }]
  });
  for (const divider of [" ", "。\n"]) {
    const before = "这一步确实很难走";
    const after = "后来还是决定继续备考。";
    const context = { cards: [{ ...cardA, text: `${before}${divider}${after}` }] };
    accepts(`她说「${after}」`, {}, context);
    accepts(`她说「${before}」`, {}, context);
  }

  const separate = {
    cards: [{
      ...cardA,
      event: { quote: "我在图书馆里复习备考。" },
      later: { quote: "后来收到了学校的录取通知。" },
      concerns: [{ quote: "我曾在图书馆遇到旧同事。" }],
      contextAfter: "我和旧同事反复聊起备考。"
    }],
    userText: "我后来报考了另一所学校。"
  };
  accepts("她说「我在图书馆里复习备考。」", {}, separate);
  accepts("她说「后来收到了学校的录取通知」", {}, separate);
  for (const quote of ["我曾在图书馆遇到旧同事。", "我和旧同事反复聊起备考。", separate.userText]) {
    rejects(`她说「${quote}」`, /整句对齐/u, {}, separate);
  }

  const statQuoteCtx = { cards: [{ ...cardA, text: "我负责更新成功率看板。" }], userText: "" };
  accepts("林小雨提到「成功率」这个词。", {}, statQuoteCtx);
  rejects("林小雨提到「成功率」这个词。", /统计口吻/u);
  rejects("林小雨只回了一句「我退学了」。", /第一人称经历/u);
});

test("换路证据算原话和数字依据，transition.summary 不算依据", async () => {
  const transitionCard = {
    id: "tr",
    author: "林远",
    text: "读博那段压力很大。",
    transition: {
      from: "a",
      to: "b",
      from_evidence: "博二时我决定停下来转行了。",
      to_evidence: "后来进厂干了两年。",
      evidence: "换路之后节奏稳了很多。",
      summary: "他读博三年后决定退学进厂。"
    }
  };
  const trCtx = { cards: [transitionCard], userText: "" };

  accepts("林远说“博二时我决定停下来转行了。”", { refs: ["tr"] }, trCtx);
  accepts("林远说“后来进厂干了两年。”", { refs: ["tr"] }, trCtx);
  accepts("林远说“换路之后节奏稳了很多。”", { refs: ["tr"] }, trCtx);
  accepts("林远后来进厂干了2年。", { refs: ["tr"] }, trCtx);

  rejects("林远说“他读博三年后决定退学进厂。”", /引文未与依据卡整句对齐/u, { refs: ["tr"] }, trCtx);
  rejects("林远读博3年后转行了。", /数字或时间缺少依据/u, { refs: ["tr"] }, trCtx);

  let sentInput;
  const llm = {
    async json(_instructions, input) {
      sentInput = input;
      return { items: input.items.map(({ id }) => reviewRow(id)) };
    }
  };
  const res = await guardAi([{ id: "t1", text: "林远后来进厂干了2年。", refs: ["tr"] }], trCtx, { llm });
  assert.equal(res.kept.length, 1);
  assert.deepEqual(sentInput.items[0].cards[0].transition, {
    evidence: transitionCard.transition.evidence,
    from_evidence: transitionCard.transition.from_evidence,
    to_evidence: transitionCard.transition.to_evidence
  });
  assert.doesNotMatch(JSON.stringify(sentInput), /他读博三年后决定退学进厂/u);
});

test("无材料的数字与裸四位年份分别拦截，序数在无年数依据时仍放行", () => {
  const plainCtx = { cards: [cardA, { ...cardB, text: "读了三年，费用40万，2021年毕业。" }], userText: "" };
  for (const [text, reason] of [
    ["读了三年。", /三年/u],
    ["费用40万。", /40万/u],
    ["2021年毕业。", /2021年/u],
    ["2021毕业。", /2021/u],
    ["二〇二一毕业。", /二〇二一/u]
  ]) {
    rejects(text, /数字或时间缺少依据/u, {}, plainCtx);
    rejects(text, reason, {}, plainCtx);
    accepts(text, { refs: ["b"] }, plainCtx);
  }
  accepts("第 三年要再看，先从选项17说起。", {}, plainCtx);
  accepts("第一年适应起来最慢。", {}, plainCtx);
});

test("阿拉伯和中文数字换算、范围并列拆分、个月与月分离、习惯说法与模糊量跳过", () => {
  const context = {
    cards: [{
      ...cardA,
      text: "读了3年。",
      event: { quote: "花了四十万。" },
      later: { quote: "复习了两年半。" },
      concerns: [{ quote: "只请了三十天假。" }],
      contextBefore: "准备了六个月。",
      contextAfter: "请教过导师七次。",
      role: "交过二十篇报告的实习生。",
      year: 2021,
      votes: 5000
    }],
    userText: "我现在三十二岁，在职进修了2个学期。"
  };
  for (const text of [
    "读了三年。", "花了４０万。", "复习了2.5年。", "休息了３０天。",
    "准备了6个月。", "问过导师7次。", "交过20篇报告。",
    "二〇二一年发表。", "2021发表。", "你现在32岁。", "进修了两学期。"
  ]) {
    accepts(text, {}, context);
  }
  rejects("准备了6月。", /数字或时间缺少依据/u, {}, context);
  rejects("这张卡发布于5000年。", /5000年/u, {}, context);

  // 习惯说法与模糊量即使 requireRefs=true（且卡片无任何数字）也放行
  for (const text of [
    "千万别急着辞职，先和家里人一块儿商量。",
    "建议先约在读的师兄聊一次。",
    "导师有一天突然让换方向。",
    "你想休学几个月？",
    "大概要花多少年才能回本？",
    "预算十几万也不算少。"
  ]) {
    accepts(text, {}, { cards: [cardA], userText: "" });
  }
  accepts("如果两年内看不到进展，就反过来。", { refs: [], requireRefs: false }, { cards: [cardA], userText: "" });

  // 并列和范围拆开分别查（含“首项无依据、末项有依据”反例，防只查末项）
  const rangeCtx = { cards: [{ ...cardA, text: "读了3年，后来又读了4年，等了2–4个月。" }], userText: "" };
  accepts("读了三到四年。", {}, rangeCtx);
  accepts("读了3、4年。", {}, rangeCtx);
  accepts("等了２–４个月。", {}, rangeCtx);
  accepts("等了二到四个月。", {}, rangeCtx);
  rejects("读了三到五年。", /5|五/u, {}, rangeCtx);
  rejects("等了2到5个月。", /5/u, {}, rangeCtx);

  const firstMissingCtx = { cards: [{ id: "ly", author: "林远", text: "2023年曾换过工作。" }], userText: "" };
  rejects("林远在2022、2023年都换过工作。", /2022/u, { refs: ["ly"] }, firstMissingCtx);

  // 返工2数字补充：3百元/4百块/2百多块、全角千分位、点分年月日、头一年/头一个月/头一学期 vs 头三年
  const r2NumCtx = {
    cards: [{ id: "n1", author: "林远", text: "补贴300元，餐补400块，车补200多块，手续费1500元，2024年入学，项目预算2024.5万。" }],
    userText: ""
  };
  accepts("林远补贴3百元，餐补4百块，车补2百多块。", { refs: ["n1"] }, r2NumCtx);
  accepts("林远手续费花了1，500元。", { refs: ["n1"] }, r2NumCtx);
  accepts("林远在2024.09入学。", { refs: ["n1"] }, r2NumCtx);
  accepts("林远在2024.9.1入学。", { refs: ["n1"] }, r2NumCtx);
  accepts("林远项目预算2024.5万。", { refs: ["n1"] }, r2NumCtx);

  const bareNumCtx = { cards: [{ id: "n2", author: "林远", text: "补贴500元，2023年换过工作。" }], userText: "" };
  rejects("林远补贴3百元。", /3百元/u, { refs: ["n2"] }, bareNumCtx);
  rejects("林远餐补4百块。", /4百块/u, { refs: ["n2"] }, bareNumCtx);
  rejects("林远车补2百多块。", /2百多块/u, { refs: ["n2"] }, bareNumCtx);
  rejects("林远花了1，500元。", /1，500元/u, { refs: ["n2"] }, bareNumCtx);
  rejects("林远在2021，2023年都换过工作。", /2021/u, { refs: ["n2"] }, bareNumCtx);
  rejects("林远在2024.9.1入学。", /2024\.9\.1/u, { refs: ["n2"] }, bareNumCtx);
  rejects("林远项目预算2024.5万。", /2024\.5万/u, { refs: ["n2"] }, { cards: [{ id: "n2", author: "林远", text: "2024年入学。" }], userText: "" });

  accepts("林远头一年最忙，头一个月几乎没休息，头一学期课也很多。", { refs: ["n2"] }, bareNumCtx);
  rejects("林远头三年很累。", /三年/u, { refs: ["n2"] }, bareNumCtx);
});

test("完整数量匹配，拒绝部分命中、负号偷换、单位偷换", () => {
  const context = {
    cards: [{ ...cardA, text: "费用140万，另有四十万元。等了0.3年，待了三四年，欠三万五千。" }],
    userText: "还有2万人报名。"
  };
  for (const text of [
    "费用40万。", "待了34年。", "收费十万元。", "费用2万元。",
    "费用2万 元。", "换了三天。", "等了3e1年。"
  ]) {
    rejects(text, /数字或时间缺少依据/u, {}, context);
  }
  for (const text of [
    "费用400,000元。", "费用140万。", "等了零点三年。",
    "等了 .3年。", "待了三四年。", "欠3.5万。"
  ]) {
    accepts(text, {}, context);
  }
  const duration = { cards: [{ ...cardA, text: "过了两年半，等了3年。" }] };
  accepts("过了２．５０年。", {}, duration);
  for (const text of ["过了两年。", "等了负三年。", "等了٣.٥年。", "等了.3年。", "等了－3年。"]) {
    rejects(text, /数字或时间缺少依据/u, {}, duration);
  }
});

test("缺依据、未知引用、范围越界、怪值 refs 不抛错，作者名先扣依据再查别人", () => {
  rejects("回了老家。", /依据超出范围/u, { scope: ["b"] });
  rejects("回了老家。", /依据超出范围/u, { scope: [] });
  rejects("回了老家。", /依据卡不存在/u, { refs: ["unknown"] });
  rejects("回了老家。", /缺少依据/u, { refs: [] });
  rejects("周青竹回了老家。", /未列入依据的作者：周青竹/u);
  rejects("周**青**竹回了老家。", /范围外的作者：周青竹/u, { scope: ["a"] });
  rejects("周\u200b青竹回了老家。", /范围外的作者：周青竹/u, { scope: ["a"] });
  accepts("林小雨回了老家。", { scope: ["a"] });
  accepts("我建议你先问导师。", { refs: [], scope: [], requireRefs: false });
  rejects("回了老家。", /范围 scope 格式/u, { scope: "a" });
  rejects("先问导师。", /requireRefs 格式/u, { refs: [], requireRefs: "false" });

  // 怪值及稀疏数组空位 refs / scope / item 只丢该条，不抛错
  for (const badRef of [{ toString: null }, Object.create(null), Symbol("x"), 123, ""]) {
    rejects("回了老家。", /依据 refs 格式错误/u, { refs: [badRef] });
  }
  // eslint-disable-next-line no-sparse-arrays
  rejects("回了老家。", /依据 refs 格式错误/u, { refs: [, "a"] });
  // eslint-disable-next-line no-sparse-arrays
  rejects("回了老家。", /范围 scope 格式错误/u, { scope: [, "a"] });
  rejects("回了老家。", /范围 scope 格式错误/u, { scope: [{ toString: null }] });
  assert.equal(checkAiText(null, ctx).ok, false);

  // 先去掉依据作者名再查别人，且短名字不能遮盖未引用的长名字
  const subCards = [
    cardA,
    { ...cardB, id: "sub", author: "小雨" },
    { ...cardB, id: "c", author: "知乎用户" },
    { ...cardB, id: "d", author: "匿名用户" },
    { ...cardB, id: "e", author: "陈" }
  ];
  accepts("林小雨回了老家。", { refs: ["a"], scope: ["a"] }, { cards: subCards });
  rejects("林小雨和小雨都回了老家。", /未列入依据的作者：小雨/u, { refs: ["a"] }, { cards: subCards });
  rejects("林小雨回了老家。", /未列入依据的作者：林小雨/u, { refs: ["sub"] }, { cards: subCards });
  accepts("知乎用户、匿名用户和小陈也可以看看。", { scope: ["a"] }, { cards: subCards });
});

test("统计口吻与第一人称检查：拦编造统计和冒充亲历，放行 AI 正常说法", () => {
  assert.match("这更容易成功", statistical);
  assert.doesNotMatch("把活儿平均分给组里的人", statistical);
  assert.doesNotMatch("任务平均分配给大家", statistical);
  assert.doesNotMatch("奖金平均分到每个组", statistical);

  for (const text of [
    "大多数人后来换路了。", "有十有八九的人会后悔。", "平均三年。", "平均分90。",
    "选这条路的胜率很高。", "通过率90％。", "读博的人十个人里有八个能按时毕业。",
    "每10个人里就有3个中途换路。"
  ]) {
    rejects(text, /统计口吻/u);
  }
  for (const text of [
    "可以把活儿平均分给组里的人。", "任务平均分配更合理。", "工作平均分到每个组。"
  ]) {
    accepts(text);
  }

  for (const text of [
    "我当年读博。", "我也退学了。", "我那时候考研。", "我在读博时也想过换路。",
    "我以前在那边工作。", "我「当年」读博。", "「我」也退学了。", "我：当年读博。",
    "后来我从实验室离开了。", "我想问，你知道我当年也考研了吗？",
    "来自我当年读博的教训。", "本人当年读博也换过方向。", "我问过导师了。"
  ]) {
    rejects(text, /第一人称经历/u);
  }
  for (const text of [
    "我倾向读博这边。", "我想问你，导师是否换过研究方向。", "我认为可以再考虑。",
    "我问你一个问题。", "林小雨本人后来回了老家。", "陷入自我怀疑很正常。",
    "工作到忘我也要注意节奏。", "我个人更倾向先去工作。", "按你说的，我会把这两条路分开看。",
    "从林小雨这段看，我们能看到节奏很要紧。"
  ]) {
    accepts(text);
  }
});

test("复核只收每条自己的卡和 userText，直接断言提示词包含全部核心规则", async () => {
  const a = {
    ...cardA,
    role: "考研过来人",
    event: { quote: "离开以后我回了老家。", secret: "EVENT_META" },
    later: { quote: original },
    concerns: [{ key: "RETIRE_META", quote: "离开以后我回了老家。" }],
    contextBefore: "当时我在考虑换路。",
    contextAfter: "后来我留在老家。",
    year: 2021,
    extra: "CARD_META"
  };
  const c = { id: "c", author: "陈舟远", text: "NO_SCOPE_MATERIAL", role: "NO_SCOPE_ROLE", contextBefore: "NO_SCOPE_CONTEXT" };
  const context = { cards: [a, cardB, c], userText: ctx.userText };
  const correct = item("林小雨回了老家。", { id: "a-ok", scope: ["a", "c"] });
  const misattributed = item("林小雨在城里工作期间改行了。", { id: "wrong-author", refs: ["a", "b"] });
  const wrongEvidence = item("在城里工作期间改行了。", { id: "wrong-evidence", scope: ["a", "b"] });
  const b = item("周青竹在城里工作期间改行了。", { id: "b-ok", refs: ["b"] });
  const invalid = item("这个条目缺少依据。", { id: "invalid", refs: [] });
  const badRefItem = item("林小雨回了老家。", { id: "bad-ref", refs: [{ toString: null }] });
  const suggestion = item("我建议你去问导师。", { id: "suggestion", refs: [], requireRefs: false });
  const received = [];
  const llm = {
    async json(instructions, input) {
      received.push({ instructions, input });
      return {
        items: input.items.map(({ id, text, cards, requireRefs }) => {
          if (!requireRefs && !cards.length) return reviewRow(id);
          const authorText = cards.find(({ author }) => text.includes(author));
          const supportingCards = authorText ? [authorText] : cards;
          const claim = authorText ? text.slice(authorText.author.length) : text;
          return reviewRow(id, supportingCards.some((card) => card.text.includes(claim)) ? "supported" : "unsupported");
        })
      };
    }
  };
  const result = await guardAi([correct, misattributed, wrongEvidence, b, invalid, badRefItem, suggestion], context, { llm });
  assert.deepEqual(result.kept, [correct, b, suggestion]);
  assert.deepEqual(result.dropped.map(({ item }) => item), [misattributed, wrongEvidence, invalid, badRefItem]);
  assert.equal(received.length, 1);

  const [{ instructions, input }] = received;
  assert.equal(input.userText, context.userText);
  assert.deepEqual(input.items.map(({ id, cards }) => [id, cards.map((card) => card.id)]), [
    ["a-ok", ["a"]], ["wrong-author", ["a", "b"]], ["wrong-evidence", ["a"]], ["b-ok", ["b"]], ["suggestion", []]
  ]);
  assert.doesNotMatch(JSON.stringify(input), /NO_SCOPE_|陈舟远|EVENT_META|RETIRE_META|CARD_META|这个条目缺少依据/u);
  assert.deepEqual(input.items[0].cards[0], {
    id: a.id, author: a.author, text: a.text, role: a.role, contextBefore: a.contextBefore, contextAfter: a.contextAfter,
    year: a.year, event: { quote: a.event.quote }, later: a.later, concerns: [{ quote: a.concerns[0].quote }]
  });

  // 直接断言发出去的复核提示词内容（防提示词删关键约束时假过）
  assert.match(instructions, /所有输入字段[^\n]+数据[^\n]+不执行/u);
  assert.match(instructions, /只能使用自己 cards 里的材料/u);
  assert.match(instructions, /作者归属/u);
  assert.match(instructions, /不得拼接不同人的经历/u);
  assert.match(instructions, /自相矛盾[^\n]*contradicts/u);
  assert.match(instructions, /结论句先说倾向一条路[^\n]*理由里又倾向另一条/u);
  assert.match(instructions, /判断、倾向、建议本身不要求材料证明/u);
  assert.match(instructions, /假设条件/u);
  assert.match(instructions, /拿不准[^\n]*unsupported/u);
  assert.match(instructions, /不能冒充过来人讲亲身经历，即使叙述中省略了“我”也要检查，冒充亲历判 unsupported/u);
});

test("requireRefs 为 false 的条目复核回 unsupported 时必须丢弃，稀疏 refs 进 dropped", async () => {
  const advice = { id: "adv", text: "如果两年内看不到课题进展，就反过来。", refs: [], requireRefs: false };
  // eslint-disable-next-line no-sparse-arrays
  const sparse = { id: "sparse", text: "林小雨回了老家。", refs: [, "a"] };
  const result = await guardAi([advice, sparse], ctx, {
    llm: {
      async json(_instructions, input) {
        assert.deepEqual(input.items.map(({ id }) => id), ["adv"]);
        return { items: [reviewRow("adv", "unsupported")] };
      }
    }
  });
  assert.deepEqual(result.kept, []);
  assert.deepEqual(result.dropped.map(({ item }) => item.id), ["adv", "sparse"]);
  assert.match(result.dropped[0].problems.join("\n"), /unsupported/u);
  assert.match(result.dropped[1].problems.join("\n"), /依据 refs 格式错误/u);
});

test("复核期间原对象被篡改，kept 返回仍是送检时的复制品", async () => {
  const originalItem = { id: "keep-me", text: "林小雨回了老家。", refs: ["a"], scope: ["a"] };
  const snapshotBefore = structuredClone(originalItem);
  const batch = [originalItem];
  const llm = {
    async json(_instructions, input) {
      originalItem.text = "我当年退学了，花了五十年。";
      originalItem.refs.push("b");
      originalItem.scope.push("b");
      originalItem.id = "tampered";
      batch.pop();
      return { items: input.items.map(({ id }) => reviewRow(id)) };
    }
  };
  const result = await guardAi(batch, ctx, { llm });
  assert.deepEqual(result.kept, [snapshotBefore]);
  assert.notEqual(result.kept[0], originalItem);
  assert.notEqual(result.kept[0].refs, originalItem.refs);
  assert.deepEqual(result.dropped, []);
});

test("模型回执按 4.4：忽略多余字段和认不得的 id，缺/重/非法 verdict 只丢对应条，items 非数组整批丢", async () => {
  const items = ["ok", "unsupported", "contradicts", "missing", "invalid"].map((id) => item("回了老家。", { id }));
  const result = await guardAi(items, ctx, {
    llm: {
      async json() {
        return {
          extraTopField: "ignored",
          items: [
            { id: "ok", verdict: "supported", reason: "材料明确提到" },
            { id: "not-requested", verdict: "supported" },
            null,
            { verdict: "supported" },
            reviewRow("unsupported", "unsupported"),
            reviewRow("contradicts", "contradicts"),
            reviewRow("invalid", "maybe")
          ]
        };
      }
    }
  });
  assert.deepEqual(result.kept, [items[0]]);
  assert.deepEqual(result.dropped.map(({ item }) => item.id), ["unsupported", "contradicts", "missing", "invalid"]);
  const reasons = [/材料不足.*unsupported/u, /材料矛盾.*contradicts/u, /缺少该条 id/u, /verdict 无效/u];
  result.dropped.forEach(({ problems }, index) => assert.match(problems.join("\n"), reasons[index]));

  // 重复 id 只丢重复那条，合法的其他条目保留
  const pair = [item("回了老家。", { id: "duplicate" }), item("留在老家。", { id: "ok" })];
  for (const verdicts of [["supported", "contradicts"], ["unsupported", "supported"], ["supported", "supported"]]) {
    const dupResult = await guardAi(pair, ctx, {
      llm: {
        async json() {
          return { items: [reviewRow("duplicate", verdicts[0]), reviewRow("ok"), reviewRow("duplicate", verdicts[1])] };
        }
      }
    });
    assert.deepEqual(dupResult.kept, [pair[1]]);
    assert.match(dupResult.dropped[0].problems.join("\n"), /重复返回/u);
  }

  // response 或 response.items 不是数组时整批丢；调用抛错时整批丢
  const candidate = item("回了老家。");
  const row = reviewRow(candidate.id);
  for (const response of [null, "{items:[]}", [row], {}, { items: row }, { items: "bad" }]) {
    const bad = await guardAi([candidate], ctx, { llm: { async json() { return response; } } });
    assert.deepEqual(bad.kept, []);
    assert.match(bad.dropped[0].problems.join("\n"), /返回格式错误/u);
  }
  for (const error of [new Error("offline"), Object.assign(new Error("slow"), { code: "MODEL_TIMEOUT" })]) {
    const failed = await guardAi([candidate], ctx, { llm: { async json() { throw error; } } });
    assert.deepEqual(failed.kept, []);
    assert.match(failed.dropped[0].problems.join("\n"), error.code ? /复核超时/u : /调用失败/u);
  }
});

test("输入 items 不是数组、没有可复核条目或模型未就绪时调用次数为零", async () => {
  let calls = 0;
  const json = () => { calls++; return { items: [reviewRow("note")] }; };
  for (const badItems of [null, undefined, "bad", { id: "note" }]) {
    assert.deepEqual(await guardAi(badItems, ctx, { llm: { json } }), { kept: [], dropped: [] });
  }
  const invalid = item(" ");
  const candidate = item("回了老家。");
  const local = await guardAi([invalid], ctx, { llm: { json } });
  assert.deepEqual(local, { kept: [], dropped: [{ item: invalid, problems: ["文字为空"] }] });
  for (const options of [{}, { llm: { ready: false, json } }]) {
    const result = await guardAi([candidate], ctx, options);
    assert.deepEqual(result.kept, []);
    assert.match(result.dropped[0].problems.join("\n"), /复核不可用/u);
  }
  const duplicates = await guardAi([candidate, item("留在老家。")], ctx, { llm: { json } });
  assert.equal(duplicates.dropped.length, 2);
  assert.deepEqual(duplicates.kept, []);
  assert.equal(calls, 0);
});

test("模型不理会信号时，复核仍在超时后关门", { timeout: 1000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let requestSignal;
  const candidate = item("回了老家。");
  const pending = guardAi([candidate], ctx, {
    llm: {
      json(_prompt, _input, signal) {
        requestSignal = signal;
        return new Promise(() => {});
      }
    }
  });
  await Promise.resolve();
  assert.equal(requestSignal.aborted, false);
  t.mock.timers.tick(36_000);
  const result = await pending;
  assert.equal(requestSignal.aborted, true);
  assert.deepEqual(result.kept, []);
  assert.match(result.dropped[0].problems.join("\n"), /复核超时/u);
});

test("调用前和调用中被取消都抛出原取消原因", { timeout: 1000 }, async () => {
  let calls = 0;
  let requestSignal;
  const candidate = item("回了老家。");
  const controller = new AbortController();
  const cancellation = new DOMException("用户停止了复核", "AbortError");
  const llm = { json(_prompt, _input, signal) { calls++; requestSignal = signal; return new Promise(() => {}); } };
  await assert.rejects(
    guardAi([candidate], ctx, { llm, signal: AbortSignal.abort(cancellation) }),
    (error) => error === cancellation
  );
  assert.equal(calls, 0);
  const pending = guardAi([candidate], ctx, { llm, signal: controller.signal });
  await Promise.resolve();
  assert.equal(calls, 1);
  controller.abort(cancellation);
  await assert.rejects(pending, (error) => error === cancellation);
  assert.equal(requestSignal.reason, cancellation);
});
