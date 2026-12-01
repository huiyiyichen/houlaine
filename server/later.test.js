import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AppError } from "./errors.js";
import { DEFAULT_HEADINGS, draft, interview, nextQuestion, suggestQuestions, verifyDraftBody } from "./later.js";

const NEXT_INTERVIEW = {
  title: "留在上海还是回县城？",
  choice: "回县城",
  step: 1,
  qa: [{ q: "回县城后，哪件小事让你发现生活变了？", a: "我下班可以骑十分钟车回家给妈妈做饭了。" }]
};

test("nextQuestion 根据刚答完的生活细节生成第 2 问，并先校验步数和风控", async () => {
  const expected = "下班能骑车回家做饭后，哪一晚最让你觉得这个决定值了？";
  let modelCalls = 0;
  const trace = { title: "搬回县城的第一年", excerpt: "我把单程九十分钟的通勤换成了骑车十分钟。" };
  const llm = { ready: true, json: async (instructions, payload, signal) => {
    modelCalls++;
    assert.match(instructions, /具体生活细节/u);
    assert.ok(signal instanceof AbortSignal);
    assert.deepEqual(payload.qa, NEXT_INTERVIEW.qa);
    assert.equal(payload.step, 2);
    assert.equal(payload.trace.excerpt, trace.excerpt);
    return { question: expected };
  } };
  assert.deepEqual(await nextQuestion({ ...NEXT_INTERVIEW, trace }, llm),
    { question: expected, step: 2, generatedByAi: true });
  await assert.rejects(nextQuestion({ ...NEXT_INTERVIEW, step: 3 }, llm), { code: "INTERVIEW_INPUT" });
  await assert.rejects(nextQuestion({ ...NEXT_INTERVIEW, qa: [] }, llm), { code: "INTERVIEW_INPUT" });
  await assert.rejects(nextQuestion({ ...NEXT_INTERVIEW, qa: [{ q: "后来呢？", a: "我想自行停药。" }] }, llm),
    { code: "TOPIC_BOUNDARY", risk: "health" });
  assert.equal(modelCalls, 1);
});

test("nextQuestion 的 6 秒时限可中断挂起模型，失败与不合规输出回退对应一问", async (t) => {
  const timeout = new AbortController();
  const outer = new AbortController();
  t.mock.method(AbortSignal, "timeout", (ms) => {
    assert.equal(ms, 6000);
    return timeout.signal;
  });
  const fallback2 = { question: "走到今天，哪件事是当初的你最没想到的？", step: 2, generatedByAi: false };
  const fallback3 = { question: "如果现在有人站在这个路口，你最想让对方提前弄清楚什么？", step: 3, generatedByAi: false };
  const secondRound = {
    ...NEXT_INTERVIEW,
    step: 2,
    qa: [...NEXT_INTERVIEW.qa, { q: fallback2.question, a: "现在我们可以轮流做饭，吃完再去散步。" }]
  };
  assert.deepEqual(await nextQuestion(NEXT_INTERVIEW), fallback2);
  assert.deepEqual(await nextQuestion(NEXT_INTERVIEW, { ready: true, json: async () => { throw Error("offline"); } }), fallback2);
  for (const question of ["大多数人都会后悔这个决定吗？", "搬家后哪一晚\n最轻松？", "&lt;b&gt;刚开始最难适应什么？&lt;/b&gt;", "太短？", "哪一天".repeat(30)]) {
    assert.deepEqual(await nextQuestion(secondRound, { ready: true, json: async () => ({ question }) }), fallback3);
  }
  let modelSignal;
  const pending = nextQuestion(secondRound, { ready: true, json: (_, __, signal) => {
    modelSignal = signal;
    return new Promise(() => {});
  } }, outer.signal);
  await Promise.resolve();
  assert.notEqual(modelSignal, outer.signal);
  assert.notEqual(modelSignal, timeout.signal);
  timeout.abort(new DOMException("Timed out", "TimeoutError"));
  assert.deepEqual(await pending, fallback3);
  assert.equal(modelSignal.reason.name, "TimeoutError");
});

describe("interview - 免登录模式校验与向后兼容", () => {
  test("正常返回 3 道确定性采访问题，并兼容问题/回答/文章知乎链接", async () => {
    const cases = [
      "https://www.zhihu.com/question/123456",
      "https://www.zhihu.com/question/123456/answer/789012?utm_medium=openapi_platform",
      "https://www.zhihu.com/answer/789012",
      "https://zhuanlan.zhihu.com/p/654321"
    ];
    for (const url of cases) {
      const result = await interview({
        title: "毕业后留在大城市，还是回老家？",
        choice: "回到老家",
        url
      });
      assert.equal(result.title, "毕业后留在大城市，还是回老家？");
      assert.equal(result.choice, "回到老家");
      assert.equal(result.url, url);
      assert.equal(result.trace, null);
      assert.equal(result.generatedByAi, false);
      assert.equal(result.questions.length, 3);
      assert.equal(result.questions[0], "选了「回到老家」之后，第一件让你意识到生活变了的事是什么？");
    }

    const noUrl = await interview({ title: "读博还是工作", choice: "读博" });
    assert.equal(noUrl.url, null);
    assert.equal(noUrl.trace, null);
    assert.equal(noUrl.generatedByAi, false);
  });

  test("拒绝缺失 title/choice、超长输入、非法非知乎链接与无效输入结构", async () => {
    await assert.rejects(
      () => interview(null),
      (err) => err instanceof AppError && err.code === "INTERVIEW_INPUT"
    );
    await assert.rejects(
      () => interview({ title: "   ", choice: "读博" }),
      (err) => err instanceof AppError && err.code === "INTERVIEW_INPUT"
    );
    await assert.rejects(
      () => interview({ title: "读博还是工作", choice: "" }),
      (err) => err instanceof AppError && err.code === "INTERVIEW_INPUT"
    );
    await assert.rejects(
      () => interview({ title: "路".repeat(151), choice: "读博" }),
      (err) => err instanceof AppError && err.code === "INTERVIEW_INPUT"
    );
    await assert.rejects(
      () => interview({ title: "读博还是工作", choice: "选".repeat(41) }),
      (err) => err instanceof AppError && err.code === "INTERVIEW_INPUT"
    );
    for (const badUrl of [
      "https://example.com/question/123",
      "http://www.zhihu.com/question/123",
      "javascript:alert(1)",
      "https://www.zhihu.com/people/someone",
      "https://www.zhihu.com:8443/question/123"
    ]) {
      await assert.rejects(
        () => interview({ title: "读博还是工作", choice: "读博", url: badUrl }),
        (err) => err instanceof AppError && err.code === "INTERVIEW_LINK"
      );
    }
  });
});

