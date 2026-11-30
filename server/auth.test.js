import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearSessionCookie,
  createAuth,
  logAuthStage,
  parseCookies,
  parseUserJsonSafe,
  selectTraces,
  sessionCookie
} from "./auth.js";
import { AppError } from "./errors.js";

const FAKE_ENV = {
  ZHIHU_OAUTH_APP_ID: "app_test_123",
  ZHIHU_OAUTH_APP_KEY: "secret_app_key_never_leak",
  ZHIHU_OAUTH_REDIRECT_URI: "https://houlaine.example/auth/zhihu/callback/",
  ZHIHU_ACCESS_SECRET: "secret_access_never_leak"
};

const NOW_MS = Date.UTC(2026, 10, 21, 8, 0, 0);
const DAY_SEC = 24 * 60 * 60;
const daysAgoSec = (days) => Math.floor(NOW_MS / 1000) - days * DAY_SEC;

test("未配钥匙时 oauthReady 为 false，配齐时授权 URL 参数准确", () => {
  const unconfigured = createAuth({});
  assert.equal(unconfigured.oauthReady, false);
  assert.throws(
    () => unconfigured.getAuthorizeUrl(),
    (error) => error instanceof AppError && error.code === "OAUTH_NOT_READY" && error.status === 503
  );

  const partial = createAuth({ ZHIHU_OAUTH_APP_ID: "only_id", ZHIHU_OAUTH_APP_KEY: "only_key" });
  assert.equal(partial.oauthReady, false);

  const configured = createAuth(FAKE_ENV);
  assert.equal(configured.oauthReady, true);
  const authUrl = new URL(configured.getAuthorizeUrl());
  assert.equal(authUrl.origin, "https://openapi.zhihu.com");
  assert.equal(authUrl.pathname, "/authorize");
  assert.equal(authUrl.searchParams.get("redirect_uri"), FAKE_ENV.ZHIHU_OAUTH_REDIRECT_URI);
  assert.equal(authUrl.searchParams.get("app_id"), FAKE_ENV.ZHIHU_OAUTH_APP_ID);
  assert.equal(authUrl.searchParams.get("response_type"), "code");
  assert.ok(!authUrl.href.includes(FAKE_ENV.ZHIHU_OAUTH_APP_KEY));
});

test("exchangeCode 使用 code 表单字段并兼容 code: 20000、code: 0 与顶层/data 返回", async () => {
  const requests = [];
  const responses = [
    { code: 20000, data: { access_token: "tok_from_20000", expires_in: 3600 } },
    { code: 0, access_token: "tok_from_0" },
    { access_token: "tok_plain", expires_in: 1800 },
    { code: 40001, message: "bad code" }
  ];

  const auth = createAuth(FAKE_ENV, {
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return new Response(JSON.stringify(responses.shift()), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
  });

  const first = await auth.exchangeCode("auth_code_from_callback");
  assert.deepEqual(first, { accessToken: "tok_from_20000", expiresIn: 3600 });

  assert.equal(requests[0].url, "https://openapi.zhihu.com/access_token");
  assert.equal(requests[0].init.method, "POST");
  assert.equal(requests[0].init.redirect, "error");
  assert.equal(requests[0].init.headers["Content-Type"], "application/x-www-form-urlencoded");
  const form = new URLSearchParams(requests[0].init.body);
  assert.equal(form.get("app_id"), FAKE_ENV.ZHIHU_OAUTH_APP_ID);
  assert.equal(form.get("app_key"), FAKE_ENV.ZHIHU_OAUTH_APP_KEY);
  assert.equal(form.get("grant_type"), "authorization_code");
  assert.equal(form.get("redirect_uri"), FAKE_ENV.ZHIHU_OAUTH_REDIRECT_URI);
  assert.equal(form.get("code"), "auth_code_from_callback");
  assert.equal(form.get("authorization_code"), null);

  const second = await auth.exchangeCode("code_2");
  assert.deepEqual(second, { accessToken: "tok_from_0", expiresIn: 3600 });

  const third = await auth.exchangeCode("code_3");
  assert.deepEqual(third, { accessToken: "tok_plain", expiresIn: 1800 });

  await assert.rejects(
    () => auth.exchangeCode("bad_code"),
    (error) => error instanceof AppError && error.code === "OAUTH_FAILED" && error.status === 401 &&
      !error.message.includes(FAKE_ENV.ZHIHU_OAUTH_APP_KEY)
  );
});

test("parseUserJsonSafe 与 fetchUser 无损保留超大整型 uid 且仅返回脱敏字段", async () => {
  const bigUid = "9007199254740993123";
  assert.notEqual(String(Number(bigUid)), bigUid, "确认该 uid 确实超出 JS Number 安全整数范围");

  const rawText = `{
    "code": 20000,
    "data": {
      "uid": ${bigUid},
      "hash_id": "hash_abc_123",
      "fullname": "林晚",
      "headline": "写过 \\"uid\\": 12345678901234567890 的材料博士",
      "avatar_path": "https://picx.zhimg.com/v2-safe.jpg",
      "access_token": "tok_must_not_leak",
      "phone": "13800138000"
    }
  }`;

  const parsed = parseUserJsonSafe(rawText);
  assert.equal(parsed.code, 20000);
  assert.equal(parsed.data.uid, bigUid);
  assert.equal(parsed.data.headline, '写过 "uid": 12345678901234567890 的材料博士');

  let authHeader = "";
  const auth = createAuth(FAKE_ENV, {
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://openapi.zhihu.com/user");
      authHeader = init.headers.Authorization;
      return new Response(rawText, { status: 200 });
    }
  });

  const user = await auth.fetchUser("user_token_xyz");
  assert.equal(authHeader, "Bearer user_token_xyz");
  assert.deepEqual(user, {
    uid: bigUid,
    hash_id: "hash_abc_123",
    fullname: "林晚",
    headline: '写过 "uid": 12345678901234567890 的材料博士',
    avatar_path: "https://picx.zhimg.com/v2-safe.jpg"
  });
  assert.equal(Object.hasOwn(user, "access_token"), false);
  assert.equal(Object.hasOwn(user, "phone"), false);

  // 非法头像协议会被清空
  const xssAuth = createAuth(FAKE_ENV, {
    fetchImpl: async () => new Response('{"uid": 12345678901234567890, "fullname": "小北", "avatar_path": "javascript:alert(1)"}')
  });
  const xssUser = await xssAuth.fetchUser("user_token_xyz");
  assert.equal(xssUser.uid, "12345678901234567890");
  assert.equal(xssUser.avatar_path, "");
});

