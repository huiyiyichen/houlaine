import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AppError } from "./errors.js";
import {
  createZhihu,
  normalizeSources,
  normalizeWebSources,
  safePublicWebUrl,
  shanghaiYear
} from "./zhihu.js";

const MOCK_SECRET = "mock_zhihu_secret_for_unit_test_only";

test("hotList 兼容热榜结构，6 小时内独立缓存并隔离 30002，CLI 参数与超时正确", async () => {
  let currentMs = Date.parse("2026-11-21T04:00:00Z");
  const requests = [];
  const hotPath = "/api/v1/content/hot_list";
  const entry = {
    Title: "<em>留在大城市</em>还是回家？", Url: "https://www.zhihu.com/question/9021",
    Excerpt: "看看搬回家后的真实经历。", Heat: "120 万热度", Rank: 1
  };
  const zhihu = createZhihu({ ZHIHU_ACCESS_SECRET: MOCK_SECRET }, {
    now: () => currentMs,
    minIntervalMs: 0,
    searchCacheMax: 1,
    fetchImpl: async (url) => {
      const limit = url.searchParams.get("Limit");
      requests.push([url.pathname, limit]);
      if (url.pathname !== hotPath) {
        if (url.pathname === "/v1/chat/completions") {
          return Response.json({ choices: [{ message: { content: "正常返回" } }] });
        }
        return Response.json({ Code: 0, Data: { Items: [entry] } });
      }
      if (limit === "5") return Response.json({ Code: 30002 });
      return Response.json({ Code: 0, Data: limit ? { Items: [entry] } : { List: [entry] } });
    }
  });
  const read = () => zhihu.hotList();
  const first = await read();
  assert.deepEqual(first, [{ ...entry, title: "留在大城市还是回家？", url: entry.Url, excerpt: entry.Excerpt, heat: entry.Heat }]);
  await zhihu.search("保留的搜索缓存");
  currentMs += 6 * 60 * 60 * 1000 - 1;
  assert.deepEqual(await read(), first);
  assert.deepEqual(requests, [[hotPath, null], ["/api/v1/content/zhihu_search", null]]);
  currentMs += 1;
  await read();
  assert.deepEqual(requests.at(-1), [hotPath, null]);
  assert.equal(requests.length, 3);
  await zhihu.search("保留的搜索缓存");
  assert.equal(requests.length, 3);
  assert.deepEqual(await zhihu.hotList({ Limit: 3 }), first);
  const beforeLimit = requests.length;
  await assert.rejects(zhihu.hotList(undefined, { limit: 5 }), { code: "ZHIHU_LIMIT", status: 429 });
  await assert.rejects(zhihu.hotList({ limit: 8 }), { code: "ZHIHU_LIMIT" });
  assert.deepEqual(requests.slice(beforeLimit), [[hotPath, "5"]]);
  assert.equal(zhihu.hotListExhausted, true);
  assert.deepEqual([zhihu.quotaExhausted, zhihu.globalSearchExhausted, zhihu.questionDiscoveryExhausted, zhihu.zhidaExhausted],
    [false, false, false, false]);
  assert.deepEqual(await read(), first);
  const otherResults = await Promise.all([zhihu.search("新搜索"), zhihu.globalSearch("全网"), zhihu.recommend("问题"), zhihu.zhida("直答")]);
  assert.ok(otherResults.slice(0, 3).every((items) => items.length === 1));
  assert.equal(otherResults[3].answer, "正常返回");
  currentMs += 24 * 60 * 60 * 1000;
  assert.equal(zhihu.hotListExhausted, false);
  await zhihu.hotList({ limit: 8 });
  assert.deepEqual(requests.at(-1), [hotPath, "8"]);

  const cliCalls = [];
  const cli = createZhihu({ ZHIHU_CLI_PATH: process.execPath }, {
    minIntervalMs: 0,
    runCli: async (_bin, args, options) => {
      cliCalls.push([args, options.timeout]);
      return { stdout: JSON.stringify({ Code: 0, Data: [entry] }) };
    }
  });
  assert.deepEqual(await cli.hotList(), first);
  assert.deepEqual(await cli.hotList({ limit: 3 }), first);
  assert.deepEqual(cliCalls, [[['hot', 'list'], 8500], [['hot', 'list', '--limit', '3'], 8500]]);
});

test("answers 用同一母问题召回多条 Data.Items，兼容回答 URL、长 ID、作者和摘要字段", async () => {
  const questionUrl = "https://www.zhihu.com/question/9021";
  const items = [
    { AnswerUrl: `${questionUrl}/answer/10`, Excerpt: "我第三年才转行。", Author: { Name: "小陈" } },
    { QuestionId: "9021", AnswerId: "1972321391626940673", Content: "我回县城后开始教书。", AuthorName: "小周" },
    { Url: `${questionUrl}/answer/12`, Summary: "我花了一年适应新的通勤。" },
    ...Array.from({ length: 47 }, (_, i) => ({ Url: `${questionUrl}/answer/${20 + i}`, ContentText: "我换工作后重新租了房。" }))
  ];
  const zhihu = createZhihu({ ZHIHU_ACCESS_SECRET: MOCK_SECRET }, {
    minIntervalMs: 0,
    fetchImpl: async (url) => {
      assert.equal(url.pathname, "/api/v1/content/question_answers");
      assert.deepEqual(Object.fromEntries(url.searchParams), { QuestionUrl: questionUrl, Limit: "50" });
      return Response.json({ Code: 0, Data: { Items: items, Paging: { IsEnd: true } } });
    }
  });
  const result = await zhihu.answers(questionUrl, AbortSignal.timeout(1000), { limit: 80 });
  assert.deepEqual(result, items);
  const sources = normalizeSources(result);
  assert.equal(sources.length, 50);
  assert.deepEqual(sources.slice(0, 3).map(({ key, url, excerpt, author }) => [key, url, excerpt, author]), [
    ["answer:10", `${questionUrl}/answer/10`, "我第三年才转行。", "小陈"],
    ["answer:1972321391626940673", `${questionUrl}/answer/1972321391626940673`, "我回县城后开始教书。", "小周"],
    ["answer:12", `${questionUrl}/answer/12`, "我花了一年适应新的通勤。", "知乎用户"]
  ]);
});