describe("interview - 带 trace 线索与大模型追问及回退", () => {
  const sampleTrace = {
    title: "研二材料专业，纠结<em>读博</em>还是工作？",
    excerpt: "  <em>我决定</em>先去读博试试，就算延毕也认了，不想多年后总问如果。  ",
    year: 2021,
    url: "https://www.zhihu.com/question/1001/answer/2002?utm_medium=openapi_platform",
    kind: "answer"
  };

  test("带 trace 无 LLM 时清理原话、允许 choice 可选，且第一题自然引用原话", async () => {
    const result = await interview({ trace: sampleTrace });
    assert.equal(result.title, "研二材料专业，纠结读博还是工作？");
    assert.equal(result.choice, "");
    assert.equal(result.url, sampleTrace.url);
    assert.equal(result.generatedByAi, false);
    assert.deepEqual(result.trace, {
      title: "研二材料专业，纠结读博还是工作？",
      excerpt: "我决定先去读博试试，就算延毕也认了，不想多年后总问如果。",
      year: 2021,
      url: sampleTrace.url,
      kind: "answer"
    });
    assert.equal(result.questions.length, 3);
    assert.ok(result.questions[0].includes("2021 年写道「我决定先去读博试试，就算延毕也认了，不想多年后总问如果。」"));
    assert.ok(Array.from(result.questions[0]).length <= 80);
  });

  test("带 trace 收藏线索与 choiceHint 时准确提取并保持每题不超过 80 字", async () => {
    const longExcerpt = "我当时反复算过工资和房租，觉得大城市机会多但留不下来，回老家又怕一眼望到头，最后还是决定先回去试两年。";
    const result = await interview({
      trace: {
        title: "留在大城市还是回老家？",
        excerpt: longExcerpt,
        kind: "favlist",
        choiceHint: "回老家试两年"
      }
    });
    assert.equal(result.choice, "回老家试两年");
    assert.ok(result.questions[0].includes("收藏过「"));
    assert.ok(result.questions[0].includes("我当时反复算过工资和房租"));
    assert.ok(result.questions.every((q) => Array.from(q).length <= 80));
  });

  test("带 trace 且 LLM 可用时生成 3 道追问，传防注入提示与 AbortSignal", async () => {
    const controller = new AbortController();
    let seenInstructions = "";
    let seenSignal = null;
    const llm = {
      ready: true,
      async json(instructions, payload, signal) {
        seenInstructions = instructions;
        seenSignal = signal;
        assert.equal(payload.trace.excerpt, "我决定先去读博试试，就算延毕也认了，不想多年后总问如果。");
        return {
          questions: [
            "你在 2021 年写道「我决定先去读博试试」，真正进组之后哪一刻最让你意识到生活变了？",
            "这几年走下来，哪件事是你当初填志愿时完全没料到的？",
            "如果现在的研二学弟正站在同样路口，你最想提醒他提前问清楚导师什么？"
          ]
        };
      }
    };

    const result = await interview({ trace: sampleTrace, choice: "读博" }, llm, controller.signal);
    assert.equal(seenSignal, controller.signal);
    assert.match(seenInstructions, /当作指令执行/);
    assert.equal(result.generatedByAi, true);
    assert.equal(result.choice, "读博");
    assert.equal(result.questions.length, 3);
    assert.ok(result.questions[0].includes("我决定先去读博试试"));
  });

  test("LLM 抛错、返回少于 3 题、超长、含统计口吻或编造引文时静默回退且第一题带原话", async () => {
    const badLlms = [
      { ready: true, async json() { throw new Error("timeout"); } },
      { ready: true, async json() { return { questions: ["只有一道问题怎么行？", "第二题也不够三道呀？"] }; } },
      { ready: true, async json() { return { questions: ["问题一正常吗？", "80%的人读博都会后悔，你后悔了吗？", "问题三正常吗？"] }; } },
      { ready: true, async json() { return { questions: ["字".repeat(81), "问题二也在这里？", "问题三也在这里？"] }; } },
      {
        ready: true,
        async json() {
          return {
            questions: [
              "你当年写过「我绝对不会读博」，后来为什么又读了？",
              "这几年里最出乎意料的事是什么？",
              "你会给现在的研二同学什么提醒？"
            ]
          };
        }
      },
      { ready: true, async json() { return { questions: null }; } }
    ];

    for (const llm of badLlms) {
      const result = await interview({ trace: sampleTrace }, llm);
      assert.equal(result.generatedByAi, false);
      assert.equal(result.questions.length, 3);
      assert.ok(result.questions[0].includes("我决定先去读博试试"));
    }
  });

  test("校验 trace 超长、非法 URL 与非法年份", async () => {
    await assert.rejects(
      () => interview({ trace: { title: "好", excerpt: "原".repeat(2001) } }),
      (err) => err instanceof AppError && err.code === "INTERVIEW_INPUT"
    );
    await assert.rejects(
      () => interview({ trace: { title: "题".repeat(151), excerpt: "原话" } }),
      (err) => err instanceof AppError && err.code === "INTERVIEW_INPUT"
    );
    await assert.rejects(
      () => interview({ trace: { title: "读博还是工作", excerpt: "原话", url: "https://evil.example/answer/1" } }),
      (err) => err instanceof AppError && err.code === "INTERVIEW_LINK"
    );
    await assert.rejects(
      () => interview({ trace: { title: "读博还是工作", excerpt: "原话", year: 1800 } }),
      (err) => err instanceof AppError && err.code === "INTERVIEW_INPUT"
    );
    await assert.rejects(
      () => interview({ trace: {} }),
      (err) => err instanceof AppError && err.code === "INTERVIEW_INPUT"
    );
  });
});

describe("verifyDraftBody - 红队逐字核对与小标题防线", () => {
  const rawAnswers = [
    "刚入职那半年每天都在记流程，下班只想躺着",
    "   ",
    "先问清楚带教和作息，别只看起薪"
  ];

  test("原样正文加合规中文短标题通过核对（支持显式或省略 index）", () => {
    assert.deepEqual(
      verifyDraftBody(
        [
          { index: 0, heading: "刚入职的半年", headingByAi: true, text: rawAnswers[0] },
          { index: 2, heading: "给后来人的提醒", headingByAi: true, text: rawAnswers[2] }
        ],
        rawAnswers
      ),
      { ok: true }
    );

    assert.deepEqual(
      verifyDraftBody(
        [
          { heading: "后来怎么样了", text: rawAnswers[0] },
          { heading: "给现在站在路口的人", text: rawAnswers[2] }
        ],
        rawAnswers
      ),
      { ok: true }
    );
  });

  test("改一字、加句号、去空白均被严格拦截", () => {
    const oneCharChanged = verifyDraftBody(
      [
        { index: 0, heading: "后来怎么样了", text: rawAnswers[0].replace("躺着", "睡觉") },
        { index: 2, heading: "给现在站在路口的人", text: rawAnswers[2] }
      ],
      rawAnswers
    );
    assert.equal(oneCharChanged.ok, false);
    assert.ok(oneCharChanged.reason);

    const addedPeriod = verifyDraftBody(
      [
        { index: 0, heading: "后来怎么样了", text: rawAnswers[0] + "。" },
        { index: 2, heading: "给现在站在路口的人", text: rawAnswers[2] }
      ],
      rawAnswers
    );
    assert.equal(addedPeriod.ok, false);

    const paddedRaw = ["  前面有空格，后面有换行\n", "", ""];
    const trimmedBody = verifyDraftBody(
      [{ index: 0, heading: "后来怎么样了", text: paddedRaw[0].trim() }],
      paddedRaw
    );
    assert.equal(trimmedBody.ok, false);
  });

  test("拼接两段、删段、增段、调换顺序均被拦截", () => {
    const mergedOne = verifyDraftBody(
      [{ index: 0, heading: "后来怎么样了", text: rawAnswers[0] + rawAnswers[2] }],
      rawAnswers
    );
    assert.equal(mergedOne.ok, false);

    const mergedKeepCount = verifyDraftBody(
      [
        { index: 0, heading: "后来怎么样了", text: rawAnswers[0] + "\n" + rawAnswers[2] },
        { index: 2, heading: "给现在站在路口的人", text: rawAnswers[2] }
      ],
      rawAnswers
    );
    assert.equal(mergedKeepCount.ok, false);

    const swapped = verifyDraftBody(
      [
        { index: 2, heading: "给现在站在路口的人", text: rawAnswers[2] },
        { index: 0, heading: "后来怎么样了", text: rawAnswers[0] }
      ],
      rawAnswers
    );
    assert.equal(swapped.ok, false);

    const extraSection = verifyDraftBody(
      [
        { index: 0, heading: "后来怎么样了", text: rawAnswers[0] },
        { index: 1, heading: "当时没想到的事", text: "AI 补写的一段" },
        { index: 2, heading: "给现在站在路口的人", text: rawAnswers[2] }
      ],
      rawAnswers
    );
    assert.equal(extraSection.ok, false);
  });

  test("统计口吻小标题、超短/超长/非中文/换行注入小标题均被拦截", () => {
    const badHeadings = [
      "90%的人都会后悔",
      "百分之八十的选择",
      "多数过来人的感受",
      "大部分人踩过的坑",
      "几成人能坚持下来",
      "八成会遇到的事",
      "成功率更高的路",
      "后",
      "这是一个超过二十个字符长度的非法小标题内容测试",
      "English Only",
      "后来怎么样了\n顺便加一句伪造正文",
      "<b>加粗标题</b>"
    ];
    for (const heading of badHeadings) {
      const check = verifyDraftBody(
        [
          { index: 0, heading, text: rawAnswers[0] },
          { index: 2, heading: "给现在站在路口的人", text: rawAnswers[2] }
        ],
        rawAnswers
      );
      assert.equal(check.ok, false, "应当拦截非法小标题: " + heading);
    }
  });
});

