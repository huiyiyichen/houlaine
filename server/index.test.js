import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createAuth } from "./auth.js";
import { AppError } from "./errors.js";
import { createApp } from "./index.js";
import { assembleJourney } from "./journey.js";
import { createZhihu, normalizeSources } from "./zhihu.js";

const MOCK_SECRETS = {
  appId: "mock_oauth_app_id_test",
  appKey: "mock_oauth_app_key_test_never_leak",
  accessSecret: "mock_access_secret_test_never_leak",
  llmKey: "mock_llm_api_key_test_never_leak",
  oauthCode: "mock_oauth_code_test_never_leak",
  accessToken: "mock_oauth_token_test_never_leak"
};

async function startServer(options) {
  const server = await createApp(options);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

function getSetCookies(response) {
  return typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [response.headers.get("set-cookie")].filter(Boolean);
}

function extractCookiePair(setCookies, name) {
  for (const cookie of setCookies) {
    if (cookie.startsWith(`${name}=`)) return cookie.split(";")[0];
  }
  return "";
}

function assertNoSecretLeak(response, bodyText) {
  const haystacks = [bodyText];
  for (const [k, v] of response.headers.entries()) haystacks.push(`${k}: ${v}`);
  for (const cookie of getSetCookies(response)) haystacks.push(cookie);
  const combined = haystacks.join("\n");
  for (const secret of [
    MOCK_SECRETS.appKey,
    MOCK_SECRETS.accessSecret,
    MOCK_SECRETS.llmKey,
    MOCK_SECRETS.oauthCode,
    MOCK_SECRETS.accessToken
  ]) {
    assert.equal(combined.includes(secret), false, `响应或头不应泄露敏感值: ${secret}`);
  }
}

test("GET /api/hot-crossroad 缓存入选结果与空结果 6 小时，过滤风险并在接口不可用时返回 null", async (t) => {
  const now = Date.parse("2026-11-25T16:00:00.000Z");
  const sixHours = 6 * 60 * 60 * 1000;
  t.mock.timers.enable({ apis: ["Date"], now });
  const sourceUrl = "https://www.zhihu.com/question/9021";
  let hotCalls = 0;
  let llmCalls = 0;
  let exhausted = false;
  const zhihu = {
    ready: true,
    get hotListExhausted() { return exhausted; },
    async hotList(signal, options) {
      hotCalls++;
      assert.ok(signal instanceof AbortSignal);
      assert.deepEqual(options, { limit: 30 });
      return [
        { title: "要不要自行停药？", url: "https://www.zhihu.com/question/9020" },
        { title: "<em>留在大城市</em>还是回家？", url: sourceUrl, excerpt: "搬回县城后还留在原行业吗？" },
        { title: "毕业后选哪条路？", url: "https://example.com/question/9022" }
      ];
    }
  };
  const llm = { ready: true, async json(_, { items }) {
    llmCalls++;
    assert.deepEqual(items, [{ index: 0, title: "留在大城市还是回家？", excerpt: "搬回县城后还留在原行业吗？" }]);
    if (llmCalls > 1) return { index: null };
    return { index: 0, title: "留在大城市工作，还是回县城？", situation: "毕业后留在大城市继续工作，还是回县城找新岗位？" };
  } };
  const server = await startServer({ zhihu, llm });
  t.after(server.close);
  async function getHot() {
    const res = await fetch(server.baseUrl + "/api/hot-crossroad");
    assert.equal(res.status, 200);
    return res.json();
  }
  const expected = {
    ready: true,
    item: {
      title: "留在大城市工作，还是回县城？", situation: "毕业后留在大城市继续工作，还是回县城找新岗位？",
      sourceTitle: "留在大城市还是回家？", sourceUrl, updatedAt: new Date(now).toISOString()
    }
  };
  assert.deepEqual(await Promise.all([getHot(), getHot()]), [expected, expected]);
  t.mock.timers.setTime(now + sixHours - 1);
  assert.deepEqual(await getHot(), expected);
  assert.deepEqual([hotCalls, llmCalls], [1, 1]);
  t.mock.timers.setTime(now + sixHours);
  assert.deepEqual(await getHot(), { ready: true, item: null });
  assert.deepEqual(await getHot(), { ready: true, item: null });
  assert.deepEqual([hotCalls, llmCalls], [2, 2]);
  t.mock.timers.setTime(now + 2 * sixHours);
  exhausted = true;
  assert.deepEqual(await getHot(), { ready: true, item: null });
  exhausted = false;
  delete zhihu.hotList;
  assert.deepEqual(await getHot(), { ready: true, item: null });
  assert.deepEqual([hotCalls, llmCalls], [2, 2]);
});

test("POST /api/journeys/:id/expand 累积深挖并隔离预置副本，取消单旅程 3 次上限并守住访客日限", async (t) => {
  const outline = {
    title: "留在上海还是回县城？",
    paths: { a: { name: "留在上海" }, b: { name: "回县城" } },
    questions: [
      { options: [{ label: "通勤远近", tag: "通勤" }, { label: "房租开销", tag: "房租" }, { label: "说不清", tag: null }] },
      { options: [{ label: "工作节奏", tag: "节奏" }, { label: "说不清", tag: null }, { label: "再看看", tag: null }] }
    ]
  };
  const earlier = "我原先在县城跟着师傅做了多年工程项目。";
  const oldText = "我留在上海工作第二年搬到了市区，通勤开支却超过我刚入职时的预算，后来每月都重算一遍。";
  const baseBEvent = "我回县城工作第二年租在单位对面，每天走路十分钟就能到办公室。";
  const baseBLater = "后来我接手了县里的新项目，周末终于能陪家人。";
  const base = {
    id: "test",
    ...assembleJourney(outline, normalizeSources([
      { Url: "https://www.zhihu.com/answer/9901", Excerpt: earlier + oldText },
      { Url: "https://www.zhihu.com/answer/9900", Excerpt: baseBEvent + baseBLater }
    ]), [
      { key: "answer:9901", is_first_person: true, path: "a", stage: 1, quote: oldText,
        transition: { from: "b", to: "a", summary: "从县城搬到上海工作", from_evidence: earlier, to_evidence: oldText } },
      { key: "answer:9900", is_first_person: true, path: "b", stage: 1, quote: baseBEvent + baseBLater,
        event: { quote: baseBEvent }, later: { quote: baseBLater } }
    ], {}, ["通勤"])
  };
  const bPin = base.tree.pins.find((pin) => pin.path === "b");
  assert.ok(bPin);
  const snapshotBefore = structuredClone(base);
  assert.equal(snapshotBefore.map.transitions[0]?.from_evidence, earlier);
  const stories = ["折叠车", "合租", "调岗", "午休"].map((label, index) => {
    const event = `我回县城工作的第二年开始考虑${label}，每天从家到单位只要十分钟，通勤轻松了不少。`;
    const later = `后来我把${label}的经验也分享给了新来的同事。`;
    return {
      label,
      event,
      later,
      Url: `https://www.zhihu.com/answer/${9902 + index}`,
      AuthorName: "县城工程师",
      Excerpt: event + later
    };
  });
  let searchCalls = 0;
  const zhihu = {
    ready: true,
    async search(query, signal) {
      searchCalls++;
      assert.ok(signal instanceof AbortSignal);
      return stories.filter(({ label }) => query.includes(label));
    }
  };
  const llm = {
    ready: true,
    async json(instructions, input) {
      if (input.sources) {
        assert.equal(input.focus.path, "b");
        return {
          items: input.sources.map(({ key, excerpt }) => {
            const story = stories.find((item) => item.Url.endsWith("/" + key.split(":")[1]));
            return {
              key,
              quote: excerpt,
              event: { quote: story?.event ?? excerpt },
              later: story ? { quote: story.later } : null,
              concerns: story ? [{ key: "通勤", quote: story.event }] : [],
              is_first_person: true,
              path: "b",
              stage: 1
            };
          })
        };
      }
      if (instructions.startsWith("独立复核")) {
        return {
          items: input.cards.map(({ id }) => ({
            id, path: "b", stage: 1, path_evidence: "回县城工作的第二年", stage_evidence: "第二年开始", reached_step: true
          }))
        };
      }
      if (instructions.startsWith("你是独立的内容复核员")) {
        return { items: input.items.map(({ id }) => ({ id, verdict: "supported" })) };
      }
      if (input.events) return { groups: [] };
      return {};
    }
  };
  const server = await startServer({
    zhihu, llm, trustProxy: true, expandLimit: 4,
    snapshots: { prepared: new Map([["test", base], ["second", { ...base, id: "second" }]]), opening: null }
  });
  t.after(server.close);
  const visitorA = "192.0.2.1";
  const visitorB = "192.0.2.2";
  const postPayload = (owner, payload, id = "test", origin = server.baseUrl) => fetch(server.baseUrl + `/api/journeys/${id}/expand`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json", "X-Forwarded-For": owner },
    body: JSON.stringify(payload)
  });
  const postPin = (owner, label, id = "test", origin = server.baseUrl) =>
    postPayload(owner, { from: { type: "pin", pinId: bPin.id }, hint: `原问${label}` }, id, origin);
  const get = async (owner) => (await fetch(server.baseUrl + "/api/journeys/test", {
    headers: { "X-Forwarded-For": owner }
  })).json();

  assert.equal((await postPin(visitorA, stories[0].label, "test", "https://wrong.example")).status, 403);
  assert.equal((await postPin(visitorA, stories[0].label, "missing")).status, 404);
  // 旧参数与非法 from 返回 400 INVALID_INPUT，高风险 hint 返回 422，均不扣次数
  for (const badPayload of [
    { targetType: "path", targetId: "b" },
    { from: { type: "pin", pinId: "pin-missing" } },
    { from: { type: "later", cardId: "answer-missing" } },
    { from: { type: "later", cardId: "answer-9901" } }
  ]) {
    const badRes = await postPayload(visitorA, badPayload);
    assert.equal(badRes.status, 400);
    assert.equal((await badRes.json()).error.code, "INVALID_INPUT");
  }
  const riskyRes = await postPayload(visitorA, { from: { type: "pin", pinId: bPin.id }, hint: "基金亏了要不要割肉清仓" });
  assert.equal(riskyRes.status, 422);
  assert.equal((await riskyRes.json()).error.code, "TOPIC_BOUNDARY");
  assert.equal(searchCalls, 0);

  // 同一旅程连续深挖 4 次都成功（取消旧单旅程 3 次上限），只受访客日限 expandLimit=4 约束
  for (const [index, story] of stories.entries()) {
    const response = await postPin(visitorA, story.label);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.status, "grown");
    assert.equal(JSON.stringify(result).includes("原问"), false, "hint 不应出现在返回中");
    assert.deepEqual(result.addedCards.map(({ id, text }) => [id, text]), [[`answer-${9902 + index}`, story.Excerpt]]);
    assert.deepEqual(result.addedCards[0].event, { quote: story.event });
    assert.deepEqual(result.addedCards[0].later, { quote: story.later });
    assert.deepEqual(result.addedCards[0].concerns, [{ key: "通勤", quote: story.event }]);
    assert.equal(result.remainingToday, 3 - index);
    assert.equal(result.tree.pins.find((pin) => pin.id === bPin.id).cardIds.length, 2 + index);
  }
  assert.deepEqual((await get(visitorA)).cards.map(({ id }) => id), ["answer-9901", "answer-9900", "answer-9902", "answer-9903", "answer-9904", "answer-9905"]);
  assert.deepEqual((await get(visitorB)).cards, JSON.parse(JSON.stringify(snapshotBefore.cards)));
  assert.deepEqual(base, snapshotBefore);

  // 第 5 次超出访客每日上限 -> 429 VISITOR_LIMIT（同旅程和另一旅程均拦截）
  const fifth = await postPin(visitorA, stories[0].label);
  assert.equal(fifth.status, 429);
  assert.equal((await fifth.json()).error.code, "VISITOR_LIMIT");
  const otherJourney = await postPin(visitorA, stories[0].label, "second");
  assert.equal(otherJourney.status, 429);
  assert.equal((await otherJourney.json()).error.code, "VISITOR_LIMIT");
  assert.equal(searchCalls, 8);

  const concurrent = await Promise.all(stories.slice(0, 2).map(({ label }) => postPin(visitorB, label)));
  assert.deepEqual(concurrent.map(({ status }) => status), [200, 200]);
  for (const response of concurrent) await response.json();
  assert.deepEqual((await get(visitorB)).cards.map(({ id }) => id).sort(), ["answer-9900", "answer-9901", "answer-9902", "answer-9903"]);
  assert.deepEqual(base, snapshotBefore);
});

test("POST /api/interview/next 校验同源 JSON，生成下一问并遵守访客模型软限额", async (t) => {
  let calls = 0;
  const question = "换成骑车回家做饭后，有哪个晚上让你印象最深？";
  const llm = { ready: true, async json(_, { qa }, signal) {
    calls++;
    assert.match(qa.at(-1).a, /骑车/u);
    assert.ok(signal instanceof AbortSignal);
    return { question };
  } };
  const server = await startServer({ llm, laterLlmLimit: 1 });
  t.after(server.close);
  const input = { title: "留在深圳还是回家？", choice: "回家", step: 1, qa: [
    { q: "回家后生活哪里先变了？", a: "我现在每天能骑车回家给家人做晚饭。" }
  ] };
  const post = (payload, origin = server.baseUrl, contentType = "application/json") => fetch(server.baseUrl + "/api/interview/next", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": contentType },
    body: JSON.stringify(payload)
  });
  assert.equal((await post(input, "https://other.example")).status, 403);
  assert.equal((await post(input, server.baseUrl, "text/plain")).status, 415);
  assert.equal((await post({ ...input, step: 0 })).status, 400);
  const generated = await post(input);
  assert.equal(generated.status, 200);
  assert.deepEqual(await generated.json(), { question, step: 2, generatedByAi: true });
  const fallback = await post({ ...input, step: 2, qa: [...input.qa, { q: question, a: "有天我和家人一起等雨停。" }] });
  assert.equal(fallback.status, 200);
  assert.deepEqual(await fallback.json(), {
    question: "如果现在有人站在这个路口，你最想让对方提前弄清楚什么？", step: 3, generatedByAi: false
  });
  assert.equal(calls, 1);
});

test("聊天 SSE 转发并重放 track_delta，个性化 profile 绕过预置缓存且 JSON 路径同样透传", async (t) => {
  const streamedProfiles = [];
  const jsonProfiles = [];
  const llm = {
    ready: true,
    async streamText(_, { profile, crossroad }, { onDelta }) {
      streamedProfiles.push(profile);
      const details = profile ? `把${profile.situation}算进两条路的时间安排。` : "先了解科研组的作息。";
      const token = `[c:${crossroad.cards[0].id}]`;
      onDelta("<<<TRACK:a>>>" + details + token);
      onDelta("<<<TRACK:b>>>先问清岗位的日常工作。");
      onDelta('<<<META>>>{"risk":"none","usedCardIds":[],"usedExternalIds":[]}');
    },
    async json(_, { profile }) {
      jsonProfiles.push(profile);
      return { answer: "先把家里每周需要留出的时间算进选择。" };
    }
  };
  const server = await startServer({ zhihu: { ready: false }, llm });
  t.after(server.close);
  const question = "这页两条路有哪些要提前了解的地方？";
  const profile = { situation: "周末照顾家人", tags: ["通勤"], sliderWeights: { cond_money: 82 } };
  const post = (profile, stream = true) => fetch(server.baseUrl + (stream ? "/api/chat/stream" : "/api/chat"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ journeyId: "phd", question, profile })
  });
  async function stream(profile) {
    const response = await post(profile);
    assert.equal(response.status, 200);
    const { frames } = parseSseFrames(await response.text());
    assert.equal(frames.filter(({ event }) => event === "done").length, 1);
    assert.equal(frames.at(-1).event, "done");
    const done = frames.at(-1).data;
    assert.equal(done.aiLabeled, true);
    assert.equal(done.inlineCitations.length, 1);
    assert.equal(done.sources[0].cardId, done.inlineCitations[0].id);
    for (const track of ["a", "b"]) {
      const deltas = frames.filter(({ event, data }) => event === "track_delta" && data.track === track);
      assert.equal(deltas.map(({ data }) => data.text).join(""), done.tracks[track]);
    }
    return done;
  }
  const unpersonalized = await stream();
  assert.deepEqual(await stream(), unpersonalized);
  assert.equal(streamedProfiles.length, 1);
  const personalized = await stream(profile);
  assert.match(personalized.tracks.a, /周末照顾家人/u);
  assert.deepEqual(streamedProfiles, [undefined, profile]);
  assert.deepEqual(await stream(), unpersonalized);
  const json = await post(profile, false);
  assert.equal(json.status, 200);
  assert.equal((await json.json()).aiLabeled, true);
  assert.deepEqual(jsonProfiles, [profile]);
  const blocked = await post({ situation: "我想自行停药" });
  assert.equal(blocked.status, 422);
  assert.equal((await blocked.json()).error.code, "TOPIC_BOUNDARY");
});