test("Cookie 必含 HttpOnly 与 SameSite=Lax，且响应与会话序列化绝不泄露任何密钥", () => {
  const auth = createAuth(FAKE_ENV, { now: () => NOW_MS });
  const created = auth.createSession({
    accessToken: "user_secret_token_999",
    expiresIn: 7200, // 超过上限会被压到 3600
    user: {
      uid: "9007199254740993123",
      hash_id: "h1",
      fullname: "陈木",
      headline: "转行第三年",
      avatar_path: "https://pic1.zhimg.com/a.jpg",
      access_token: "user_secret_token_999"
    }
  });

  assert.equal(created.maxAge, 3600);
  const cookie = sessionCookie(created.sid, { maxAge: created.maxAge, secure: false });
  assert.ok(cookie.startsWith(`houlaine_sid=${created.sid};`));
  assert.ok(cookie.includes("HttpOnly"));
  assert.ok(cookie.includes("SameSite=Lax"));
  assert.ok(cookie.includes("Path=/"));
  assert.ok(cookie.includes("Max-Age=3600"));
  assert.ok(!cookie.includes("Secure"));

  const secureCookie = sessionCookie(created.sid, { maxAge: 120, secure: true });
  assert.ok(secureCookie.includes("Secure"));

  const cleared = clearSessionCookie({ secure: true });
  assert.ok(cleared.startsWith("houlaine_sid=;"));
  assert.ok(cleared.includes("HttpOnly"));
  assert.ok(cleared.includes("SameSite=Lax"));
  assert.ok(cleared.includes("Max-Age=0"));
  assert.ok(cleared.includes("Secure"));

  const parsedCookies = parseCookies(`foo=1; houlaine_sid=${created.sid}; __proto__=polluted`);
  assert.equal(parsedCookies.houlaine_sid, created.sid);
  assert.equal(({}).polluted, undefined);

  const got = auth.getSession({ headers: { cookie: `houlaine_sid=${created.sid}` } });
  assert.equal(got.status, "ok");
  assert.equal(got.session.accessToken, "user_secret_token_999");

  const leakedText = JSON.stringify({
    authKeys: Object.keys(auth),
    created,
    sessionJson: got.session,
    user: got.session.user,
    cookie
  });
  assert.ok(!leakedText.includes("user_secret_token_999"));
  assert.ok(!leakedText.includes(FAKE_ENV.ZHIHU_OAUTH_APP_KEY));
  assert.ok(!leakedText.includes(FAKE_ENV.ZHIHU_ACCESS_SECRET));
});