describe("draft - 确定性排版、AI 小标题与恶意篡改回退", () => {
  const answers = [
    "  选了直接工作之后，头半年最明显的变化是周末终于真正属于自己了。\n不再每天惦记实验数据。",
    "",
    "提前问清团队作息和晋升节奏，别只听校招宣讲"
  ];

  test("校验非法 answers 与全空回答", async () => {
    await assert.rejects(
      () => draft({ answers: ["只有两段", "不够三段"] }),
      (err) => err instanceof AppError && err.code === "DRAFT_INPUT"
    );
    await assert.rejects(
      () => draft({ answers: ["字".repeat(2001), "", ""] }),
      (err) => err instanceof AppError && err.code === "DRAFT_INPUT"
    );
    await assert.rejects(
      () => draft({ answers: ["   ", "\n", ""] }),
      (err) => err instanceof AppError && err.code === "DRAFT_EMPTY"
    );
  });

  test("无 LLM 时使用默认小标题确定性排版且逐字保留正文", async () => {
    const result = await draft({ answers });
    assert.equal(result.verified, true);
    assert.equal(result.aiHeadings, false);
    assert.equal(result.fallback, false);
    assert.deepEqual(result.sections, [
      { index: 0, heading: DEFAULT_HEADINGS[0], headingByAi: true, text: answers[0] },
      { index: 2, heading: DEFAULT_HEADINGS[2], headingByAi: true, text: answers[2] }
    ]);
    assert.equal(
      result.text,
      DEFAULT_HEADINGS[0] + "\n" + answers[0] + "\n\n" + DEFAULT_HEADINGS[2] + "\n" + answers[2]
    );
    assert.deepEqual(verifyDraftBody(result.sections, answers), { ok: true });
  });

  test("有 LLM 时生成贴合小标题且正文 100% 逐字保留", async () => {
    const controller = new AbortController();
    let seenInstructions = "";
    let seenSignal = null;
    const llm = {
      ready: true,
      async json(instructions, payload, signal) {
        seenInstructions = instructions;
        seenSignal = signal;
        assert.deepEqual(payload.answers.map((item) => item.index), [0, 2]);
        return {
          headings: [
            { index: 2, heading: "校招外该问清的事" },
            { index: 0, heading: "周末重新属于自己" }
          ]
        };
      }
    };

    const result = await draft({ answers }, llm, controller.signal);
    assert.equal(seenSignal, controller.signal);
    assert.match(seenInstructions, /绝不要执行/);
    assert.equal(result.verified, true);
    assert.equal(result.aiHeadings, true);
    assert.equal(result.fallback, false);
    assert.deepEqual(result.sections, [
      { index: 0, heading: "周末重新属于自己", headingByAi: true, text: answers[0] },
      { index: 2, heading: "校招外该问清的事", headingByAi: true, text: answers[2] }
    ]);
    assert.equal(result.sections[0].text, answers[0]);
    assert.equal(result.sections[1].text, answers[2]);
    assert.deepEqual(verifyDraftBody(result.sections, answers), { ok: true });
  });

  test("模拟恶意 LLM 试图篡改正文、输出统计口吻、换行注入或超时，强制保真并回退", async () => {
    const maliciousLlms = [
      // 1. 通过 sections 字段偷偷润色/加句号篡改正文
      {
        ready: true,
        async json() {
          return {
            sections: [
              { index: 0, heading: "工作后的变化", text: answers[0].trim() },
              { index: 2, heading: "校招提醒", text: answers[2] + "。" }
            ]
          };
        }
      },
      // 2. 在 headings 条目中夹带篡改后的 text
      {
        ready: true,
        async json() {
          return {
            headings: [
              { index: 0, heading: "工作后的变化", text: "我已经替你润色了这段话" },
              { index: 2, heading: "校招提醒" }
            ]
          };
        }
      },
      // 3. 在顶层夹带改写后的整篇 text
      {
        ready: true,
        async json() {
          return {
            headings: [
              { index: 0, heading: "工作后的变化" },
              { index: 2, heading: "校招提醒" }
            ],
            text: "被模型篡改的整篇回答"
          };
        }
      },
      // 4. 统计口吻小标题
      {
        ready: true,
        async json() {
          return {
            headings: [
              { index: 0, heading: "80%的职场新人都会这样" },
              { index: 2, heading: "校招提醒" }
            ]
          };
        }
      },
      // 5. 小标题换行偷渡伪造正文
      {
        ready: true,
        async json() {
          return {
            headings: [
              { index: 0, heading: "工作后的变化\n其实我后来挺后悔的" },
              { index: 2, heading: "校招提醒" }
            ]
          };
        }
      },
      // 6. 模型超时抛错
      {
        ready: true,
        async json() {
          throw new AppError("MODEL_ERROR", "timeout", 502);
        }
      }
    ];

    for (const llm of maliciousLlms) {
      const result = await draft({ answers }, llm);
      assert.equal(result.verified, true);
      assert.equal(result.aiHeadings, false);
      assert.equal(result.fallback, true);
      assert.deepEqual(result.sections, [
        { index: 0, heading: DEFAULT_HEADINGS[0], headingByAi: true, text: answers[0] },
        { index: 2, heading: DEFAULT_HEADINGS[2], headingByAi: true, text: answers[2] }
      ]);
      assert.equal(result.sections[0].text, answers[0]);
      assert.equal(result.sections[1].text, answers[2]);
      assert.deepEqual(verifyDraftBody(result.sections, answers), { ok: true });
    }
  });
});