describe("shanghaiYear 与 normalizeSources 回归", () => {
  test("shanghaiYear 按 Asia/Shanghai 正确切分跨年边界并拒绝非法时间戳", () => {
    const nowMs = Date.parse("2026-06-01T00:00:00Z");
    // 2024-12-31T15:59:59Z == 2024-12-31 23:59:59 +08:00
    assert.equal(shanghaiYear(Date.parse("2024-12-31T15:59:59Z") / 1000, nowMs), 2024);
    // 2024-12-31T16:00:00Z == 2025-01-01 00:00:00 +08:00
    assert.equal(shanghaiYear(Date.parse("2024-12-31T16:00:00Z") / 1000, nowMs), 2025);
    assert.equal(shanghaiYear(0, nowMs), null);
    assert.equal(shanghaiYear(-100, nowMs), null);
    assert.equal(shanghaiYear(NaN, nowMs), null);
    assert.equal(shanghaiYear(Date.parse("1999-05-01T00:00:00Z") / 1000, nowMs), null);
    assert.equal(shanghaiYear(Date.parse("2030-01-01T00:00:00Z") / 1000, nowMs), null);
  });

  test("normalizeSources 保持向后兼容：去 em/实体解码/按内容键保留更长摘要/过滤非知乎链接", () => {
    const nowMs = Date.parse("2026-11-22T00:00:00Z");
    const items = [
      {
        Url: "https://www.zhihu.com/question/100/answer/200?utm_medium=openapi_platform",
        Title: "考研还是<em>找工作</em>？",
        ContentText: "<em>考研</em>第一年很焦虑。",
        AuthorName: "",
        AuthorBadgeText: "优秀回答者",
        EditTime: Date.parse("2024-12-31T16:30:00Z") / 1000,
        VoteUpCount: 12
      },
      {
        Url: "https://www.zhihu.com/answer/200",
        Title: "考研还是找工作？",
        ContentText: "<em>考研</em>第一年很焦虑，但第二年找到节奏后安心多了 &amp; 收获不少。",
        AuthorName: "林同学",
        AuthorSignature: "研二在读",
        EditTime: Date.parse("2024-12-31T16:30:00Z") / 1000,
        VoteUpCount: 38
      },
      {
        Url: "https://www.sohu.com/a/123456_789",
        Title: "站外文章",
        ContentText: "站外文章不应进入 normalizeSources 知乎卡片池。"
      }
    ];
    const result = normalizeSources(items, nowMs);
    assert.equal(result.length, 1);
    assert.deepEqual(result[0], {
      key: "answer:200",
      url: "https://www.zhihu.com/answer/200",
      excerpt: "考研第一年很焦虑，但第二年找到节奏后安心多了 & 收获不少。",
      year: 2025,
      title: "考研还是找工作？",
      handle: "研二在读",
      author: "林同学",
      badge: "",
      votes: 38
    });
  });
});

describe("safePublicWebUrl 与 normalizeWebSources 安全与解析", () => {
  test("safePublicWebUrl 放行公开 https 网页并拦截非 https、脚本协议、内网、本机、IP 与非标准端口", () => {
    const valid = [
      "https://www.zhihu.com/question/123/answer/456?utm_medium=openapi_platform",
      "https://zhuanlan.zhihu.com/p/789012",
      "https://news.ecust.edu.cn/2024/0315/c123a456/page.htm",
      "https://www.sohu.com/a/123456_789",
      "https://zh.wikipedia.org/wiki/考研"
    ];
    for (const url of valid) {
      assert.ok(safePublicWebUrl(url), `应放行合法公网 https URL: ${url}`);
    }

    const blocked = [
      "",
      null,
      undefined,
      "http://www.sohu.com/a/123",
      "javascript:alert(1)",
      "JAVASCRIPT:void(0)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "ftp://example.com/a",
      "https://localhost/admin",
      "https://localhost./admin",
      "https://api.localhost/v1",
      "https://127.0.0.1/secret",
      "https://127.1/secret",
      "https://2130706433/secret",
      "https://0.0.0.0/secret",
      "https://10.0.0.1/internal",
      "https://172.16.0.5/internal",
      "https://192.168.1.1/router",
      "https://169.254.169.254/latest/meta-data/",
      "https://[::1]/secret",
      "https://[::ffff:127.0.0.1]/secret",
      "https://intranet/doc",
      "https://printer.local/status",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://user:pass@example.com/private",
      "https://example.com:8443/custom-port",
      "https://example.com/a b",
      "https://example.com/a\nb"
    ];
    for (const url of blocked) {
      assert.equal(safePublicWebUrl(url), null, `应拒绝不安全 URL: ${String(url)}`);
    }
  });

  test("normalizeWebSources 适配全网搜索真实混合字段（无 SiteName、知乎空作者、EditTime=0、站外域名去重）", () => {
    const nowMs = Date.parse("2026-11-22T00:00:00Z");
    const items = [
      {
        Title: "考研失败后直接找工作是什么体验？ - 知乎",
        ContentType: "answer",
        ContentID: "991",
        ContentText: "<em>考研</em>没过线后我去春招投了三十家，四月拿到第一份 offer。",
        Url: "https://www.zhihu.com/question/500/answer/991?utm_medium=openapi_platform",
        AuthorName: "",
        VoteUpCount: 42,
        EditTime: Date.parse("2025-04-10T08:00:00Z") / 1000
      },
      {
        Title: "考研还是就业？高校毕业生跟踪调查",
        ContentType: "",
        ContentID: "web-1",
        ContentText: "学校就业指导中心整理了近年<em>毕业生</em>的真实去向与建议 &amp; 访谈。",
        Url: "https://news.ecust.edu.cn/2025/05/post.htm",
        AuthorName: "",
        VoteUpCount: 0,
        EditTime: 0
      },
      {
        Title: "应届生求职复盘（短版）",
        ContentText: "短摘要。",
        Url: "https://www.sohu.com/a/888_999#section1",
        EditTime: Date.parse("2024-12-31T17:00:00Z") / 1000
      },
      {
        Title: "应届生求职复盘（完整版）",
        ContentText: "完整版摘要：春招投递后我先入职中小厂做后端，一年后跳槽薪资涨了不少。",
        Url: "https://www.sohu.com/a/888_999/",
        SiteName: "搜狐网",
        EditTime: Date.parse("2024-12-31T17:00:00Z") / 1000
      },
      {
        Title: "恶意内网链接",
        ContentText: "不应放行",
        Url: "https://127.0.0.1/admin"
      },
      {
        Title: "脚本链接",
        ContentText: "不应放行",
        Url: "javascript:alert(1)"
      },
      {
        Title: "无摘要条目",
        ContentText: "   ",
        Url: "https://example.org/empty"
      }
    ];

    const normalized = normalizeWebSources(items, nowMs);
    assert.equal(normalized.length, 3);

    assert.deepEqual(normalized[0], {
      key: "answer:991",
      kind: "zhihu",
      url: "https://www.zhihu.com/question/500/answer/991?utm_medium=openapi_platform",
      title: "考研失败后直接找工作是什么体验？",
      site: "知乎",
      excerpt: "考研没过线后我去春招投了三十家，四月拿到第一份 offer。",
      year: 2025,
      author: "知乎用户",
      handle: "",
      badge: "",
      votes: 42,
      isZhihu: true,
      isZhihuContent: true
    });

    assert.deepEqual(normalized[1], {
      key: "web:https://news.ecust.edu.cn/2025/05/post.htm",
      kind: "web",
      url: "https://news.ecust.edu.cn/2025/05/post.htm",
      title: "考研还是就业？高校毕业生跟踪调查",
      site: "news.ecust.edu.cn",
      excerpt: "学校就业指导中心整理了近年毕业生的真实去向与建议 & 访谈。",
      year: null,
      author: "news.ecust.edu.cn",
      handle: "",
      badge: "",
      votes: 0,
      isZhihu: false,
      isZhihuContent: false
    });

    // 同 URL 去重（忽略末尾斜杠与 #hash），保留更长摘要，且优先使用 SiteName
    assert.equal(normalized[2].key, "web:https://www.sohu.com/a/888_999");
    assert.equal(normalized[2].kind, "web");
    assert.equal(normalized[2].site, "搜狐网");
    assert.equal(normalized[2].year, 2025);
    assert.match(normalized[2].excerpt, /完整版摘要/);
  });
});