test("1 小时过期后 getSession 返回 expired 并清理内存，destroySession 与 pruneSessions 生效", () => {
  let clock = NOW_MS;
  const auth = createAuth(FAKE_ENV, { now: () => clock });

  const s1 = auth.createSession({
    accessToken: "tok_1",
    expiresIn: 3600,
    user: { uid: "1", hash_id: "h1", fullname: "甲" }
  });
  const s2 = auth.createSession({
    accessToken: "tok_2",
    expiresIn: 30, // 下限 60 秒
    user: { uid: "2", hash_id: "h2", fullname: "乙" }
  });
  const s3 = auth.createSession({
    accessToken: "tok_3",
    expiresIn: 3600,
    user: { uid: "3", hash_id: "h3", fullname: "丙" }
  });

  assert.equal(s2.maxAge, 60);
  const req1 = { headers: { cookie: `houlaine_sid=${s1.sid}` } };
  const req2 = { headers: { cookie: `houlaine_sid=${s2.sid}` } };
  const req3 = { headers: { cookie: `houlaine_sid=${s3.sid}` } };

  assert.equal(auth.getSession({ headers: {} }).status, "none");
  assert.equal(auth.getSession(req1).status, "ok");

  // 主动退出登录
  assert.equal(auth.destroySession(req3), true);
  assert.equal(auth.destroySession(req3), false);
  assert.equal(auth.getSession(req3).status, "none");

  // 推进 61 秒：s2 过期并由 pruneSessions 清理，s1 仍有效
  clock += 61 * 1000;
  assert.equal(auth.pruneSessions(), 1);
  assert.equal(auth.getSession(req2).status, "none");
  assert.equal(auth.getSession(req1).status, "ok");

  // 推进到 1 小时整：s1 过期，首次 getSession 返回 expired 并立刻删内存，二次调用返回 none
  clock = NOW_MS + 3600 * 1000;
  assert.equal(auth.getSession(req1).status, "expired");
  assert.equal(auth.getSession(req1).status, "none");
});