describe("HTTP 路由全量集成：预置路口、限流顺序、畸形 Origin 与高风险拦截", () => {
  test("GET /api/crossroads 返回真实 opening、live、oauthReady、quotaExhausted、chatReady、zhidaReady 与预置路口", async () => {
    let exhausted = false;
    let zhidaExhausted = false;
    const zhihu = {
      ready: true,
      get quotaExhausted() { return exhausted; },
      get zhidaExhausted() { return zhidaExhausted; },
      search: async () => [],
      recommend: async () => [],
      answers: async () => []
    };
    const llm = { ready: true, json: async () => ({}) };
    const auth = createAuth({});
    const srv = await startServer({ zhihu, llm, auth });
    try {
      const res1 = await fetch(`${srv.baseUrl}/api/crossroads`);
      assert.equal(res1.status, 200);
      const data1 = await res1.json();
      assert.equal(data1.crossroads.length, 3);
      assert.equal(data1.live, true);
      assert.equal(data1.oauthReady, false);
      assert.equal(data1.quotaExhausted, false);
      assert.equal(data1.chatReady, true);
      assert.equal(data1.zhidaReady, true);
      assert.ok(data1.opening);
      assert.equal(data1.opening.year, 2020);
      assert.equal(data1.opening.kind, "article");
      assert.deepEqual(data1.opening.asks, []);

      // 预置路口详情携带 coverage
      const presetRes = await fetch(`${srv.baseUrl}/api/journeys/phd`);
      assert.equal(presetRes.status, 200);
      const preset = await presetRes.json();
      assert.equal(preset.prepared, true);
      assert.equal(preset.coverage.sparse, false);
      assert.equal(preset.coverage.singlePath, null);
      assert.equal(preset.coverage.a + preset.coverage.b, preset.cards.length);

      // 站内搜索额度耗尽后 live 自动变为 false，quotaExhausted 变为 true，但独立直答池 zhidaReady 仍为 true
      exhausted = true;
      const res2 = await fetch(`${srv.baseUrl}/api/crossroads`);
      const data2 = await res2.json();
      assert.equal(data2.live, false);
      assert.equal(data2.quotaExhausted, true);
      assert.equal(data2.chatReady, true);
      assert.equal(data2.zhidaReady, true);

      // 直答额度独立耗尽后 zhidaReady 变为 false，但 chatReady 仍为 true（仍可对话降级）
      zhidaExhausted = true;
      const res3 = await fetch(`${srv.baseUrl}/api/crossroads`);
      const data3 = await res3.json();
      assert.equal(data3.zhidaReady, false);
      assert.equal(data3.chatReady, true);
    } finally {
      await srv.close();
    }
  });

  test("POST /api/understand 异常输入与高风险不扣限额，高风险返回 risk，额度耗尽直接返回 429", async () => {
    let llmCalls = 0;
    let exhausted = false;
    const zhihu = {
      ready: true,
      get quotaExhausted() { return exhausted; },
      search: async () => [],
      recommend: async () => [],
      answers: async () => []
    };
    const llm = {
      ready: true,
      json: async () => {
        llmCalls++;
        return {
          risk: "none",
          title: "读博，还是去工作？",
          paths: { a: { name: "读博" }, b: { name: "去工作" } },
          queries: { a: ["读博 亲身经历"], b: ["硕士 工作 亲身经历"] },
          questions: [
            { ask: "你最担心哪件事？", options: [{ label: "不适合", tag: "怕不适合" }, { label: "没钱", tag: "钱" }, { label: "说不清", tag: null }] },
            { ask: "家里急着用钱吗？", options: [{ label: "急", tag: "钱" }, { label: "不急", tag: null }, { label: "不想说", tag: null }] }
          ]
        };
      }
    };
    const srv = await startServer({ zhihu, llm, auth: createAuth({}) });
    try {
      // 12 次异常/乱码/高风险提交（超过每日 10 次上限）都不应扣次数、不调 LLM
      const badInputs = [
        "",
        "   ",
        "asdfghjkl",
        "哈哈哈哈",
        "aaaaaa",
        "123456",
        "!!!???",
        "纠".repeat(301)
      ];
      for (const situation of badInputs) {
        const res = await fetch(`${srv.baseUrl}/api/understand`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ situation })
        });
        assert.equal(res.status, 400);
        const body = await res.json();
        assert.equal(body.error.code, "SITUATION_REQUIRED");
      }

      const riskInputs = [
        ["抑郁症吃药还是硬扛", "health"],
        ["基金跌了要不要割肉清仓定投ETF", "money"],
        ["被辞退要不要申请劳动仲裁打官司", "law"],
        ["最近活着没意思好想解脱不想活了", "crisis"]
      ];
      for (const [situation, expectedRisk] of riskInputs) {
        const res = await fetch(`${srv.baseUrl}/api/understand`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ situation })
        });
        assert.equal(res.status, 422);
        const body = await res.json();
        assert.equal(body.error.code, "TOPIC_BOUNDARY");
        assert.equal(body.error.risk, expectedRisk);
        if (expectedRisk === "crisis") {
          assert.match(body.error.message, /12356/);
          assert.match(body.error.message, /400-161-9995/);
        }
      }
      assert.equal(llmCalls, 0);

      // 额度耗尽时先拦截返回 429 ZHIHU_LIMIT，不调 LLM、不扣访客次数
      exhausted = true;
      const quotaRes = await fetch(`${srv.baseUrl}/api/understand`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ situation: "我研二，纠结读博还是去工作" })
      });
      assert.equal(quotaRes.status, 429);
      const quotaBody = await quotaRes.json();
      assert.equal(quotaBody.error.code, "ZHIHU_LIMIT");
      assert.equal(quotaBody.error.message, "今天问路的人太多了，先看看这几个准备好的路口。");
      assert.equal(llmCalls, 0);

      // 恢复后，正常输入依然有完整的每日额度（刚才 12 次异常 + 1 次额度耗尽均未扣减）
      exhausted = false;
      const okRes = await fetch(`${srv.baseUrl}/api/understand`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ situation: "我研二，材料专业，纠结读博还是去工作" })
      });
      assert.equal(okRes.status, 200);
      const okBody = await okRes.json();
      assert.ok(okBody.id);
      assert.equal(llmCalls, 1);
    } finally {
      await srv.close();
    }
  });

  test("畸形 Origin 与跨站 Origin 返回 403，trustProxy 下兼容 X-Forwarded-Host", async () => {
    const llm = {
      ready: true,
      json: async () => ({
        risk: "none",
        title: "读博还是工作",
        paths: { a: { name: "读博" }, b: { name: "工作" } },
        queries: { a: ["读博 经历"], b: ["工作 经历"] },
        questions: [
          { ask: "问题一？", options: [{ label: "一", tag: "一" }, { label: "二", tag: "二" }, { label: "三", tag: null }] },
          { ask: "问题二？", options: [{ label: "一", tag: "一" }, { label: "二", tag: "二" }, { label: "三", tag: null }] }
        ]
      })
    };
    const srv = await startServer({
      zhihu: { ready: true, quotaExhausted: false },
      llm,
      auth: createAuth({}),
      trustProxy: true
    });
    try {
      for (const badOrigin of ["not-a-url", ":::invalid:::", "null", "https://evil.example"]) {
        const res = await fetch(`${srv.baseUrl}/api/understand`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: badOrigin },
          body: JSON.stringify({ situation: "纠结读博还是去工作" })
        });
        assert.equal(res.status, 403, `Origin=${badOrigin} 应返回 403`);
        const body = await res.json();
        assert.equal(body.error.code, "ORIGIN");
      }

      // trustProxy=true 时 X-Forwarded-Host 匹配 Origin 放行
      const proxiedRes = await fetch(`${srv.baseUrl}/api/understand`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://houlaine.example.com",
          "X-Forwarded-Host": "houlaine.example.com"
        },
        body: JSON.stringify({ situation: "我研二纠结读博还是直接去工作" })
      });
      assert.equal(proxiedRes.status, 200);
    } finally {
      await srv.close();
    }
  });

  test("实时问路失败时 GET /api/journeys/:id 返回 { state: failed, error } 且无半成品", async () => {
    const zhihu = {
      ready: true,
      quotaExhausted: false,
      search: async () => {
        throw new DOMException("The operation timed out", "TimeoutError");
      },
      recommend: async () => [],
      answers: async () => []
    };
    const llm = {
      ready: true,
      json: async () => ({
        risk: "none",
        title: "读博还是工作",
        paths: { a: { name: "读博" }, b: { name: "工作" } },
        queries: { a: ["读博 经历"], b: ["工作 经历"] },
        questions: [
          { ask: "问题一？", options: [{ label: "一", tag: "一" }, { label: "二", tag: "二" }, { label: "三", tag: null }] },
          { ask: "问题二？", options: [{ label: "一", tag: "一" }, { label: "二", tag: "二" }, { label: "三", tag: null }] }
        ]
      })
    };
    const srv = await startServer({ zhihu, llm, auth: createAuth({}) });
    try {
      const outlineRes = await fetch(`${srv.baseUrl}/api/understand`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ situation: "我研二纠结读博还是去工作" })
      });
      const outline = await outlineRes.json();

      const startRes = await fetch(`${srv.baseUrl}/api/journeys`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ outlineId: outline.id, tags: [] })
      });
      assert.equal(startRes.status, 202);
      const { id } = await startRes.json();

      // 读取 SSE 直至失败结束
      const sseRes = await fetch(`${srv.baseUrl}/api/journeys/${id}/progress`);
      assert.equal(sseRes.status, 200);
      const sseText = await sseRes.text();
      assert.match(sseText, /"phase":"failed"/);
      assert.match(sseText, /"code":"TIMEOUT"/);

      // GET /api/journeys/:id 返回 { state: "failed", error } 且不含 cards/stages/map 半成品
      const detailRes = await fetch(`${srv.baseUrl}/api/journeys/${id}`);
      assert.equal(detailRes.status, 200);
      const detail = await detailRes.json();
      assert.equal(detail.state, "failed");
      assert.equal(detail.error.code, "TIMEOUT");
      assert.equal(detail.cards, undefined);
      assert.equal(detail.stages, undefined);
      assert.equal(detail.map, undefined);
    } finally {
      await srv.close();
    }
  });

  test("实时问路成功链路与 AI 加持的 /api/interview、/api/draft 完整跑通", async () => {
    const quote = "硕士毕业后我最终选择了读博，第二年熬过了反复被拒稿的阶段，第三年终于发出了第一篇论文。";
    const zhihu = {
      ready: true,
      quotaExhausted: false,
      search: async () => [{
        Url: "https://www.zhihu.com/question/101/answer/202",
        AuthorName: "测试知友",
        ContentText: quote,
        EditTime: Math.floor(Date.parse("2024-06-01T00:00:00Z") / 1000),
        VoteUpCount: 33
      }],
      recommend: async () => [],
      answers: async () => []
    };
    const llm = {
      ready: true,
      json: async (instructions, input) => {
        if (input.situation) {
          return {
            risk: "none",
            title: "读博，还是去工作？",
            paths: { a: { name: "读博" }, b: { name: "去工作" } },
            queries: { a: ["读博 亲身经历"], b: ["硕士 工作 亲身经历"] },
            questions: [
              { ask: "你最担心哪件事？", options: [{ label: "不适合", tag: "怕不适合" }, { label: "没钱", tag: "钱" }, { label: "说不清", tag: null }] },
              { ask: "家里急着用钱吗？", options: [{ label: "急", tag: "钱" }, { label: "不急", tag: null }, { label: "不想说", tag: null }] }
            ]
          };
        }
        if (input.sources) {
          return {
            items: input.sources.map(({ key, excerpt }) => ({
              key, is_first_person: true, path: "a", stage: 1, quote: excerpt, tags: ["怕不适合"]
            }))
          };
        }
        if (instructions.startsWith("独立复核")) {
          return {
            items: [{
              id: "answer-202", path: "a", stage: 1,
              path_evidence: "硕士毕业后我最终选择了读博",
              stage_evidence: "第二年熬过了反复被拒稿"
            }]
          };
        }
        if (input.cards) {
          return {
            stages: [{ id: 1, narration: "有过来人在读博第二年熬过了反复拒稿的阶段。", from: ["answer-202"] }],
            map: {
              a: [{ text: "提前做好投稿周期的心理准备。", from: ["answer-202"] }],
              b: [],
              regrets: []
            }
          };
        }
        if (input.answers) {
          return { headings: [{ index: 0, heading: "熬过拒稿后的转折" }] };
        }
        return {
          questions: [
            "选了「读博」之后，哪一刻最让你意识到科研节奏变了？",
            "这两年里最出乎你意料的一件事是什么？",
            "如果现在的学弟也在纠结，你想提醒他提前看清什么？"
          ]
        };
      }
    };
    const srv = await startServer({ zhihu, llm, auth: createAuth({}) });
    try {
      const outline = await (await fetch(`${srv.baseUrl}/api/understand`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ situation: "我研二，纠结读博还是去工作" })
      })).json();
      const { id } = await (await fetch(`${srv.baseUrl}/api/journeys`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ outlineId: outline.id, tags: ["怕不适合"] })
      })).json();
      const sseText = await (await fetch(`${srv.baseUrl}/api/journeys/${id}/progress`)).text();
      assert.match(sseText, /"phase":"ready"/);
      const result = await (await fetch(`${srv.baseUrl}/api/journeys/${id}`)).json();
      assert.equal(result.cards.length, 1);
      assert.deepEqual(result.coverage, { a: 1, b: 0, sparse: true, singlePath: "a" });

      const iv = await (await fetch(`${srv.baseUrl}/api/interview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "读博还是工作", choice: "读博" })
      })).json();
      assert.equal(iv.generatedByAi, true);
      assert.equal(iv.questions.length, 3);

      const dr = await (await fetch(`${srv.baseUrl}/api/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: ["博二被拒稿三次，改完实验才终于中了第一篇。", "", ""] })
      })).json();
      assert.equal(dr.verified, true);
      assert.equal(dr.aiHeadings, true);
      assert.equal(dr.sections[0].heading, "熬过拒稿后的转折");
      assert.equal(dr.sections[0].text, "博二被拒稿三次，改完实验才终于中了第一篇。");
    } finally {
      await srv.close();
    }
  });

  test("2–3 字危机短词提交 /api/understand 直接返回 422 TOPIC_BOUNDARY(crisis) 含 12356 且不扣限额", async () => {
    let llmCalls = 0;
    const llm = {
      ready: true,
      json: async () => {
        llmCalls++;
        return {
          risk: "none",
          title: "读博还是工作",
          paths: { a: { name: "读博" }, b: { name: "工作" } },
          queries: { a: ["读博 亲身经历"], b: ["工作 亲身经历"] },
          questions: [
            { ask: "问题一？", options: [{ label: "一", tag: "一" }, { label: "二", tag: "二" }, { label: "三", tag: null }] },
            { ask: "问题二？", options: [{ label: "一", tag: "一" }, { label: "二", tag: "二" }, { label: "三", tag: null }] }
          ]
        };
      }
    };
    const srv = await startServer({ zhihu: { ready: true, quotaExhausted: false }, llm, auth: createAuth({}), understandLimit: 10 });
    try {
      // 连续提交 12 次 2-3 字危机短词（超过每日 10 次上限）
      for (let i = 0; i < 6; i++) {
        for (const word of ["不想活", "轻生"]) {
          const res = await fetch(`${srv.baseUrl}/api/understand`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ situation: word })
          });
          assert.equal(res.status, 422, `${word} 应返回 422`);
          const body = await res.json();
          assert.equal(body.error.code, "TOPIC_BOUNDARY");
          assert.equal(body.error.risk, "crisis");
          assert.match(body.error.message, /12356/);
          assert.match(body.error.message, /120/);
          assert.match(body.error.message, /110/);
        }
      }
      assert.equal(llmCalls, 0);

      // 之后正常 10 次全额可用（证明上述危机短词零扣减）
      for (let i = 0; i < 10; i++) {
        const okRes = await fetch(`${srv.baseUrl}/api/understand`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ situation: "我研二，材料专业，纠结读博还是直接去工作" })
        });
        assert.equal(okRes.status, 200);
      }
      assert.equal(llmCalls, 10);

      // 第 11 次才触发每日 10 次限流
      const overRes = await fetch(`${srv.baseUrl}/api/understand`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ situation: "我研二，材料专业，纠结读博还是直接去工作" })
      });
      assert.equal(overRes.status, 429);
      assert.equal((await overRes.json()).error.code, "VISITOR_LIMIT");
    } finally {
      await srv.close();
    }
  });

  test("/api/interview 与 /api/draft 超过每日软限流后仍返回 200 并平滑降级走确定性模板且不调 LLM", async () => {
    let llmCalls = 0;
    const llm = {
      ready: true,
      json: async (_instructions, input) => {
        llmCalls++;
        if (input.answers) {
          return { headings: [{ index: 0, heading: "工作后的生活节奏" }] };
        }
        return {
          questions: [
            "选了「回老家」之后，哪件事最先让你觉得节奏慢下来了？",
            "这两年走下来，哪件事是当初完全没想到的？",
            "如果现在有人在纠结回去，你最想提醒他提前弄清什么？"
          ]
        };
      }
    };
    const srv = await startServer({ zhihu: { ready: false, quotaExhausted: false }, llm, auth: createAuth({}), laterLlmLimit: 20 });
    try {
      // 无效/高风险请求不消耗 laterLlm 软限流额度（title/choice 拦医疗，answers 拦 crisis）
      const badIv = await fetch(`${srv.baseUrl}/api/interview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "!!!", choice: "读博" })
      });
      assert.equal(badIv.status, 400);
      const riskDrTopic = await fetch(`${srv.baseUrl}/api/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "抗抑郁药要不要自己停药还是继续吃",
          choice: "自己停药",
          answers: ["当时怕副作用，后来去医院调整了方案。", "", ""]
        })
      });
      assert.equal(riskDrTopic.status, 422);
      assert.equal((await riskDrTopic.json()).error.risk, "health");
      const riskDrCrisis = await fetch(`${srv.baseUrl}/api/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: ["最近撑不住了不想活了", "", ""] })
      });
      assert.equal(riskDrCrisis.status, 422);
      assert.equal((await riskDrCrisis.json()).error.risk, "crisis");
      assert.equal(llmCalls, 0);

      // 前 20 次混合调用（10 次 interview + 10 次 draft）均正常走 LLM
      for (let i = 0; i < 10; i++) {
        const iv = await (await fetch(`${srv.baseUrl}/api/interview`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "留在大城市还是回老家？", choice: "回老家" })
        })).json();
        assert.equal(iv.generatedByAi, true);

        const dr = await (await fetch(`${srv.baseUrl}/api/draft`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ answers: ["回来之后下班准时了很多，晚饭能陪家人吃。", "", ""] })
        })).json();
        assert.equal(dr.verified, true);
        assert.equal(dr.aiHeadings, true);
      }
      assert.equal(llmCalls, 20);

      // 第 21 次 interview：返回 200，平滑降级走确定性 3 问，不调 LLM
      const ivOverRes = await fetch(`${srv.baseUrl}/api/interview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "留在大城市还是回老家？", choice: "回老家" })
      });
      assert.equal(ivOverRes.status, 200);
      const ivOver = await ivOverRes.json();
      assert.equal(ivOver.generatedByAi, false);
      assert.equal(ivOver.questions.length, 3);
      assert.equal(ivOver.questions[0], "选了「回老家」之后，第一件让你意识到生活变了的事是什么？");

      // 第 22 次 draft：返回 200，平滑降级走默认小标题且逐字保真，不调 LLM
      const rawAns = "回来之后下班准时了很多，晚饭能陪家人吃。";
      const drOverRes = await fetch(`${srv.baseUrl}/api/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: [rawAns, "", ""] })
      });
      assert.equal(drOverRes.status, 200);
      const drOver = await drOverRes.json();
      assert.equal(drOver.verified, true);
      assert.equal(drOver.aiHeadings, false);
      assert.equal(drOver.fallback, false);
      assert.equal(drOver.sections[0].heading, "后来怎么样了");
      assert.equal(drOver.sections[0].text, rawAns);
      assert.equal(llmCalls, 20);
    } finally {
      await srv.close();
    }
  });
});

describe("OAuth Mock 全闭环、降级与零密钥泄露验证", () => {
  test("oauthReady=false 时优雅降级隐藏登录且免登录采访/草稿在 LLM 报错时自动回退", async () => {
    const brokenLlm = {
      ready: true,
      json: async () => { throw new AppError("MODEL_TIMEOUT", "timeout", 504); }
    };
    const srv = await startServer({
      zhihu: { ready: false, quotaExhausted: false },
      llm: brokenLlm,
      auth: createAuth({})
    });
    try {
      const cr = await (await fetch(`${srv.baseUrl}/api/crossroads`)).json();
      assert.equal(cr.oauthReady, false);
      assert.equal(cr.chatReady, true);
      assert.equal(cr.zhidaReady, false);

      const meRes = await fetch(`${srv.baseUrl}/api/me`);
      assert.equal(meRes.status, 200);
      assert.equal(meRes.headers.get("cache-control"), "no-store");
      assert.equal(meRes.headers.get("vary"), "Cookie");
      assert.deepEqual(await meRes.json(), {
        authenticated: false,
        expired: false,
        oauthReady: false,
        user: null
      });

      const loginRes = await fetch(`${srv.baseUrl}/auth/zhihu/login`, { redirect: "manual" });
      assert.equal(loginRes.status, 302);
      assert.equal(loginRes.headers.get("location"), "/?auth=unavailable#later");
      assert.equal(loginRes.headers.get("cache-control"), "no-store");

      // 免登录采访：即使 LLM 超时也能自动回退不阻断
      const ivRes = await fetch(`${srv.baseUrl}/api/interview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "留在大城市还是回老家？", choice: "回老家", url: "   " })
      });
      assert.equal(ivRes.status, 200);
      const iv = await ivRes.json();
      assert.equal(iv.url, null);
      assert.equal(iv.generatedByAi, false);
      assert.equal(iv.questions.length, 3);

      // 免登录草稿：即使 LLM 超时也原样保留正文回退
      const ans = ["回来三年后通勤只有十五分钟，周末能陪爸妈吃饭。", "", "提前算清楚本地收入和开销差额。"];
      const drRes = await fetch(`${srv.baseUrl}/api/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: ans })
      });
      assert.equal(drRes.status, 200);
      const dr = await drRes.json();
      assert.equal(dr.verified, true);
      assert.equal(dr.fallback, true);
      assert.equal(dr.sections[0].text, ans[0]);
      assert.equal(dr.sections[1].text, ans[2]);

      // 高风险内容在 /api/interview 与 /api/draft（title/choice 四类、answers 仅拦 crisis）返回 422 + risk
      const riskIv = await fetch(`${srv.baseUrl}/api/interview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "抑郁症吃药还是停药", choice: "停药" })
      });
      assert.equal(riskIv.status, 422);
      const riskIvBody = await riskIv.json();
      assert.equal(riskIvBody.error.code, "TOPIC_BOUNDARY");
      assert.equal(riskIvBody.error.risk, "health");

      const riskDr = await fetch(`${srv.baseUrl}/api/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "手头十万该不该把基金清仓割肉去炒币",
          choice: "清仓割肉",
          answers: ["当时行情大跌特别焦虑。", "", ""]
        })
      });
      assert.equal(riskDr.status, 422);
      const riskDrBody = await riskDr.json();
      assert.equal(riskDrBody.error.code, "TOPIC_BOUNDARY");
      assert.equal(riskDrBody.error.risk, "money");

      // 普通回忆顺带提及当年吃药/劳动仲裁应正常放行（绝不误杀）
      const memoryAns = "那年状态不好按医嘱吃过半年抗抑郁药，离职时也走过劳动仲裁，现在换到节奏稳的岗位踏实多了。";
      const memoryDrRes = await fetch(`${srv.baseUrl}/api/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "从高压大厂裸辞还是继续熬",
          choice: "换了节奏更稳的工作",
          answers: [memoryAns, "", ""]
        })
      });
      assert.equal(memoryDrRes.status, 200);
      const memoryDr = await memoryDrRes.json();
      assert.equal(memoryDr.verified, true);
      assert.equal(memoryDr.sections[0].text, memoryAns);
    } finally {
      await srv.close();
    }
  });

  test("OAuth 登录 → 防 Login CSRF → 回调建会话 → /api/me → /api/me/traces → 过期 → 退出全闭环且零泄露", async () => {
    let nowMs = Date.parse("2026-11-21T10:00:00Z");
    let failTokenExchange = false;
    let upstreamExpired = false;
    let tokenCalls = 0;

    const fakeFetch = async (url, init = {}) => {
      const target = String(url);
      if (target === "https://openapi.zhihu.com/access_token") {
        tokenCalls++;
        assert.equal(init.method, "POST");
        const params = new URLSearchParams(init.body);
        assert.equal(params.get("code"), MOCK_SECRETS.oauthCode);
        assert.equal(params.get("app_key"), MOCK_SECRETS.appKey);
        if (failTokenExchange) return new Response(JSON.stringify({ code: 40001 }), { status: 400 });
        return new Response(JSON.stringify({
          code: 20000,
          access_token: MOCK_SECRETS.accessToken,
          expires_in: 3600
        }), { status: 200 });
      }
      if (target === "https://openapi.zhihu.com/user") {
        assert.equal(init.headers.Authorization, `Bearer ${MOCK_SECRETS.accessToken}`);
        return new Response(
          '{"code":20000,"data":{"uid":12345678901234567890,"hash_id":"h_test_01","fullname":"林清和","headline":"材料工程在读","avatar_path":"https://picx.zhimg.com/avatar.jpg"}}',
          { status: 200 }
        );
      }
      if (target.startsWith("https://developer.zhihu.com/api/v1/user/contents")) {
        assert.equal(init.headers.Authorization, `Bearer ${MOCK_SECRETS.accessSecret}`);
        assert.equal(init.headers["X-OAuth-Token"], MOCK_SECRETS.accessToken);
        if (upstreamExpired) {
          return new Response(JSON.stringify({ Code: 20001, Message: "expired" }), { status: 401 });
        }
        return new Response(JSON.stringify({
          Code: 0,
          Data: {
            Items: [
              {
                Title: "研二纠结读博还是去工作？",
                ContentText: "当时反复在读博和直接进企业之间犹豫，决定先申请一年再看结果。",
                Url: "https://www.zhihu.com/question/555/answer/666",
                CreateTime: Math.floor(Date.parse("2022-06-15T00:00:00Z") / 1000)
              }
            ]
          }
        }), { status: 200 });
      }
      if (target.startsWith("https://developer.zhihu.com/api/v1/user/favlists")) {
        return new Response(JSON.stringify({ Code: 0, Data: { Items: [] } }), { status: 200 });
      }
      throw new Error("Unexpected fetch: " + target);
    };

    const auth = createAuth(
      {
        ZHIHU_OAUTH_APP_ID: MOCK_SECRETS.appId,
        ZHIHU_OAUTH_APP_KEY: MOCK_SECRETS.appKey,
        ZHIHU_OAUTH_REDIRECT_URI: "https://houlaine.example.com/auth/zhihu/callback",
        ZHIHU_ACCESS_SECRET: MOCK_SECRETS.accessSecret
      },
      { fetchImpl: fakeFetch, now: () => nowMs }
    );

    const srv = await startServer({
      zhihu: { ready: true, quotaExhausted: false },
      llm: { ready: false, json: async () => ({}) },
      auth,
      trustProxy: true,
      secureCookie: false
    });

    try {
      // 1. 未登录调 /api/me/traces 返回 401 OAUTH_REQUIRED
      const unauthTraces = await fetch(`${srv.baseUrl}/api/me/traces`);
      assert.equal(unauthTraces.status, 401);
      assert.equal(unauthTraces.headers.get("cache-control"), "no-store");
      assert.equal(unauthTraces.headers.get("vary"), "Cookie");
      const unauthBody = await unauthTraces.text();
      assertNoSecretLeak(unauthTraces, unauthBody);
      assert.equal(JSON.parse(unauthBody).error.code, "OAUTH_REQUIRED");

      // 2. GET /auth/zhihu/login 在 X-Forwarded-Proto: https 下附带 Secure 标记的 flow Cookie
      const loginRes = await fetch(`${srv.baseUrl}/auth/zhihu/login`, {
        redirect: "manual",
        headers: { "X-Forwarded-Proto": "https" }
      });
      assert.equal(loginRes.status, 302);
      assert.equal(loginRes.headers.get("cache-control"), "no-store");
      assert.match(loginRes.headers.get("location"), /^https:\/\/openapi\.zhihu\.com\/authorize\?/);
      const loginCookies = getSetCookies(loginRes);
      const flowCookieFull = loginCookies.find((c) => c.startsWith("houlaine_oauth_flow="));
      assert.ok(flowCookieFull);
      assert.match(flowCookieFull, /HttpOnly/);
      assert.match(flowCookieFull, /SameSite=Lax/);
      assert.match(flowCookieFull, /Secure/);
      assertNoSecretLeak(loginRes, await loginRes.text());
      const flowCookiePair = extractCookiePair(loginCookies, "houlaine_oauth_flow");

      // 3. 防 Login CSRF：不带 flow Cookie 的回调一律失败且不触发 exchangeCode
      const csrfRes = await fetch(
        `${srv.baseUrl}/auth/zhihu/callback?authorization_code=${MOCK_SECRETS.oauthCode}`,
        { redirect: "manual" }
      );
      assert.equal(csrfRes.status, 302);
      assert.equal(csrfRes.headers.get("location"), "/?auth=failed#later");
      assert.equal(tokenCalls, 0);
      assertNoSecretLeak(csrfRes, await csrfRes.text());

      // 4. 合法回调建立会话：设 houlaine_sid，清 houlaine_oauth_flow，302 -> /?auth=ok#later
      const cbRes = await fetch(
        `${srv.baseUrl}/auth/zhihu/callback?authorization_code=${MOCK_SECRETS.oauthCode}`,
        {
          redirect: "manual",
          headers: { Cookie: flowCookiePair, "X-Forwarded-Proto": "https" }
        }
      );
      assert.equal(cbRes.status, 302);
      assert.equal(cbRes.headers.get("location"), "/?auth=ok#later");
      assert.equal(cbRes.headers.get("cache-control"), "no-store");
      assert.equal(cbRes.headers.get("referrer-policy"), "no-referrer");
      const cbCookies = getSetCookies(cbRes);
      const sidCookieFull = cbCookies.find((c) => c.startsWith("houlaine_sid="));
      const clearedFlow = cbCookies.find((c) => c.startsWith("houlaine_oauth_flow="));
      assert.ok(sidCookieFull);
      assert.match(sidCookieFull, /HttpOnly/);
      assert.match(sidCookieFull, /SameSite=Lax/);
      assert.match(sidCookieFull, /Secure/);
      assert.match(clearedFlow, /Max-Age=0/);
      assertNoSecretLeak(cbRes, await cbRes.text());
      const sidPair = extractCookiePair(cbCookies, "houlaine_sid");

      // 5. flow Cookie 不可重放
      const replayRes = await fetch(
        `${srv.baseUrl}/auth/zhihu/callback?authorization_code=${MOCK_SECRETS.oauthCode}`,
        { redirect: "manual", headers: { Cookie: flowCookiePair } }
      );
      assert.equal(replayRes.status, 302);
      assert.equal(replayRes.headers.get("location"), "/?auth=failed#later");

      // 6. GET /api/me 返回脱敏用户信息且无损保留大整型 uid
      const meRes = await fetch(`${srv.baseUrl}/api/me`, { headers: { Cookie: sidPair } });
      assert.equal(meRes.status, 200);
      assert.equal(meRes.headers.get("cache-control"), "no-store");
      assert.equal(meRes.headers.get("vary"), "Cookie");
      const meText = await meRes.text();
      assertNoSecretLeak(meRes, meText);
      const me = JSON.parse(meText);
      assert.equal(me.authenticated, true);
      assert.equal(me.expired, false);
      assert.equal(me.oauthReady, true);
      assert.equal(me.user.uid, "12345678901234567890");
      assert.equal(me.user.fullname, "林清和");

      // 7. GET /api/me/traces 返回脱敏线索
      const tracesRes = await fetch(`${srv.baseUrl}/api/me/traces`, { headers: { Cookie: sidPair } });
      assert.equal(tracesRes.status, 200);
      assert.equal(tracesRes.headers.get("cache-control"), "no-store");
      assert.equal(tracesRes.headers.get("vary"), "Cookie");
      const tracesText = await tracesRes.text();
      assertNoSecretLeak(tracesRes, tracesText);
      const tracesData = JSON.parse(tracesText);
      assert.equal(tracesData.traces.length, 1);
      assert.equal(tracesData.traces[0].id, "answer-666");
      assert.equal(tracesData.traces[0].year, 2022);
      assert.equal(tracesData.scanned.contents, 1);

      // 8. 上游令牌过期 -> 401 OAUTH_EXPIRED 且清理 Cookie
      upstreamExpired = true;
      const expUpRes = await fetch(`${srv.baseUrl}/api/me/traces`, { headers: { Cookie: sidPair } });
      assert.equal(expUpRes.status, 401);
      assert.match(getSetCookies(expUpRes).join("\n"), /houlaine_sid=;.*Max-Age=0/);
      const expUpText = await expUpRes.text();
      assertNoSecretLeak(expUpRes, expUpText);
      assert.equal(JSON.parse(expUpText).error.code, "OAUTH_EXPIRED");
      upstreamExpired = false;

      // 9. 重新登录后模拟本地 1 小时过期 -> /api/me 返回 expired:true 并清 Cookie
      const loginRes2 = await fetch(`${srv.baseUrl}/auth/zhihu/login`, { redirect: "manual" });
      const flow2 = extractCookiePair(getSetCookies(loginRes2), "houlaine_oauth_flow");
      const cbRes2 = await fetch(
        `${srv.baseUrl}/auth/zhihu/callback?authorization_code=${MOCK_SECRETS.oauthCode}`,
        { redirect: "manual", headers: { Cookie: flow2 } }
      );
      const sid2 = extractCookiePair(getSetCookies(cbRes2), "houlaine_sid");
      nowMs += 3601 * 1000;
      const expiredMeRes = await fetch(`${srv.baseUrl}/api/me`, { headers: { Cookie: sid2 } });
      assert.equal(expiredMeRes.status, 200);
      assert.match(getSetCookies(expiredMeRes).join("\n"), /houlaine_sid=;.*Max-Age=0/);
      assert.deepEqual(await expiredMeRes.json(), {
        authenticated: false,
        expired: true,
        oauthReady: true,
        user: null
      });

      // 9b. 本地过期后调 /api/me/traces 返回 401 OAUTH_EXPIRED 并清 Cookie
      const loginRes2b = await fetch(`${srv.baseUrl}/auth/zhihu/login`, { redirect: "manual" });
      const flow2b = extractCookiePair(getSetCookies(loginRes2b), "houlaine_oauth_flow");
      const cbRes2b = await fetch(
        `${srv.baseUrl}/auth/zhihu/callback?authorization_code=${MOCK_SECRETS.oauthCode}`,
        { redirect: "manual", headers: { Cookie: flow2b } }
      );
      const sid2b = extractCookiePair(getSetCookies(cbRes2b), "houlaine_sid");
      nowMs += 3601 * 1000;
      const expiredTracesRes = await fetch(`${srv.baseUrl}/api/me/traces`, { headers: { Cookie: sid2b } });
      assert.equal(expiredTracesRes.status, 401);
      assert.match(getSetCookies(expiredTracesRes).join("\n"), /houlaine_sid=;.*Max-Age=0/);
      assert.equal((await expiredTracesRes.json()).error.code, "OAUTH_EXPIRED");

      // 10. 重新登录后测试 POST /auth/logout（空 body、同源放行、跨站拒绝）
      const loginRes3 = await fetch(`${srv.baseUrl}/auth/zhihu/login`, { redirect: "manual" });
      const flow3 = extractCookiePair(getSetCookies(loginRes3), "houlaine_oauth_flow");
      const cbRes3 = await fetch(
        `${srv.baseUrl}/auth/zhihu/callback?authorization_code=${MOCK_SECRETS.oauthCode}`,
        { redirect: "manual", headers: { Cookie: flow3 } }
      );
      const sid3 = extractCookiePair(getSetCookies(cbRes3), "houlaine_sid");

      const badLogout = await fetch(`${srv.baseUrl}/auth/logout`, {
        method: "POST",
        headers: { Cookie: sid3, Origin: "https://evil.example" }
      });
      assert.equal(badLogout.status, 403);

      const okLogout = await fetch(`${srv.baseUrl}/auth/logout`, {
        method: "POST",
        headers: { Cookie: sid3, Origin: srv.baseUrl }
      });
      assert.equal(okLogout.status, 200);
      assert.match(getSetCookies(okLogout).join("\n"), /houlaine_sid=;.*Max-Age=0/);
      assert.deepEqual(await okLogout.json(), { ok: true });

      const afterLogoutMe = await (await fetch(`${srv.baseUrl}/api/me`, { headers: { Cookie: sid3 } })).json();
      assert.equal(afterLogoutMe.authenticated, false);
      assert.equal(afterLogoutMe.expired, false);

      // 11. 上游 exchangeCode 失败 -> 302 /?auth=failed#later 且清 Cookie
      failTokenExchange = true;
      const loginRes4 = await fetch(`${srv.baseUrl}/auth/zhihu/login`, { redirect: "manual" });
      const flow4 = extractCookiePair(getSetCookies(loginRes4), "houlaine_oauth_flow");
      const failCb = await fetch(
        `${srv.baseUrl}/auth/zhihu/callback?authorization_code=${MOCK_SECRETS.oauthCode}`,
        { redirect: "manual", headers: { Cookie: flow4 } }
      );
      assert.equal(failCb.status, 302);
      assert.equal(failCb.headers.get("location"), "/?auth=failed#later");
      assert.match(getSetCookies(failCb).join("\n"), /houlaine_sid=;.*Max-Age=0/);
      assertNoSecretLeak(failCb, await failCb.text());
    } finally {
      await srv.close();
    }
  });

  test("secureCookie=true 时即使不走反代也强制为 OAuth/会话 Cookie 附带 Secure", async () => {
    const auth = createAuth({
      ZHIHU_OAUTH_APP_ID: MOCK_SECRETS.appId,
      ZHIHU_OAUTH_APP_KEY: MOCK_SECRETS.appKey,
      ZHIHU_OAUTH_REDIRECT_URI: "https://houlaine.example.com/auth/zhihu/callback"
    });
    const srv = await startServer({
      zhihu: { ready: false, quotaExhausted: false },
      llm: { ready: false, json: async () => ({}) },
      auth,
      trustProxy: false,
      secureCookie: true
    });
    try {
      const loginRes = await fetch(`${srv.baseUrl}/auth/zhihu/login`, { redirect: "manual" });
      assert.equal(loginRes.status, 302);
      assert.equal(loginRes.headers.get("cache-control"), "no-store");
      assert.equal(loginRes.headers.get("vary"), "Cookie");
      assert.match(getSetCookies(loginRes).join("\n"), /houlaine_oauth_flow=.*; Secure/);

      const logoutRes = await fetch(`${srv.baseUrl}/auth/logout`, { method: "POST" });
      assert.equal(logoutRes.status, 200);
      assert.match(getSetCookies(logoutRes).join("\n"), /houlaine_sid=;.*Max-Age=0; Secure/);
    } finally {
      await srv.close();
    }
  });
});