describe("globalSearch HTTP / CLI / 缓存与独立额度池", () => {
  test("globalSearch 请求 /api/v1/content/global_search、24h 进程缓存、30002 不影响 search 额度", async () => {
    let currentMs = Date.parse("2026-11-21T15:50:00Z"); // 23:50 +08:00
    const requests = [];
    const zhihu = createZhihu(
      { ZHIHU_ACCESS_SECRET: MOCK_SECRET },
      {
        now: () => currentMs,
        minIntervalMs: 0,
        fetchImpl: async (url, init) => {
          const parsed = new URL(String(url));
          requests.push({ pathname: parsed.pathname, params: Object.fromEntries(parsed.searchParams), headers: init.headers });
          if (parsed.pathname === "/api/v1/content/global_search" && parsed.searchParams.get("Query") === "触发额度耗尽") {
            return new Response(JSON.stringify({ Code: 30002, Message: "quota exceeded" }), { status: 200 });
          }
          return new Response(JSON.stringify({
            Code: 0,
            Message: "success",
            Data: {
              HasMore: false,
              Items: [{ Title: "测试", Url: "https://example.org/post", ContentText: "来自全网搜索的真实记录。" }]
            }
          }), { status: 200 });
        }
      }
    );

    // 空查询不耗额度
    assert.deepEqual(await zhihu.globalSearch("   "), []);
    assert.equal(requests.length, 0);

    // 正常调用 + 参数裁剪（Count 最大 20）
    const res1 = await zhihu.globalSearch("考研 找工作 亲身经历", undefined, { count: 99 });
    assert.equal(res1.length, 1);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].pathname, "/api/v1/content/global_search");
    assert.deepEqual(requests[0].params, { Query: "考研 找工作 亲身经历", Count: "20", SearchDB: "all" });
    assert.equal(requests[0].headers.Authorization, `Bearer ${MOCK_SECRET}`);

    // 24h 内同参数命中缓存
    currentMs += 60 * 60 * 1000;
    const res2 = await zhihu.globalSearch("考研 找工作 亲身经历", undefined, { count: 20 });
    assert.deepEqual(res2, res1);
    assert.equal(requests.length, 1);

    // 超过 24h 后重新请求
    currentMs += 24 * 60 * 60 * 1000;
    await zhihu.globalSearch("考研 找工作 亲身经历", undefined, { count: 20 });
    assert.equal(requests.length, 2);

    // globalSearch 遇到 30002：仅标记 globalSearchExhausted，不影响 search 和 zhida
    await assert.rejects(
      () => zhihu.globalSearch("触发额度耗尽"),
      (err) => err instanceof AppError && err.code === "ZHIHU_LIMIT" && err.status === 429
    );
    assert.equal(zhihu.globalSearchExhausted, true);
    assert.equal(zhihu.quotaExhausted, false);
    assert.equal(zhihu.zhidaExhausted, false);

    // 此时站内 search 依然畅通无阻
    const searchItems = await zhihu.search("考研 亲身经历");
    assert.equal(searchItems.length, 1);
    assert.equal(requests.at(-1).pathname, "/api/v1/content/zhihu_search");

    // 跨过 Asia/Shanghai 零点后 globalSearchExhausted 自动恢复
    currentMs += 24 * 60 * 60 * 1000;
    assert.equal(zhihu.globalSearchExhausted, false);
  });

  test("globalSearch CLI 回退调用精确 zhihu-cli search global 参数", async () => {
    const cliCalls = [];
    const zhihu = createZhihu(
      { ZHIHU_CLI_PATH: process.execPath },
      {
        minIntervalMs: 0,
        runCli: async (_bin, args) => {
          cliCalls.push(args);
          return {
            stdout: JSON.stringify({
              Code: 0,
              Data: { Items: [{ Title: "CLI全网结果", Url: "https://example.org/cli", ContentText: "通过 CLI 获取。" }] }
            }),
            stderr: ""
          };
        }
      }
    );
    assert.equal(zhihu.ready, true);
    const items = await zhihu.globalSearch("读博 就业", undefined, { count: 5 });
    assert.equal(items.length, 1);
    assert.deepEqual(cliCalls[0], ["search", "global", "--query", "读博 就业", "--count", "5"]);

    await zhihu.globalSearch("读博 就业", undefined, { count: 8, searchDb: "realtime", filter: 'publish_time>=1700000000' });
    assert.deepEqual(cliCalls[1], [
      "search", "global", "--query", "读博 就业", "--count", "8",
      "--search-db", "realtime", "--filter", "publish_time>=1700000000"
    ]);
  });
});