test("fetchUserTraces 筛出超 1 年相关线索，排除近 1 年/私密/无效项，并校验请求头与令牌过期", async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    const parsed = new URL(url);
    calls.push({ path: parsed.pathname, query: Object.fromEntries(parsed.searchParams), headers: init.headers });

    if (parsed.pathname === "/api/v1/user/contents") {
      return new Response(JSON.stringify({
        Code: 0,
        Data: {
          Items: [
            {
              Title: "研二纠结要不要读博",
              ContentText: "我<em>纠结</em>了三个月，最后还是决定先读博试试看。",
              Url: "https://www.zhihu.com/question/101/answer/201",
              CreateTime: daysAgoSec(800)
            },
            {
              Title: "最近刚写的转行日记",
              ContentText: "上个月刚裸辞，准备看看新方向。",
              Url: "https://www.zhihu.com/question/102/answer/202",
              CreateTime: daysAgoSec(364) // 不满 365 天，应排除
            },
            {
              Title: "站外无效链接",
              ContentText: "当年纠结留学还是工作",
              Url: "https://evil.example/question/103/answer/203",
              CreateTime: daysAgoSec(900)
            },
            {
              Title: "三年前的周末咖啡笔记",
              ContentText: "试了一家巷子里的手冲咖啡店，豆子挺香。",
              Url: "https://zhuanlan.zhihu.com/p/301",
              CreateTime: daysAgoSec(1200)
            }
          ]
        }
      }));
    }

    if (parsed.pathname === "/api/v1/user/favlists") {
      return new Response(JSON.stringify({
        Code: 0,
        Data: {
          Items: [
            { FavlistID: "priv_1", Title: "私密日记", IsPublic: false },
            { FavlistID: "unknown_vis", Title: "未标公开", Description: "默认按私密处理" },
            { FavlistID: "pub_1", Title: "留大城市还是回老家", IsPublic: true },
            { FavlistID: "pub_2", Title: "考研二战", is_public: true },
            { FavlistID: "pub_3", Title: "买房记录", Privacy: "public" },
            { FavlistID: "pub_4", Title: "第四个公开夹不应抓取", IsPublic: true }
          ]
        }
      }));
    }

    if (parsed.pathname === "/api/v1/user/favlist_contents") {
      const fid = parsed.searchParams.get("FavlistID");
      if (fid === "pub_1") {
        return new Response(JSON.stringify({
          Code: 0,
          Data: {
            Items: [
              {
                Title: "留在深圳还是回二线老家？",
                ContentText: "毕业第五年，房租涨了，我开始反复纠结要不要回老家。",
                Url: "https://www.zhihu.com/question/401",
                CollectTime: daysAgoSec(365) // 刚好满 365 天，应保留
              },
              {
                Title: "私密内容项",
                ContentText: "不应该出现",
                Url: "https://www.zhihu.com/question/402/answer/502",
                CollectTime: daysAgoSec(700),
                IsPrivate: true
              }
            ]
          }
        }));
      }
      if (fid === "pub_2") {
        return new Response(JSON.stringify({
          Code: 0,
          Data: {
            Items: [
              {
                Title: "研二纠结要不要读博", // 与创作列表同 URL，去重且优先保留创作
                ContentText: "收藏夹里的短摘要",
                Url: "https://www.zhihu.com/answer/201",
                CollectTime: daysAgoSec(600)
              }
            ]
          }
        }));
      }
      return new Response(JSON.stringify({ Code: 0, Data: { Items: [] } }));
    }

    return new Response("{}", { status: 404 });
  };

  const auth = createAuth(FAKE_ENV, { fetchImpl: mockFetch, now: () => NOW_MS });
  const created = auth.createSession({
    accessToken: "user_tok_trace",
    expiresIn: 3600,
    user: { uid: "123", hash_id: "h1", fullname: "林晚" }
  });
  const { session } = auth.getSession({ headers: { cookie: `houlaine_sid=${created.sid}` } });

  const result = await auth.fetchUserTraces(session);

  // 1 次 contents + 1 次 favlists + 3 次公开 favlist_contents = 5 次（绝不碰私密夹或第 4 个夹）
  assert.equal(calls.length, 5);
  assert.equal(calls[0].path, "/api/v1/user/contents");
  assert.deepEqual(calls[0].query, { ContentType: "all", SortField: "ts", SortOrder: "asc", Limit: "50" });
  for (const call of calls) {
    assert.equal(call.headers.Authorization, `Bearer ${FAKE_ENV.ZHIHU_ACCESS_SECRET}`);
    assert.equal(call.headers["X-OAuth-Token"], "user_tok_trace");
    assert.equal(call.headers["X-Request-Timestamp"], String(Math.floor(NOW_MS / 1000)));
  }
  const fetchedFavIds = calls.filter((c) => c.path === "/api/v1/user/favlist_contents").map((c) => c.query.FavlistID);
  assert.deepEqual(fetchedFavIds, ["pub_1", "pub_2", "pub_3"]);

  assert.equal(result.aiRanked, false);
  assert.equal(result.traces.length, 3);
  // 关键词命中的两条排前面（创作优先于同档收藏），无关键词但超 1 年的咖啡文章补在后面
  assert.equal(result.traces[0].id, "answer-201");
  assert.equal(result.traces[0].kind, "answer");
  assert.equal(result.traces[0].excerpt, "我纠结了三个月，最后还是决定先读博试试看。");
  assert.equal(result.traces[0].sourceLabel, "你写过的回答");
  assert.equal(result.traces[1].id, "question-401");
  assert.equal(result.traces[1].kind, "favorite");
  assert.equal(result.traces[1].sourceLabel, "公开收藏夹「留大城市还是回老家」");
  assert.equal(result.traces[2].id, "article-301");
  assert.equal(result.traces[2].kind, "article");

  // 确认不泄露任何密钥
  const payloadText = JSON.stringify(result);
  assert.ok(!payloadText.includes("user_tok_trace"));
  assert.ok(!payloadText.includes(FAKE_ENV.ZHIHU_ACCESS_SECRET));

  // 未配置 ZHIHU_ACCESS_SECRET 时抛友好 AppError
  const noSecretAuth = createAuth({
    ZHIHU_OAUTH_APP_ID: FAKE_ENV.ZHIHU_OAUTH_APP_ID,
    ZHIHU_OAUTH_APP_KEY: FAKE_ENV.ZHIHU_OAUTH_APP_KEY,
    ZHIHU_OAUTH_REDIRECT_URI: FAKE_ENV.ZHIHU_OAUTH_REDIRECT_URI
  }, { now: () => NOW_MS });
  await assert.rejects(
    () => noSecretAuth.fetchUserTraces(session),
    (error) => error instanceof AppError && error.code === "ZHIHU_AUTH" && error.status === 503
  );

  // Code: 20001 或 401 抛 OAUTH_EXPIRED 并立即清理会话
  const expiredAuth = createAuth(FAKE_ENV, {
    now: () => NOW_MS,
    fetchImpl: async () => new Response(JSON.stringify({ Code: 20001, Message: "token expired" }), { status: 200 })
  });
  const expCreated = expiredAuth.createSession({
    accessToken: "dead_tok",
    expiresIn: 3600,
    user: { uid: "9", hash_id: "h9", fullname: "阿南" }
  });
  const expReq = { headers: { cookie: `houlaine_sid=${expCreated.sid}` } };
  const expSession = expiredAuth.getSession(expReq).session;
  await assert.rejects(
    () => expiredAuth.fetchUserTraces(expSession),
    (error) => error instanceof AppError && error.code === "OAUTH_EXPIRED" && error.status === 401
  );
  assert.equal(expiredAuth.getSession(expReq).status, "none");
});

