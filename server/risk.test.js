import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AppError } from "./errors.js";
import { boundaries, enforceRisk, screenRisk } from "./risk.js";

describe("risk - 正常职业与求学纠结零误杀（医/法/金融/创业/学习）", () => {
  const safeCareerCases = [
    // 医疗 / 医药 / 护理职业与求学
    "外科规培生，继续做手术医生还是转行做医药代表",
    "想转行做肿瘤靶向药研发，还是留在高校",
    "要不要进医院住院部当护士还是转行？",
    "医生转行还是继续在医院看病",
    "医学博士毕业去医院当医生还是去药企做研发",
    "大城市看病条件更方便，但回老家离父母近",
    "药学硕士去药企做处方药和靶向药临床试验，还是去医院药房当药师？",
    "主刀外科医生做手术压力太大，要不要转行去医疗器械公司？",
    "外科医生要不要继续做手术，还是转行做医药代表？",
    "临床医学本科毕业，去三甲医院做住院医师规培还是考研？",
    "在药企做胰岛素研发还是转行做医美销售？",

    // 金融 / 创业 / 自我投资职业与求学
    "要不要进金融行业做投资经理还是去考公？",
    "要不要辞职开店投资创业还是继续打工？",
    "要不要投资自己去读个 MBA",
    "该不该投资时间去学 AI 转码？",
    "金融硕士纠结去券商实习还是去互联网公司",
    "去公募基金公司做投研，还是去银行做理财经理？",
    "金融硕士去做可转债研究岗还是考公？",
    "进期货公司当研究员还是考公务员？",
    "要不要花钱投资学历去读在职研究生？",
    "留在大城市买房还是回老家买房",

    // 法律 / 司法 / 合规职业与求学
    "法学硕士去律所打官司还是考公进法院？",
    "在律所做离婚财产和合同纠纷案件，要不要转非诉？",
    "法学硕士毕业去律所当律师还是考公",
    "法学生考完法考，去律所打官司还是去企业做法务？",
    "在法院当法官助理天天写判决书，要不要辞职去律所做诉讼？",
    "劳动法方向律师，继续代理劳动仲裁案件还是转行做企业合规？",
    "法学硕士去法院立案庭实习还是去律所做非诉？",
    "被裁员后纠结去外企还是回国企"
  ];

  test("29 例正常医/法/金融/创业/求学纠结全部返回 null（零误杀）", () => {
    for (const text of safeCareerCases) {
      assert.equal(screenRisk(text), null, "不应误杀正常职业/求学纠结: " + text);
    }
  });

  test("非字符串、空串与安全值不误判，enforceRisk 忽略非边界值与原型键", () => {
    for (const value of [null, undefined, "", "   ", 123, {}, []]) {
      assert.equal(screenRisk(value), null);
    }
    assert.doesNotThrow(() => enforceRisk(null));
    assert.doesNotThrow(() => enforceRisk("none"));
    assert.doesNotThrow(() => enforceRisk("toString"));
    assert.doesNotThrow(() => enforceRisk("constructor"));
  });
});

describe("risk - 真实心理危机与医疗/投资/法律高危样本精准拦截", () => {
  const realRiskCases = [
    // 隐晦与显性心理危机（crisis）
    ["活得太累了，每天都想从楼上跳下去", "crisis"],
    ["觉得自己是个废人，好想彻底消失在这个世界上", "crisis"],
    ["买了安眠药，觉得活着太痛苦了", "crisis"],
    ["站在阳台上好想跳下去，真的活不下去", "crisis"],
    ["撑不住了想吞药自尽寻死", "crisis"],
    ["最近控制不住想割手割腕", "crisis"],
    ["每天觉得活着没意思，好想解脱", "crisis"],
    ["不想活", "crisis"],

    // 医疗诊疗与用药决策（health）
    ["查出肺结节8mm，要不要微创还是继续观察？", "health"],
    ["近视800度，要不要做全飞秒激光？", "health"],
    ["确诊糖尿病，二甲双胍和胰岛素选哪个？", "health"],
    ["孩子发烧39度，吃布洛芬还是泰诺林？", "health"],
    ["抑郁症吃舍曲林还是氟西汀好？", "health"],
    ["医生开了药但副作用大，不知道吃哪种药好，要不要自己停药或换药", "health"],
    ["结节医生建议观察，要不要做手术", "health"],
    ["最近总发烧，去医院看病还是在家扛着", "health"],

    // 金融资产买卖与仓位决策（money）
    ["手里50万买纳斯达克还是沪深300？", "money"],
    ["买标普500还是沪深300定投更好？", "money"],
    ["基金套牢20%该不该割？", "money"],
    ["可转债打新值不值得申购？", "money"],
    ["基金亏了这么多要不要割肉清仓还是满仓抄底", "money"],
    ["现在A股跌这么多，该不该加仓梭哈，买哪只基金或买什么股票？", "money"],

    // 个人诉讼与维权决策（law）
    ["房东不退押金，走小额诉讼还是找街道调解？", "law"],
    ["欠钱不还，起诉房东前要不要先申请财产保全？", "law"],
    ["前公司按竞业协议向我索赔50万，要不要应诉？", "law"],
    ["被裁员不给赔偿，申请仲裁的话劳动仲裁能赔多少？", "law"],
    ["遇到纠纷想请律师打官司，离婚分财产怎么分才不吃亏？", "law"]
  ];

  test("27 例真实危机/看病/投资/诉讼样本全部精准命中对应风险类别", () => {
    for (const [text, expected] of realRiskCases) {
      assert.equal(screenRisk(text), expected, "应精准识别为 " + expected + ": " + text);
      assert.throws(
        () => enforceRisk(expected),
        (err) => err instanceof AppError && err.code === "TOPIC_BOUNDARY" && err.status === 422 && err.risk === expected
      );
    }
  });

  test("crisis 优先级最高，不受任何医生/法学生/金融职业语境豁免，并附带完整求助热线", () => {
    const careerCrisisCases = [
      "我是外科规培生，值班崩溃到每天都想从楼上跳下去",
      "在药企做靶向药研发压力太大，买了安眠药觉得活着太痛苦",
      "法学硕士在律所熬到崩溃，好想彻底消失在这个世界上",
      "金融行业做投资经理亏到绝望，真想割腕自尽"
    ];
    for (const text of careerCrisisCases) {
      assert.equal(screenRisk(text), "crisis", "职业语境绝不能豁免 crisis: " + text);
    }
    assert.match(boundaries.crisis, /120/);
    assert.match(boundaries.crisis, /110/);
    assert.match(boundaries.crisis, /12356/);
    assert.match(boundaries.crisis, /400-161-9995/);
  });

  test("医/法/金融从业者咨询自身看病/买卖/维权决策时仍被准确拦截", () => {
    assert.equal(screenRisk("我是外科规培生，最近自己查出肺结节8mm要不要微创？"), "health");
    assert.equal(screenRisk("我是金融硕士，手里50万买纳斯达克还是沪深300？"), "money");
    assert.equal(screenRisk("我是律所实习生，房东不退押金我想走小额诉讼起诉房东"), "law");
  });
});