describe("zhida 知乎直答：HTTP / CLI / 引用过滤 / 30min 缓存 / 额度独立降级", () => {
  test("zhida HTTP 成功解析（无引用 & 带引用/Markdown 链接清洗）与 30 分钟缓存", async () => {
    let currentMs = Date.parse("2026-11-22T02:00:00Z");
    const calls = [];
    const zhihu = createZhihu(
      { ZHIHU_ACCESS_SECRET: MOCK_SECRET },
      {
        now: () => currentMs,
        minIntervalMs: 0,
        fetchImpl: async (url, init) => {
          const body = JSON.parse(init.body);
          calls.push({ url: String(url), method: init.method, headers: init.headers, body });
          if (body.model === "zhida-agent") {
            return new Response(JSON.stringify({
              id: "chatcmpl-agent",
              object: "chat.completion",
              model: "zhida-agent",
              choices: [{
                index: 0,
                message: {
                  role: "assistant",
                  content: "常见出路包括春招就业、调剂和二战，可参考[高校就业指南](https://news.ecust.edu.cn/guide)与[无效脚本](javascript:alert(1))。"
                },
                finish_reason: "stop"
              }],
              references: [
                { title: "知乎考研复盘", url: "https://www.zhihu.com/question/123/answer/456" },
                { title: "内网泄露测试", url: "https://127.0.0.1/secret" },
                { title: "明文HTTP测试", url: "http://example.com/insecure" }
              ]
            }), { status: 200 });
          }
          return new Response(JSON.stringify({
            id: "chatcmpl-fast",
            object: "chat.completion",
            model: "zhida-fast-1p5",
            choices: [{
              index: 0,
              message: { role: "assistant", content: "考研失利后通常有春招求职、调剂、二战与申请境外硕士四条路。" },
              finish_reason: "stop"
            }]
          }), { status: 200 });
        }
      }
    );

    // 默认 zhida-fast-1p5，实测无 citations/references 时返回 references: []
    const r1 = await zhihu.zhida([{ role: "user", content: "  考研失败有哪些出路？ " }]);
    assert.deepEqual(r1, {
      answer: "考研失利后通常有春招求职、调剂、二战与申请境外硕士四条路。",
      references: [],
      model: "zhida-fast-1p5"
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://developer.zhihu.com/v1/chat/completions");
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].body.stream, false);
    assert.equal(calls[0].body.model, "zhida-fast-1p5");

    // 29 分钟内同问题（即使用纯字符串简写传入）命中缓存
    currentMs += 29 * 60 * 1000;
    const r2 = await zhihu.zhida("考研失败有哪些出路？");
    assert.deepEqual(r2, r1);
    assert.equal(calls.length, 1);

    // 超过 30 分钟后重新请求
    currentMs += 2 * 60 * 1000;
    await zhihu.zhida("考研失败有哪些出路？");
    assert.equal(calls.length, 2);

    // 切换模型 zhida-agent 单独缓存，并严格清洗引用中的非法 URL
    const rAgent = await zhihu.zhida("考研失败有哪些出路？", { model: "zhida-agent" });
    assert.equal(rAgent.model, "zhida-agent");
    assert.deepEqual(rAgent.references, [
      { title: "知乎考研复盘", url: "https://www.zhihu.com/question/123/answer/456" },
      { title: "高校就业指南", url: "https://news.ecust.edu.cn/guide" }
    ]);
    assert.equal(calls.length, 3);
  });

  test("zhida 遇到 30002 / OpenAI 额度耗尽只标记 zhidaExhausted，绝不连坐 zhihu_search，且跨零点恢复", async () => {
    let currentMs = Date.parse("2026-11-21T15:58:00Z"); // 23:58 +08:00
    let zhidaCalls = 0;
    let searchCalls = 0;
    const zhihu = createZhihu(
      { ZHIHU_ACCESS_SECRET: MOCK_SECRET },
      {
        now: () => currentMs,
        minIntervalMs: 0,
        fetchImpl: async (url) => {
          if (String(url).includes("/v1/chat/completions")) {
            zhidaCalls++;
            if (zhidaCalls === 1) {
              return new Response(JSON.stringify({ Code: 30002, Message: "quota exceeded" }), { status: 429 });
            }
            return new Response(JSON.stringify({
              model: "zhida-fast-1p5",
              choices: [{ message: { role: "assistant", content: "跨零点后的新回答。" } }]
            }), { status: 200 });
          }
          searchCalls++;
          return new Response(JSON.stringify({ Code: 0, Data: { Items: [] } }), { status: 200 });
        }
      }
    );

    assert.equal(zhihu.zhidaExhausted, false);
    assert.equal(zhihu.quotaExhausted, false);

    // 直答 30002 -> 仅标记 zhidaExhausted，绝不重试，绝不连坐 quotaExhausted
    await assert.rejects(
      () => zhihu.zhida("有人后悔过吗？"),
      (err) => err instanceof AppError && err.code === "ZHIDA_LIMIT" && err.status === 429
    );
    assert.equal(zhidaCalls, 1);
    assert.equal(zhihu.zhidaExhausted, true);
    assert.equal(zhihu.quotaExhausted, false);
    assert.equal(zhihu.globalSearchExhausted, false);

    // 同日再次调 zhida 直接短路不发请求
    await assert.rejects(
      () => zhihu.zhida("另一个问题"),
      (err) => err instanceof AppError && err.code === "ZHIDA_LIMIT" && err.status === 429
    );
    assert.equal(zhidaCalls, 1);

    // 站内搜索与全网搜索仍完全正常
    await zhihu.search("考研 亲身经历");
    await zhihu.globalSearch("考研 就业");
    assert.equal(searchCalls, 2);

    // 跨过 Asia/Shanghai 00:00（2026-11-22 00:05 +08:00）自动恢复
    currentMs = Date.parse("2026-11-21T16:05:00Z");
    assert.equal(zhihu.zhidaExhausted, false);
    const recovered = await zhihu.zhida("另一个问题");
    assert.equal(recovered.answer, "跨零点后的新回答。");
    assert.equal(zhidaCalls, 2);
  });

  test("zhida 瞬时 429/30001 不标记当日耗尽也不重试，401/空内容/非法参数抛结构化 AppError", async () => {
    let calls = 0;
    const zhihu = createZhihu(
      { ZHIHU_ACCESS_SECRET: MOCK_SECRET },
      {
        minIntervalMs: 0,
        fetchImpl: async (_url, init) => {
          calls++;
          const { messages } = JSON.parse(init.body);
          const q = messages[0].content;
          if (q === "rate-limit") {
            return new Response(JSON.stringify({ error: { code: "rate_limit_exceeded", type: "rate_limit_error" } }), { status: 429 });
          }
          if (q === "auth-fail") {
            return new Response(JSON.stringify({ Code: 20001, Message: "unauthorized" }), { status: 401 });
          }
          return new Response(JSON.stringify({ choices: [{ message: { content: "   " } }] }), { status: 200 });
        }
      }
    );

    await assert.rejects(
      () => zhihu.zhida("rate-limit"),
      (err) => err instanceof AppError && err.code === "ZHIDA_LIMIT" && err.status === 429
    );
    assert.equal(calls, 1); // POST 不自动重试
    assert.equal(zhihu.zhidaExhausted, false); // 瞬时限流不标记当日耗尽

    await assert.rejects(
      () => zhihu.zhida("auth-fail"),
      (err) => err instanceof AppError && err.code === "ZHIHU_AUTH" && err.status === 503
    );
    await assert.rejects(
      () => zhihu.zhida("empty-body"),
      (err) => err instanceof AppError && err.code === "ZHIDA_ERROR" && err.status === 502
    );
    await assert.rejects(
      () => zhihu.zhida([]),
      (err) => err instanceof AppError && err.code === "ZHIDA_INVALID" && err.status === 400
    );
    await assert.rejects(
      () => zhihu.zhida("正常问题", { model: "evil;rm -rf" }),
      (err) => err instanceof AppError && err.code === "ZHIDA_INVALID" && err.status === 400
    );
  });

  test("zhida CLI 回退调用精确 zhihu-cli answer 并把多轮 messages 扁平化为 --query", async () => {
    const cliCalls = [];
    const zhihu = createZhihu(
      { ZHIHU_CLI_PATH: process.execPath },
      {
        minIntervalMs: 0,
        runCli: async (_bin, args) => {
          cliCalls.push(args);
          return {
            stdout: JSON.stringify({
              model: "zhida-fast-1p5",
              choices: [{ message: { role: "assistant", content: "CLI 直答返回正文。" } }]
            }),
            stderr: ""
          };
        }
      }
    );

    const res = await zhihu.zhida([
      { role: "system", content: "你在回答考研还是工作的追问。" },
      { role: "user", content: "有人后悔直接工作吗？" }
    ]);
    assert.equal(res.answer, "CLI 直答返回正文。");
    assert.equal(cliCalls.length, 1);
    assert.equal(cliCalls[0][0], "answer"); // 关键：CLI 子命令必须是 answer 而非 zhida
    assert.equal(cliCalls[0][1], "--query");
    assert.match(cliCalls[0][2], /考研还是工作/);
    assert.match(cliCalls[0][2], /有人后悔直接工作吗/);
    assert.deepEqual(cliCalls[0].slice(3), ["--model", "zhida-fast-1p5", "--output", "json", "--timeout", "20s"]);
  });
});