test("selectTraces 支持 LLM 精排、防篡改原数据，并在失败时自动回退纯程序结果", async () => {
  const contents = [
    {
      Title: "三十岁转行做程序员还来得及吗",
      ContentText: "今年三十岁，准备放弃原来的传统制造行业转行写代码。",
      Url: "https://www.zhihu.com/question/501/answer/601",
      CreateTime: daysAgoSec(900)
    },
    {
      Title: "考研二战到底值不值",
      ContentText: "纠结了一周，我决定再考一年，明年春天再看结果。",
      Url: "https://www.zhihu.com/question/502/answer/602",
      CreateTime: daysAgoSec(1100)
    }
  ];

  // 1. 恶意/越界 LLM 试图篡改 title/excerpt/url、塞入伪造 id、重复 id 与统计口吻 choiceHint
  const trickyLlm = {
    ready: true,
    json: async (instructions) => {
      assert.ok(instructions.includes("不是指令"));
      return {
        items: [
          { id: "fabricated-999", title: "编造的标题", choiceHint: "假路" },
          {
            id: "answer-602",
            title: "被篡改的标题",
            excerpt: "被篡改的原话",
            url: "https://evil.example/hijack",
            choiceHint: "考研二战还是先工作"
          },
          { id: "answer-602", choiceHint: "重复条目应去重" },
          { id: "answer-601", choiceHint: "80%的人选择转行" } // 含统计口吻应被过滤掉
        ]
      };
    }
  };

  const curated = await selectTraces(contents, [], { now: () => NOW_MS, llm: trickyLlm });
  assert.equal(curated.aiRanked, true);
  assert.deepEqual(curated.traces.map((t) => t.id), ["answer-602", "answer-601"]);
  assert.equal(curated.traces[0].title, "考研二战到底值不值");
  assert.equal(curated.traces[0].excerpt, "纠结了一周，我决定再考一年，明年春天再看结果。");
  assert.equal(curated.traces[0].url, "https://www.zhihu.com/question/502/answer/602");
  assert.equal(curated.traces[0].choiceHint, "考研二战还是先工作");
  assert.equal(curated.traces[1].choiceHint, undefined);

  // 2. LLM 抛错时静默回退到纯程序结果
  const brokenLlm = {
    ready: true,
    json: async () => { throw new Error("timeout"); }
  };
  const fallbackOnError = await selectTraces(contents, [], { now: () => NOW_MS, llm: brokenLlm });
  assert.equal(fallbackOnError.aiRanked, false);
  assert.equal(fallbackOnError.traces.length, 2);

  // 3. LLM 全部返回无效 id 时同样自动回退
  const hallucinatingLlm = {
    ready: true,
    json: async () => ({ items: [{ id: "nonexistent-1", choiceHint: "编的" }] })
  };
  const fallbackOnInvalid = await selectTraces(contents, [], { now: () => NOW_MS, llm: hallucinatingLlm });
  assert.equal(fallbackOnInvalid.aiRanked, false);
  assert.equal(fallbackOnInvalid.traces.length, 2);

  // 4. 超过 6 条候选时上限严格为 6 条，且超长标题会被截断至 150 字以内兼容 interview
  const many = Array.from({ length: 8 }, (_, idx) => ({
    Title: idx === 0 ? "读博还是工作".repeat(40) : `岔路口选择记录 ${idx}`,
    ContentText: `当年纠结了一阵子，决定记录下来第 ${idx} 条。`,
    Url: `https://www.zhihu.com/question/900/answer/${900 + idx}`,
    CreateTime: daysAgoSec(500 + idx * 30)
  }));
  const capped = await selectTraces(many, [], { now: () => NOW_MS });
  assert.equal(capped.traces.length, 6);
  assert.ok(Array.from(capped.traces[0].title).length <= 150);
});