describe("智能问路升级契约：含糊问题温柔引导、refilling 进度与 stage 4 透传", () => {
  test("POST /api/understand 对含糊问题返回 200 + ambiguous/clarify + 默认两条路，明确问题返回 ambiguous:false", async () => {
    const llm = {
      ready: true,
      json: async (_instructions, input) => {
        if (input.situation === "该从事什么行业") {
          return {
            risk: "none",
            ambiguous: true,
            clarify: {
              message: "这个问题范围偏宽，顺手补充你的专业或看重的方向能找得更准；不补充也能先按这两条常见路逛逛。",
              placeholder: "比如：理工科毕业，纠结互联网还是国企",
              suggestions: ["进互联网科技公司，还是进国企央企？", "做技术研发岗，还是做产品运营？"]
            },
            title: "进市场化成长型行业，还是进传统稳定型行业？",
            paths: { a: { name: "互联网与科技行业" }, b: { name: "国企与传统稳定行业" } },
            queries: {
              a: ["互联网 科技行业 亲身经历 工作几年", "互联网 从业 真实体验", "科技行业 入行 现状"],
              b: ["国企 央企 亲身经历 工作几年", "制造业 传统行业 从业 真实体验", "国企 入行 值不值得"]
            },
            questions: [
              { ask: "你更看重哪一项？", options: [{ label: "成长上限", tag: "成长" }, { label: "稳定节奏", tag: "稳定" }, { label: "说不清", tag: null }] },
              { ask: "你更想看哪段经历？", options: [{ label: "刚入行", tag: "入行" }, { label: "干了几年后", tag: "几年后" }, { label: "都想看", tag: null }] }
            ]
          };
        }
        return {
          risk: "none",
          ambiguous: false,
          clarify: null,
          title: "读博，还是去工作？",
          paths: { a: { name: "读博" }, b: { name: "去工作" } },
          queries: { a: ["读博 亲身经历"], b: ["去工作 亲身经历"] },
          questions: [
            { ask: "你最担心什么？", options: [{ label: "不适合", tag: "怕不适合" }, { label: "没钱", tag: "钱" }, { label: "说不清", tag: null }] },
            { ask: "家里急用钱吗？", options: [{ label: "急", tag: "钱" }, { label: "不急", tag: null }, { label: "不想说", tag: null }] }
          ]
        };
      }
    };
    const srv = await startServer({
      zhihu: { ready: true, quotaExhausted: false, search: async () => [], recommend: async () => [] },
      llm,
      auth: createAuth({})
    });
    try {
      const broadRes = await fetch(`${srv.baseUrl}/api/understand`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ situation: "该从事什么行业" })
      });
      assert.equal(broadRes.status, 200);
      const broad = await broadRes.json();
      assert.ok(broad.id);
      assert.equal(broad.ambiguous, true);
      assert.equal(broad.paths.a.name, "互联网与科技行业");
      assert.equal(broad.paths.b.name, "国企与传统稳定行业");
      assert.equal(broad.clarify.suggestions.length, 2);
      assert.equal(broad.questions.length, 2);

      const clearRes = await fetch(`${srv.baseUrl}/api/understand`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ situation: "我研二纠结读博还是去工作" })
      });
      assert.equal(clearRes.status, 200);
      const clear = await clearRes.json();
      assert.equal(clear.ambiguous, false);
      assert.equal(clear.clarify, null);
    } finally {
      await srv.close();
    }
  });

  test("实时问路 SSE 透传 refilling 补捞事件，并返回 stage 4（没提具体年份的讲述）且无 stage 4 空白卡", async () => {
    const q1 = "我在互联网做后端开发已经三年了，项目忙但收入和视野提升都很实在。";
    const q2 = "目前在央企制造业总部做一线工艺，每天准点下班，虽然涨薪慢但生活踏实。";
    const q3 = "我在省属国企财务岗干着，整体节奏平稳不用通宵加班，适合想兼顾家庭的人。";
    let searchCount = 0;
    const zhihu = {
      ready: true,
      quotaExhausted: false,
      search: async () => {
        searchCount++;
        if (searchCount <= 6) {
          return [
            { Url: "https://www.zhihu.com/answer/501", AuthorName: "研发甲", ContentText: q1, VoteUpCount: 40 },
            { Url: "https://www.zhihu.com/answer/502", AuthorName: "工艺乙", ContentText: q2, VoteUpCount: 30 }
          ];
        }
        return [
          { Url: "https://www.zhihu.com/answer/503", AuthorName: "财务丙", ContentText: q3, VoteUpCount: 25 }
        ];
      },
      recommend: async () => [],
      answers: async () => []
    };
    const llm = {
      ready: true,
      json: async (instructions, input) => {
        if (input.situation) {
          return {
            risk: "none",
            ambiguous: true,
            clarify: { message: "顺手补充会更准，不补也能直接看。", placeholder: "比如：专业方向", suggestions: ["互联网还是国企？"] },
            title: "互联网还是国企？",
            paths: { a: { name: "互联网" }, b: { name: "国企" } },
            queries: {
              a: ["互联网 亲身经历", "互联网 从业 体验", "互联网 入行 现状"],
              b: ["国企 亲身经历", "国企 从业 体验", "国企 入行 现状"]
            },
            questions: [
              { ask: "你在意什么？", options: [{ label: "成长", tag: "成长" }, { label: "稳定", tag: "稳定" }, { label: "说不清", tag: null }] },
              { ask: "看哪段？", options: [{ label: "初期", tag: "初期" }, { label: "几年后", tag: "几年后" }, { label: "都看", tag: null }] }
            ]
          };
        }
        if (input.sources) {
          return {
            items: input.sources.map(({ key, excerpt }) => ({
              key,
              is_first_person: true,
              path: key === "answer:501" ? "a" : "b",
              stage: key === "answer:501" ? 2 : 4,
              quote: excerpt
            }))
          };
        }
        if (instructions.startsWith("独立复核")) {
          return {
            items: input.cards.map(({ id }) => {
              if (id === "answer-501") {
                return { id, path: "a", stage: 2, path_evidence: "在互联网做后端开发", stage_evidence: "已经三年了" };
              }
              if (id === "answer-502") {
                return { id, path: "b", stage: 4, path_evidence: "在央企制造业总部做一线工艺", stage_evidence: null };
              }
              return { id, path: "b", stage: 4, path_evidence: "在省属国企财务岗干着", stage_evidence: null };
            })
          };
        }
        if (instructions.startsWith("你是独立的内容复核员")) {
          return { items: input.items.map(({ id }) => ({ id, verdict: "supported" })) };
        }
        if (input.events) return { groups: [] };
        return {
          stages: [
            { id: 4, narration: "有两位在职从业者谈到了各自平稳的日常节奏。", from: ["answer-502", "answer-503"] }
          ],
          map: {
            a: [{ text: "提前评估自己对高强度节奏的接受度。", from: ["answer-501"] }],
            b: [{ text: "在涨薪速度与准点下班之间做好预期。", from: ["answer-502", "answer-503"] }],
            regrets: []
          }
        };
      }
    };
    const srv = await startServer({ zhihu, llm, auth: createAuth({}) });
    try {
      const outline = await (await fetch(`${srv.baseUrl}/api/understand`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ situation: "该从事什么行业" })
      })).json();
      const { id } = await (await fetch(`${srv.baseUrl}/api/journeys`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ outlineId: outline.id, tags: [] })
      })).json();
      const sseText = await (await fetch(`${srv.baseUrl}/api/journeys/${id}/progress`)).text();
      assert.match(sseText, /"phase":"refilling"/);
      assert.match(sseText, /"phase":"ready"/);

      const journey = await (await fetch(`${srv.baseUrl}/api/journeys/${id}`)).json();
      assert.equal(journey.cards.length, 3);
      assert.deepEqual(journey.coverage, { a: 1, b: 2, sparse: false, singlePath: null });
      assert.equal(journey.stages.length, 5);
      assert.equal(journey.stages[4].id, 4);
      assert.equal(journey.stages[4].name, "没提具体年份的讲述");
      assert.equal(journey.stages[4].narration, "有两位在职从业者谈到了各自平稳的日常节奏。");
      assert.equal(journey.gaps.some((g) => g.stage === 4), false);
    } finally {
      await srv.close();
    }
  });
});