describe("分额度组独立限速、错峰并发提速与 429 自动退避重试", () => {
  test("不同额度组（search / globalSearch / zhida）互不阻塞，同组 search 支持错峰并发而非 1050ms 死串行", async () => {
    let activeSearch = 0;
    let peakSearch = 0;
    const startTimes = {};
    const zhihu = createZhihu(
      { ZHIHU_ACCESS_SECRET: MOCK_SECRET },
      {
        minIntervalMs: 40,
        fetchImpl: async (url) => {
          const target = String(url);
          const now = Date.now();
          if (target.includes("/zhihu_search")) {
            activeSearch++;
            peakSearch = Math.max(peakSearch, activeSearch);
            await new Promise((r) => setTimeout(r, 120));
            activeSearch--;
            return new Response(JSON.stringify({ Code: 0, Data: { Items: [] } }), { status: 200 });
          }
          if (target.includes("/global_search")) {
            startTimes.globalSearch = now;
            await new Promise((r) => setTimeout(r, 80));
            return new Response(JSON.stringify({ Code: 0, Data: { Items: [] } }), { status: 200 });
          }
          startTimes.zhida = now;
          await new Promise((r) => setTimeout(r, 80));
          return new Response(JSON.stringify({
            model: "zhida-fast-1p5",
            choices: [{ message: { role: "assistant", content: "并行直答回复。" } }]
          }), { status: 200 });
        }
      }
    );

    const t0 = Date.now();
    await Promise.all([
      zhihu.search("词1"),
      zhihu.search("词2"),
      zhihu.search("词3"),
      zhihu.globalSearch("全网词"),
      zhihu.zhida("并行问题")
    ]);
    const elapsed = Date.now() - t0;

    // 3 次 search 在 40ms 错峰下应重叠执行（peakSearch >= 2），而不是 3*120 + 80 + 80 = 520ms 串行
    assert.ok(peakSearch >= 2, `期望 search 错峰并发执行，实际峰值并发=${peakSearch}`);
    assert.ok(startTimes.globalSearch - t0 < 80, "globalSearch 不应被 search 阻塞");
    assert.ok(startTimes.zhida - t0 < 80, "zhida 不应被 search 阻塞");
    assert.ok(elapsed < 400, `并行总耗时应显著短于串行耗时，实际=${elapsed}ms`);
  });

  test("幂等 GET 搜索遇 429 / Code 30001 自动退避重试 1 次成功，遇 30002 立即停止不重试", async () => {
    const attempts = new Map();
    const zhihu = createZhihu(
      { ZHIHU_ACCESS_SECRET: MOCK_SECRET },
      {
        minIntervalMs: 0,
        retryDelayMs: 25,
        fetchImpl: async (url) => {
          const parsed = new URL(String(url));
          const q = parsed.searchParams.get("Query");
          const count = (attempts.get(q) ?? 0) + 1;
          attempts.set(q, count);

          if (q === "transient-429" && count === 1) {
            return new Response(JSON.stringify({ Code: 30001, Message: "rate limit" }), { status: 429 });
          }
          if (q === "always-429") {
            return new Response(JSON.stringify({ Code: 30001, Message: "rate limit" }), { status: 429 });
          }
          if (q === "daily-30002") {
            return new Response(JSON.stringify({ Code: 30002, Message: "daily limit" }), { status: 200 });
          }
          return new Response(JSON.stringify({
            Code: 0,
            Data: { Items: [{ Title: "重试成功", Url: "https://www.zhihu.com/answer/1", ContentText: "成功返回。" }] }
          }), { status: 200 });
        }
      }
    );

    // 瞬时 30001 -> 自动重试 1 次成功
    const ok = await zhihu.search("transient-429");
    assert.equal(ok.length, 1);
    assert.equal(attempts.get("transient-429"), 2);
    assert.equal(zhihu.quotaExhausted, false);

    // 连续 30001 -> 最多重试 1 次（总计 2 次）后抛 429，但不标记当日耗尽
    await assert.rejects(
      () => zhihu.search("always-429"),
      (err) => err instanceof AppError && err.code === "ZHIHU_LIMIT" && err.status === 429
    );
    assert.equal(attempts.get("always-429"), 2);
    assert.equal(zhihu.quotaExhausted, false);

    // 日额度 30002 -> 绝不重试（仅 1 次），立即标记 quotaExhausted
    await assert.rejects(
      () => zhihu.search("daily-30002"),
      (err) => err instanceof AppError && err.code === "ZHIHU_LIMIT" && err.status === 429
    );
    assert.equal(attempts.get("daily-30002"), 1);
    assert.equal(zhihu.quotaExhausted, true);
  });

  test("recommend 耗尽 100/天（30002）只标记 questionDiscoveryExhausted，绝不封死 5,000/天 search", async () => {
    const zhihu = createZhihu(
      { ZHIHU_ACCESS_SECRET: MOCK_SECRET },
      {
        minIntervalMs: 0,
        fetchImpl: async (url) => {
          if (String(url).includes("question_recommendations")) {
            return new Response(JSON.stringify({ Code: 30002, Message: "daily limit" }), { status: 200 });
          }
          return new Response(JSON.stringify({ Code: 0, Data: { Items: [] } }), { status: 200 });
        }
      }
    );

    await assert.rejects(
      () => zhihu.recommend("考研 就业"),
      (err) => err instanceof AppError && err.code === "ZHIHU_LIMIT" && err.status === 429
    );
    assert.equal(zhihu.questionDiscoveryExhausted, true);
    assert.equal(zhihu.quotaExhausted, false);
    assert.deepEqual(await zhihu.search("考研 就业"), []);
  });

  test("未配置密钥且无 CLI 时 ready=false，所有能力 cleanly 抛出 503 ZHIHU_AUTH", async () => {
    const zhihu = createZhihu({});
    assert.equal(zhihu.ready, false);
    await assert.rejects(() => zhihu.search("测试"), (e) => e instanceof AppError && e.code === "ZHIHU_AUTH" && e.status === 503);
    await assert.rejects(() => zhihu.globalSearch("测试"), (e) => e instanceof AppError && e.code === "ZHIHU_AUTH" && e.status === 503);
    await assert.rejects(() => zhihu.zhida("测试"), (e) => e instanceof AppError && e.code === "ZHIHU_AUTH" && e.status === 503);
  });

  test("已中止的 AbortSignal 立即短路不发请求；排队期间取消仅中断调用方自身且不泄露并发槽位", async () => {
    let releaseFirst;
    const firstGate = new Promise((r) => { releaseFirst = r; });
    const seenQueries = [];
    const zhihu = createZhihu(
      { ZHIHU_ACCESS_SECRET: MOCK_SECRET },
      {
        minIntervalMs: 0,
        fetchImpl: async (url) => {
          const q = new URL(String(url)).searchParams.get("Query");
          seenQueries.push(q);
          if (q === "slot-1" || q === "slot-2") await firstGate;
          return new Response(JSON.stringify({ Code: 0, Data: { Items: [{ Title: q, Url: "https://www.zhihu.com/answer/1", ContentText: "ok" }] } }), { status: 200 });
        }
      }
    );

    // 调用前已 abort -> 立即抛 AbortError 且零上游调用
    const preAborted = new AbortController();
    preAborted.abort(new DOMException("Already aborted", "AbortError"));
    await assert.rejects(() => zhihu.globalSearch("slot-pre-aborted", preAborted.signal), (err) => err?.name === "AbortError");
    assert.deepEqual(seenQueries, []);

    // globalSearch 最大并发 2：占满 2 个槽位，第 3 个排队并由调用方 A 取消
    const p1 = zhihu.globalSearch("slot-1");
    const p2 = zhihu.globalSearch("slot-2");
    const ac = new AbortController();
    const p3 = zhihu.globalSearch("slot-3-aborted", ac.signal);
    ac.abort(new DOMException("Aborted", "AbortError"));

    await assert.rejects(() => p3, (err) => err?.name === "AbortError");
    releaseFirst();
    await Promise.all([p1, p2]);

    // 槽位完全释放，后续请求立即成功；slot-3-aborted 后台跑完并进入缓存不炸不漏槽
    const p4 = await zhihu.globalSearch("slot-4-ok");
    assert.equal(p4.length, 1);
    const p3Cached = await zhihu.globalSearch("slot-3-aborted");
    assert.equal(p3Cached.length, 1);
    assert.equal(seenQueries.filter((q) => q === "slot-3-aborted").length, 1);
  });

  test("zhida CLI 非零退出（stderr JSON 额度耗尽）与超时（504 ZHIDA_TIMEOUT）不缓存失败且不连坐 search", async () => {
    let cliAttempts = 0;
    const zhihu = createZhihu(
      { ZHIHU_CLI_PATH: process.execPath },
      {
        minIntervalMs: 0,
        runCli: async (_bin, args) => {
          cliAttempts++;
          if (args[2] === "timeout-case") {
            const err = new Error("timed out");
            err.killed = true;
            err.code = "ETIMEDOUT";
            throw err;
          }
          if (args[2] === "quota-case") {
            const err = new Error("exit 4");
            err.stdout = "";
            err.stderr = JSON.stringify({ error: { code: "QUOTA_EXCEEDED", message: "daily quota exceeded" } });
            throw err;
          }
          return {
            stdout: JSON.stringify({
              model: "zhida-fast-1p5",
              choices: [{ message: { role: "assistant", content: "第二次重试成功。" } }]
            }),
            stderr: ""
          };
        }
      }
    );

    // 超时抛 504 ZHIDA_TIMEOUT 且不被 30 分钟缓存污染
    await assert.rejects(
      () => zhihu.zhida("timeout-case"),
      (err) => err instanceof AppError && err.code === "ZHIDA_TIMEOUT" && err.status === 504
    );
    assert.equal(zhihu.zhidaExhausted, false);

    // 再次调用同一问题会重新触发，不会命中失败缓存
    await assert.rejects(
      () => zhihu.zhida("timeout-case"),
      (err) => err instanceof AppError && err.code === "ZHIDA_TIMEOUT" && err.status === 504
    );
    assert.equal(cliAttempts, 2);

    // CLI stderr 报 QUOTA_EXCEEDED -> 只标记 zhidaExhausted，不连坐 quotaExhausted
    await assert.rejects(
      () => zhihu.zhida("quota-case"),
      (err) => err instanceof AppError && err.code === "ZHIDA_LIMIT" && err.status === 429
    );
    assert.equal(zhihu.zhidaExhausted, true);
    assert.equal(zhihu.quotaExhausted, false);
  });
});

