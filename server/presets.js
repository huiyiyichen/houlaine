function question(ask, options) {
  return { ask, options: options.map(([label, tag = null]) => ({ label, tag })) };
}

function condition(id, label, low, high, mappedTag) {
  return { id, label, low, high, defaultWeight: 0.5, mappedTag };
}

export const presets = [
  {
    id: "phd",
    title: "读博，还是去工作？",
    situation: "我研二，材料专业，纠结读不读博",
    paths: { a: { name: "读博" }, b: { name: "去工作" } },
    questions: [
      question("先问一句，你更怕哪件事？", [
        ["读了才发现不适合", "怕不适合"], ["没读，以后后悔", "怕后悔"], ["读博期间攒不下钱", "博士期间收入"], ["说不清"]
      ]),
      question("如果读博，导师和课题组你了解多少？", [
        ["就是现在的组，很熟", "熟悉课题组"], ["打听过一点", "初步了解导师"], ["完全不了解", "导师"]
      ]),
      question("家里需要你尽快挣钱吗？", [["需要", "钱"], ["不急", "家庭有缓冲"], ["不想说"]])
    ],
    conditions: [
      condition("cond_money", "家庭收入压力", "有经济缓冲", "需要尽快挣钱", "钱"),
      condition("cond_advisor", "导师与课题组熟悉度", "十分熟悉", "完全不了解", "导师"),
      condition("cond_fit", "对科研适配的顾虑", "多试几次也可以", "担心能力和兴趣不匹配", "怕不适合"),
      condition("cond_horizon", "对错过读博的顾虑", "现在就业更重要", "担心以后难回科研", "怕后悔")
    ]
  },
  {
    id: "city",
    title: "留在大城市，还是回老家？",
    situation: "我在纠结留在大城市，还是回老家",
    paths: { a: { name: "留在大城市" }, b: { name: "回老家" } },
    questions: [
      question("先问一句，你最拿不准什么？", [
        ["两边的工作机会", "工作机会"], ["收入和生活开销", "收入开销"], ["想离家人近一点", "离家远近"], ["说不清"]
      ]),
      question("你对回去后的工作了解多少？", [
        ["手头已经有机会", "已有返乡岗位"], ["看过岗位，还没定", "返乡岗位待定"], ["还不知道能做什么", "返乡岗位不明"]
      ]),
      question("你更想知道哪一段？", [
        ["刚做完决定的那段日子", "刚做决定"], ["过上几年之后", "长期生活"], ["都想看看"]
      ])
    ],
    conditions: [
      condition("cond_jobs", "岗位机会的权重", "岗位差别可以接受", "先比较两地的岗位", "工作机会"),
      condition("cond_cost", "收支差异的权重", "短期收支可以调整", "先算清到手能剩多少", "收入开销"),
      condition("cond_family", "陪伴家人的需求", "能接受异地", "希望能经常见面", "离家远近"),
      condition("cond_horizon", "想看的生活阶段", "刚做完决定", "过上几年以后", "长期生活")
    ]
  },
  {
    id: "exam",
    title: "考研失利后，再考一次，还是先就业？",
    situation: "我考研失利了，纠结要不要再考一次",
    paths: { a: { name: "再考一次" }, b: { name: "先就业" } },
    questions: [
      question("先问一句，你更怕哪件事？", [
        ["再考一年还没上岸", "再考结果"], ["直接找工作没方向", "求职方向"], ["考研和工作顾不过来", "备考工作冲突"], ["说不清"]
      ]),
      question("如果再考一次，你打算怎么准备？", [
        ["专心备考", "脱产备考"], ["边工作边准备", "边工作边准备"], ["还没想好"]
      ]),
      question("如果先找工作，你最想了解什么？", [
        ["怎么确定行业和岗位", "行业岗位筛选"], ["第一份工作的收入", "第一份工作"], ["想先把两条路都看一遍"]
      ])
    ],
    conditions: [
      condition("cond_exam_risk", "再次落榜的风险", "能承担再试的成本", "很难承担再落榜", "再考结果"),
      condition("cond_prep", "备考投入方式", "边工作边准备", "能脱产专心备考", "脱产备考"),
      condition("cond_job_direction", "求职方向的明确度", "有明确目标岗位", "还没有求职方向", "求职方向"),
      condition("cond_first_job", "第一份工作的收入要求", "可以先积累经验", "需要尽快达到收入底线", "第一份工作")
    ]
  }
];

export const stageNames = ["做决定那年", "第 1 到 2 年", "第 3 到 4 年", "5 年以后"];
export const undatedStageName = "没提具体年份的讲述";