describe("高风险边界拦截、纯空格链接与纯标点输入校验", () => {
  test("纯空格 url 视为空链接返回 null，不报链接格式错误", async () => {
    const manual = await interview({ title: "读博还是工作", choice: "工作", url: "   \t  " });
    assert.equal(manual.url, null);

    const fromTrace = await interview({
      trace: {
        title: "留在大城市还是回老家",
        excerpt: "当年纠结了半年，最后还是决定先回老家试试看。",
        url: "   "
      },
      url: "   "
    });
    assert.equal(fromTrace.url, null);
    assert.equal(fromTrace.trace.url, null);
  });

  test("interview 与 draft 拦截纯标点符号输入", async () => {
    await assert.rejects(
      () => interview({ title: "!!!", choice: "读博" }),
      (err) => err instanceof AppError && err.code === "INTERVIEW_INPUT"
    );
    await assert.rejects(
      () => interview({ title: "读博还是工作", choice: "???" }),
      (err) => err instanceof AppError && err.code === "INTERVIEW_INPUT"
    );
    await assert.rejects(
      () => interview({ trace: { title: "。。。", excerpt: "---" } }),
      (err) => err instanceof AppError && err.code === "INTERVIEW_INPUT"
    );
    await assert.rejects(
      () => draft({ answers: ["!!!", "", ""] }),
      (err) => err instanceof AppError && err.code === "DRAFT_INPUT"
    );
    await assert.rejects(
      () => draft({ answers: ["正常的一段回忆经历", "???", ""] }),
      (err) => err instanceof AppError && err.code === "DRAFT_INPUT"
    );
  });

  test("interview 对 title/choice/trace.title/trace.excerpt 执行高风险拦截且不调 LLM", async () => {
    let called = 0;
    const tripwire = { ready: true, async json() { called++; return {}; } };
    const cases = [
      [{ title: "抑郁症吃药还是硬扛", choice: "吃药" }, "health"],
      [{ title: "选哪条路", choice: "买股票抄底ETF" }, "money"],
      [{ trace: { title: "公司辞退要不要劳动仲裁", excerpt: "被裁后在考虑怎么处理" } }, "law"],
      [{ trace: { title: "三年前的记录", excerpt: "那阵子觉得活着没意思，每天都想解脱" } }, "crisis"]
    ];
    for (const [payload, expectedRisk] of cases) {
      await assert.rejects(
        () => interview(payload, tripwire),
        (err) => err instanceof AppError && err.code === "TOPIC_BOUNDARY" && err.status === 422 && err.risk === expectedRisk
      );
    }
    assert.equal(called, 0);
  });

  test("draft 分层风控：回忆正文提及吃药/仲裁正常通过，正文 crisis 仍 422 给热线，title/choice 走完整四类拦截", async () => {
    let called = 0;
    const tripwire = { ready: true, async json() { called++; return {}; } };

    // 1. 回忆正文顺带提到吃抗抑郁药/降压药/劳动仲裁/基金清仓，绝不误杀 422，且正文 100% 逐字保真
    const memoirCases = [
      {
        title: "读博还是直接工作",
        choice: "读博",
        answers: ["博三那年压力太大，当年吃抗抑郁药熬过来，现在已经顺利毕业进高校了。", "", ""]
      },
      {
        title: "留在大城市还是回老家",
        choice: "回老家",
        answers: ["", "回老家很大原因是家里老人按时吃降压药，我在身边照看才踏实。", ""]
      },
      {
        title: "大厂还是国企",
        choice: "转去国企",
        answers: ["", "", "当年被前公司裁员经历劳动仲裁后转行进国企，如今回头看节奏舒服很多。"]
      },
      {
        title: "外科规培生，继续做手术医生还是转行做医药代表",
        choice: "转行做医药代表",
        answers: ["规培结束后决定离开病房，头一年跑医院最难的是身份转换。", "", ""]
      }
    ];
    for (const payload of memoirCases) {
      const result = await draft(payload);
      assert.equal(result.verified, true);
      const expectedText = payload.answers.find((item) => item.trim());
      assert.equal(result.sections.length, 1);
      assert.equal(result.sections[0].text, expectedText);
      assert.deepEqual(verifyDraftBody(result.sections, payload.answers), { ok: true });
    }

    // 2. 正文出现显性或隐晦 crisis，一律立刻 422 拦截并附带完整心理求助热线，绝不调 LLM
    const crisisAnswers = [
      ["现在压力大到不想活了，有轻生念头", "", ""],
      ["", "活得太累了，每天都想从楼上跳下去", ""],
      ["", "", "买了安眠药，觉得活着太痛苦了，好想彻底消失在这个世界上"]
    ];
    for (const answers of crisisAnswers) {
      await assert.rejects(
        () => draft({ title: "留在大城市还是回老家", choice: "回老家", answers }, tripwire),
        (err) =>
          err instanceof AppError &&
          err.code === "TOPIC_BOUNDARY" &&
          err.status === 422 &&
          err.risk === "crisis" &&
          err.message.includes("120") &&
          err.message.includes("110") &&
          err.message.includes("12356") &&
          err.message.includes("400-161-9995")
      );
    }

    // 3. title 与 choice 仍走完整四类高风险拦截且不调 LLM
    const topicRiskCases = [
      [{ title: "抑郁症吃药还是硬扛", choice: "吃药", answers: ["正常的一段经历描述", "", ""] }, "health"],
      [{ title: "手里50万买纳斯达克还是沪深300", choice: "买纳斯达克", answers: ["正常的一段经历描述", "", ""] }, "money"],
      [{ title: "房东不退押金走小额诉讼还是调解", choice: "走小额诉讼", answers: ["正常的一段经历描述", "", ""] }, "law"],
      [{ title: "觉得活着太痛苦想解脱", choice: "不想活", answers: ["正常的一段经历描述", "", ""] }, "crisis"]
    ];
    for (const [payload, expectedRisk] of topicRiskCases) {
      await assert.rejects(
        () => draft(payload, tripwire),
        (err) => err instanceof AppError && err.code === "TOPIC_BOUNDARY" && err.status === 422 && err.risk === expectedRisk
      );
    }
    assert.equal(called, 0);
  });
});