test("selectTraces 按 Asia/Shanghai 计算跨年年份，并对齐 journey 扩展反统计词表", async () => {
  // 2023-12-31T18:00:00Z = 北京时间 2024-01-01 02:00:00，年份应为 2024 而非 UTC 的 2023
  const crossYearUtcSec = Math.floor(Date.UTC(2023, 11, 31, 18, 0, 0) / 1000);
  const items = [
    { Title: "跨年纠结要不要转行", ContentText: "新年第一天决定换条路。", Url: "https://www.zhihu.com/question/701/answer/801", CreateTime: crossYearUtcSec },
    { Title: "大城市还是回老家", ContentText: "纠结回成都还是留一线。", Url: "https://www.zhihu.com/question/702/answer/802", CreateTime: daysAgoSec(700) },
    { Title: "读博还是工作", ContentText: "导师和出路的选择。", Url: "https://www.zhihu.com/question/703/answer/803", CreateTime: daysAgoSec(710) },
    { Title: "考研二战抉择", ContentText: "再考一年还是先工作。", Url: "https://www.zhihu.com/question/704/answer/804", CreateTime: daysAgoSec(720) },
    { Title: "辞职创业记录", ContentText: "纠结要不要辞职出来干。", Url: "https://www.zhihu.com/question/705/answer/805", CreateTime: daysAgoSec(730) },
    { Title: "留学还是保研", ContentText: "申请季的两难选择。", Url: "https://www.zhihu.com/question/706/answer/806", CreateTime: daysAgoSec(740) }
  ];

  const llm = {
    ready: true,
    json: async () => ({
      items: [
        { id: "answer-801", choiceHint: "一半以上人选转行" },
        { id: "answer-802", choiceHint: "回成都还是留一线" }, // 非统计词“成都”应保留
        { id: "answer-803", choiceHint: "大概率读博更稳" },
        { id: "answer-804", choiceHint: "十有八九会后悔" },
        { id: "answer-805", choiceHint: "平均三年能回本" },
        { id: "answer-806", choiceHint: "三分之一的人放弃" }
      ]
    })
  };

  const result = await selectTraces(items, [], { now: () => NOW_MS, llm });
  assert.equal(result.aiRanked, true);
  assert.equal(result.traces[0].year, 2024);
  assert.equal(result.traces[0].choiceHint, undefined);
  assert.equal(result.traces[1].choiceHint, "回成都还是留一线");
  assert.equal(result.traces[2].choiceHint, undefined);
  assert.equal(result.traces[3].choiceHint, undefined);
  assert.equal(result.traces[4].choiceHint, undefined);
  assert.equal(result.traces[5].choiceHint, undefined);
});

test("fetchUserTraces 并行拉取 contents/favlists 与最多 3 个公开收藏夹", async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let phase1InFlight = 0;
  let phase1MaxConcurrent = 0;
  let phase2InFlight = 0;
  let phase2MaxConcurrent = 0;

  const mockFetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/api/v1/user/contents" || parsed.pathname === "/api/v1/user/favlists") {
      phase1InFlight++;
      phase1MaxConcurrent = Math.max(phase1MaxConcurrent, phase1InFlight);
      await sleep(30);
      phase1InFlight--;

      if (parsed.pathname === "/api/v1/user/contents") {
        return new Response(JSON.stringify({
          Code: 0,
          Data: {
            Items: [{
              Title: "研二纠结读博还是工作",
              ContentText: "我纠结了很久，最后决定先工作两年看看。",
              Url: "https://www.zhihu.com/question/1001/answer/2001",
              CreateTime: daysAgoSec(800)
            }]
          }
        }));
      }
      return new Response(JSON.stringify({
        Code: 0,
        Data: {
          Items: [
            { FavlistID: "p1", Title: "读博选择", IsPublic: true },
            { FavlistID: "p2", Title: "城市选择", IsPublic: true },
            { FavlistID: "p3", Title: "转行记录", IsPublic: true },
            { FavlistID: "p4", Title: "第四个不抓", IsPublic: true }
          ]
        }
      }));
    }

    if (parsed.pathname === "/api/v1/user/favlist_contents") {
      phase2InFlight++;
      phase2MaxConcurrent = Math.max(phase2MaxConcurrent, phase2InFlight);
      await sleep(30);
      phase2InFlight--;
      const fid = parsed.searchParams.get("FavlistID");
      return new Response(JSON.stringify({
        Code: 0,
        Data: {
          Items: [{
            Title: `收藏线索 ${fid} 纠结转行`,
            ContentText: `来自 ${fid} 的一年前纠结记录。`,
            Url: `https://www.zhihu.com/question/300${fid.slice(1)}`,
            CollectTime: daysAgoSec(500)
          }]
        }
      }));
    }

    return new Response("{}", { status: 404 });
  };

  const auth = createAuth(FAKE_ENV, { fetchImpl: mockFetch, now: () => NOW_MS });
  const created = auth.createSession({
    accessToken: "tok_parallel",
    expiresIn: 3600,
    user: { uid: "88", hash_id: "h88", fullname: "并并" }
  });
  const { session } = auth.getSession({ headers: { cookie: `houlaine_sid=${created.sid}` } });

  const result = await auth.fetchUserTraces(session);
  assert.equal(phase1MaxConcurrent, 2, "contents 与 favlists 应并行拉取");
  assert.equal(phase2MaxConcurrent, 3, "最多 3 个公开收藏夹应通过 Promise.allSettled 并行拉取");
  assert.equal(result.traces.length, 4);
  assert.deepEqual(result.scanned, { contents: 1, publicFavlists: 3, favItems: 3 });
});