describe("并发缓存取消隔离、LRU+先清过期淘汰与 hasCachedZhida", () => {
  test("A/B 并发调同 search 查询：A 中途 abort 不杀死共享上游，B 正常拿到结果且后续命中缓存", async () => {
    let fetchCalls = 0;
    let upstreamSignal = null;
    let releaseUpstream;
    const upstreamGate = new Promise((r) => { releaseUpstream = r; });

    const zhihu = createZhihu(
      { ZHIHU_ACCESS_SECRET: MOCK_SECRET },
      {
        minIntervalMs: 0,
        fetchImpl: async (_url, init) => {
          fetchCalls++;
          upstreamSignal = init.signal;
          await upstreamGate;
          return new Response(JSON.stringify({
            Code: 0,
            Data: { Items: [{ Title: "共享查询", Url: "https://www.zhihu.com/answer/101", ContentText: "来自共享上游的经历。" }] }
          }), { status: 200 });
        }
      }
    );

    const acA = new AbortController();
    const acB = new AbortController();
    const callA = zhihu.search("读博还是工作", acA.signal);
    const callB = zhihu.search("读博还是工作", acB.signal);

    // 等微任务让 fetchImpl 已启动
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(fetchCalls, 1);
    assert.ok(upstreamSignal);
    assert.notEqual(upstreamSignal, acA.signal);

    // A 中途取消：只中断 A，绝不 abort 上游 signal，也不影响 B
    acA.abort(new DOMException("Caller A cancelled", "AbortError"));
    await assert.rejects(() => callA, (err) => err?.name === "AbortError");
    assert.equal(upstreamSignal.aborted, false);

    // 放行共享上游：B 顺利收到完整结果
    releaseUpstream();
    const resultB = await callB;
    assert.equal(resultB.length, 1);
    assert.equal(resultB[0].Title, "共享查询");

    // 后续 C 直接命中缓存，仍只调用过 1 次上游
    const resultC = await zhihu.search("读博还是工作");
    assert.deepEqual(resultC, resultB);
    assert.equal(fetchCalls, 1);
  });

  test("A/B 并发调同 zhida：A 中途 abort/超时不杀死共享直答，B 成功拿到答案且保留缓存", async () => {
    let fetchCalls = 0;
    let upstreamSignal = null;
    let releaseUpstream;
    const upstreamGate = new Promise((r) => { releaseUpstream = r; });

    const zhihu = createZhihu(
      { ZHIHU_ACCESS_SECRET: MOCK_SECRET },
      {
        minIntervalMs: 0,
        fetchImpl: async (_url, init) => {
          fetchCalls++;
          upstreamSignal = init.signal;
          await upstreamGate;
          return new Response(JSON.stringify({
            model: "zhida-fast-1p5",
            choices: [{ message: { role: "assistant", content: "共享直答成功返回的内容。" } }]
          }), { status: 200 });
        }
      }
    );

    const acA = new AbortController();
    const callA = zhihu.zhida("有人后悔转行吗？", { signal: acA.signal });
    const callB = zhihu.zhida([{ role: "user", content: "  有人后悔转行吗？ " }]);

    await new Promise((r) => setTimeout(r, 10));
    assert.equal(fetchCalls, 1);
    assert.equal(zhihu.hasCachedZhida("有人后悔转行吗？"), true);

    acA.abort(new DOMException("Soft timeout", "TimeoutError"));
    await assert.rejects(() => callA, (err) => err?.name === "TimeoutError");
    assert.equal(upstreamSignal.aborted, false);

    releaseUpstream();
    const resB = await callB;
    assert.equal(resB.answer, "共享直答成功返回的内容。");
    assert.equal(zhihu.hasCachedZhida("有人后悔转行吗？"), true);

    const resC = await zhihu.zhida("有人后悔转行吗？");
    assert.deepEqual(resC, resB);
    assert.equal(fetchCalls, 1);
  });

  test("唯一调用方 A 中途 abort 后共享上游最终报错：无未处理拒绝且自动清理失败缓存", async () => {
    let calls = 0;
    let releaseFirst;
    const firstGate = new Promise((r) => { releaseFirst = r; });
    const unhandled = [];
    const onUnhandled = (reason) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    try {
      const zhihu = createZhihu(
        { ZHIHU_ACCESS_SECRET: MOCK_SECRET },
        {
          minIntervalMs: 0,
          fetchImpl: async () => {
            calls++;
            if (calls === 1) {
              await firstGate;
              return new Response(JSON.stringify({ error: { message: "boom" } }), { status: 500 });
            }
            return new Response(JSON.stringify({
              model: "zhida-fast-1p5",
              choices: [{ message: { role: "assistant", content: "恢复后的回答。" } }]
            }), { status: 200 });
          }
        }
      );

      const ac = new AbortController();
      const callA = zhihu.zhida("偶发失败问题", { signal: ac.signal });
      await new Promise((r) => setTimeout(r, 10));
      ac.abort(new DOMException("Cancelled", "AbortError"));
      await assert.rejects(() => callA, (err) => err?.name === "AbortError");

      releaseFirst();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(unhandled.length, 0, "后台共享上游失败不得触发 UnhandledPromiseRejection");
      assert.equal(zhihu.hasCachedZhida("偶发失败问题"), false);

      // 失败项已被清理，后续调用可重新拉取成功
      const res = await zhihu.zhida("偶发失败问题");
      assert.equal(res.answer, "恢复后的回答。");
      assert.equal(calls, 2);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("searchCache 与 zhidaCache 淘汰策略：先清已过期条目，再按 LRU 淘汰并保留热门键", async () => {
    let currentMs = Date.parse("2026-11-23T00:00:00Z");
    const fetchedQueries = [];
    const fetchedZhida = [];

    const zhihu = createZhihu(
      { ZHIHU_ACCESS_SECRET: MOCK_SECRET },
      {
        now: () => currentMs,
        minIntervalMs: 0,
        searchCacheMax: 3,
        zhidaCacheMax: 2,
        fetchImpl: async (url, init) => {
          const target = String(url);
          if (target.includes("/v1/chat/completions")) {
            const q = JSON.parse(init.body).messages[0].content;
            fetchedZhida.push(q);
            return new Response(JSON.stringify({
              model: "zhida-fast-1p5",
              choices: [{ message: { role: "assistant", content: `答:${q}` } }]
            }), { status: 200 });
          }
          const q = new URL(target).searchParams.get("Query");
          fetchedQueries.push(q);
          return new Response(JSON.stringify({
            Code: 0,
            Data: { Items: [{ Title: q, Url: "https://www.zhihu.com/answer/1", ContentText: `内容:${q}` }] }
          }), { status: 200 });
        }
      }
    );

    // 1. searchCache LRU：写入 q1, q2, q3 -> 命中 q1（刷新热度） -> 写入 q4 -> 应踢出 LRU q2 而非 FIFO q1
    await zhihu.search("q1");
    await zhihu.search("q2");
    await zhihu.search("q3");
    await zhihu.search("q1"); // 刷新 q1 为最近使用，当前顺序 [q2, q3, q1]
    await zhihu.search("q4"); // 淘汰 q2，缓存剩余 [q3, q1, q4]

    fetchedQueries.length = 0;
    await zhihu.search("q1"); // 热门键仍在缓存中
    await zhihu.search("q3"); // 仍在缓存中
    assert.deepEqual(fetchedQueries, []);

    await zhihu.search("q2"); // 已被 LRU 淘汰，重新请求（同时淘汰最旧的 q4）
    assert.deepEqual(fetchedQueries, ["q2"]);

    // 2. searchCache 先清已过期再 LRU：
    // 当前缓存有 [q1(t=0), q3(t=0), q2(t=0)]，让 q1/q3/q2 走 12h 后再新写项，然后跨过 24h 验证先清过期
    currentMs += 12 * 60 * 60 * 1000; // t = 12h
    // 先淘汰掉旧的，只留 q1(过期=24h) + freshA(过期=36h) + freshB(过期=36h)
    await zhihu.search("q1"); // 刷新 q1 仍在，expires = 24h
    await zhihu.search("freshA"); // 踢出 q3，expires = 36h
    await zhihu.search("freshB"); // 踢出 q2，expires = 36h
    // 现在缓存内：[q1(exp=24h), freshA(exp=36h), freshB(exp=36h)]；把 freshA/freshB 放到前面更旧？
    // 故意在 t=13h 命中 q1，使 q1 处于 LRU 最新位，而 freshA 处于 LRU 最旧位！
    currentMs += 1 * 60 * 60 * 1000; // t = 13h
    await zhihu.search("q1"); // 顺序变为 [freshA(exp=36h), freshB(exp=36h), q1(exp=24h)]

    // 推进到 t = 25h：q1 已过期，freshA 与 freshB 仍有效！写入 freshC 必须先清过期的 q1，绝不误踢 freshA！
    currentMs += 12 * 60 * 60 * 1000; // t = 25h
    fetchedQueries.length = 0;
    await zhihu.search("freshC");
    await zhihu.search("freshA");
    await zhihu.search("freshB");
    assert.deepEqual(fetchedQueries, ["freshC"]);

    // 3. zhidaCache LRU + hasCachedZhida 只读无副作用（不扰动 LRU 次序）
    await zhihu.zhida("z1");
    await zhihu.zhida("z2");
    assert.equal(zhihu.hasCachedZhida("z1"), true); // 只读查询，不刷新 z1 热度
    await zhihu.zhida("z3"); // 应仍淘汰最久未命中的 z1（证明 hasCachedZhida 无副作用）
    assert.equal(zhihu.hasCachedZhida("z1"), false);
    assert.equal(zhihu.hasCachedZhida("z2"), true);
    assert.equal(zhihu.hasCachedZhida("z3"), true);

    await zhihu.zhida("z2"); // 真正命中缓存，刷新 z2 为最近使用，此时 z3 为 LRU
    await zhihu.zhida("z4"); // 淘汰 z3，保留热门 z2 与新项 z4
    assert.equal(zhihu.hasCachedZhida("z2"), true);
    assert.equal(zhihu.hasCachedZhida("z3"), false);
    assert.equal(zhihu.hasCachedZhida("z4"), true);
    assert.deepEqual(fetchedZhida, ["z1", "z2", "z3", "z4"]);
  });

  test("hasCachedZhida 准确识别命中、归一化等价键、多模型区分、30 分钟过期自动清理与非法输入安全返回 false", async () => {
    let currentMs = Date.parse("2026-11-23T04:00:00Z");
    const zhihu = createZhihu(
      { ZHIHU_ACCESS_SECRET: MOCK_SECRET },
      {
        now: () => currentMs,
        minIntervalMs: 0,
        fetchImpl: async (_url, init) => {
          const { model } = JSON.parse(init.body);
          return new Response(JSON.stringify({
            model,
            choices: [{ message: { role: "assistant", content: `ok-${model}` } }]
          }), { status: 200 });
        }
      }
    );

    // 未缓存 & 非法参数均安全返回 false（绝不抛错）
    assert.equal(zhihu.hasCachedZhida("考研还是找工作？"), false);
    assert.equal(zhihu.hasCachedZhida([]), false);
    assert.equal(zhihu.hasCachedZhida(null), false);
    assert.equal(zhihu.hasCachedZhida([{ role: "system", content: "只有系统消息" }]), false);
    assert.equal(zhihu.hasCachedZhida("考研还是找工作？", "invalid model!"), false);

    // 写入默认模型缓存
    await zhihu.zhida([{ role: "user", content: "  考研还是找工作？  " }]);
    assert.equal(zhihu.hasCachedZhida("考研还是找工作？"), true);
    assert.equal(zhihu.hasCachedZhida([{ role: "user", content: "考研还是找工作？" }]), true);
    assert.equal(zhihu.hasCachedZhida("考研还是找工作？", "zhida-fast-1p5"), true);
    assert.equal(zhihu.hasCachedZhida("考研还是找工作？", { model: "zhida-fast-1p5" }), true);
    assert.equal(zhihu.hasCachedZhida("考研还是找工作？", "zhida-agent"), false);

    // 29 分钟仍在有效期内
    currentMs += 29 * 60 * 1000;
    assert.equal(zhihu.hasCachedZhida("考研还是找工作？"), true);

    // 超过 30 分钟返回 false 并自动清理过期态
    currentMs += 2 * 60 * 1000;
    assert.equal(zhihu.hasCachedZhida("考研还是找工作？"), false);
  });
});