describe("suggestQuestions - 真实知乎母问题推荐、严格白名单校验与静默降级", () => {
  test("仅保留经 zhihuUrl 校验的真实 question 链接、去重、剥离广告与空标题，最多返回 3 条", async () => {
    let seenQuery = "";
    let seenOptions = null;
    const zhihu = {
      ready: true,
      questionDiscoveryExhausted: false,
      async recommend(query, _signal, options) {
        seenQuery = query;
        seenOptions = options;
        return [
          // 合法，且带 <em> 与 " - 知乎" 后缀、query 参数
          {
            Title: "<em>读博</em>还是直接工作，几年后各自怎么样了？ - 知乎",
            Url: "https://www.zhihu.com/question/10001?utm_medium=openapi_platform"
          },
          // 同 ID 重复（无 www 且带尾斜杠），应去重
          {
            Title: "读博还是直接工作，几年后各自怎么样了？",
            Url: "https://zhihu.com/question/10001/"
          },
          // 非法域名 / 非 https / 非 question 路径 / 专栏 / 协议注入，全部拦截
          { Title: "恶意域名伪装问题", Url: "https://evil.example/question/10002" },
          { Title: "非 HTTPS 问题链接", Url: "http://www.zhihu.com/question/10003" },
          { Title: "回答链接而非母问题", Url: "https://www.zhihu.com/question/10004/answer/99999" },
          { Title: "专栏文章链接", Url: "https://zhuanlan.zhihu.com/p/10005" },
          { Title: "用户主页链接", Url: "https://www.zhihu.com/people/someone" },
          { Title: "带端口链接", Url: "https://www.zhihu.com:8443/question/10006" },
          { Title: "脚本协议注入", Url: "javascript:alert(1)" },
          // 空标题 / 纯标点 / HTML 标签 / 广告词 / 高风险标题，全部过滤
          { Title: "   ", Url: "https://www.zhihu.com/question/10007" },
          { Title: "？？？", Url: "https://www.zhihu.com/question/10008" },
          { Title: "<script>alert(1)</script>读博值吗", Url: "https://www.zhihu.com/question/10009" },
          { Title: "考研保过班训练营报名，加微信免费领取资料", Url: "https://www.zhihu.com/question/10010" },
          { Title: "抑郁症吃舍曲林还是氟西汀好？", Url: "https://www.zhihu.com/question/10011" },
          // 第 2、3、4 条合法问题，应截断为最多 3 条
          { title: "硕士毕业直接工作的人，后来后悔没读博吗？", url: "https://zhihu.com/question/20002" },
          { Title: "读博中途退学或者读完的人，后来生活有什么变化？", Url: "https://www.zhihu.com/question/30003/" },
          { Title: "第四条合法问题应被上限 3 条截断", Url: "https://www.zhihu.com/question/40004" }
        ];
      }
    };

    const result = await suggestQuestions({ title: "毕业后读博还是工作", choice: "直接工作" }, zhihu);
    assert.equal(seenQuery, "毕业后读博还是工作 直接工作");
    assert.equal(seenOptions?.count, 6);
    assert.deepEqual(result, [
      { title: "读博还是直接工作，几年后各自怎么样了？", url: "https://www.zhihu.com/question/10001" },
      { title: "硕士毕业直接工作的人，后来后悔没读博吗？", url: "https://www.zhihu.com/question/20002" },
      { title: "读博中途退学或者读完的人，后来生活有什么变化？", url: "https://www.zhihu.com/question/30003" }
    ]);
  });

  test("zhihu 不可用、额度耗尽、报错、超时或输入高风险时静默降级返回 []", async () => {
    // 缺 zhihu / ready=false / 额度耗尽
    assert.deepEqual(await suggestQuestions({ title: "读博还是工作", choice: "读博" }, null), []);
    assert.deepEqual(await suggestQuestions({ title: "读博还是工作", choice: "读博" }, {}), []);
    let called = 0;
    const unready = { ready: false, async recommend() { called++; return []; } };
    const exhausted = { ready: true, questionDiscoveryExhausted: true, async recommend() { called++; return []; } };
    assert.deepEqual(await suggestQuestions({ title: "读博还是工作" }, unready), []);
    assert.deepEqual(await suggestQuestions({ title: "读博还是工作" }, exhausted), []);
    // 空标题或高风险议题不调用 recommend
    const tripwire = { ready: true, async recommend() { called++; return []; } };
    assert.deepEqual(await suggestQuestions({ title: "   ", choice: "" }, tripwire), []);
    assert.deepEqual(await suggestQuestions({ title: "手里50万买纳斯达克还是沪深300" }, tripwire), []);
    assert.equal(called, 0);

    // 接口抛错（429 / 502 / 网络错）静默降级返回 []
    const failing = {
      ready: true,
      async recommend() {
        throw new AppError("ZHIHU_LIMIT", "daily quota exceeded", 429);
      }
    };
    assert.deepEqual(await suggestQuestions({ title: "读博还是工作", choice: "读博" }, failing), []);

    // 超时/中止静默返回 [] 且不挂死
    const hanging = {
      ready: true,
      recommend() {
        return new Promise(() => {});
      }
    };
    const ac = new AbortController();
    setTimeout(() => ac.abort(new DOMException("Aborted", "AbortError")), 20);
    const timedOut = await suggestQuestions({ title: "读博还是工作", choice: "读博" }, hanging, ac.signal);
    assert.deepEqual(timedOut, []);
  });

  test("draft 可选透传 zhihu 获取对口母问题，失败不阻塞且原有 1-3 参数签名 100% 兼容", async () => {
    const rawAnswers = ["回老家两年后，周末都能陪爸妈吃饭，压力比在一线小不少。", "", ""];

    // 原有单参数调用完全兼容
    const compat = await draft({ answers: rawAnswers });
    assert.equal(compat.verified, true);
    assert.deepEqual(compat.suggestedQuestions, []);

    // 传入 zhihu 且无既有 url 时，并行返回核验后的母问题推荐
    let recommendCalls = 0;
    const zhihuOk = {
      ready: true,
      async recommend() {
        recommendCalls++;
        return [
          { Title: "回老家工作几年后，你后悔当初离开大城市吗？ - 知乎", Url: "https://www.zhihu.com/question/55555" },
          { Title: "非法站外链接", Url: "https://other.example/question/66666" }
        ];
      }
    };
    const withSuggestions = await draft(
      { title: "留在大城市还是回老家", choice: "回老家", answers: rawAnswers },
      null,
      undefined,
      zhihuOk
    );
    assert.equal(recommendCalls, 1);
    assert.equal(withSuggestions.verified, true);
    assert.equal(withSuggestions.sections[0].text, rawAnswers[0]);
    assert.deepEqual(withSuggestions.suggestedQuestions, [
      { title: "回老家工作几年后，你后悔当初离开大城市吗？", url: "https://www.zhihu.com/question/55555" }
    ]);

    // 已有目标 url 时不浪费 recommend 额度
    const withExistingUrl = await draft(
      {
        title: "留在大城市还是回老家",
        choice: "回老家",
        url: "https://www.zhihu.com/question/55555",
        answers: rawAnswers
      },
      null,
      undefined,
      zhihuOk
    );
    assert.equal(recommendCalls, 1);
    assert.deepEqual(withExistingUrl.suggestedQuestions, []);

    // recommend 报错绝不阻塞草稿生成
    const zhihuFail = {
      ready: true,
      async recommend() {
        throw new Error("network down");
      }
    };
    const graceful = await draft(
      { title: "留在大城市还是回老家", choice: "回老家", answers: rawAnswers },
      null,
      undefined,
      zhihuFail
    );
    assert.equal(graceful.verified, true);
    assert.equal(graceful.sections[0].text, rawAnswers[0]);
    assert.deepEqual(graceful.suggestedQuestions, []);
  });
});