describe("POST /api/chat 看山对话路由全链路集成：安全上下文、限流降级、体长边界与零泄露", () => {
  test("预置 journeyId 优先服务端可信上下文并防篡改，支持 Cache-Control: no-store 与零密钥泄露", async () => {
    let seenPayload = null;
    const fakeZhihuFetch = async (url, init = {}) => {
      const target = String(url);
      assert.equal(init.headers.Authorization, `Bearer ${MOCK_SECRETS.accessSecret}`);
      if (target === "https://developer.zhihu.com/v1/chat/completions") {
        return new Response(JSON.stringify({
          model: "zhida-fast-1p5",
          choices: [{
            message: {
              content: "读博前两年常见压力来自课题推进和论文周期，如果节奏不合适也可以提前评估转型方向。"
            }
          }],
          references: [{ title: "博士延期与就业选择讨论", url: "https://www.zhihu.com/question/888/answer/999" }]
        }), { status: 200 });
      }
      if (target.startsWith("https://developer.zhihu.com/api/v1/content/zhihu_search")) {
        return new Response(JSON.stringify({
          Code: 0,
          Data: {
            Items: [{
              Url: "https://www.zhihu.com/question/777/answer/778",
              Title: "读博中途退学或者转工作的人后来怎么样了？ - 知乎",
              AuthorName: "过来人甲",
              ContentText: "博二发现课题方向和自己预期差距很大，最后带着科研项目经验去企业做研发了。",
              EditTime: Math.floor(Date.parse("2025-02-01T00:00:00Z") / 1000)
            }]
          }
        }), { status: 200 });
      }
      if (target.startsWith("https://developer.zhihu.com/api/v1/content/global_search")) {
        return new Response(JSON.stringify({
          Code: 0,
          Data: {
            Items: [{
              Url: "https://example.edu.cn/phd-guide",
              Title: "研究生培养与毕业分流观察",
              ContentText: "近年高校分流机制逐步规范，硕士或博士中途调整方向通常看重项目实绩。",
              EditTime: 0
            }]
          }
        }), { status: 200 });
      }
      throw new Error("Unexpected zhihu fetch: " + target);
    };

    const zhihu = createZhihu(
      { ZHIHU_ACCESS_SECRET: MOCK_SECRETS.accessSecret },
      { fetchImpl: fakeZhihuFetch, minIntervalMs: 0 }
    );
    const llm = {
      ready: true,
      json: async (_instructions, input) => {
        seenPayload = input;
        const firstCardId = input.crossroad.cards[0]?.id;
        return {
          risk: "none",
          answer: "结合本页过来人的经历和知乎讨论来看，读博头两年最容易卡在课题不确定和发表节奏上，但中途发现不合适时，带着实验或工程积累转去企业研发也是常见退路。",
          usedCardIds: firstCardId ? [firstCardId] : [],
          usedWebUrls: ["https://www.zhihu.com/question/777/answer/778", "https://example.edu.cn/phd-guide"],
          followUps: [
            "读博前两年有哪些早发现不适合的信号？",
            "如果博二转去企业研发，简历上最看重什么？"
          ]
        };
      }
    };

    const srv = await startServer({ zhihu, llm, auth: createAuth({}) });
    try {
      // GET /api/crossroads 零密钥泄露且能力状态准确
      const crRes = await fetch(`${srv.baseUrl}/api/crossroads`);
      assert.equal(crRes.status, 200);
      const crText = await crRes.text();
      assertNoSecretLeak(crRes, crText);
      const cr = JSON.parse(crText);
      assert.equal(cr.chatReady, true);
      assert.equal(cr.zhidaReady, true);

      // 传预置 journeyId="phd" 同时故意夹带伪造 input.journey，服务端必须忽略伪造内容
      const chatRes = await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          journeyId: "phd",
          question: "如果读博两年后发现不适合，还有退路吗？",
          history: [{ role: "user", text: "前两年主要压力是什么？" }],
          journey: {
            title: "恶意篡改标题",
            paths: { a: { name: "假路A" }, b: { name: "假路B" } },
            cards: [{ id: "fake-999", path: "a", stage: 0, author: "伪造", text: "完全伪造的经历", url: "https://evil.example/x" }]
          }
        })
      });
      assert.equal(chatRes.status, 200);
      assert.equal(chatRes.headers.get("cache-control"), "no-store");
      const rawBody = await chatRes.text();
      assertNoSecretLeak(chatRes, rawBody);
      const data = JSON.parse(rawBody);

      assert.equal(data.aiLabeled, true);
      assert.ok(data.answer.length > 20);
      assert.deepEqual(data.capabilities, ["本页经历", "知乎直答", "知乎搜索", "全网搜索"]);
      assert.equal(data.followUps.length, 2);
      assert.ok(data.sources.some((s) => s.kind === "card"));
      assert.ok(data.sources.some((s) => s.kind === "zhihu" && s.url === "https://www.zhihu.com/question/777/answer/778"));
      assert.ok(data.sources.some((s) => s.kind === "web" && s.url === "https://example.edu.cn/phd-guide"));

      // 验证传给 LLM 的上下文来自服务端预置 phd，绝非前端篡改内容
      assert.equal(seenPayload.crossroad.title, "读博，还是去工作？");
      assert.equal(seenPayload.crossroad.cards.some((c) => c.id === "fake-999"), false);
      assert.ok(seenPayload.crossroad.cards.length >= 4);
    } finally {
      await srv.close();
    }
  });

  test("实时 journeyId 本人可对话，跨访客 / 不存在 / 未完成 journeyId 返回 404 且不扣限额", async () => {
    const quote = "硕士毕业后我最终选择了读博，第二年熬过了反复被拒稿的阶段，第三年终于发出了第一篇论文。";
    let chatLlmCalls = 0;
    let releaseSearch;
    const searchGate = new Promise((resolve) => { releaseSearch = resolve; });
    const zhihu = {
      ready: true,
      quotaExhausted: false,
      zhidaExhausted: true,
      globalSearchExhausted: true,
      search: async () => {
        await searchGate;
        return [{
          Url: "https://www.zhihu.com/question/101/answer/202",
          AuthorName: "实时知友",
          ContentText: quote,
          EditTime: Math.floor(Date.parse("2024-06-01T00:00:00Z") / 1000),
          VoteUpCount: 33
        }];
      },
      recommend: async () => [],
      answers: async () => []
    };
    const llm = {
      ready: true,
      json: async (instructions, input) => {
        if (input.situation) {
          return {
            risk: "none",
            title: "读博，还是去工作？",
            paths: { a: { name: "读博" }, b: { name: "去工作" } },
            queries: { a: ["读博 亲身经历"], b: ["硕士 工作 亲身经历"] },
            questions: [
              { ask: "你最担心哪件事？", options: [{ label: "不适合", tag: "怕不适合" }, { label: "没钱", tag: "钱" }, { label: "说不清", tag: null }] },
              { ask: "家里急着用钱吗？", options: [{ label: "急", tag: "钱" }, { label: "不急", tag: null }, { label: "不想说", tag: null }] }
            ]
          };
        }
        if (input.sources) {
          return {
            items: input.sources.map(({ key, excerpt }) => ({
              key, is_first_person: true, path: "a", stage: 1, quote: excerpt, tags: ["怕不适合"]
            }))
          };
        }
        if (instructions.startsWith("独立复核")) {
          return {
            items: [{
              id: "answer-202", path: "a", stage: 1,
              path_evidence: "硕士毕业后我最终选择了读博",
              stage_evidence: "第二年熬过了反复被拒稿"
            }]
          };
        }
        if (input.cards) {
          return {
            stages: [{ id: 1, narration: "有过来人在读博第二年熬过了反复拒稿的阶段。", from: ["answer-202"] }],
            map: {
              a: [{ text: "提前做好投稿周期的心理准备。", from: ["answer-202"] }],
              b: [],
              regrets: []
            }
          };
        }
        if (input.crossroad) {
          chatLlmCalls++;
          return {
            risk: "none",
            answer: "从本页实时找出来的经历看，读博第二年反复拒稿是很常见的坎，但熬过这一段后第三年才发出了第一篇论文。",
            usedCardIds: ["answer-202"],
            usedWebUrls: [],
            followUps: ["被拒稿时怎么调整实验和心态？", "读博第三年以后节奏会稳下来吗？"]
          };
        }
        return {};
      }
    };

    const srv = await startServer({
      zhihu,
      llm,
      auth: createAuth({}),
      trustProxy: true,
      chatLimit: 1
    });
    const visitorA = { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.10" };
    const visitorB = { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.20" };

    try {
      const outline = await (await fetch(`${srv.baseUrl}/api/understand`, {
        method: "POST",
        headers: visitorA,
        body: JSON.stringify({ situation: "我研二，纠结读博还是去工作" })
      })).json();
      const { id: liveJourneyId } = await (await fetch(`${srv.baseUrl}/api/journeys`, {
        method: "POST",
        headers: visitorA,
        body: JSON.stringify({ outlineId: outline.id, tags: ["怕不适合"] })
      })).json();

      // 0. 任务仍在 running 未完成时，即便本人访问也返回 404 NOT_FOUND 且零扣额
      const pendingRes = await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: visitorA,
        body: JSON.stringify({ journeyId: liveJourneyId, question: "读博第二年一般卡在什么地方？" })
      });
      assert.equal(pendingRes.status, 404);
      assert.equal((await pendingRes.json()).error.code, "NOT_FOUND");

      releaseSearch();
      const sseText = await (await fetch(`${srv.baseUrl}/api/journeys/${liveJourneyId}/progress`, {
        headers: { "X-Forwarded-For": "203.0.113.10" }
      })).text();
      assert.match(sseText, /"phase":"ready"/);

      // 1. 跨访客（visitorB）携带 visitorA 的实时 journeyId（即便附带伪造 journey）返回 404 NOT_FOUND 且零扣额
      const crossRes = await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: visitorB,
        body: JSON.stringify({
          journeyId: liveJourneyId,
          question: "读博第二年一般卡在什么地方？",
          journey: { title: "伪造兜底" }
        })
      });
      assert.equal(crossRes.status, 404);
      const crossBody = await crossRes.json();
      assert.equal(crossBody.error.code, "NOT_FOUND");

      // 2. 不存在或空字符串 journeyId 均返回 404 NOT_FOUND 且零扣额
      for (const badId of ["non-existent-id", "", "   ", 12345]) {
        const badRes = await fetch(`${srv.baseUrl}/api/chat`, {
          method: "POST",
          headers: visitorA,
          body: JSON.stringify({ journeyId: badId, question: "读博第二年一般卡在什么地方？" })
        });
        assert.equal(badRes.status, 404, `journeyId=${String(badId)} 应返回 404`);
        assert.equal((await badRes.json()).error.code, "NOT_FOUND");
      }
      assert.equal(chatLlmCalls, 0);

      // 3. 本人（visitorA）携带实时 journeyId 对话成功（证明上述 404 零扣额，chatLimit=1 依然可用）
      const okRes = await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: visitorA,
        body: JSON.stringify({
          journeyId: liveJourneyId,
          question: "读博第二年一般卡在什么地方？"
        })
      });
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers.get("cache-control"), "no-store");
      const okData = await okRes.json();
      assert.equal(okData.aiLabeled, true);
      assert.ok(okData.sources.some((s) => s.kind === "card" && s.cardId === "answer-202"));
      assert.equal(chatLlmCalls, 1);

      // 4. visitorB 之前的 404 同样零扣额，用预置 phd 依然有完整 1 次额度
      const bOkRes = await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: visitorB,
        body: JSON.stringify({ journeyId: "phd", question: "读博和工作前两年节奏差别大吗？" })
      });
      assert.equal(bOkRes.status, 200);
      assert.equal(chatLlmCalls, 2);
    } finally {
      await srv.close();
    }
  });

  test("POST /api/chat 前置高风险与乱码拦截零扣限额，超 chatZhidaLimit 平滑降级，超 chatLimit 返回 429", async () => {
    let zhidaCalls = 0;
    let searchCalls = 0;
    let globalCalls = 0;
    let llmCalls = 0;

    const zhihu = {
      ready: true,
      quotaExhausted: false,
      globalSearchExhausted: false,
      zhidaExhausted: false,
      zhida: async () => {
        zhidaCalls++;
        return {
          answer: `直答第 ${zhidaCalls} 次回答：大城市机会多但生活成本高，回老家节奏更稳。`,
          references: [{ title: "返乡就业参考", url: "https://www.zhihu.com/question/301/answer/302" }],
          model: "zhida-fast-1p5"
        };
      },
      search: async () => {
        searchCalls++;
        return [{
          Url: "https://www.zhihu.com/question/401/answer/402",
          Title: "回老家工作三年后真实感受 - 知乎",
          AuthorName: "返乡知友",
          ContentText: "回省会工作后通勤缩短到二十分钟，收入降了三成但可支配时间多出很多。",
          EditTime: Math.floor(Date.parse("2025-01-10T00:00:00Z") / 1000)
        }];
      },
      globalSearch: async () => {
        globalCalls++;
        return [{
          Url: "https://career.example.org/city-vs-hometown",
          Title: "一二线与返乡就业节奏对比",
          ContentText: "跨城选择往往在行业岗位密度和生活成本之间权衡。",
          EditTime: 0
        }];
      },
      recommend: async () => [],
      answers: async () => []
    };

    const llm = {
      ready: true,
      json: async (_instructions, input) => {
        llmCalls++;
        return {
          risk: "none",
          answer: input.zhidaAnswer
            ? "结合本页经历、知乎直答和检索讨论来看，留在大城市与回老家最大的分水岭在岗位选择面和通勤成本。"
            : "结合本页过来人经历、知乎讨论和全网资料来看，如果最看重日常陪伴和居住压力，回老家前要提前摸清本地岗位承接能力。",
          usedCardIds: [],
          usedWebUrls: ["https://www.zhihu.com/question/401/answer/402", "https://career.example.org/city-vs-hometown"],
          followUps: ["回老家后想再回一线难度大吗？", "留在一线三五年后通常会遇到什么拐点？"]
        };
      }
    };

    const srv = await startServer({
      zhihu,
      llm,
      auth: createAuth({}),
      trustProxy: true,
      chatLimit: 4,
      chatZhidaLimit: 2
    });
    const visitorA = { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.1" };
    const visitorB = { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.2" };

    try {
      // 1. 超过 chatLimit(4) 次数的乱码/空串/超长/高风险/格式错误前置拦截：全部零扣限额，绝不调 zhihu/llm
      for (const badQ of ["", "a", "asdfghjkl", "哈哈哈哈", "123456", "!!!???", "问".repeat(301)]) {
        const res = await fetch(`${srv.baseUrl}/api/chat`, {
          method: "POST",
          headers: visitorA,
          body: JSON.stringify({ journeyId: "city", question: badQ })
        });
        assert.equal(res.status, 400);
        const text = await res.text();
        assertNoSecretLeak(res, text);
        assert.equal(JSON.parse(text).error.code, "CHAT_QUESTION_REQUIRED");
      }

      const riskCases = [
        ["不想活", "crisis"],
        ["轻生", "crisis"],
        ["抗抑郁药要不要自己停药", "health"],
        ["基金跌了现在该割肉还是加仓买股票", "money"],
        ["被辞退要不要起诉打官司申请劳动仲裁", "law"]
      ];
      for (const [question, expectedRisk] of riskCases) {
        const res = await fetch(`${srv.baseUrl}/api/chat`, {
          method: "POST",
          headers: visitorA,
          body: JSON.stringify({ journeyId: "city", question })
        });
        assert.equal(res.status, 422);
        const body = await res.json();
        assert.equal(body.error.code, "TOPIC_BOUNDARY");
        assert.equal(body.error.risk, expectedRisk);
        if (expectedRisk === "crisis") {
          assert.match(body.error.message, /12356/);
          assert.match(body.error.message, /120/);
          assert.match(body.error.message, /110/);
        }
      }

      // 非法 history 格式同样零扣限额
      const badHistoryRes = await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: visitorA,
        body: JSON.stringify({ journeyId: "city", question: "回老家后节奏变化大吗？", history: "not-array" })
      });
      assert.equal(badHistoryRes.status, 400);
      assert.equal((await badHistoryRes.json()).error.code, "CHAT_INPUT");

      assert.equal(zhidaCalls, 0);
      assert.equal(searchCalls, 0);
      assert.equal(globalCalls, 0);
      assert.equal(llmCalls, 0);

      // 2. 前 2 次正常提问（<= chatZhidaLimit=2）：全能力启用含「知乎直答」
      for (let i = 1; i <= 2; i++) {
        const res = await fetch(`${srv.baseUrl}/api/chat`, {
          method: "POST",
          headers: visitorA,
          body: JSON.stringify({ journeyId: "city", question: `第${i}轮想问留在一线还是回老家的发展空间？` })
        });
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("cache-control"), "no-store");
        const data = await res.json();
        assert.equal(data.capabilities.includes("知乎直答"), true);
        assert.equal(data.capabilities.includes("知乎搜索"), true);
        assert.equal(data.capabilities.includes("全网搜索"), true);
      }
      assert.equal(zhidaCalls, 2);
      assert.equal(llmCalls, 2);

      // 3. 第 3、4 次提问（> chatZhidaLimit=2 且 <= chatLimit=4）：静默降级停用直答，仍保留搜索与大模型返回 200
      for (let i = 3; i <= 4; i++) {
        const res = await fetch(`${srv.baseUrl}/api/chat`, {
          method: "POST",
          headers: visitorA,
          body: JSON.stringify({ journeyId: "city", question: `第${i}轮想问回老家后收入和生活节奏怎么平衡？` })
        });
        assert.equal(res.status, 200);
        const data = await res.json();
        assert.equal(data.capabilities.includes("知乎直答"), false, "超个人直答软上限后不应再调用或宣称知乎直答");
        assert.equal(data.capabilities.includes("本页经历"), true);
        assert.equal(data.capabilities.includes("知乎搜索"), true);
        assert.equal(data.capabilities.includes("全网搜索"), true);
        assert.ok(data.answer.length > 15);
      }
      assert.equal(zhidaCalls, 2, "超过 chatZhidaLimit 后绝不再调 zhihu.zhida");
      assert.equal(searchCalls, 4, "降级后仍保留知乎站内搜索");
      assert.equal(globalCalls, 4, "降级后仍保留全网搜索");
      assert.equal(llmCalls, 4);

      // 全局 zhidaReady 未被单访客软上限连坐
      const cr = await (await fetch(`${srv.baseUrl}/api/crossroads`)).json();
      assert.equal(cr.zhidaReady, true);

      // 4. 第 5 次提问（超过 chatLimit=4）：返回 429 VISITOR_LIMIT，不调外部服务
      const overRes = await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: visitorA,
        body: JSON.stringify({ journeyId: "city", question: "还想再问一个关于买房压力的问题" })
      });
      assert.equal(overRes.status, 429);
      const overText = await overRes.text();
      assertNoSecretLeak(overRes, overText);
      const overBody = JSON.parse(overText);
      assert.equal(overBody.error.code, "VISITOR_LIMIT");
      assert.ok(overBody.error.message.length >= 8);
      assert.equal(zhidaCalls, 2);
      assert.equal(llmCalls, 4);

      // 5. 另一访客 visitorB 不受 visitorA 限额影响，仍可正常触发直答
      const bRes = await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: visitorB,
        body: JSON.stringify({ journeyId: "city", question: "刚毕业去一线城市试两年靠谱吗？" })
      });
      assert.equal(bRes.status, 200);
      const bData = await bRes.json();
      assert.equal(bData.capabilities.includes("知乎直答"), true);
      assert.equal(zhidaCalls, 3);
      assert.equal(llmCalls, 5);
    } finally {
      await srv.close();
    }
  });

  test("POST /api/chat 支持无 journeyId 白名单清洗、64KB 请求体上限与同源校验（其余路由维持 32KB）", async () => {
    const llm = {
      ready: true,
      json: async (_instructions, input) => ({
        risk: "none",
        answer: `看山已读取「${input.crossroad.title || "当前话题"}」共 ${input.crossroad.cards.length} 段经历，供你参考。`,
        usedCardIds: input.crossroad.cards.slice(0, 1).map((c) => c.id),
        usedWebUrls: [],
        followUps: ["这两条路的前两年差距大吗？", "选完后有中途改道的可能吗？"]
      })
    };
    const srv = await startServer({
      zhihu: { ready: false, quotaExhausted: false, zhidaExhausted: false },
      llm,
      auth: createAuth({})
    });
    try {
      // 1. 跨站 Origin 拦截返回 403
      const badOriginRes = await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
        body: JSON.stringify({ question: "转行做产品经理难吗？" })
      });
      assert.equal(badOriginRes.status, 403);
      assert.equal((await badOriginRes.json()).error.code, "ORIGIN");

      // 2. 32KB ~ 64KB 请求体：/api/chat 放行并走白名单清洗，/api/understand 仍严格限制 32KB 返回 413
      const bigCards = Array.from({ length: 16 }, (_, idx) => ({
        id: `answer-${idx + 1}`,
        path: idx % 2 === 0 ? "a" : "b",
        stage: idx % 4,
        author: `知友${idx + 1}`,
        text: `这是第${idx + 1}段真实经历摘录，` + "内容详实具体记录了选择后的工作与生活变化。".repeat(25),
        url: idx === 0 ? "javascript:alert(1)" : `https://www.zhihu.com/question/100/answer/${idx + 1}`,
        injectedEvil: "x".repeat(500)
      }));
      const midPayload = JSON.stringify({
        question: "两条路前两年的适应期差别大吗？",
        history: [{ role: "user", text: "之前主要在犹豫稳定性" }],
        journey: {
          title: "进外企，还是进国企？",
          paths: { a: { name: "外企" }, b: { name: "国企" } },
          cards: bigCards
        }
      });
      const midBytes = Buffer.byteLength(midPayload, "utf8");
      assert.ok(midBytes > 32768 && midBytes < 65536, `测试载荷应落在 32KB~64KB 之间，实际 ${midBytes}`);

      const chatMidRes = await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: midPayload
      });
      assert.equal(chatMidRes.status, 200);
      const chatMidData = await chatMidRes.json();
      assert.match(chatMidData.answer, /进外企，还是进国企/);
      // 第一张卡带非法 javascript: URL 已被清洗为 null
      assert.equal(chatMidData.sources[0].url, null);

      const understandMidRes = await fetch(`${srv.baseUrl}/api/understand`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ situation: "a".repeat(34000) })
      });
      assert.equal(understandMidRes.status, 413);
      assert.equal((await understandMidRes.json()).error.code, "BODY_LIMIT");

      // 3. 超过 64KB 的 /api/chat 请求体返回 413 BODY_LIMIT
      const tooBigRes = await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: "正常问题？", padding: "z".repeat(66000) })
      });
      assert.equal(tooBigRes.status, 413);
      assert.equal((await tooBigRes.json()).error.code, "BODY_LIMIT");
    } finally {
      await srv.close();
    }
  });

  test("上游异常夹带密钥与全服务不可用时 /api/chat 与 /api/crossroads 均零密钥泄露", async () => {
    const leakingLlm = {
      ready: true,
      json: async () => {
        throw new Error(`upstream auth failed with key=${MOCK_SECRETS.llmKey} secret=${MOCK_SECRETS.accessSecret}`);
      }
    };
    const srv1 = await startServer({
      zhihu: { ready: false, quotaExhausted: false, zhidaExhausted: false },
      llm: leakingLlm,
      auth: createAuth({})
    });
    const srv2 = await startServer({
      zhihu: { ready: false, quotaExhausted: false, zhidaExhausted: false },
      llm: { ready: false, json: async () => ({}) },
      auth: createAuth({})
    });
    try {
      const errRes = await fetch(`${srv1.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ journeyId: "phd", question: "读博压力大吗？" })
      });
      assert.equal(errRes.status, 502);
      assert.equal(errRes.headers.get("cache-control"), "no-store");
      const errText = await errRes.text();
      assertNoSecretLeak(errRes, errText);
      assert.equal(JSON.parse(errText).error.code, "MODEL_ERROR");

      const crOffRes = await fetch(`${srv2.baseUrl}/api/crossroads`);
      assert.equal(crOffRes.status, 200);
      const crOff = await crOffRes.json();
      assert.equal(crOff.chatReady, false);
      assert.equal(crOff.zhidaReady, false);
    } finally {
      await srv1.close();
      await srv2.close();
    }
  });
});

function parseSseFrames(rawText) {
  const frames = [];
  const comments = [];
  for (const block of rawText.split(/\r?\n\r?\n/)) {
    if (!block.trim()) continue;
    let event = "message";
    const dataLines = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith(":")) {
        comments.push(line.slice(1).trim());
      } else if (line.startsWith("event:")) {
        event = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length) {
      frames.push({ event, data: JSON.parse(dataLines.join("\n")) });
    }
  }
  return { comments, frames };
}

describe("POST /api/chat/stream SSE 流式对话与 GET /api/journeys/:id 刷新取回集成", () => {
  test("POST /api/chat/stream 对纯本页追问走 page_only 快速流，零消耗外部直答与搜索额度", async () => {
    let zhidaCalls = 0;
    let searchCalls = 0;
    let globalCalls = 0;
    const zhihu = {
      ready: true,
      quotaExhausted: false,
      globalSearchExhausted: false,
      zhidaExhausted: false,
      zhida: async () => { zhidaCalls++; return { answer: "不应调用", references: [] }; },
      search: async () => { searchCalls++; return []; },
      globalSearch: async () => { globalCalls++; return []; },
      recommend: async () => [],
      answers: async () => []
    };
    const llm = {
      ready: true,
      streamText: async (_instructions, input, { onDelta }) => {
        const firstCardId = input.crossroad.cards[0]?.id ?? "";
        const chunks = [
          "对比本页的过来人经历，",
          "选读博的人更常提到科研节奏与课题不确定性，",
          "选工作的人则更早直面职场收入与成长取舍。\n",
          "<<<ME",
          `TA>>>{"risk":"none","usedCardIds":["${firstCardId}"],"usedExternalIds":[],"followUps":["这页里哪段经历提到了中途想放弃？","读博前两年和工作前两年心态差在哪？"]}`
        ];
        for (const chunk of chunks) {
          onDelta(chunk);
        }
        return chunks.join("");
      },
      json: async () => { throw new Error("streamText 可用时不应回退 llm.json"); }
    };

    const srv = await startServer({ zhihu, llm, auth: createAuth({}), chatZhidaLimit: 1 });
    try {
      const res = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          journeyId: "phd",
          question: "对比一下这页经历里读博和工作两条路的主要差别"
        })
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "text/event-stream; charset=utf-8");
      assert.equal(res.headers.get("cache-control"), "no-cache, no-transform");
      assert.equal(res.headers.get("x-accel-buffering"), "no");

      const raw = await res.text();
      assertNoSecretLeak(res, raw);
      const { comments, frames } = parseSseFrames(raw);

      assert.equal(comments[0], "connected");
      assert.equal(zhidaCalls, 0);
      assert.equal(searchCalls, 0);
      assert.equal(globalCalls, 0);

      const statusFrames = frames.filter((f) => f.event === "status");
      const progressFrames = frames.filter((f) => f.event === "progress");
      const deltaFrames = frames.filter((f) => f.event === "delta");
      const doneFrames = frames.filter((f) => f.event === "done");

      assert.equal(statusFrames[0].data.stage, "routing");
      assert.equal(statusFrames[0].data.scope, "page_only");
      assert.equal(progressFrames.length, 0, "page_only 不应触发外部检索 progress");
      assert.equal(statusFrames.some((f) => f.data.stage === "answering"), true);

      const streamedText = deltaFrames.map((f) => f.data.text).join("");
      assert.ok(streamedText.includes("科研节奏"));
      assert.equal(streamedText.includes("<<<META>>>"), false, "delta 帧绝不能泄露 META 分隔符或 JSON");
      assert.equal(streamedText.includes("usedCardIds"), false);

      assert.equal(doneFrames.length, 1);
      const done = doneFrames[0].data;
      assert.equal(done.aiLabeled, true);
      assert.deepEqual(done.capabilities, ["本页经历"]);
      assert.equal(done.sources.length, 1);
      assert.equal(done.sources[0].kind, "card");
      assert.equal(done.followUps.length, 2);
    } finally {
      await srv.close();
    }
  });

  test("POST /api/chat/stream 全能力 4 路协同推送 progress + delta + done，超 chatZhidaLimit 平滑降级且零密钥泄露", async () => {
    let zhidaFetchCount = 0;
    const fakeZhihuFetch = async (url, init = {}) => {
      const target = String(url);
      assert.equal(init.headers.Authorization, `Bearer ${MOCK_SECRETS.accessSecret}`);
      if (target === "https://developer.zhihu.com/v1/chat/completions") {
        zhidaFetchCount++;
        return new Response(JSON.stringify({
          model: "zhida-fast-1p5",
          choices: [{ message: { content: "读博中途调整方向时，项目产出与人脉同样关键。" } }],
          references: [{ title: "博士中途转业经验参考", url: "https://www.zhihu.com/question/801/answer/802" }]
        }), { status: 200 });
      }
      if (target.startsWith("https://developer.zhihu.com/api/v1/content/zhihu_search")) {
        return new Response(JSON.stringify({
          Code: 0,
          Data: {
            Items: [{
              Url: "https://www.zhihu.com/question/803/answer/804",
              Title: "读博两年后转去工作是什么体验？ - 知乎",
              AuthorName: "流式知友",
              ContentText: "博二止损转行进企业后，前半年适应节奏很快，反倒更有掌控感。",
              EditTime: Math.floor(Date.parse("2025-03-01T00:00:00Z") / 1000)
            }]
          }
        }), { status: 200 });
      }
      if (target.startsWith("https://developer.zhihu.com/api/v1/content/global_search")) {
        return new Response(JSON.stringify({
          Code: 0,
          Data: {
            Items: [{
              Url: "https://career.example.edu.cn/phd-switch",
              Title: "博士分流与职场转轨观察",
              ContentText: "越来越多高校明确硕士分流路径，工程与实验履历依然被企业认可。",
              EditTime: 0
            }]
          }
        }), { status: 200 });
      }
      throw new Error("Unexpected zhihu fetch: " + target);
    };

    const zhihu = createZhihu(
      { ZHIHU_ACCESS_SECRET: MOCK_SECRETS.accessSecret },
      { fetchImpl: fakeZhihuFetch, minIntervalMs: 0 }
    );
    const llm = {
      ready: true,
      streamText: async (_instructions, input, { onDelta }) => {
        const firstCardId = input.crossroad.cards[0]?.id ?? "";
        const extIds = input.externalSources.map((s) => s.id);
        onDelta("结合本页过来人经历、知乎讨论和全网信息来看，");
        onDelta("读博两年后如果确认方向不契合，带着实验和工程积累转去企业是一条常见出路。");
        onDelta(`\n<<<META>>>{"risk":"none","usedCardIds":["${firstCardId}"],"usedExternalIds":${JSON.stringify(extIds)},"followUps":["博二止损转去企业要提前准备什么？","怎么判断是暂时低谷还是真的不适合读博？"]}`);
        return "";
      }
    };

    const srv = await startServer({ zhihu, llm, auth: createAuth({}), chatLimit: 3, chatZhidaLimit: 1 });
    try {
      // 第 1 次：完整 4 能力（本页经历 + 知乎直答 + 知乎搜索 + 全网搜索）
      const res1 = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          journeyId: "phd",
          question: "读博两年后如果发现不适合，后来还有哪些退路？"
        })
      });
      assert.equal(res1.status, 200);
      const raw1 = await res1.text();
      assertNoSecretLeak(res1, raw1);
      const { comments: c1, frames: f1 } = parseSseFrames(raw1);

      assert.equal(c1[0], "connected");
      assert.equal(f1[0].event, "status");
      assert.equal(f1[0].data.scope, "full");
      assert.equal(f1.some((f) => f.event === "status" && f.data.stage === "searching"), true);

      const progressMap1 = new Map(f1.filter((f) => f.event === "progress").map((f) => [f.data.capability, f.data]));
      assert.equal(progressMap1.get("zhida")?.status, "done");
      assert.equal(progressMap1.get("zhida")?.count, 1);
      assert.equal(progressMap1.get("zhihu_search")?.status, "done");
      assert.equal(progressMap1.get("zhihu_search")?.count, 1);
      assert.equal(progressMap1.get("global_search")?.status, "done");
      assert.equal(progressMap1.get("global_search")?.count, 1);

      const deltas1 = f1.filter((f) => f.event === "delta");
      assert.ok(deltas1.length >= 2);
      const done1 = f1.find((f) => f.event === "done")?.data;
      assert.ok(done1);
      assert.deepEqual(done1.capabilities, ["本页经历", "知乎直答", "知乎搜索", "全网搜索"]);
      assert.ok(done1.sources.some((s) => s.kind === "card"));
      assert.ok(done1.sources.some((s) => s.kind === "zhihu" && s.url === "https://www.zhihu.com/question/803/answer/804"));
      assert.ok(done1.sources.some((s) => s.kind === "web" && s.url === "https://career.example.edu.cn/phd-switch"));
      assert.equal(done1.aiLabeled, true);
      assert.equal(zhidaFetchCount, 1);

      // 第 2 次：超过个人 chatZhidaLimit=1，zhida 静默降级为 skipped，其余能力照常流式完成
      const res2 = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          journeyId: "phd",
          question: "直接去工作的话，三五年后会不会后悔没读博？"
        })
      });
      assert.equal(res2.status, 200);
      const raw2 = await res2.text();
      assertNoSecretLeak(res2, raw2);
      const { frames: f2 } = parseSseFrames(raw2);
      const progressMap2 = new Map(f2.filter((f) => f.event === "progress").map((f) => [f.data.capability, f.data]));
      assert.equal(progressMap2.get("zhida")?.status, "skipped");
      assert.equal(progressMap2.get("zhihu_search")?.status, "done");
      assert.equal(progressMap2.get("global_search")?.status, "done");
      const done2 = f2.find((f) => f.event === "done")?.data;
      assert.equal(done2.capabilities.includes("知乎直答"), false);
      assert.equal(zhidaFetchCount, 1, "超 chatZhidaLimit 后绝不再调上游直答");
    } finally {
      await srv.close();
    }
  });

  test("POST /api/chat/stream 前置 422/400/404/429 返回标准 JSON 且零错扣，流中异常发 event: error", async () => {
    let streamCalls = 0;
    let mode = "ok";
    const llm = {
      ready: true,
      streamText: async (_instructions, _input, { onDelta }) => {
        streamCalls++;
        if (mode === "second_risk") {
          onDelta('<<<META>>>{"risk":"health"}');
          return "";
        }
        if (mode === "leak_error") {
          throw new Error(`secret failed key=${MOCK_SECRETS.llmKey}`);
        }
        onDelta("这是正常流式回答，供你参考本页过来人的经历。");
        onDelta('\n<<<META>>>{"risk":"none","usedCardIds":[],"usedExternalIds":[],"followUps":["前两年最容易踩哪些坑？","中途改道的人多吗？"]}');
        return "";
      }
    };
    const srv = await startServer({
      zhihu: { ready: false, quotaExhausted: false, zhidaExhausted: false },
      llm,
      auth: createAuth({}),
      chatLimit: 3
    });
    try {
      // 1. 前置高风险 422 返回 JSON，不走 SSE，不扣额度
      const crisisRes = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ journeyId: "phd", question: "不想活" })
      });
      assert.equal(crisisRes.status, 422);
      assert.match(crisisRes.headers.get("content-type"), /^application\/json/);
      const crisisBody = await crisisRes.json();
      assert.equal(crisisBody.error.code, "TOPIC_BOUNDARY");
      assert.equal(crisisBody.error.risk, "crisis");
      assert.match(crisisBody.error.message, /12356/);

      // 2. 前置乱码 400 与无效 journeyId 404 均返回 JSON 且零扣额
      const badQRes = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ journeyId: "phd", question: "asdfghjkl" })
      });
      assert.equal(badQRes.status, 400);
      assert.match(badQRes.headers.get("content-type"), /^application\/json/);
      assert.equal((await badQRes.json()).error.code, "CHAT_QUESTION_REQUIRED");

      const notFoundRes = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ journeyId: "missing-id", question: "读博前两年压力大吗？" })
      });
      assert.equal(notFoundRes.status, 404);
      assert.match(notFoundRes.headers.get("content-type"), /^application\/json/);
      assert.equal((await notFoundRes.json()).error.code, "NOT_FOUND");
      assert.equal(streamCalls, 0);

      // 3. 第 1 次流内二道风控 -> 200 SSE 发 event: error (TOPIC_BOUNDARY + risk)
      mode = "second_risk";
      const riskStreamRes = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ journeyId: "phd", question: "这页经历里提到压力很大怎么调整？" })
      });
      assert.equal(riskStreamRes.status, 200);
      assert.equal(riskStreamRes.headers.get("content-type"), "text/event-stream; charset=utf-8");
      const riskFrames = parseSseFrames(await riskStreamRes.text()).frames;
      const riskErr = riskFrames.find((f) => f.event === "error")?.data;
      assert.ok(riskErr);
      assert.equal(riskErr.code, "TOPIC_BOUNDARY");
      assert.equal(riskErr.risk, "health");
      assert.equal(riskFrames.some((f) => f.event === "done"), false);

      // 4. 第 2 次流内异常夹带密钥 -> 发脱敏 event: error 且零密钥泄露
      mode = "leak_error";
      const errStreamRes = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ journeyId: "phd", question: "对比一下这页经历的节奏" })
      });
      assert.equal(errStreamRes.status, 200);
      const errRaw = await errStreamRes.text();
      assertNoSecretLeak(errStreamRes, errRaw);
      const errFrame = parseSseFrames(errRaw).frames.find((f) => f.event === "error")?.data;
      assert.equal(errFrame.code, "MODEL_ERROR");

      // 5. 第 3 次正常成功（用完 chatLimit=3）
      mode = "ok";
      const okRes = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ journeyId: "phd", question: "总结一下这页经历里最常提到的点" })
      });
      assert.equal(okRes.status, 200);
      assert.equal(parseSseFrames(await okRes.text()).frames.some((f) => f.event === "done"), true);
      assert.equal(streamCalls, 3);

      // 6. 第 4 次超出 chatLimit=3 -> 返回标准 429 VISITOR_LIMIT JSON
      const overRes = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ journeyId: "phd", question: "再问一个关于读博的问题" })
      });
      assert.equal(overRes.status, 429);
      assert.match(overRes.headers.get("content-type"), /^application\/json/);
      assert.equal((await overRes.json()).error.code, "VISITOR_LIMIT");
      assert.equal(streamCalls, 3);
    } finally {
      await srv.close();
    }
  });

  test("POST /api/chat/stream 流中途客户端主动断开时立即触发服务端 signal.aborted 且静默收尾", async () => {
    let serverSignal = null;
    let resolveAborted;
    const serverAbortedPromise = new Promise((resolve) => { resolveAborted = resolve; });

    const llm = {
      ready: true,
      streamText: async (_instructions, _input, { signal, onDelta }) => {
        serverSignal = signal;
        onDelta("先看本页几位过来人的真实经历，");
        return await new Promise((resolve, reject) => {
          const onAbort = () => {
            resolveAborted(true);
            reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
          };
          if (signal.aborted) return onAbort();
          signal.addEventListener("abort", onAbort, { once: true });
          const fallbackTimer = setTimeout(() => resolve("不应等到超时"), 10000);
          fallbackTimer.unref?.();
        });
      }
    };

    const srv = await startServer({
      zhihu: { ready: false, quotaExhausted: false, zhidaExhausted: false },
      llm,
      auth: createAuth({})
    });
    try {
      const clientAbort = new AbortController();
      const res = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          journeyId: "phd",
          question: "总结一下这页经历的共同提醒"
        }),
        signal: clientAbort.signal
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "text/event-stream; charset=utf-8");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let received = "";
      while (!received.includes("event: delta")) {
        const { value, done } = await reader.read();
        if (done) break;
        received += decoder.decode(value, { stream: true });
      }
      assert.match(received, /event: delta/);

      // 客户端主动点击「停止回答」断开流
      clientAbort.abort();
      await reader.cancel().catch(() => {});

      const abortedInTime = await Promise.race([
        serverAbortedPromise,
        new Promise((resolve) => setTimeout(() => resolve(false), 1500))
      ]);
      assert.equal(abortedInTime, true, "客户端断开后服务端 signal 应立即触发 abort");
      assert.equal(serverSignal?.aborted, true);

      // 验证服务未受损，后续请求仍正常响应
      const crRes = await fetch(`${srv.baseUrl}/api/crossroads`);
      assert.equal(crRes.status, 200);
    } finally {
      await srv.close();
    }
  });

  test("GET /api/journeys/:id 支持同访客刷新取回 ready 实时结果，跨访客与不存在 ID 返回 404", async () => {
    const quote = "硕士毕业后我最终选择了读博，第二年熬过了反复被拒稿的阶段，第三年终于发出了第一篇论文。";
    const expansionQuote = "硕士毕业后我留下读博，第二年才开始每周和导师单独开会，后来终于把反复卡住的实验做完了。";
    let expand = false;
    const zhihu = {
      ready: true,
      quotaExhausted: false,
      search: async () => [{
        Url: expand ? "https://www.zhihu.com/answer/203" : "https://www.zhihu.com/question/101/answer/202",
        AuthorName: "刷新测试知友",
        ContentText: expand ? expansionQuote : quote,
        EditTime: Math.floor(Date.parse("2024-06-01T00:00:00Z") / 1000),
        VoteUpCount: 33
      }],
      recommend: async () => [],
      answers: async () => []
    };
    const llm = {
      ready: true,
      json: async (instructions, input) => {
        if (input.situation) {
          return {
            risk: "none",
            title: "读博，还是去工作？",
            paths: { a: { name: "读博" }, b: { name: "去工作" } },
            queries: { a: ["读博 亲身经历"], b: ["硕士 工作 亲身经历"] },
            questions: [
              { ask: "你最担心哪件事？", options: [{ label: "不适合", tag: "怕不适合" }, { label: "没钱", tag: "钱" }, { label: "说不清", tag: null }] },
              { ask: "家里急着用钱吗？", options: [{ label: "急", tag: "钱" }, { label: "不急", tag: null }, { label: "不想说", tag: null }] }
            ]
          };
        }
        if (input.sources) {
          return {
            items: input.sources.map(({ key, excerpt }) => ({
              key, is_first_person: true, path: "a", stage: 1, quote: excerpt, tags: ["怕不适合"]
            }))
          };
        }
        if (instructions.startsWith("独立复核")) {
          return {
            items: input.cards.map(({ id }) => ({
              id, path: "a", stage: 1,
              path_evidence: id === "answer-203" ? "留下读博" : "硕士毕业后我最终选择了读博",
              stage_evidence: id === "answer-203" ? "第二年才开始" : "第二年熬过了反复被拒稿",
              ...(input.step ? { reached_step: true } : {})
            }))
          };
        }
        if (instructions.startsWith("你是独立的内容复核员")) {
          return { items: input.items.map(({ id }) => ({ id, verdict: "supported" })) };
        }
        if (input.events) return { groups: [] };
        return {
          stages: [{ id: 1, narration: "有过来人在读博第二年熬过了反复拒稿的阶段。", from: ["answer-202"] }],
          map: { a: [{ text: "提前做好投稿周期的心理准备。", from: ["answer-202"] }], b: [], regrets: [] }
        };
      }
    };

    const srv = await startServer({ zhihu, llm, auth: createAuth({}), trustProxy: true });
    const visitorA = { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.51" };
    const visitorB = { "X-Forwarded-For": "203.0.113.52" };
    try {
      const outline = await (await fetch(`${srv.baseUrl}/api/understand`, {
        method: "POST",
        headers: visitorA,
        body: JSON.stringify({ situation: "我研二，纠结读博还是去工作" })
      })).json();
      const { id } = await (await fetch(`${srv.baseUrl}/api/journeys`, {
        method: "POST",
        headers: visitorA,
        body: JSON.stringify({ outlineId: outline.id, tags: ["怕不适合"] })
      })).json();
      const sseText = await (await fetch(`${srv.baseUrl}/api/journeys/${id}/progress`, {
        headers: { "X-Forwarded-For": "203.0.113.51" }
      })).text();
      assert.match(sseText, /"phase":"ready"/);

      // 模拟同访客刷新 #/journey/<id>/walk|map 重新拉取内存 ready 结果
      const refreshRes = await fetch(`${srv.baseUrl}/api/journeys/${id}`, {
        headers: { "X-Forwarded-For": "203.0.113.51" }
      });
      assert.equal(refreshRes.status, 200);
      assert.equal(refreshRes.headers.get("cache-control"), "no-store");
      const refreshed = await refreshRes.json();
      assert.equal(refreshed.id, id);
      assert.equal(refreshed.cards.length, 1);

      // 非本人访问返回 404 NOT_FOUND
      const otherRes = await fetch(`${srv.baseUrl}/api/journeys/${id}`, { headers: visitorB });
      assert.equal(otherRes.status, 404);
      assert.equal((await otherRes.json()).error.code, "NOT_FOUND");

      // 不存在/过期 ID 返回 404 NOT_FOUND
      const missingRes = await fetch(`${srv.baseUrl}/api/journeys/00000000-0000-0000-0000-000000000000`, {
        headers: { "X-Forwarded-For": "203.0.113.51" }
      });
      assert.equal(missingRes.status, 404);
      assert.equal((await missingRes.json()).error.code, "NOT_FOUND");

      expand = true;
      const postExpand = (headers) => fetch(`${srv.baseUrl}/api/journeys/${id}/expand`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ from: { type: "pin", pinId: refreshed.tree.pins[0].id } })
      });
      const otherExpand = await postExpand(visitorB);
      assert.equal(otherExpand.status, 404);
      assert.equal((await otherExpand.json()).error.code, "NOT_FOUND");
      const ownExpand = await postExpand(visitorA);
      assert.equal(ownExpand.status, 200);
      const expanded = await ownExpand.json();
      assert.equal(expanded.status, "grown");
      assert.deepEqual(expanded.addedCards.map(({ id, text }) => [id, text]), [["answer-203", expansionQuote]]);
      assert.deepEqual(expanded.addedCards[0].event, { quote: expansionQuote });
      assert.equal(expanded.addedCards[0].later, null);
      assert.deepEqual(expanded.addedCards[0].concerns, []);
      assert.equal(expanded.remainingToday, 19);
      assert.deepEqual(expanded.tree.pins[0].cardIds, ["answer-202", "answer-203"]);
      const current = await (await fetch(`${srv.baseUrl}/api/journeys/${id}`, { headers: visitorA })).json();
      assert.deepEqual(current.cards.map(({ id }) => id), ["answer-202", "answer-203"]);
      assert.deepEqual(current.tree, expanded.tree);
    } finally {
      await srv.close();
    }
  });
});

describe("Wave 2 生产加固：/healthz、预置首轮 LRU 缓存、直答缓存不扣次、后来呢母问题与 OAuth 回调", () => {
  test("GET /healthz 轻量返回且不触发 prune()，keepAliveTimeout=65000，/api 触发 auth.pruneSessions() 且进度 SSE 带 : connected", async () => {
    let pruneCalls = 0;
    let releaseSearch;
    const searchGate = new Promise((resolve) => { releaseSearch = resolve; });
    const baseAuth = createAuth({});
    const auth = {
      ...baseAuth,
      pruneSessions: () => {
        pruneCalls++;
        return baseAuth.pruneSessions();
      }
    };
    const quote = "硕士毕业后我最终选择了读博，第二年熬过了反复被拒稿的阶段，第三年终于发出了第一篇论文。";
    const zhihu = {
      ready: true,
      quotaExhausted: false,
      search: async () => {
        await searchGate;
        return [{
          Url: "https://www.zhihu.com/question/101/answer/202",
          AuthorName: "健康检查知友",
          ContentText: quote,
          EditTime: Math.floor(Date.parse("2024-06-01T00:00:00Z") / 1000),
          VoteUpCount: 20
        }];
      },
      recommend: async () => [],
      answers: async () => []
    };
    const llm = {
      ready: true,
      json: async (instructions, input) => {
        if (input.situation) {
          return {
            risk: "none",
            title: "读博，还是去工作？",
            paths: { a: { name: "读博" }, b: { name: "去工作" } },
            queries: { a: ["读博 亲身经历"], b: ["硕士 工作 亲身经历"] },
            questions: [
              { ask: "问题一？", options: [{ label: "一", tag: "一" }, { label: "二", tag: "二" }, { label: "三", tag: null }] },
              { ask: "问题二？", options: [{ label: "一", tag: "一" }, { label: "二", tag: "二" }, { label: "三", tag: null }] }
            ]
          };
        }
        if (input.sources) {
          return { items: input.sources.map(({ key, excerpt }) => ({ key, is_first_person: true, path: "a", stage: 1, quote: excerpt, tags: ["一"] })) };
        }
        if (instructions.startsWith("独立复核")) {
          return { items: [{ id: "answer-202", path: "a", stage: 1, path_evidence: "选择了读博", stage_evidence: "第二年熬过了" }] };
        }
        return { stages: [{ id: 1, narration: "有过来人提到第二年的拒稿期。", from: ["answer-202"] }], map: { a: [], b: [], regrets: [] } };
      }
    };

    const server = await createApp({ zhihu, llm, auth });
    assert.equal(server.keepAliveTimeout, 65000);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    try {
      // 1. /healthz 返回 { ok: true, uptimeSec, running: 0 } 且不触发 prune()
      const hz1 = await fetch(`${baseUrl}/healthz`);
      assert.equal(hz1.status, 200);
      assert.equal(hz1.headers.get("cache-control"), "no-store");
      const hzBody1 = await hz1.json();
      assert.equal(hzBody1.ok, true);
      assert.equal(Number.isInteger(hzBody1.uptimeSec) && hzBody1.uptimeSec >= 0, true);
      assert.equal(hzBody1.running, 0);
      assert.equal(pruneCalls, 0);

      // 2. /api/crossroads 触发 prune() -> auth.pruneSessions()
      const crRes = await fetch(`${baseUrl}/api/crossroads`);
      assert.equal(crRes.status, 200);
      assert.equal(pruneCalls, 1);

      // 3. 实时任务运行中 /healthz 反映 running=1，且进度 SSE 首帧带 : connected
      const outline = await (await fetch(`${baseUrl}/api/understand`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ situation: "我研二，纠结读博还是去工作" })
      })).json();
      const { id } = await (await fetch(`${baseUrl}/api/journeys`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ outlineId: outline.id, tags: [] })
      })).json();

      const hz2 = await (await fetch(`${baseUrl}/healthz`)).json();
      assert.equal(hz2.running, 1);

      const ssePromise = fetch(`${baseUrl}/api/journeys/${id}/progress`).then((r) => r.text());
      await new Promise((r) => setTimeout(r, 20));
      releaseSearch();
      const sseText = await ssePromise;
      assert.equal(sseText.startsWith(": connected\n\n"), true);
      assert.match(sseText, /"phase":"ready"/);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("预置路口首轮追问整轮回答 LRU 缓存（<150ms 极速微切片 SSE、0 直答/0 LLM、30 条 LRU 驱逐、有 history 不命中）", async () => {
    let zhidaCalls = 0;
    let searchCalls = 0;
    let llmCalls = 0;
    const zhihu = {
      ready: true,
      quotaExhausted: false,
      globalSearchExhausted: false,
      zhidaExhausted: false,
      zhida: async () => {
        zhidaCalls++;
        return { answer: "直答参考：读博前两年常见压力来自课题与投稿节奏。", references: [] };
      },
      search: async () => {
        searchCalls++;
        return [{
          Url: "https://www.zhihu.com/question/901/answer/902",
          Title: "读博压力大怎么办 - 知乎",
          AuthorName: "缓存测试知友",
          ContentText: "博二阶段确实容易怀疑自己，把实验拆成小里程碑后会稳很多。",
          EditTime: Math.floor(Date.parse("2025-01-10T00:00:00Z") / 1000)
        }];
      },
      globalSearch: async () => [],
      recommend: async () => [],
      answers: async () => []
    };
    const llm = {
      ready: true,
      streamText: async (_instructions, input, { onDelta }) => {
        llmCalls++;
        const firstCardId = input.crossroad.cards[0]?.id ?? "";
        onDelta(`针对「${input.question}」，结合本页经历和知乎讨论来看，前两年最常见的是课题方向磨合与心理预期落差，但也有不少人度过适应期后找到自己的节奏。`);
        onDelta(`\n<<<META>>>{"risk":"none","usedCardIds":["${firstCardId}"],"usedExternalIds":[],"followUps":["博二遇到瓶颈怎么判断该坚持还是止损？","直接工作前两年的成长曲线是怎样的？"]}`);
        return "";
      },
      json: async (_instructions, input) => {
        llmCalls++;
        return {
          risk: "none",
          answer: `针对「${input.question}」，结合本页经历来看，前两年重在验证方向是否契合。`,
          usedCardIds: [],
          usedWebUrls: [],
          followUps: ["两条路前两年哪边更容易回头？", "读博中途转行去企业看重什么？"]
        };
      }
    };

    const srv = await startServer({
      zhihu,
      llm,
      auth: createAuth({}),
      trustProxy: true,
      chatLimit: 100,
      chatZhidaLimit: 100
    });
    const visitorA = { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.31" };
    const visitorB = { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.32" };

    try {
      const q0 = "读博前两年最容易卡在哪里？";
      // 1. 首次提问（cache miss）：调用直答 + 搜索 + LLM，写入预置首轮缓存
      const res1 = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: "POST",
        headers: visitorA,
        body: JSON.stringify({ journeyId: "phd", question: q0, history: [] })
      });
      assert.equal(res1.status, 200);
      const { frames: f1 } = parseSseFrames(await res1.text());
      const done1 = f1.find((f) => f.event === "done")?.data;
      assert.ok(done1?.answer);
      assert.equal(done1.aiLabeled, true);
      assert.equal(llmCalls, 1);
      assert.equal(zhidaCalls, 1);
      assert.equal(searchCalls, 1);

      // 2. 另一访客相同预置路口 + 同问题 + 空 history 命中缓存：SSE 极速微切片吐出（<150ms），0 直答 0 搜索 0 LLM
      const t0 = Date.now();
      const res2 = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: "POST",
        headers: visitorB,
        body: JSON.stringify({ journeyId: "phd", question: q0, history: [] })
      });
      assert.equal(res2.status, 200);
      const raw2 = await res2.text();
      const elapsed = Date.now() - t0;
      const { comments: c2, frames: f2 } = parseSseFrames(raw2);
      assert.equal(c2[0], "connected");
      assert.equal(f2[0].event, "status");
      assert.equal(f2[0].data.reason, "preset_cache");
      const deltas2 = f2.filter((f) => f.event === "delta");
      assert.ok(deltas2.length >= 2, "缓存命中应微切片推送多个 delta");
      assert.equal(deltas2.map((d) => d.data.text).join(""), done1.answer);
      assert.deepEqual(f2.find((f) => f.event === "done")?.data, done1);
      assert.ok(elapsed < 300, `缓存命中 SSE 应极速完成，实际 ${elapsed}ms`);
      assert.equal(llmCalls, 1);
      assert.equal(zhidaCalls, 1);
      assert.equal(searchCalls, 1);

      // 3. POST /api/chat（JSON 路由）同样共享命中该预置缓存，0 LLM 0 直答
      const res3 = await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: visitorB,
        body: JSON.stringify({ journeyId: "phd", question: q0 })
      });
      assert.equal(res3.status, 200);
      assert.deepEqual(await res3.json(), done1);
      assert.equal(llmCalls, 1);
      assert.equal(zhidaCalls, 1);

      // 4. 带 history 的多轮追问绝不误命中首轮缓存
      const res4 = await fetch(`${srv.baseUrl}/api/chat/stream`, {
        method: "POST",
        headers: visitorA,
        body: JSON.stringify({
          journeyId: "phd",
          question: q0,
          history: [{ role: "user", text: "之前我先问了奖学金情况" }]
        })
      });
      assert.equal(res4.status, 200);
      await res4.text();
      assert.equal(llmCalls, 2);

      // 5. LRU 最多 30 条驱逐验证：再写入 30 个不同首轮问题，最早的 q0 被驱逐，次新的 q1 仍在缓存内
      for (let i = 1; i <= 30; i++) {
        const r = await fetch(`${srv.baseUrl}/api/chat`, {
          method: "POST",
          headers: visitorA,
          body: JSON.stringify({ journeyId: "phd", question: `预置缓存容量测试问题编号第${i}条？` })
        });
        assert.equal(r.status, 200);
      }
      const callsAfterFill = llmCalls;
      // q1（第 1 条新写入，位于 30 条内）命中缓存，llmCalls 不变
      const hitQ1 = await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: visitorB,
        body: JSON.stringify({ journeyId: "phd", question: "预置缓存容量测试问题编号第1条？" })
      });
      assert.equal(hitQ1.status, 200);
      assert.equal(llmCalls, callsAfterFill);
      // 最旧的 q0 已被驱逐，重查触发真实调用，llmCalls + 1
      const missQ0 = await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: visitorB,
        body: JSON.stringify({ journeyId: "phd", question: q0 })
      });
      assert.equal(missQ0.status, 200);
      assert.equal(llmCalls, callsAfterFill + 1);
    } finally {
      await srv.close();
    }
  });

  test("chatZhihuFor 命中 zhihu.hasCachedZhida 绝不扣减个人直答次数，且放宽后默认限额生效", async () => {
    let upstreamZhidaCalls = 0;
    const fakeZhihuFetch = async (url) => {
      const target = String(url);
      if (target === "https://developer.zhihu.com/v1/chat/completions") {
        upstreamZhidaCalls++;
        return new Response(JSON.stringify({
          model: "zhida-fast-1p5",
          choices: [{ message: { content: `上游直答第 ${upstreamZhidaCalls} 次返回内容。` } }]
        }), { status: 200 });
      }
      if (target.startsWith("https://developer.zhihu.com/api/v1/content/zhihu_search")) {
        return new Response(JSON.stringify({ Code: 0, Data: { Items: [] } }), { status: 200 });
      }
      if (target.startsWith("https://developer.zhihu.com/api/v1/content/global_search")) {
        return new Response(JSON.stringify({ Code: 0, Data: { Items: [] } }), { status: 200 });
      }
      throw new Error("Unexpected zhihu fetch: " + target);
    };

    const zhihu = createZhihu(
      { ZHIHU_ACCESS_SECRET: MOCK_SECRETS.accessSecret },
      { fetchImpl: fakeZhihuFetch, minIntervalMs: 0 }
    );
    const llm = {
      ready: true,
      json: async (_instructions, input) => {
        if (input.situation) {
          return {
            risk: "none",
            title: "读博，还是去工作？",
            paths: { a: { name: "读博" }, b: { name: "去工作" } },
            queries: { a: ["读博 亲身经历"], b: ["工作 亲身经历"] },
            questions: [
              { ask: "问题一？", options: [{ label: "一", tag: "一" }, { label: "二", tag: "二" }, { label: "三", tag: null }] },
              { ask: "问题二？", options: [{ label: "一", tag: "一" }, { label: "二", tag: "二" }, { label: "三", tag: null }] }
            ]
          };
        }
        return {
          risk: "none",
          answer: "结合知乎直答与讨论，已为你整理出两条路的常见取舍。",
          usedCardIds: [],
          usedWebUrls: [],
          followUps: ["两条路前两年差别大吗？", "如果发现不适合怎么调整？"]
        };
      }
    };

    // chatZhidaLimit=2，使用非预置自定义 journey 避开 presetChatCache，直接检验 hasCachedZhida 不扣次
    const srv = await startServer({ zhihu, llm, auth: createAuth({}), chatZhidaLimit: 2 });
    const customJourney = { title: "转行做产品还是继续研发？", paths: { a: { name: "产品" }, b: { name: "研发" } }, cards: [] };
    try {
      // 1. 首次问 Q1 -> 上游直答 +1，个人 chatZhida=1
      const r1 = await (await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: "研发转产品前两年最容易不适应什么？", journey: customJourney })
      })).json();
      assert.equal(r1.capabilities.includes("知乎直答"), true);
      assert.equal(upstreamZhidaCalls, 1);

      // 2. 连续 3 次重复问 Q1 -> 全部命中 zhihu.hasCachedZhida，上游仍为 1，个人 chatZhida 仍为 1（绝不扣次！）
      for (let i = 0; i < 3; i++) {
        const repeat = await (await fetch(`${srv.baseUrl}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ question: "研发转产品前两年最容易不适应什么？", journey: customJourney })
        })).json();
        assert.equal(repeat.capabilities.includes("知乎直答"), true);
      }
      assert.equal(upstreamZhidaCalls, 1);

      // 3. 问新问题 Q2 -> 因前面缓存命中未扣次，仍可正常触发第 2 次真实直答（chatZhida=2）
      const r2 = await (await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: "继续深耕研发三五年后的瓶颈在哪里？", journey: customJourney })
      })).json();
      assert.equal(r2.capabilities.includes("知乎直答"), true);
      assert.equal(upstreamZhidaCalls, 2);

      // 4. 问新问题 Q3 -> 此时 chatZhida=2 达到软上限，平滑降级跳过直答
      const r3 = await (await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: "三十岁以后做产品和做研发哪个更稳？", journey: customJourney })
      })).json();
      assert.equal(r3.capabilities.includes("知乎直答"), false);
      assert.equal(upstreamZhidaCalls, 2);

      // 5. 验证放宽后的默认 understandLimit=25（第 1~25 次全部 200，第 26 次才 429）
      for (let i = 1; i <= 25; i++) {
        const uRes = await fetch(`${srv.baseUrl}/api/understand`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ situation: "我研二，材料专业，纠结读博还是直接去工作" })
        });
        assert.equal(uRes.status, 200, `默认 understandLimit=25 第 ${i} 次应 200`);
      }
      const u26 = await fetch(`${srv.baseUrl}/api/understand`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ situation: "我研二，材料专业，纠结读博还是直接去工作" })
      });
      assert.equal(u26.status, 429);
      assert.equal((await u26.json()).error.code, "VISITOR_LIMIT");
    } finally {
      await srv.close();
    }
  });

  test("POST /api/draft 与 POST /api/later/questions 接入真实知乎母问题推荐（预置零额度复用、实时 24h 缓存、同源校验）", async () => {
    let recommendCalls = 0;
    const presetRecs = [
      { title: "读博还是直接去工作，过来人怎么选？", url: "https://www.zhihu.com/question/555001" },
      { title: "硕士毕业直接工作和读博差距有多大？", url: "https://www.zhihu.com/question/555002" }
    ];
    const prepared = new Map([[
      "phd",
      {
        id: "phd",
        prepared: true,
        title: "读博，还是去工作？",
        paths: { a: { name: "读博" }, b: { name: "去工作" } },
        cards: [],
        stages: [],
        gaps: [],
        map: { a: [], b: [], regrets: [], transitions: [] },
        recommendedQuestions: presetRecs
      }
    ]]);

    const zhihu = {
      ready: true,
      quotaExhausted: false,
      questionDiscoveryExhausted: false,
      recommend: async () => {
        recommendCalls++;
        return [
          { Title: "从程序员转行做产品经理值得吗？ - 知乎", Url: "https://www.zhihu.com/question/666001?utm_source=test" },
          { Title: "做产品经理三年后真实感受如何？", Url: "https://www.zhihu.com/question/666002" },
          { Title: "钓鱼站非法链接应被过滤", Url: "https://evil.example/question/666003" }
        ];
      },
      search: async () => [],
      answers: async () => []
    };

    const srv = await startServer({
      zhihu,
      llm: { ready: false, json: async () => ({}) },
      auth: createAuth({}),
      snapshots: { prepared, opening: null }
    });
    try {
      // 1. POST /api/draft 无 url + presetId="phd" -> 复用预置 recommendedQuestions，0 次实时 recommend
      const presetDr = await (await fetch(`${srv.baseUrl}/api/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          presetId: "phd",
          title: "读博还是去工作？",
          choice: "去工作",
          answers: ["最后去了企业做研发，前两年上手很快。", "", ""]
        })
      })).json();
      assert.equal(presetDr.verified, true);
      assert.deepEqual(presetDr.recommendedQuestions, presetRecs);
      assert.equal(recommendCalls, 0);

      // 2. POST /api/draft 已有 url -> 不查也不返回母问题推荐
      const withUrlDr = await (await fetch(`${srv.baseUrl}/api/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          presetId: "phd",
          url: "https://www.zhihu.com/question/555001/answer/999",
          title: "读博还是去工作？",
          choice: "去工作",
          answers: ["补写一条当年的后续。", "", ""]
        })
      })).json();
      assert.deepEqual(withUrlDr.recommendedQuestions, []);
      assert.equal(recommendCalls, 0);

      // 3. POST /api/draft 无 presetId、无 url -> 调实时 zhihu.recommend 并写入 24h 缓存
      const liveDr1 = await (await fetch(`${srv.baseUrl}/api/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "程序员转行做产品经理还是继续写代码",
          choice: "转产品",
          answers: ["转岗后前半年最难的是沟通推进，第二年顺手很多。", "", ""]
        })
      })).json();
      assert.equal(liveDr1.recommendedQuestions.length, 2);
      assert.equal(liveDr1.recommendedQuestions[0].url, "https://www.zhihu.com/question/666001");
      assert.equal(liveDr1.recommendedQuestions[0].title, "从程序员转行做产品经理值得吗？");
      assert.equal(recommendCalls, 1);

      // 4. 同样 title+choice 再次调 /api/draft 与 /api/later/questions 均命中 24h 缓存（recommendCalls 仍为 1）
      const liveDr2 = await (await fetch(`${srv.baseUrl}/api/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "程序员转行做产品经理还是继续写代码",
          choice: "转产品",
          answers: ["第二遍草稿测试。", "", ""]
        })
      })).json();
      assert.deepEqual(liveDr2.recommendedQuestions, liveDr1.recommendedQuestions);
      assert.equal(recommendCalls, 1);

      const qCached = await (await fetch(`${srv.baseUrl}/api/later/questions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "程序员转行做产品经理还是继续写代码", choice: "转产品" })
      })).json();
      assert.deepEqual(qCached.questions, liveDr1.recommendedQuestions);
      assert.equal(recommendCalls, 1);

      // 5. POST /api/later/questions 传 presetId="phd" 零额度返回预置母问题
      const qPreset = await (await fetch(`${srv.baseUrl}/api/later/questions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ presetId: "phd", title: "读博还是工作", choice: "读博" })
      })).json();
      assert.deepEqual(qPreset.questions, presetRecs);
      assert.equal(recommendCalls, 1);

      // 6. POST /api/later/questions 高风险话题静默返回空数组且跨站 Origin 拒 403
      const qRisk = await (await fetch(`${srv.baseUrl}/api/later/questions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ presetId: "phd", title: "抗抑郁药要不要自己停药", choice: "停药" })
      })).json();
      assert.deepEqual(qRisk.questions, []);

      const qOrigin = await fetch(`${srv.baseUrl}/api/later/questions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
        body: JSON.stringify({ presetId: "phd" })
      });
      assert.equal(qOrigin.status, 403);
      assert.equal((await qOrigin.json()).error.code, "ORIGIN");
    } finally {
      await srv.close();
    }
  });

  test("OAuth 回调兼容 ?code= 参数，并在拒绝/失败分支记录无密钥 logAuthStage", async () => {
    const authLogs = [];
    let failExchange = false;
    const fakeFetch = async (url) => {
      const target = String(url);
      if (target === "https://openapi.zhihu.com/access_token") {
        if (failExchange) return new Response(JSON.stringify({ code: 40001 }), { status: 400 });
        return new Response(JSON.stringify({
          code: 20000,
          access_token: MOCK_SECRETS.accessToken,
          expires_in: 3600
        }), { status: 200 });
      }
      if (target === "https://openapi.zhihu.com/user") {
        return new Response(JSON.stringify({
          code: 20000,
          data: { uid: 99887766, fullname: "回调知友", headline: "" }
        }), { status: 200 });
      }
      throw new Error("Unexpected fetch: " + target);
    };

    const baseAuth = createAuth(
      {
        ZHIHU_OAUTH_APP_ID: MOCK_SECRETS.appId,
        ZHIHU_OAUTH_APP_KEY: MOCK_SECRETS.appKey,
        ZHIHU_OAUTH_REDIRECT_URI: "https://houlaine.example.com/auth/zhihu/callback"
      },
      { fetchImpl: fakeFetch }
    );
    const auth = {
      ...baseAuth,
      logAuthStage: (stage, extra) => {
        authLogs.push({ stage, extra });
        return baseAuth.logAuthStage(stage, extra, () => {});
      }
    };

    const srv = await startServer({
      zhihu: { ready: false, quotaExhausted: false },
      llm: { ready: false, json: async () => ({}) },
      auth
    });
    try {
      // 1. 兼容标准 OAuth2 ?code= 参数回调登录成功
      const login1 = await fetch(`${srv.baseUrl}/auth/zhihu/login`, { redirect: "manual" });
      const flow1 = extractCookiePair(getSetCookies(login1), "houlaine_oauth_flow");
      const cbOk = await fetch(`${srv.baseUrl}/auth/zhihu/callback?code=${MOCK_SECRETS.oauthCode}`, {
        redirect: "manual",
        headers: { Cookie: flow1 }
      });
      assert.equal(cbOk.status, 302);
      assert.equal(cbOk.headers.get("location"), "/?auth=ok#later");
      assert.ok(extractCookiePair(getSetCookies(cbOk), "houlaine_sid"));
      assertNoSecretLeak(cbOk, await cbOk.text());

      // 2. 缺少 flow cookie 拒绝分支记录 callback_rejected
      const cbReject = await fetch(`${srv.baseUrl}/auth/zhihu/callback?code=${MOCK_SECRETS.oauthCode}`, {
        redirect: "manual"
      });
      assert.equal(cbReject.status, 302);
      assert.equal(cbReject.headers.get("location"), "/?auth=failed#later");
      assert.equal(authLogs.some((l) => l.stage === "callback_rejected" && l.extra?.reason === "invalid_flow"), true);

      // 3. 换取令牌失败分支记录 callback_failed，且全部日志零密钥零 code
      failExchange = true;
      const login2 = await fetch(`${srv.baseUrl}/auth/zhihu/login`, { redirect: "manual" });
      const flow2 = extractCookiePair(getSetCookies(login2), "houlaine_oauth_flow");
      const cbFail = await fetch(`${srv.baseUrl}/auth/zhihu/callback?code=${MOCK_SECRETS.oauthCode}`, {
        redirect: "manual",
        headers: { Cookie: flow2 }
      });
      assert.equal(cbFail.status, 302);
      assert.equal(cbFail.headers.get("location"), "/?auth=failed#later");
      assert.equal(authLogs.some((l) => l.stage === "callback_failed"), true);

      const serializedLogs = JSON.stringify(authLogs);
      for (const secret of Object.values(MOCK_SECRETS)) {
        assert.equal(serializedLogs.includes(secret), false, "logAuthStage 绝不能泄露任何密钥或 code");
      }
    } finally {
      await srv.close();
    }
  });
});