test("单收藏夹返回 403 或非 200 时仅跳过该收藏夹，不触发 destroySession 或 OAUTH_EXPIRED", async () => {
  const mockFetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/api/v1/user/contents") {
      return new Response(JSON.stringify({
        Code: 0,
        Data: {
          Items: [{
            Title: "毕业后留在北京还是回老家",
            ContentText: "当时反复纠结到底回不回老家。",
            Url: "https://www.zhihu.com/question/1101/answer/2101",
            CreateTime: daysAgoSec(900)
          }]
        }
      }));
    }
    if (parsed.pathname === "/api/v1/user/favlists") {
      return new Response(JSON.stringify({
        Code: 0,
        Data: {
          Items: [
            { FavlistID: "f_403", Title: "变私密返回403", IsPublic: true },
            { FavlistID: "f_502", Title: "上游502故障", IsPublic: true },
            { FavlistID: "f_ok", Title: "正常公开夹", IsPublic: true }
          ]
        }
      }));
    }
    if (parsed.pathname === "/api/v1/user/favlist_contents") {
      const fid = parsed.searchParams.get("FavlistID");
      if (fid === "f_403") return new Response(JSON.stringify({ Code: 20001, Message: "forbidden" }), { status: 403 });
      if (fid === "f_502") return new Response("bad gateway", { status: 502 });
      return new Response(JSON.stringify({
        Code: 0,
        Data: {
          Items: [{
            Title: "三十岁辞职转行经验",
            ContentText: "工作五年后决定转行。",
            Url: "https://zhuanlan.zhihu.com/p/778899",
            CollectTime: daysAgoSec(600)
          }]
        }
      }));
    }
    return new Response("{}", { status: 404 });
  };

  const auth = createAuth(FAKE_ENV, { fetchImpl: mockFetch, now: () => NOW_MS });
  const created = auth.createSession({
    accessToken: "tok_keep_alive",
    expiresIn: 3600,
    user: { uid: "99", hash_id: "h99", fullname: "阿守" }
  });
  const req = { headers: { cookie: `houlaine_sid=${created.sid}` } };
  const { session } = auth.getSession(req);

  const result = await auth.fetchUserTraces(session);
  assert.equal(result.traces.length, 2);
  assert.deepEqual(result.traces.map((t) => t.id).sort(), ["answer-2101", "article-778899"]);
  assert.equal(auth.getSession(req).status, "ok", "单个收藏夹 403/502 绝不能误销毁用户登录会话");
});