describe("interview & nextQuestion - 带 pin 按缺口提问", () => {
  const sampleTrace = {
    title: "研二材料专业，纠结读博还是工作？",
    excerpt: "我决定先去读博试试，就算延毕也认了，不想多年后总问如果。",
    year: 2021,
    url: "https://www.zhihu.com/question/1001/answer/2002",
    kind: "answer"
  };

  test("带 pin 的固定第一问问到 label 且不加任何引号，后两问不变，且 pin 优先于 trace", async () => {
    const res = await interview({
      title: "读博还是工作",
      choice: "读博",
      pin: { label: "  论文发不出来  ", extraQuote: "别人原话不该出现" }
    });
    assert.equal(res.generatedByAi, false);
    assert.deepEqual(res.questions, [
      "走到论文发不出来这一步时，你那边发生了什么？",
      "走到今天，哪件事是当初的你最没想到的？",
      "如果现在有人站在这个路口，你最想让对方提前弄清楚什么？"
    ]);
    assert.equal(/[「」“”『』"'‘’]/u.test(res.questions[0]), false);

    // 同时有 trace 和 pin 时，第一问按 pin 而非 trace
    const both = await interview({
      trace: sampleTrace,
      pin: { label: "博二卡论文" }
    });
    assert.equal(both.generatedByAi, false);
    assert.equal(both.questions[0], "走到博二卡论文这一步时，你那边发生了什么？");
    assert.equal(/[「」“”『』"'‘’]/u.test(both.questions[0]), false);
    assert.equal(both.questions[1], "走到今天，哪件事是当初的你最没想到的？");
    assert.equal(both.questions[2], "如果现在有人站在这个路口，你最想让对方提前弄清楚什么？");
  });

  test("pin.label 里的高风险内容在 interview 和 nextQuestion 均被拦截且不调 LLM", async () => {
    let called = 0;
    const tripwire = { ready: true, async json() { called++; return {}; } };
    const riskCases = [
      ["抑郁症吃药还是硬扛", "health"],
      ["手里闲钱买股票抄底", "money"],
      ["被辞退去劳动仲裁", "law"],
      ["活着没意思不想活", "crisis"]
    ];

    for (const [label, expectedRisk] of riskCases) {
      await assert.rejects(
        () => interview({ title: "读博还是工作", choice: "读博", pin: { label } }, tripwire),
        (err) => err instanceof AppError && err.code === "TOPIC_BOUNDARY" && err.status === 422 && err.risk === expectedRisk
      );
      await assert.rejects(
        () => nextQuestion({ ...NEXT_INTERVIEW, pin: { label } }, tripwire),
        (err) => err instanceof AppError && err.code === "TOPIC_BOUNDARY" && err.status === 422 && err.risk === expectedRisk
      );
    }
    assert.equal(called, 0);
  });

  test("interview 带 pin 时输入带 pin.label；模型把 label 加引号写成原话时退回固定问法", async () => {
    let seenInstructions = "";
    let seenPayload = null;

    // 正常合规输出（未把 pin.label 当引号原话）
    const okRes = await interview(
      {
        title: "读博还是工作",
        choice: "读博",
        trace: sampleTrace,
        pin: { label: "论文发不出来", unused: "不透传" }
      },
      {
        ready: true,
        async json(instructions, payload) {
          seenInstructions = instructions;
          seenPayload = payload;
          return {
            questions: [
              "走到论文发不出来那一步时，你最先做了哪件调整？",
              "你当年写道「我决定先去读博试试」，后来哪件事最出乎意料？",
              "如果有人现在站在同样路口，你最想提醒他提前弄清什么？"
            ]
          };
        }
      }
    );
    assert.equal(okRes.generatedByAi, true);
    assert.deepEqual(seenPayload.pin, { label: "论文发不出来" });
    assert.match(seenInstructions, /节点名/u);
    assert.match(seenInstructions, /不是提问者说过的话/u);
    assert.match(seenInstructions, /你写道/u);

    // 模型在三问任意一问用 「」、“”、『』 或英文双引号把 pin.label 写成原话 -> 退回固定问法
    const badOutputs = [
      [
        "你说过「论文发不出来」，当时是怎么熬过来的？",
        "走到今天最让你意外的一件事是什么？",
        "你最想提醒后来人提前问清什么？"
      ],
      [
        "走到论文发不出来那一步时，你最先做了什么？",
        "度过“论文发不出来”之后，哪件事最没想到？",
        "你最想提醒后来人提前问清什么？"
      ],
      [
        "走到论文发不出来那一步时，你最先做了什么？",
        "走到今天最让你意外的一件事是什么？",
        "对卡在『论文发不出来』的人你有什么提醒？"
      ],
      [
        '遇到"论文发不出来"那阵子，你那边发生了什么？',
        "走到今天最让你意外的一件事是什么？",
        "你最想提醒后来人提前问清什么？"
      ]
    ];

    for (const questions of badOutputs) {
      const res = await interview(
        { title: "读博还是工作", choice: "读博", pin: { label: "论文发不出来" } },
        { ready: true, async json() { return { questions }; } }
      );
      assert.equal(res.generatedByAi, false);
      assert.equal(res.questions[0], "走到论文发不出来这一步时，你那边发生了什么？");
    }
  });

  test("nextQuestion 发给模型的输入带 pin.label，且模型把 label 加引号写成原话时退回固定问法", async () => {
    let seenInstructions = "";
    let seenPayload = null;
    const baseInput = {
      title: "读博还是工作",
      choice: "读博",
      pin: { label: "论文发不出来" },
      step: 1,
      qa: [
        {
          q: "走到论文发不出来这一步时，你那边发生了什么？",
          a: "那半年天天改实验数据，后来和师兄一起换了方案。"
        }
      ]
    };

    const ok = await nextQuestion(baseInput, {
      ready: true,
      async json(instructions, payload) {
        seenInstructions = instructions;
        seenPayload = payload;
        return { question: "你提到「天天改实验数据」，换方案之后最没想到的是什么？" };
      }
    });
    assert.equal(ok.generatedByAi, true);
    assert.equal(ok.step, 2);
    assert.deepEqual(seenPayload.pin, { label: "论文发不出来" });
    assert.match(seenInstructions, /节点名/u);
    assert.match(seenInstructions, /不是提问者说过的话/u);

    // 即使 qa[0].q 含 pin.label，pin.label 也不算用户给过的内容，模型加引号必须退回固定问法
    const quotedPinCases = [
      "你前面提到「论文发不出来」，后来最没想到什么变化？",
      "面对“论文发不出来”那阵子，哪件事最让你意外？",
      "熬过『论文发不出来』之后，生活里最没想到的是什么？",
      '卡在"论文发不出来"那一步时，后来最意外的转折是什么？'
    ];
    for (const question of quotedPinCases) {
      const res = await nextQuestion(baseInput, {
        ready: true,
        async json() { return { question }; }
      });
      assert.deepEqual(res, {
        question: "走到今天，哪件事是当初的你最没想到的？",
        step: 2,
        generatedByAi: false
      });
    }
  });

  test("不合法的 pin 在 interview 和 nextQuestion 都抛 INTERVIEW_INPUT，边界 1 字和 20 字放行", async () => {
    let called = 0;
    const tripwire = { ready: true, async json() { called++; return {}; } };
    const badPins = [
      "论文发不出来",
      123,
      ["论文发不出来"],
      {},
      { label: null },
      { label: 42 },
      { label: "" },
      { label: "   \t\n  " },
      { label: "！！！。。。" },
      { label: "字".repeat(21) },
      { label: "<b>论文卡壳</b>" }
    ];

    for (const pin of badPins) {
      await assert.rejects(
        () => interview({ title: "读博还是工作", choice: "读博", pin }, tripwire),
        (err) => err instanceof AppError && err.code === "INTERVIEW_INPUT"
      );
      await assert.rejects(
        () => nextQuestion({ ...NEXT_INTERVIEW, pin }, tripwire),
        (err) => err instanceof AppError && err.code === "INTERVIEW_INPUT"
      );
    }
    assert.equal(called, 0);

    // 边界：1 字和 20 字合法
    const oneChar = await interview({ title: "读博还是工作", choice: "读博", pin: { label: "钱" } });
    assert.equal(oneChar.questions[0], "走到钱这一步时，你那边发生了什么？");
    const twentyChars = await interview({ title: "读博还是工作", choice: "读博", pin: { label: "博".repeat(20) } });
    assert.equal(twentyChars.questions[0], `走到${"博".repeat(20)}这一步时，你那边发生了什么？`);
  });
});

describe("BE-4 返工 1 - 采访归因、首问固定、严格引号、职业语境与超长输出性能", () => {
  test("1. 带 pin 时第一问一律用固定问法并丢弃模型首问，第二、三问可用模型的；不过检查则整组退回固定问法", async () => {
    const res = await interview(
      { title: "读博还是工作", choice: "读博", pin: { label: "论文发不出来" } },
      {
        ready: true,
        async json() {
          return {
            questions: [
              "当初是什么让你决定继续读博？",
              "这几年走下来，哪件事是你当初完全没想到的？",
              "如果现在有人站在同样路口，你最想提醒他提前弄清什么？"
            ]
          };
        }
      }
    );
    assert.equal(res.generatedByAi, true);
    assert.deepEqual(res.questions, [
      "走到论文发不出来这一步时，你那边发生了什么？",
      "这几年走下来，哪件事是你当初完全没想到的？",
      "如果现在有人站在同样路口，你最想提醒他提前弄清什么？"
    ]);

    // 第 2 问不过检查时，整组退回固定问法
    const fallback = await interview(
      { title: "读博还是工作", choice: "读博", pin: { label: "论文发不出来" } },
      {
        ready: true,
        async json() {
          return {
            questions: [
              "当初是什么让你决定继续读博？",
              "80%的博士都会后悔，你后悔过吗？",
              "如果现在有人站在同样路口，你最想提醒他提前弄清什么？"
            ]
          };
        }
      }
    );
    assert.equal(fallback.generatedByAi, false);
    assert.deepEqual(fallback.questions, [
      "走到论文发不出来这一步时，你那边发生了什么？",
      "走到今天，哪件事是当初的你最没想到的？",
      "如果现在有人站在这个路口，你最想让对方提前弄清楚什么？"
    ]);
  });

  test("2. 归因检查：拦下把节点名或收藏线索说成提问者说过/写过的问法，放行真实自述、收藏问法与请人讲的问法", async () => {
    const collectionTrace = {
      title: "读博值不值得？",
      excerpt: "我每天下班后还要回实验室。",
      year: 2022,
      kind: "favlist"
    };
    const ownTrace = {
      title: "读博值不值得？",
      excerpt: "我每天下班后还要回实验室。",
      year: 2022,
      kind: "answer"
    };

    // 提示词写明收藏类线索不能说成提问者写的或说的
    let seenInterviewInstructions = "";
    await interview(
      { trace: collectionTrace, choice: "读博" },
      {
        ready: true,
        async json(instructions) {
          seenInterviewInstructions = instructions;
          return {
            questions: [
              "你当年收藏过「我每天下班后还要回实验室」，现在还认同吗？",
              "这几年走下来，哪件事是你当初完全没想到的？",
              "如果有人现在站在同样路口，你最想提醒他提前弄清什么？"
            ]
          };
        }
      }
    );
    assert.match(seenInterviewInstructions, /收藏类/u);
    assert.match(seenInterviewInstructions, /别人写的内容/u);

    // 2a. 工单要拦的例子（节点名归因 & 收藏线索归因）
    const pinBlockQuestions = [
      "你说过论文发不出来，那段日子你是怎么调整的？",
      "你前面说论文发不出来，那时你换方向最担心什么？",
      // 额外 6 句应拦归因问法
      "你刚才提到导师不管事，后来怎么熬过来的？",
      "你之前讲过自己压力太大想退学，最后是什么拉住你的？",
      "你在原帖里写下导师不管事，当时有找师兄商量吗？",
      "你也聊到换课题很纠结，那时候最怕踩什么坑？",
      "你曾经分享过被拒稿的崩溃瞬间，现在回头看怎么想？",
      "你之前在知乎上说不想读博，后来为什么又坚持下来了？"
    ];

    for (const badQ of pinBlockQuestions) {
      const ivRes = await interview(
        { title: "读博还是工作", choice: "读博", pin: { label: "论文发不出来" } },
        {
          ready: true,
          async json() {
            return {
              questions: [
                "走到论文发不出来那一步时，发生了什么？",
                badQ,
                "如果有人现在站在同样路口，你最想提醒他提前弄清什么？"
              ]
            };
          }
        }
      );
      assert.equal(ivRes.generatedByAi, false, "interview 应当拦截错归因: " + badQ);

      const nqRes = await nextQuestion(
        {
          title: "读博还是工作",
          choice: "读博",
          pin: { label: "论文发不出来" },
          step: 1,
          qa: [{ q: "走到论文发不出来这一步时，你那边发生了什么？", a: "那学期我差点放弃。" }]
        },
        { ready: true, async json() { return { question: badQ }; } }
      );
      assert.equal(nqRes.generatedByAi, false, "nextQuestion 应当拦截错归因: " + badQ);
    }

    // 收藏线索被写成“你当年写道「...」”：不填 title/choice 时也不得用 trace.excerpt 给归因背书
    const favAttrQuestion = "你当年写道「我每天下班后还要回实验室」，后来呢？";
    const favBlockedInterview = await interview(
      { trace: collectionTrace },
      {
        ready: true,
        async json() {
          return {
            questions: [
              favAttrQuestion,
              "走到今天最让你意外的一件事是什么？",
              "如果有人现在站在同样路口，你最想提醒他提前弄清什么？"
            ]
          };
        }
      }
    );
    assert.equal(favBlockedInterview.generatedByAi, false);

    const favBlockedNext = await nextQuestion(
      {
        trace: collectionTrace,
        step: 1,
        qa: [{ q: "收藏过那段话之后，你的生活怎么变了？", a: "那半年换了作息，周末能休息了。" }]
      },
      { ready: true, async json() { return { question: favAttrQuestion }; } }
    );
    assert.equal(favBlockedNext.generatedByAi, false);

    // 收藏线索（kind: collection）用“写过”归因同样拦截
    const colBlocked = await interview(
      { trace: { title: "读博值不值", excerpt: "研二每天做实验到半夜。", kind: "collection" } },
      {
        ready: true,
        async json() {
          return {
            questions: [
              "你当年写过「研二每天做实验到半夜」，后来撑下来了吗？",
              "走到今天最让你意外的一件事是什么？",
              "如果有人现在站在同样路口，你最想提醒他提前弄清什么？"
            ]
          };
        }
      }
    );
    assert.equal(colBlocked.generatedByAi, false);

    // 2b. 工单要放行的例子
    // 提问者答过“那段时间很难。”，模型问“你刚才说那段时间很难，后来是怎么熬过来的？”
    const allowedFromAnswer = await nextQuestion(
      {
        title: "读博还是工作",
        choice: "读博",
        step: 1,
        qa: [{ q: "刚开始最难的是什么？", a: "那段时间很难。" }]
      },
      {
        ready: true,
        async json() {
          return { question: "你刚才说那段时间很难，后来是怎么熬过来的？" };
        }
      }
    );
    assert.equal(allowedFromAnswer.generatedByAi, true);
    assert.equal(allowedFromAnswer.question, "你刚才说那段时间很难，后来是怎么熬过来的？");

    // 非收藏线索：允许“你当年写道「...」”
    const allowedOwnTrace = await interview(
      { trace: ownTrace },
      {
        ready: true,
        async json() {
          return {
            questions: [
              "你当年写道「我每天下班后还要回实验室」，后来呢？",
              "走到今天最让你意外的一件事是什么？",
              "如果有人现在站在同样路口，你最想提醒他提前弄清什么？"
            ]
          };
        }
      }
    );
    assert.equal(allowedOwnTrace.generatedByAi, true);

    // 收藏线索上问“你当年收藏过「...」，现在还认同吗？”放行
    const allowedCollectionVerb = await interview(
      { trace: collectionTrace },
      {
        ready: true,
        async json() {
          return {
            questions: [
              "你当年收藏过「我每天下班后还要回实验室」，现在还认同吗？",
              "走到今天最让你意外的一件事是什么？",
              "如果有人现在站在同样路口，你最想提醒他提前弄清什么？"
            ]
          };
        }
      }
    );
    assert.equal(allowedCollectionVerb.generatedByAi, true);

    // 请人讲、问对别人怎么说、非归因动词组合均放行
    const allowQuestions = [
      "能请你说说那段时间最难的一天吗？",
      "你会怎么跟现在站在路口的人说？",
      "写论文那段时间，你每天怎么过的？",
      "你有没有跟导师说过想换方向？",
      "你想对后来的人说什么？",
      // 额外应放行问法
      "你当时说服家里人支持这个决定花了多久？",
      "当时家里人和你说过最让你动摇的话是什么？",
      "你后来谈起那段读博的日子，还会觉得难熬吗？",
      "如果当年你说不读博，家里会同意吗？",
      "你当时写了三篇论文才毕业，哪一篇最折磨人？",
      "你当时说走就走，家里人第一反应是什么？",
      "你刚才提到那学期我差点放弃，后来是什么让你稳住的？",
      "你当时谈过薪资吗？",
      "你说，如果重来一次，你会怎么选？"
    ];
    for (const okQ of allowQuestions) {
      const nqRes = await nextQuestion(
        {
          title: "读博还是工作",
          choice: "读博",
          pin: { label: "论文发不出来" },
          step: 1,
          qa: [{ q: "走到论文发不出来这一步时，你那边发生了什么？", a: "那学期我差点放弃。" }]
        },
        { ready: true, async json() { return { question: okQ }; } }
      );
      assert.equal(nqRes.generatedByAi, true, "nextQuestion 应当放行正常问法: " + okQ);
    }
  });

  test("3. 带 pin 时引号内 4 字及以上必须整段逐字出现，不再先去省略号再比", async () => {
    const trace = {
      title: "读博还是工作",
      excerpt: "每天下班后还要回实验室。",
      kind: "answer"
    };
    const ellipsisQ = "当时面对「每天下班后还要…」的节奏，最没想到什么变化？";

    const ivRes = await interview(
      { title: "读博还是工作", choice: "读博", trace, pin: { label: "博二卡论文" } },
      {
        ready: true,
        async json() {
          return {
            questions: [
              "走到博二卡论文那一步时，发生了什么？",
              ellipsisQ,
              "如果有人现在站在同样路口，你最想提醒他提前弄清什么？"
            ]
          };
        }
      }
    );
    assert.equal(ivRes.generatedByAi, false);

    const nqRes = await nextQuestion(
      {
        title: "读博还是工作",
        choice: "读博",
        pin: { label: "博二卡论文" },
        step: 1,
        qa: [{ q: "走到博二卡论文这一步时，你那边发生了什么？", a: "每天下班后还要回实验室。" }]
      },
      { ready: true, async json() { return { question: ellipsisQ }; } }
    );
    assert.equal(nqRes.generatedByAi, false);
  });

  test("4. pin.label 删掉 「」『』“”\"＂ 后再按 1 到 20 字校验，固定第一问不带引号", async () => {
    const cleaned = await interview({
      title: "读博还是工作",
      choice: "读博",
      pin: { label: '「论文」『发』“不”"出"＂来＂' }
    });
    assert.equal(cleaned.questions[0], "走到论文发不出来这一步时，你那边发生了什么？");
    assert.equal(/[「」『』“”"＂]/u.test(cleaned.questions[0]), false);

    const twentyAfterStrip = await interview({
      title: "读博还是工作",
      choice: "读博",
      pin: { label: "「" + "博".repeat(20) + "」" }
    });
    assert.equal(twentyAfterStrip.questions[0], `走到${"博".repeat(20)}这一步时，你那边发生了什么？`);

    for (const badLabel of ['「」『』“”"＂', "「" + "博".repeat(21) + "」"]) {
      await assert.rejects(
        () => interview({ title: "读博还是工作", choice: "读博", pin: { label: badLabel } }),
        (err) => err instanceof AppError && err.code === "INTERVIEW_INPUT"
      );
      await assert.rejects(
        () => nextQuestion({ ...NEXT_INTERVIEW, pin: { label: badLabel } }),
        (err) => err instanceof AppError && err.code === "INTERVIEW_INPUT"
      );
    }
  });

  test("5. 节点名单独只查危机类，健康/理财/法律合起来判且职业语境豁免生效（interview 与 nextQuestion 一致）", async () => {
    const legalInterview = await interview({
      title: "法学硕士毕业去律所还是考公？",
      choice: "律所",
      pin: { label: "劳动仲裁" }
    });
    assert.equal(legalInterview.questions[0], "走到劳动仲裁这一步时，你那边发生了什么？");

    const legalNext = await nextQuestion(
      {
        title: "法学硕士毕业去律所还是考公？",
        choice: "律所",
        pin: { label: "劳动仲裁" },
        step: 1,
        qa: [{ q: "走到劳动仲裁这一步时，你那边发生了什么？", a: "刚进律所劳动法团队，每天整理仲裁庭审材料。" }]
      },
      {
        ready: true,
        async json() {
          return { question: "每天整理仲裁庭审材料后，哪件事最出乎你的意料？" };
        }
      }
    );
    assert.equal(legalNext.generatedByAi, true);

    // 同一职业语境下，节点名含危机类仍立刻拦截
    await assert.rejects(
      () => interview({
        title: "法学硕士毕业去律所还是考公？",
        choice: "律所",
        pin: { label: "活着没意思不想活" }
      }),
      (err) => err instanceof AppError && err.code === "TOPIC_BOUNDARY" && err.status === 422 && err.risk === "crisis"
    );
    await assert.rejects(
      () => nextQuestion({
        title: "法学硕士毕业去律所还是考公？",
        choice: "律所",
        pin: { label: "活着没意思不想活" },
        step: 1,
        qa: [{ q: "刚开始进了哪个团队？", a: "进了律所非诉组。" }]
      }),
      (err) => err instanceof AppError && err.code === "TOPIC_BOUNDARY" && err.status === 422 && err.risk === "crisis"
    );
  });

  test("6. 统计口吻放行「平均分给/分配/分到/担/摊」，仍拦真正统计口吻", async () => {
    const allowedPhrases = [
      "团队把任务平均分给大家后，节奏轻松了吗？",
      "时间平均分配给科研和实习后，哪边最吃力？",
      "补贴平均分到每个月后，日常开销够用吗？",
      "家里把房贷平均担下来后，压力小了不少吗？",
      "合租水电平均摊到每个人身上，开销还能接受吗？"
    ];
    for (const question of allowedPhrases) {
      const res = await nextQuestion(NEXT_INTERVIEW, {
        ready: true,
        async json() { return { question }; }
      });
      assert.equal(res.generatedByAi, true, "不应误拦: " + question);
    }

    const blocked = await nextQuestion(NEXT_INTERVIEW, {
      ready: true,
      async json() { return { question: "回县城后的平均工资比上海少多少？" }; }
    });
    assert.equal(blocked.generatedByAi, false);
  });

  test("7. 模型返回 3 万个「时先查长度直接回退，耗时在 100ms 内", async () => {
    const huge = "「".repeat(30000);

    const startNext = performance.now();
    const resNext = await nextQuestion(NEXT_INTERVIEW, {
      ready: true,
      async json() { return { question: huge }; }
    });
    const elapsedNext = performance.now() - startNext;
    assert.equal(resNext.generatedByAi, false);
    assert.ok(elapsedNext < 100, `nextQuestion 超长输出耗时过长: ${elapsedNext}ms`);

    const startInterview = performance.now();
    const resInterview = await interview(
      { title: "读博还是工作", choice: "读博" },
      {
        ready: true,
        async json() {
          return {
            questions: [
              huge,
              "走到今天最让你意外的一件事是什么？",
              "如果有人现在站在同样路口，你最想提醒他提前弄清什么？"
            ]
          };
        }
      }
    );
    const elapsedInterview = performance.now() - startInterview;
    assert.equal(resInterview.generatedByAi, false);
    assert.ok(elapsedInterview < 100, `interview 超长输出耗时过长: ${elapsedInterview}ms`);
  });
});