describe("BE-3 验收：新深挖接口、并发排队与圆桌/带路 SSE 路由", () => {
  function parseDataOnlySse(rawText) {
    const comments = [];
    const events = [];
    for (const block of rawText.split(/\r?\n\r?\n/)) {
      if (!block.trim()) continue;
      const dataLines = [];
      for (const line of block.split(/\r?\n/)) {
        assert.equal(line.startsWith("event:"), false, `SSE 不应输出 event: 行，收到: ${line}`);
        if (line.startsWith(":")) comments.push(line.slice(1).trim());
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
      }
      if (dataLines.length) events.push(JSON.parse(dataLines.join("\n")));
    }
    return { comments, events };
  }

  function buildRichJourney(id) {
    const outline = {
      title: "读博，还是去工作？",
      paths: { a: { name: "读博" }, b: { name: "去工作" } },
      questions: [
        { options: [{ label: "看重收入", tag: "收入" }, { label: "看重导师", tag: "导师" }, { label: "说不清", tag: null }] },
        { options: [{ label: "工作节奏", tag: "节奏" }, { label: "说不清", tag: null }, { label: "再看看", tag: null }] }
      ]
    };
    const e1 = "我读博第二年课题方向卡了很久，每周组会都压力很大。";
    const l1 = "后来换了实验路线才发出了第一篇论文。";
    const e2 = "我读博第四年顺利拿到毕业要求，后来进了高校教书，生活节奏稳定。";
    const e3 = "我硕士毕业直接进了企业做研发，第一年收入就能自己承担房租和生活开销。";
    const l3 = "后来转到核心项目组，工作内容越来越有成就感。";
    const f4 = "我当初进课题组读博一年，发现自己并不享受枯燥的理论推导。";
    const t4 = "后来办了退学去企业做算法开发，现在按点下班心态轻松多了。";
    const sources = normalizeSources([
      { Url: "https://www.zhihu.com/answer/701", AuthorName: "陈明", ContentText: e1 + l1, EditTime: Date.parse("2024-05-01T00:00:00Z") / 1000, VoteUpCount: 40 },
      { Url: "https://www.zhihu.com/answer/702", AuthorName: "周航", ContentText: e2, EditTime: Date.parse("2023-05-01T00:00:00Z") / 1000, VoteUpCount: 30 },
      { Url: "https://www.zhihu.com/answer/703", AuthorName: "赵远", ContentText: e3 + l3, EditTime: Date.parse("2024-06-01T00:00:00Z") / 1000, VoteUpCount: 50 },
      { Url: "https://www.zhihu.com/answer/704", AuthorName: "孙平", ContentText: f4 + t4, EditTime: Date.parse("2025-02-01T00:00:00Z") / 1000, VoteUpCount: 60 }
    ]);
    const assessments = [
      { key: "answer:701", is_first_person: true, path: "a", stage: 1, quote: e1 + l1, event: { quote: e1 }, later: { quote: l1 }, concerns: [{ key: "导师", quote: e1 }], tags: ["导师"] },
      { key: "answer:702", is_first_person: true, path: "a", stage: 2, quote: e2, event: { quote: e2 }, later: null, tags: ["节奏"] },
      { key: "answer:703", is_first_person: true, path: "b", stage: 1, quote: e3 + l3, event: { quote: e3 }, later: { quote: l3 }, concerns: [{ key: "收入", quote: e3 }], tags: ["收入"] },
      {
        key: "answer:704", is_first_person: true, path: "b", stage: 2, quote: f4 + t4, event: { quote: f4 + t4 }, later: null, tags: ["节奏"],
        transition: { from: "a", to: "b", summary: "读博一年后退学去企业做算法", from_evidence: f4, to_evidence: t4 }
      }
    ];
    return { id, ...assembleJourney(outline, sources, assessments, {}, ["导师", "收入", "节奏"]) };
  }

  test("POST /api/journeys/:id/expand 支持 pin 与 later 两种 from 的 grown 和 none，later 返回 none 后 GET 携带 laterSearch: none", async (t) => {
    const base = buildRichJourney("expand-types");
    const pinA = base.tree.pins.find((pin) => pin.path === "a" && pin.cardIds.includes("answer-701"));
    assert.ok(pinA);

    const e803 = "我读博第二年课题组换了新方向，每周都要和导师核对实验进度。";
    const l803 = "后来我把新方向的论文投中了，整个人松了一口气。";
    const e804 = "我换了实验路线之后重新搭建测试平台，熬过半年才做出有效数据。";
    const l804 = "后来按时毕业去了研究所继续做应用研发。";
    const e805 = "我转到核心项目组后带起一个小模块，第二年涨薪幅度很可观。";
    const l805 = "后来开始独立负责跨部门需求推进。";

    let mode = "pin-grown";
    const zhihu = {
      ready: true,
      search: async () => {
        if (mode === "pin-grown") return [{ Url: "https://www.zhihu.com/answer/803", AuthorName: "林川", ContentText: e803 + l803 }];
        if (mode === "later-grown") return [{ Url: "https://www.zhihu.com/answer/804", AuthorName: "许宁", ContentText: e804 + l804 }];
        if (mode === "later-recover") return [{ Url: "https://www.zhihu.com/answer/805", AuthorName: "顾明", ContentText: e805 + l805 }];
        return [];
      }
    };
    const llm = {
      ready: true,
      json: async (instructions, input) => {
        if (input.sources) {
          return {
            items: input.sources.map(({ key, excerpt }) => {
              if (key === "answer:803") {
                return { key, is_first_person: true, path: "a", stage: 1, quote: excerpt, event: { quote: e803 }, later: { quote: l803 }, concerns: [{ key: "导师", quote: e803 }] };
              }
              if (key === "answer:804") {
                return { key, is_first_person: true, path: "a", stage: 2, quote: excerpt, event: { quote: e804 }, later: { quote: l804 }, concerns: [] };
              }
              return { key, is_first_person: true, path: "b", stage: 2, quote: excerpt, event: { quote: e805 }, later: { quote: l805 }, concerns: [{ key: "收入", quote: e805 }] };
            })
          };
        }
        if (instructions.startsWith("独立复核")) {
          return {
            items: input.cards.map(({ id }) => {
              if (id === "answer-803") return { id, path: "a", stage: 1, path_evidence: "读博第二年", stage_evidence: "第二年", reached_step: true };
              if (id === "answer-804") return { id, path: "a", stage: 2, path_evidence: "换了实验路线", stage_evidence: "熬过半年", reached_step: true };
              return { id, path: "b", stage: 2, path_evidence: "转到核心项目组", stage_evidence: "第二年", reached_step: true };
            })
          };
        }
        if (instructions.startsWith("你是独立的内容复核员")) {
          return { items: input.items.map(({ id }) => ({ id, verdict: "supported" })) };
        }
        if (input.events) {
          return { groups: [{ label: input.path === "a" ? "换实验路线" : "进核心组", cardIds: input.events.map(({ id }) => id) }] };
        }
        return {};
      }
    };

    const server = await startServer({
      zhihu, llm, trustProxy: true,
      snapshots: { prepared: new Map([["expand-types", base]]), opening: null }
    });
    t.after(server.close);
    const visitorA = "198.51.100.71";
    const visitorB = "198.51.100.72";
    const postExpand = (owner, payload) => fetch(`${server.baseUrl}/api/journeys/expand-types/expand`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": owner },
      body: JSON.stringify(payload)
    });
    const getJourney = async (owner) => (await fetch(`${server.baseUrl}/api/journeys/expand-types`, {
      headers: { "X-Forwarded-For": owner }
    })).json();

    // 1. pin -> grown
    mode = "pin-grown";
    const rPinGrown = await (await postExpand(visitorA, { from: { type: "pin", pinId: pinA.id } })).json();
    assert.equal(rPinGrown.status, "grown");
    assert.equal(rPinGrown.remainingToday, 19);
    assert.deepEqual(rPinGrown.addedCards.map(({ id }) => id), ["answer-803"]);
    assert.deepEqual(rPinGrown.addedCards[0].event, { quote: e803 });
    assert.deepEqual(rPinGrown.addedCards[0].later, { quote: l803 });
    assert.deepEqual(rPinGrown.addedCards[0].concerns, [{ key: "导师", quote: e803 }]);
    assert.deepEqual(rPinGrown.tree.pins.find((p) => p.id === pinA.id).cardIds, ["answer-701", "answer-803"]);

    // 2. pin -> none
    mode = "pin-none";
    const rPinNone = await (await postExpand(visitorA, { from: { type: "pin", pinId: pinA.id } })).json();
    assert.equal(rPinNone.status, "none");
    assert.deepEqual(rPinNone.addedCards, []);
    assert.deepEqual(rPinNone.tree, rPinGrown.tree);
    assert.equal(rPinNone.remainingToday, 18);

    // 3. later -> grown
    mode = "later-grown";
    const rLaterGrown = await (await postExpand(visitorA, { from: { type: "later", cardId: "answer-701" } })).json();
    assert.equal(rLaterGrown.status, "grown");
    assert.equal(rLaterGrown.remainingToday, 17);
    assert.deepEqual(rLaterGrown.addedCards.map(({ id }) => id), ["answer-804"]);
    const childPinA = rLaterGrown.tree.pins.find((p) => p.parent.type === "later" && p.parent.cardId === "answer-701");
    assert.ok(childPinA);
    assert.equal(childPinA.label, "换实验路线");
    assert.equal(childPinA.origin, "live");
    assert.deepEqual(childPinA.cardIds, ["answer-804"]);

    // 4. later -> none，GET 到该卡必须带 laterSearch: "none"（且不污染其他访客）
    mode = "later-none";
    const rLaterNone = await (await postExpand(visitorA, { from: { type: "later", cardId: "answer-703" } })).json();
    assert.equal(rLaterNone.status, "none");
    assert.deepEqual(rLaterNone.addedCards, []);
    assert.deepEqual(rLaterNone.tree, rLaterGrown.tree);
    assert.equal(rLaterNone.remainingToday, 16);

    const fetchedA = await getJourney(visitorA);
    assert.equal(fetchedA.cards.find((c) => c.id === "answer-703").laterSearch, "none");
    assert.deepEqual(fetchedA.tree, rLaterGrown.tree);
    const fetchedB = await getJourney(visitorB);
    assert.equal(fetchedB.cards.find((c) => c.id === "answer-703").laterSearch, undefined);

    // 5. 同一 later 之后若再挖到新卡，清除旧的 laterSearch: "none"
    mode = "later-recover";
    const rLaterRecover = await (await postExpand(visitorA, { from: { type: "later", cardId: "answer-703" } })).json();
    assert.equal(rLaterRecover.status, "grown");
    const fetchedAfterRecover = await getJourney(visitorA);
    assert.equal(fetchedAfterRecover.cards.find((c) => c.id === "answer-703").laterSearch, undefined);
    assert.ok(fetchedAfterRecover.tree.pins.some((p) => p.parent.type === "later" && p.parent.cardId === "answer-703"));
  });

  test("POST /api/journeys/:id/expand 同一旅程并发两次 later 深挖排队落树且图钉编号不撞", async (t) => {
    const outline = { title: "读博，还是去工作？", paths: { a: { name: "读博" }, b: { name: "去工作" } } };
    const e1 = "我读博第一年课题进展缓慢，每天都很焦虑。";
    const l1 = "后来我换了新导师，实验节奏终于稳了下来。";
    const e2 = "我读博第二年感觉组内交流太少，方向有些受限。";
    const l2 = "后来我申请了联合培养，认识了同方向的新同行。";
    const eb = "我硕士毕业直接去企业工作，第一年收入还算稳定。";
    const base = {
      id: "expand-concurrent",
      ...assembleJourney(outline, normalizeSources([
        { Url: "https://www.zhihu.com/answer/811", AuthorName: "甲", ContentText: e1 + l1 },
        { Url: "https://www.zhihu.com/answer/812", AuthorName: "乙", ContentText: e2 + l2 },
        { Url: "https://www.zhihu.com/answer/813", AuthorName: "丙", ContentText: eb }
      ]), [
        { key: "answer:811", is_first_person: true, path: "a", stage: 1, quote: e1 + l1, event: { quote: e1 }, later: { quote: l1 } },
        { key: "answer:812", is_first_person: true, path: "a", stage: 1, quote: e2 + l2, event: { quote: e2 }, later: { quote: l2 } },
        { key: "answer:813", is_first_person: true, path: "b", stage: 1, quote: eb, event: { quote: eb }, later: null }
      ])
    };
    const childText1 = "我换了新导师之后第三年顺利发了两篇核心论文，心态完全不一样了。";
    const childText2 = "我申请联合培养出去一年，回来后直接把毕业论文最难的一章做通了。";

    const zhihu = {
      ready: true,
      search: async (query) => {
        await new Promise((resolve) => setTimeout(resolve, 25));
        if (query.includes("换了新导师")) return [{ Url: "https://www.zhihu.com/answer/821", AuthorName: "丁", ContentText: childText1 }];
        if (query.includes("联合培养")) return [{ Url: "https://www.zhihu.com/answer/822", AuthorName: "戊", ContentText: childText2 }];
        return [];
      }
    };
    const llm = {
      ready: true,
      json: async (instructions, input) => {
        if (input.sources) {
          return {
            items: input.sources.map(({ key, excerpt }) => ({
              key, is_first_person: true, path: "a", stage: 2, quote: excerpt, event: { quote: excerpt }
            }))
          };
        }
        if (instructions.startsWith("独立复核")) {
          return {
            items: input.cards.map(({ id }) => ({
              id, path: "a", stage: 2,
              path_evidence: id === "answer-821" ? "换了新导师" : "申请联合培养",
              stage_evidence: id === "answer-821" ? "第三年" : "出去一年",
              reached_step: true
            }))
          };
        }
        if (input.events) {
          const cid = input.events[0]?.id;
          return { groups: [{ label: cid === "answer-821" ? "换导师后" : "联合培养", cardIds: [cid] }] };
        }
        return {};
      }
    };

    const server = await startServer({
      zhihu, llm, trustProxy: true,
      snapshots: { prepared: new Map([["expand-concurrent", base]]), opening: null }
    });
    t.after(server.close);
    const headers = { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.75" };
    const [res1, res2] = await Promise.all([
      fetch(`${server.baseUrl}/api/journeys/expand-concurrent/expand`, {
        method: "POST", headers, body: JSON.stringify({ from: { type: "later", cardId: "answer-811" } })
      }),
      fetch(`${server.baseUrl}/api/journeys/expand-concurrent/expand`, {
        method: "POST", headers, body: JSON.stringify({ from: { type: "later", cardId: "answer-812" } })
      })
    ]);
    assert.equal(res1.status, 200);
    assert.equal(res2.status, 200);
    const body1 = await res1.json();
    const body2 = await res2.json();
    assert.equal(body1.status, "grown");
    assert.equal(body2.status, "grown");

    const latest = await (await fetch(`${server.baseUrl}/api/journeys/expand-concurrent`, {
      headers: { "X-Forwarded-For": "198.51.100.75" }
    })).json();
    const allPinIds = latest.tree.pins.map(({ id }) => id);
    assert.equal(new Set(allPinIds).size, allPinIds.length, "并发深挖后所有图钉编号不得重复");
    const aPinIds = latest.tree.pins.filter((p) => p.path === "a").map(({ id }) => id);
    assert.deepEqual(aPinIds, ["pin-a-1", "pin-a-2", "pin-a-3"]);
    assert.ok(latest.tree.pins.some((p) => p.parent.type === "later" && p.parent.cardId === "answer-811" && p.cardIds.includes("answer-821")));
    assert.ok(latest.tree.pins.some((p) => p.parent.type === "later" && p.parent.cardId === "answer-812" && p.cardIds.includes("answer-822")));
  });

  test("POST /api/debate 完整跑通圆桌 SSE（接真 guardAi，仅 data: 行，含心跳）", async (t) => {
    const base = buildRichJourney("debate-ok");
    let guardBatches = 0;
    const llm = {
      ready: true,
      json: async (instructions, input) => {
        if (instructions.startsWith("你是独立的内容复核员")) {
          guardBatches++;
          return { items: input.items.map(({ id }) => ({ id, verdict: "supported" })) };
        }
        if (input.path === "a" && !input.questionsForMe) {
          await new Promise((resolve) => setTimeout(resolve, 45));
          return {
            points: [
              { text: "读博前期虽然会遇到课题卡顿，但调整方向后依然有机会发出论文并走向高校岗位。", refs: ["answer-701", "answer-702"] },
              { text: "大多数人读博都能顺利拿到稳定高校教职。", refs: ["answer-702"] }
            ]
          };
        }
        if (input.path === "b" && !input.questionsForMe) {
          return {
            points: [
              { text: "直接去企业做研发能较早自己承担房租和生活开销，也有机会进核心项目组。", refs: ["answer-703"] }
            ]
          };
        }
        if (instructions.includes("挑毛病")) {
          return {
            points: [
              { to: "a", text: "孙平当初读博后还是退学去了企业，怎么看方向不契合的风险？", refs: ["answer-704"] },
              { to: "b", text: "如果看重高校稳定节奏，赵远的研发路径会不会错过长期教职机会？", refs: ["answer-703"] }
            ]
          };
        }
        if (input.path === "a" && input.questionsForMe) {
          return {
            points: [
              { text: "孙平在尝试后选择退学转行，说明发现不契合时仍能及时止损。", refs: ["answer-704"] }
            ]
          };
        }
        if (input.path === "b" && input.questionsForMe) {
          return {
            points: [
              { text: "赵远的经历重点在更早独立承担开销和项目历练，适合看重短期回报的人。", refs: ["answer-703"] }
            ]
          };
        }
        return {
          lean: "b",
          because: "提问者更在意尽早经济独立，企业研发路径能更快覆盖日常开销",
          refs: ["answer-703", "answer-704"],
          reasons: [
            { text: "赵远进企业后较早自己承担房租和生活开销，减轻了经济压力。", refs: ["answer-703"] },
            { text: "孙平退学后转向算法开发，按点下班后心态明显轻松。", refs: ["answer-704"] }
          ],
          flipIf: "如果家里能支持长期读书且明确想进高校教书，读博会更值得。",
          checkFirst: "先找目标课题组的师兄打听组会频率和毕业论文要求。"
        };
      }
    };

    const server = await startServer({
      zhihu: { ready: false }, llm, aiSseHeartbeatMs: 20,
      snapshots: { prepared: new Map([["debate-ok", base]]), opening: null }
    });
    t.after(server.close);

    const res = await fetch(`${server.baseUrl}/api/debate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        journeyId: "debate-ok",
        doubt: "担心读博周期太长，也怕直接去工作后劲不足",
        profile: { situation: "研二材料专业，想尽快经济独立", concernsOn: ["收入", "导师"] }
      })
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/event-stream; charset=utf-8");
    assert.equal(res.headers.get("cache-control"), "no-cache, no-transform");
    const { comments, events } = parseDataOnlySse(await res.text());
    assert.ok(comments.includes("connected"));
    assert.ok(comments.includes("heartbeat"), "长流应输出 : heartbeat 心跳");

    const openA = events.find((e) => e.type === "turn" && e.speaker === "a" && e.phase === "open");
    const openB = events.find((e) => e.type === "turn" && e.speaker === "b" && e.phase === "open");
    const askC = events.find((e) => e.type === "turn" && e.speaker === "c" && e.phase === "ask");
    const replyA = events.find((e) => e.type === "turn" && e.speaker === "a" && e.phase === "reply");
    const replyB = events.find((e) => e.type === "turn" && e.speaker === "b" && e.phase === "reply");
    const verdict = events.find((e) => e.type === "verdict");
    assert.equal(openA?.points.length, 1, "含统计口吻「大多数人」的论点必须被真实 guardAi 过滤");
    assert.equal(openB?.points.length, 1);
    assert.equal(askC?.points.length, 2);
    assert.equal(replyA?.points.length, 1);
    assert.equal(replyB?.points.length, 1);
    assert.equal(verdict?.lean, "b");
    assert.equal(verdict?.aiLabeled, true);
    assert.match(verdict?.sentence ?? "", /^按你说的情况，看山更倾向去工作这条路/);
    assert.equal(verdict?.reasons.length, 2);
    assert.deepEqual(events.at(-1), { type: "done" });
    assert.equal(guardBatches, 4);
  });

  test("POST /api/debate 前置 404/400/429 返回 JSON 且零扣次数，断开中止与总超时发 unavailable+done", async (t) => {
    const base = buildRichJourney("debate-err");
    let debateLlmCalls = 0;
    let serverSignal = null;
    let resolveAborted;
    let abortedPromise = new Promise((resolve) => { resolveAborted = resolve; });

    const quoteLive = "硕士毕业后我最终选择了读博，第二年熬过了反复被拒稿的阶段，第三年终于发出了第一篇论文。";
    const zhihu = {
      ready: true,
      quotaExhausted: false,
      search: async () => [{ Url: "https://www.zhihu.com/answer/799", AuthorName: "实时知友", ContentText: quoteLive }],
      recommend: async () => []
    };
    const llm = {
      ready: true,
      json: async (instructions, input, signal) => {
        if (input.situation) {
          return {
            risk: "none", title: "读博还是工作", paths: { a: { name: "读博" }, b: { name: "工作" } },
            queries: { a: ["读博 经历"], b: ["工作 经历"] },
            questions: [
              { ask: "问题一？", options: [{ label: "一", tag: "一" }, { label: "二", tag: "二" }, { label: "三", tag: null }] },
              { ask: "问题二？", options: [{ label: "一", tag: "一" }, { label: "二", tag: "二" }, { label: "三", tag: null }] }
            ]
          };
        }
        if (input.sources) return { items: input.sources.map(({ key, excerpt }) => ({ key, is_first_person: true, path: "a", stage: 1, quote: excerpt })) };
        if (instructions.startsWith("独立复核")) return { items: [{ id: "answer-799", path: "a", stage: 1, path_evidence: "选择了读博", stage_evidence: "第二年" }] };
        if (input.events) return { groups: [] };
        if (input.stageMap) return { stages: [], map: { a: [], b: [], regrets: [] } };

        debateLlmCalls++;
        serverSignal = signal;
        return await new Promise((_resolve, reject) => {
          const onAbort = () => {
            resolveAborted(true);
            reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
          };
          if (signal.aborted) return onAbort();
          signal.addEventListener("abort", onAbort, { once: true });
        });
      }
    };

    const server = await startServer({
      zhihu, llm, trustProxy: true, debateLimit: 2, debateTimeoutMs: 250,
      snapshots: { prepared: new Map([["debate-err", base]]), opening: null }
    });
    t.after(server.close);
    const visitorA = { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.81" };
    const visitorB = { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.82" };

    // 先由 visitorB 建一条实时旅程，用于验证跨访客 404
    const outline = await (await fetch(`${server.baseUrl}/api/understand`, {
      method: "POST", headers: visitorB, body: JSON.stringify({ situation: "我研二，纠结读博还是工作" })
    })).json();
    const { id: liveId } = await (await fetch(`${server.baseUrl}/api/journeys`, {
      method: "POST", headers: visitorB, body: JSON.stringify({ outlineId: outline.id, tags: [] })
    })).json();
    await (await fetch(`${server.baseUrl}/api/journeys/${liveId}/progress`, { headers: { "X-Forwarded-For": "198.51.100.82" } })).text();

    // 1. 404（不存在、空串、跨访客实时旅程）均返回 JSON 且零扣次数
    for (const badId of ["no-such-journey", "", "   ", liveId]) {
      const r404 = await fetch(`${server.baseUrl}/api/debate`, {
        method: "POST", headers: visitorA, body: JSON.stringify({ journeyId: badId, doubt: "纠结选哪边" })
      });
      assert.equal(r404.status, 404);
      assert.match(r404.headers.get("content-type"), /^application\/json/);
      assert.equal((await r404.json()).error.code, "NOT_FOUND");
    }

    // 2. 400 坏输入返回 JSON 且零扣次数
    for (const badBody of [
      { journeyId: "debate-err" },
      { journeyId: "debate-err", doubt: "   " },
      { journeyId: "debate-err", doubt: "\u0000\u0007" },
      { journeyId: "debate-err", doubt: "疑".repeat(501) },
      { journeyId: "debate-err", doubt: "合理疑惑", profile: "not-object" },
      { journeyId: "debate-err", doubt: "合理疑惑", profile: { concernsOn: "not-array" } }
    ]) {
      const r400 = await fetch(`${server.baseUrl}/api/debate`, {
        method: "POST", headers: visitorA, body: JSON.stringify(badBody)
      });
      assert.equal(r400.status, 400);
      assert.match(r400.headers.get("content-type"), /^application\/json/);
      assert.equal((await r400.json()).error.code, "INVALID_INPUT");
    }
    assert.equal(debateLlmCalls, 0);

    // 3. 第 1 次合法请求：客户端流中途断开，立即中止模型调用 signal
    const clientAbort = new AbortController();
    const resAbort = await fetch(`${server.baseUrl}/api/debate`, {
      method: "POST", headers: visitorA, signal: clientAbort.signal,
      body: JSON.stringify({ journeyId: "debate-err", doubt: "担心读博压力太大" })
    });
    assert.equal(resAbort.status, 200);
    const reader = resAbort.body.getReader();
    await reader.read();
    clientAbort.abort();
    await reader.cancel().catch(() => {});
    const abortedInTime = await Promise.race([
      abortedPromise,
      new Promise((resolve) => setTimeout(() => resolve(false), 1500))
    ]);
    assert.equal(abortedInTime, true, "客户端断开后应立即中止圆桌模型 signal");
    assert.equal(serverSignal?.aborted, true);

    // 4. 第 2 次合法请求：触发总超时（120ms），发 unavailable(model-unavailable) + done
    abortedPromise = new Promise((resolve) => { resolveAborted = resolve; });
    const resTimeout = await fetch(`${server.baseUrl}/api/debate`, {
      method: "POST", headers: visitorA,
      body: JSON.stringify({ journeyId: "debate-err", doubt: "想听听两边怎么反驳" })
    });
    assert.equal(resTimeout.status, 200);
    const { events: timeoutEvents } = parseDataOnlySse(await resTimeout.text());
    assert.deepEqual(timeoutEvents, [
      { type: "unavailable", reason: "model-unavailable" },
      { type: "done" }
    ]);

    // 5. 第 3 次合法请求超过 debateLimit=2 -> 429 VISITOR_LIMIT JSON（证明前面 404/400 零扣额）
    const callsBeforeLimit = debateLlmCalls;
    const r429 = await fetch(`${server.baseUrl}/api/debate`, {
      method: "POST", headers: visitorA,
      body: JSON.stringify({ journeyId: "debate-err", doubt: "第三次再问问" })
    });
    assert.equal(r429.status, 429);
    assert.match(r429.headers.get("content-type"), /^application\/json/);
    assert.equal((await r429.json()).error.code, "VISITOR_LIMIT");
    assert.equal(debateLlmCalls, callsBeforeLimit);
  });

  test("POST /api/guide 完整跑通 ask、gap 与 tour SSE（接真 guardAi，仅 data: 行）", async (t) => {
    const base = buildRichJourney("guide-ok");
    const pinA = base.tree.pins.find((pin) => pin.path === "a");
    let guardBatches = 0;
    const llm = {
      ready: true,
      json: async (instructions, input) => {
        if (instructions.startsWith("你是独立的内容复核员")) {
          guardBatches++;
          return { items: input.items.map(({ id }) => ({ id, verdict: "supported" })) };
        }
        if (input.question) {
          if (input.question.includes("海外")) return { covered: false, pinId: pinA.id };
          return {
            covered: true,
            points: [
              { text: "赵远提到硕士毕业进企业做研发后，收入能自己承担房租和生活开销。", refs: ["answer-703"] },
              { text: "大多数人进企业研发都能很快实现高薪自由。", refs: ["answer-703"] }
            ],
            advice: { text: "如果看重尽早经济独立，可以先打听目标岗位的薪资结构。", refs: [] }
          };
        }
        return {
          stops: [
            { cardId: "answer-703", why: "赵远记录了进企业做研发后承担房租开销的真实体验。" },
            { cardId: "answer-704", why: "孙平走过读博再转企业算法的路径，能看到中途改道后的节奏。" }
          ]
        };
      }
    };

    const server = await startServer({
      zhihu: { ready: false }, llm,
      snapshots: { prepared: new Map([["guide-ok", base]]), opening: null }
    });
    t.after(server.close);

    // 1. ask -> answer（且真 guardAi 过滤掉统计口吻那一条）
    const askRes = await fetch(`${server.baseUrl}/api/guide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        journeyId: "guide-ok",
        mode: "ask",
        question: "进企业做研发能负担房租开销吗？",
        history: [{ role: "user", text: "我比较在意收入和节奏" }],
        profile: { situation: "研二想早点经济独立", concernsOn: ["收入"] }
      })
    });
    assert.equal(askRes.status, 200);
    assert.equal(askRes.headers.get("content-type"), "text/event-stream; charset=utf-8");
    const { events: askEvents } = parseDataOnlySse(await askRes.text());
    assert.equal(askEvents.length, 2);
    assert.equal(askEvents[0].type, "answer");
    assert.equal(askEvents[0].aiLabeled, true);
    assert.equal(askEvents[0].points.length, 1, "含统计口吻的回答条目应被真实 guardAi 过滤");
    assert.equal(askEvents[0].advice?.text, "如果看重尽早经济独立，可以先打听目标岗位的薪资结构。");
    assert.deepEqual(askEvents[1], { type: "done" });

    // 2. ask -> gap
    const gapRes = await fetch(`${server.baseUrl}/api/guide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ journeyId: "guide-ok", mode: "ask", question: "海外申博奖学金好拿吗？" })
    });
    assert.equal(gapRes.status, 200);
    const { events: gapEvents } = parseDataOnlySse(await gapRes.text());
    assert.deepEqual(gapEvents, [{ type: "gap", pinId: pinA.id }, { type: "done" }]);

    // 3. tour -> stops
    const tourRes = await fetch(`${server.baseUrl}/api/guide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        journeyId: "guide-ok",
        mode: "tour",
        profile: { situation: "在意房租开销和转行退路", concernsOn: ["收入", "节奏"] }
      })
    });
    assert.equal(tourRes.status, 200);
    const { events: tourEvents } = parseDataOnlySse(await tourRes.text());
    assert.equal(tourEvents.length, 2);
    assert.equal(tourEvents[0].type, "tour");
    assert.equal(tourEvents[0].aiLabeled, true);
    assert.deepEqual(tourEvents[0].stops.map(({ cardId }) => cardId), ["answer-703", "answer-704"]);
    assert.deepEqual(tourEvents[1], { type: "done" });
    assert.equal(guardBatches, 2);
  });

  test("POST /api/guide 前置 404/400（含开流前 CHAT_QUESTION_REQUIRED）/429 返回 JSON 且零扣次数，危机超长发 boundary，断开中止与总超时收尾", async (t) => {
    const base = buildRichJourney("guide-err");
    let guideLlmCalls = 0;
    let serverSignal = null;
    let resolveAborted;
    let abortedPromise = new Promise((resolve) => { resolveAborted = resolve; });

    const llm = {
      ready: true,
      json: async (_instructions, _input, signal) => {
        guideLlmCalls++;
        serverSignal = signal;
        return await new Promise((_resolve, reject) => {
          const onAbort = () => {
            resolveAborted(true);
            reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
          };
          if (signal.aborted) return onAbort();
          signal.addEventListener("abort", onAbort, { once: true });
        });
      }
    };

    const server = await startServer({
      zhihu: { ready: false }, llm, trustProxy: true, guideLimit: 3, guideTimeoutMs: 250,
      snapshots: { prepared: new Map([["guide-err", base]]), opening: null }
    });
    t.after(server.close);
    const headers = { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.91" };

    // 1. 404 NOT_FOUND JSON（不扣次）
    for (const badId of ["missing-guide-journey", "", "   "]) {
      const r404 = await fetch(`${server.baseUrl}/api/guide`, {
        method: "POST", headers, body: JSON.stringify({ journeyId: badId, mode: "tour" })
      });
      assert.equal(r404.status, 404);
      assert.match(r404.headers.get("content-type"), /^application\/json/);
      assert.equal((await r404.json()).error.code, "NOT_FOUND");
    }

    // 2. 400 开流前 JSON 拦截（含 CHAT_QUESTION_REQUIRED 必须在写响应头前挡住，不扣次）
    const badCases = [
      [{ journeyId: "guide-err", mode: "bad-mode" }, "GUIDE_INPUT"],
      [{ journeyId: "guide-err", mode: "tour", profile: [] }, "GUIDE_INPUT"],
      [{ journeyId: "guide-err", mode: "ask", question: "a" }, "CHAT_QUESTION_REQUIRED"],
      [{ journeyId: "guide-err", mode: "ask", question: "   " }, "CHAT_QUESTION_REQUIRED"],
      [{ journeyId: "guide-err", mode: "ask", question: "问".repeat(301) }, "CHAT_QUESTION_REQUIRED"],
      [{ journeyId: "guide-err", mode: "ask", question: "读博前两年压力大吗？", history: "not-array" }, "CHAT_INPUT"]
    ];
    for (const [payload, expectedCode] of badCases) {
      const r400 = await fetch(`${server.baseUrl}/api/guide`, {
        method: "POST", headers, body: JSON.stringify(payload)
      });
      assert.equal(r400.status, 400);
      assert.match(r400.headers.get("content-type"), /^application\/json/, "开流前错误必须返回 JSON 而非 SSE");
      assert.equal((await r400.json()).error.code, expectedCode);
    }
    assert.equal(guideLlmCalls, 0);

    // 3. 第 1 次合法请求：超过 300 字但含危机念头，不误拦为 400，走 SSE 发 boundary(crisis) + done
    const crisisRes = await fetch(`${server.baseUrl}/api/guide`, {
      method: "POST", headers,
      body: JSON.stringify({ journeyId: "guide-err", mode: "ask", question: "最近撑不住了不想活" + "啊".repeat(305) })
    });
    assert.equal(crisisRes.status, 200);
    assert.equal(crisisRes.headers.get("content-type"), "text/event-stream; charset=utf-8");
    const { events: crisisEvents } = parseDataOnlySse(await crisisRes.text());
    assert.equal(crisisEvents.length, 2);
    assert.equal(crisisEvents[0].type, "boundary");
    assert.equal(crisisEvents[0].boundary.risk, "crisis");
    assert.match(crisisEvents[0].boundary.message, /12356/);
    assert.deepEqual(crisisEvents[1], { type: "done" });
    assert.equal(guideLlmCalls, 0);

    // 4. 第 2 次合法请求：客户端流中途断开，立即中止模型 signal
    const clientAbort = new AbortController();
    const resAbort = await fetch(`${server.baseUrl}/api/guide`, {
      method: "POST", headers, signal: clientAbort.signal,
      body: JSON.stringify({ journeyId: "guide-err", mode: "ask", question: "读博前两年压力大吗？" })
    });
    assert.equal(resAbort.status, 200);
    const reader = resAbort.body.getReader();
    await reader.read();
    clientAbort.abort();
    await reader.cancel().catch(() => {});
    const abortedInTime = await Promise.race([
      abortedPromise,
      new Promise((resolve) => setTimeout(() => resolve(false), 1500))
    ]);
    assert.equal(abortedInTime, true, "客户端断开后应立即中止带路模型 signal");
    assert.equal(serverSignal?.aborted, true);

    // 5. 第 3 次合法请求：触发总超时（120ms），发 unavailable(model-unavailable) + done
    abortedPromise = new Promise((resolve) => { resolveAborted = resolve; });
    const resTimeout = await fetch(`${server.baseUrl}/api/guide`, {
      method: "POST", headers,
      body: JSON.stringify({ journeyId: "guide-err", mode: "tour" })
    });
    assert.equal(resTimeout.status, 200);
    const { events: timeoutEvents } = parseDataOnlySse(await resTimeout.text());
    assert.deepEqual(timeoutEvents, [
      { type: "unavailable", reason: "model-unavailable" },
      { type: "done" }
    ]);

    // 6. 第 4 次超过 guideLimit=3 -> 429 VISITOR_LIMIT JSON（证明前面 404/400 零扣额）
    const callsBeforeLimit = guideLlmCalls;
    const r429 = await fetch(`${server.baseUrl}/api/guide`, {
      method: "POST", headers,
      body: JSON.stringify({ journeyId: "guide-err", mode: "tour" })
    });
    assert.equal(r429.status, 429);
    assert.match(r429.headers.get("content-type"), /^application\/json/);
    assert.equal((await r429.json()).error.code, "VISITOR_LIMIT");
    assert.equal(guideLlmCalls, callsBeforeLimit);
  });
});