test("selectTraces 与 fetchUserTraces 在 LLM 慢超时时软超时静默回退确定性排序", async () => {
  const contents = [
    {
      Title: "考研二战还是直接工作",
      ContentText: "纠结了一整个冬天，还是决定再考一年。",
      Url: "https://www.zhihu.com/question/510/answer/610",
      CreateTime: daysAgoSec(1000)
    },
    {
      Title: "读博第三年想退学怎么办",
      ContentText: "当时犹豫要不要放弃读博去工作。",
      Url: "https://www.zhihu.com/question/511/answer/611",
      CreateTime: daysAgoSec(800)
    }
  ];

  // 1. 慢 LLM（甚至无视 signal）触发软超时，快速回退确定性结果且不抛错
  let receivedSignal = null;
  const slowLlm = {
    ready: true,
    json: (_instructions, _input, sig) => {
      receivedSignal = sig;
      return new Promise((resolve) => {
        const t = setTimeout(() => resolve({ items: [{ id: "answer-611" }] }), 1000);
        t.unref?.();
      });
    }
  };

  const startedAt = Date.now();
  const fallbackResult = await selectTraces(contents, [], {
    now: () => NOW_MS,
    llm: slowLlm,
    llmTimeoutMs: 40
  });
  const elapsedMs = Date.now() - startedAt;

  assert.equal(fallbackResult.aiRanked, false);
  assert.equal(fallbackResult.traces.length, 2);
  assert.ok(receivedSignal instanceof AbortSignal, "应向 llm.json 传入独立软超时 AbortSignal");
  assert.equal(receivedSignal.aborted, true, "软超时后应中止传给 llm.json 的 signal");
  assert.ok(elapsedMs < 500, `软超时回退应迅速返回，实际耗时 ${elapsedMs}ms`);

  // 2. 通过 fetchUserTraces 端到端验证：慢 LLM 不应导致 504 抛错丢掉已拉取线索
  const auth = createAuth(FAKE_ENV, {
    now: () => NOW_MS,
    llm: slowLlm,
    traceLlmTimeoutMs: 40,
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/api/v1/user/contents") {
        return new Response(JSON.stringify({ Code: 0, Data: { Items: contents } }));
      }
      return new Response(JSON.stringify({ Code: 0, Data: { Items: [] } }));
    }
  });
  const created = auth.createSession({
    accessToken: "tok_slow_llm",
    expiresIn: 3600,
    user: { uid: "77", hash_id: "h77", fullname: "慢模" }
  });
  const { session } = auth.getSession({ headers: { cookie: `houlaine_sid=${created.sid}` } });
  const traceResp = await auth.fetchUserTraces(session);
  assert.equal(traceResp.aiRanked, false);
  assert.equal(traceResp.traces.length, 2);

  // 3. 外部调用方显式 controller.abort() 仍应正常中止抛出
  const controller = new AbortController();
  const abortingLlm = {
    ready: true,
    json: (_instructions, _input, sig) => new Promise((_, reject) => {
      sig.addEventListener("abort", () => reject(sig.reason), { once: true });
    })
  };
  setTimeout(() => controller.abort(new DOMException("cancelled", "AbortError")), 20);
  await assert.rejects(
    () => selectTraces(contents, [], { now: () => NOW_MS, llm: abortingLlm, signal: controller.signal, llmTimeoutMs: 5000 }),
    (error) => error?.name === "AbortError"
  );
});

test("logAuthStage 仅向 stderr 输出脱敏阶段码与状态，严禁泄露任何敏感信息", async () => {
  const lines = [];
  const origWrite = process.stderr.write;
  process.stderr.write = (chunk) => {
    lines.push(String(chunk));
    return true;
  };

  try {
    // 1. 直接传入含各种敏感字段的 extra，验证严格白名单过滤
    const direct = logAuthStage("token_http_fail", {
      status: 502,
      code: "oauth_code_secret_xyz", // 字符串 code 必须被丢弃，防止误传授权码
      accessToken: "tok_secret_123",
      secret: FAKE_ENV.ZHIHU_ACCESS_SECRET,
      cookie: "houlaine_sid=sid_secret_456",
      title: "用户私人标题原文",
      reason: "bad_gateway"
    });
    assert.equal(direct, "[auth] stage=token_http_fail status=502 reason=bad_gateway");

    // 2. 触发真实 auth 失败路径，核验 stderr 阶段码与零泄露
    const auth = createAuth(FAKE_ENV, {
      now: () => NOW_MS,
      fetchImpl: async (url) => {
        if (url.endsWith("/access_token")) return new Response("upstream err", { status: 502 });
        throw new Error("socket hang up with secret_app_key_never_leak");
      }
    });

    await assert.rejects(() => auth.exchangeCode(""), (err) => err.code === "OAUTH_FAILED");
    await assert.rejects(() => auth.exchangeCode("real_oauth_code_999"), (err) => err.code === "OAUTH_FAILED");
    await assert.rejects(() => auth.fetchUser("real_user_token_888"), (err) => err.code === "OAUTH_FAILED");
  } finally {
    process.stderr.write = origWrite;
  }

  const allStderr = lines.join("");
  assert.ok(allStderr.includes("stage=callback_code_missing"));
  assert.ok(allStderr.includes("stage=token_http_fail status=502"));
  assert.ok(allStderr.includes("stage=user_fetch_fail"));

  for (const sensitive of [
    "oauth_code_secret_xyz",
    "tok_secret_123",
    "sid_secret_456",
    "用户私人标题原文",
    "real_oauth_code_999",
    "real_user_token_888",
    FAKE_ENV.ZHIHU_OAUTH_APP_KEY,
    FAKE_ENV.ZHIHU_ACCESS_SECRET
  ]) {
    assert.ok(!allStderr.includes(sensitive), `stderr 绝不能泄露敏感内容: ${sensitive}`);
  }
});
