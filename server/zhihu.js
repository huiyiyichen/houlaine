import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { AppError } from "./errors.js";
import { contentKey, plainExcerpt, zhihuUrl } from "./verify.js";

const runExecFile = promisify(execFile);
const DEVELOPER_ORIGIN = "https://developer.zhihu.com";
const SEARCH_CACHE_TTL_MS = 86_400_000;
const ZHIDA_CACHE_TTL_MS = 1_800_000;
const HOT_LIST_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_HOT_LIST_LIMIT = 30;
const MAX_SEARCH_CACHE_ENTRIES = 500;
const MAX_ZHIDA_CACHE_ENTRIES = 200;
const DEFAULT_RETRY_DELAY_MS = 1200;
const DEFAULT_ZHIDA_MODEL = "zhida-fast-1p5";
const ZHIDA_MODEL_RE = /^zhida-[a-z0-9._-]{1,40}$/i;
const VALID_SEARCH_DBS = new Set(["all", "realtime", "static"]);
const VALID_CHAT_ROLES = new Set(["system", "user", "assistant"]);
const RETRYABLE = Symbol("retryable");

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".lan",
  ".home",
  ".arpa",
  ".localdomain",
  ".corp",
  ".intranet",
  ".private",
  ".test",
  ".invalid"
];

const routes = {
  search: {
    group: "search",
    path: "/api/v1/content/zhihu_search",
    timeoutMs: 8500,
    cliTimeoutMs: 9500,
    cliArgs: ({ Query, Count }) => ["search", "zhihu", "--query", Query, "--count", String(Count)]
  },
  globalSearch: {
    group: "globalSearch",
    path: "/api/v1/content/global_search",
    timeoutMs: 10000,
    cliTimeoutMs: 11500,
    cliArgs: ({ Query, Count, SearchDB, Filter }) => {
      const args = ["search", "global", "--query", Query, "--count", String(Count)];
      if (SearchDB && SearchDB !== "all") args.push("--search-db", SearchDB);
      if (Filter) args.push("--filter", Filter);
      return args;
    }
  },
  recommend: {
    group: "questionDiscovery",
    path: "/api/v1/user/question_recommendations",
    timeoutMs: 8500,
    cliTimeoutMs: 9500,
    cliArgs: ({ Query, Count }) => ["question", "recommend", "--query", Query, "--count", String(Count)]
  },
  answers: {
    group: "questionDiscovery",
    path: "/api/v1/content/question_answers",
    timeoutMs: 8500,
    cliTimeoutMs: 9500,
    cliArgs: ({ QuestionUrl, Limit }) => ["question", "answers", "--question-url", QuestionUrl, "--limit", String(Limit)]
  },
  hotList: {
    group: "hotList",
    path: "/api/v1/content/hot_list",
    timeoutMs: 8500,
    cliTimeoutMs: 8500,
    cliArgs: ({ Limit }) => Limit === undefined ? ["hot", "list"] : ["hot", "list", "--limit", String(Limit)],
    readItems: readHotList
  }
};

const shanghaiDayFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", dateStyle: "short" });
const shanghaiYearFormatter = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Shanghai", year: "numeric" });

const shanghaiDay = (ms = Date.now()) => shanghaiDayFormatter.format(ms);

export function shanghaiYear(timestampSeconds, nowMs = Date.now()) {
  const timestamp = Number(timestampSeconds);
  if (!Number.isFinite(timestamp) || timestamp <= 0) return null;
  const year = Number(shanghaiYearFormatter.format(timestamp * 1000));
  const maxYear = Number(shanghaiYearFormatter.format(nowMs)) + 1;
  return Number.isInteger(year) && year >= 2000 && year <= maxYear ? year : null;
}

export function safePublicWebUrl(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(trimmed)) return null;
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  const rawHost = url.hostname.toLowerCase();
  if (!rawHost || rawHost.startsWith("[") || rawHost.includes(":")) return null;
  const host = rawHost.replace(/\.+$/, "");
  if (!host || host === "localhost" || !host.includes(".")) return null;
  if (isIP(host) !== 0) return null;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return null;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host)) {
    return null;
  }
  return url.href;
}

function isZhihuHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/\.+$/, "");
  return host === "zhihu.com" || host.endsWith(".zhihu.com");
}

function siteNameFromUrl(validUrl) {
  const host = new URL(validUrl).hostname.toLowerCase().replace(/\.+$/, "");
  if (isZhihuHost(host)) return "知乎";
  return host.replace(/^www\./, "");
}

function webContentKey(validUrl) {
  const url = new URL(validUrl);
  const pathname = url.pathname.replace(/\/+$/, "");
  return `web:${url.origin}${pathname}${url.search}`;
}

function clampInt(value, fallback, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(num)));
}

function resolveSearchArgs(signalOrOptions, maybeOptions) {
  if (
    signalOrOptions &&
    typeof signalOrOptions === "object" &&
    !(signalOrOptions instanceof AbortSignal) &&
    !("aborted" in signalOrOptions)
  ) {
    return { signal: signalOrOptions.signal, options: signalOrOptions };
  }
  return { signal: signalOrOptions, options: maybeOptions ?? {} };
}

function parseJsonOutput(stdout, stderr = "") {
  for (const raw of [stdout, stderr]) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    try {
      const parsed = JSON.parse(raw.trim());
      if (parsed && typeof parsed === "object") return parsed;
    } catch {}
  }
  return null;
}

const quotaExhaustedError = () =>
  new AppError("ZHIHU_LIMIT", "今天问路的人太多了，先看看这几个准备好的路口。", 429);

const globalSearchExhaustedError = () =>
  new AppError("ZHIHU_LIMIT", "今天的全网搜索额度已用完，请稍后再试。", 429);

const questionDiscoveryExhaustedError = () =>
  new AppError("ZHIHU_LIMIT", "今天的问题发现额度已用完，请稍后再试。", 429);

const zhidaExhaustedError = () =>
  new AppError("ZHIDA_LIMIT", "今天的知乎直答额度已用完，看山会改用知乎与全网检索继续回答。", 429);

const hotListExhaustedError = () =>
  new AppError("ZHIHU_LIMIT", "今天的知乎热榜额度已用完，请稍后再试。", 429);

function readHotList(data) {
  const items = [data?.Items, data?.List, data?.items, data?.list, data].find(Array.isArray);
  return items?.filter((item) => item && typeof item === "object" && !Array.isArray(item)).map((item) => {
    const target = item.Target ?? item.target;
    const rawUrl = item.Url ?? item.url ?? item.QuestionUrl ?? item.Link ?? item.link ?? target?.Url ?? target?.url;
    return {
      ...item,
      title: plainExcerpt(item.Title ?? item.title ?? item.QuestionTitle ?? target?.Title ?? target?.title),
      url: zhihuUrl(rawUrl, "question") ?? zhihuUrl(rawUrl),
      excerpt: plainExcerpt(item.ContentText ?? item.Excerpt ?? item.excerpt ?? item.Summary ?? item.summary ??
        item.Description ?? item.Content ?? target?.Excerpt ?? target?.excerpt),
      heat: item.Heat ?? item.heat ?? item.HotValue ?? item.HotScore ?? item.Hotness ?? item.HeatText ??
        item.DetailText ?? item.detail_text ?? null
    };
  });
}

function interpretItems(
  reply,
  httpStatus = 200,
  { onQuotaExhausted, exhaustedError, readItems = (data) => data?.Items }
) {
  const code = reply?.Code ?? reply?.code;
  const cliCode = String(reply?.error?.code ?? "");
  if (code === 30002 || /QUOTA_EXCEEDED|DAILY_QUOTA/i.test(cliCode)) {
    onQuotaExhausted();
    throw exhaustedError();
  }
  if (httpStatus === 429 || code === 30001 || /QUOTA|RATE_LIMIT/i.test(cliCode)) {
    const err = new AppError("ZHIHU_LIMIT", "知乎接口暂时限流，可以先看看准备好的路口。", 429);
    err[RETRYABLE] = true;
    throw err;
  }
  if (httpStatus === 401 || httpStatus === 403 || code === 20001 || /AUTH|UNAUTHORIZED|FORBIDDEN/i.test(cliCode)) {
    throw new AppError("ZHIHU_AUTH", "知乎数据连接暂不可用，可以先看看准备好的路口。", 503);
  }
  const items = code === 0 && httpStatus < 400 ? readItems(reply?.Data ?? reply?.data) : null;
  if (!Array.isArray(items)) {
    throw new AppError("ZHIHU_ERROR", "知乎暂时没返回结果，请稍后再试。", 502);
  }
  return items;
}

function tryNormalizeZhidaMessages(messages) {
  const rawList = typeof messages === "string"
    ? [{ role: "user", content: messages }]
    : (Array.isArray(messages) ? messages : []);
  const normalized = [];
  for (const entry of rawList) {
    if (!entry || typeof entry !== "object") continue;
    const role = typeof entry.role === "string" ? entry.role.trim().toLowerCase() : "";
    const content = typeof entry.content === "string" ? entry.content.trim() : "";
    if (!VALID_CHAT_ROLES.has(role) || !content) continue;
    normalized.push({ role, content });
  }
  if (!normalized.length || !normalized.some((item) => item.role === "user")) return null;
  return normalized;
}

function normalizeZhidaMessages(messages) {
  const normalized = tryNormalizeZhidaMessages(messages);
  if (!normalized) {
    throw new AppError("ZHIDA_INVALID", "请先输入想向知乎直答咨询的问题。", 400);
  }
  return normalized;
}

function flattenMessagesForCli(messages) {
  if (messages.length === 1) return messages[0].content;
  const roleLabel = { system: "背景说明", user: "提问", assistant: "前文回答" };
  return messages.map(({ role, content }) => `${roleLabel[role] ?? role}：${content}`).join("\n\n");
}

function extractZhidaReferences(payload, answer) {
  const byUrl = new Map();
  const addRef = (rawUrl, rawTitle = "") => {
    const url = safePublicWebUrl(rawUrl);
    if (!url) return;
    const fallbackTitle = siteNameFromUrl(url);
    const cleanedTitle = plainExcerpt(rawTitle);
    const title = cleanedTitle || fallbackTitle;
    const existing = byUrl.get(url);
    if (!existing || (existing.title === fallbackTitle && cleanedTitle)) {
      byUrl.set(url, { title, url });
    }
  };

  const lists = [
    payload?.references,
    payload?.citations,
    payload?.choices?.[0]?.message?.references,
    payload?.choices?.[0]?.message?.citations,
    payload?.choices?.[0]?.references,
    payload?.choices?.[0]?.citations
  ];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === "string") {
        addRef(item);
      } else if (item && typeof item === "object") {
        addRef(
          item.url ?? item.Url ?? item.link ?? item.Link ?? item.href,
          item.title ?? item.Title ?? item.name ?? item.Name ?? ""
        );
      }
    }
  }

  if (typeof answer === "string" && answer.includes("https://")) {
    for (const match of answer.matchAll(/\[([^\]\r\n]{1,160})\]\((https:\/\/[^\s<>()]+)\)/g)) {
      addRef(match[2], match[1]);
    }
  }

  return [...byUrl.values()];
}

function interpretZhida(reply, httpStatus, requestedModel, onZhidaExhausted) {
  const code = reply?.Code ?? reply?.code;
  const errObj = reply?.error && typeof reply.error === "object" ? reply.error : null;
  const errCode = String(errObj?.code ?? "");
  const errType = String(errObj?.type ?? "");
  const errMsg = String(reply?.Message ?? reply?.message ?? errObj?.message ?? "");

  const isDailyQuota =
    code === 30002 ||
    errCode === "30002" ||
    /QUOTA_EXCEEDED|DAILY_QUOTA|INSUFFICIENT_QUOTA/i.test(errCode) ||
    /QUOTA/i.test(errType) ||
    /(?:^|\D)30002(?:\D|$)|quota\s*exceeded|额度已用完|配额已用完/i.test(errMsg);
  if (isDailyQuota) {
    onZhidaExhausted();
    throw zhidaExhaustedError();
  }

  const isRateLimit =
    httpStatus === 429 ||
    code === 30001 ||
    errCode === "30001" ||
    /RATE_LIMIT/i.test(errCode) ||
    /RATE_LIMIT/i.test(errType);
  if (isRateLimit) {
    throw new AppError("ZHIDA_LIMIT", "知乎直答暂时限流，请稍后再试。", 429);
  }

  const isAuth =
    httpStatus === 401 ||
    httpStatus === 403 ||
    code === 20001 ||
    errCode === "20001" ||
    /AUTH|UNAUTHORIZED|FORBIDDEN|PERMISSION/i.test(errCode) ||
    /AUTH|PERMISSION/i.test(errType);
  if (isAuth) {
    throw new AppError("ZHIHU_AUTH", "知乎直答暂不可用。", 503);
  }

  if (httpStatus >= 400 || !reply || typeof reply !== "object" || errObj || (code !== undefined && code !== 0)) {
    throw new AppError("ZHIDA_ERROR", "知乎直答暂时没返回结果，请稍后再试。", 502);
  }

  const data = code === 0 && reply.Data && typeof reply.Data === "object" ? reply.Data : reply;
  const rawAnswer =
    data?.choices?.[0]?.message?.content ??
    data?.choices?.[0]?.text ??
    data?.answer ??
    data?.content ??
    "";
  const answer = typeof rawAnswer === "string" ? rawAnswer.trim() : "";
  if (!answer) {
    throw new AppError("ZHIDA_ERROR", "知乎直答暂时没返回有效回答，请稍后再试。", 502);
  }

  const model = typeof data?.model === "string" && data.model.trim() ? data.model.trim() : requestedModel;
  const references = extractZhidaReferences(data, answer);
  return { answer, references, model };
}

function createGroupLimiter({ minIntervalMs = 350, maxConcurrent = 2, now = () => Date.now() } = {}) {
  let active = 0;
  const waiters = [];
  let dispatchGate = Promise.resolve();
  let lastDispatch = -Infinity;

  function acquireSlot(signal) {
    signal?.throwIfAborted();
    if (active < maxConcurrent) {
      active++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, signal, onAbort: null };
      if (signal) {
        entry.onAbort = () => {
          const idx = waiters.indexOf(entry);
          if (idx !== -1) waiters.splice(idx, 1);
          reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        };
        signal.addEventListener("abort", entry.onAbort, { once: true });
      }
      waiters.push(entry);
    });
  }

  function releaseSlot() {
    while (waiters.length) {
      const next = waiters.shift();
      if (next.onAbort && next.signal) next.signal.removeEventListener("abort", next.onAbort);
      if (next.signal?.aborted) continue;
      next.resolve();
      return;
    }
    active = Math.max(0, active - 1);
  }

  function waitPacing(signal) {
    const turn = dispatchGate.then(async () => {
      signal?.throwIfAborted();
      if (minIntervalMs > 0 && Number.isFinite(lastDispatch)) {
        const waitMs = Math.max(0, minIntervalMs - (now() - lastDispatch));
        if (waitMs > 0) await delay(waitMs, undefined, signal ? { signal } : undefined);
      }
      signal?.throwIfAborted();
      lastDispatch = now();
    });
    dispatchGate = turn.catch(() => {});
    return turn;
  }

  async function run(fn, signal) {
    await acquireSlot(signal);
    try {
      await waitPacing(signal);
      return await fn();
    } finally {
      releaseSlot();
    }
  }

  return { run };
}

function createUpstreamTimeout(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException("The operation timed out", "TimeoutError"));
  }, ms);
  timer.unref?.();
  return {
    signal: controller.signal,
    clear: () => clearTimeout(timer)
  };
}

function awaitWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

function createTtlLruCache({ maxEntries, now }) {
  const map = new Map();

  function get(key) {
    const entry = map.get(key);
    if (!entry) return undefined;
    if (entry.expires <= now()) {
      map.delete(key);
      return undefined;
    }
    map.delete(key);
    map.set(key, entry);
    return entry;
  }

  function hasValid(key) {
    const entry = map.get(key);
    if (!entry) return false;
    if (entry.expires <= now()) {
      map.delete(key);
      return false;
    }
    return true;
  }

  function set(key, entry) {
    if (map.has(key)) map.delete(key);
    if (map.size >= maxEntries) {
      const current = now();
      for (const [candidateKey, candidateEntry] of map) {
        if (candidateEntry.expires <= current) map.delete(candidateKey);
      }
      while (map.size >= maxEntries) {
        const oldestKey = map.keys().next().value;
        if (oldestKey === undefined) break;
        map.delete(oldestKey);
      }
    }
    map.set(key, entry);
  }

  function deleteIfSame(key, entry) {
    if (map.get(key) === entry) map.delete(key);
  }

  return { get, hasValid, set, deleteIfSame };
}

function resolveZhidaModelArg(modelOrOptions) {
  const raw = modelOrOptions && typeof modelOrOptions === "object"
    ? modelOrOptions.model
    : modelOrOptions;
  return typeof raw === "string" && raw.trim() ? raw.trim() : DEFAULT_ZHIDA_MODEL;
}

function buildZhidaKey(messages, modelOrOptions) {
  const resolvedModel = resolveZhidaModelArg(modelOrOptions);
  if (!ZHIDA_MODEL_RE.test(resolvedModel)) return null;
  const normalized = tryNormalizeZhidaMessages(messages);
  if (!normalized) return null;
  return JSON.stringify([resolvedModel, normalized]);
}

export function createZhihu(
  env = process.env,
  {
    fetchImpl = fetch,
    now = () => Date.now(),
    runCli = runExecFile,
    minIntervalMs,
    retryDelayMs = DEFAULT_RETRY_DELAY_MS,
    searchCacheMax = MAX_SEARCH_CACHE_ENTRIES,
    zhidaCacheMax = MAX_ZHIDA_CACHE_ENTRIES
  } = {}
) {
  const secret = env.ZHIHU_ACCESS_SECRET?.trim();
  const cliHome = env.ZHIHU_CLI_HOME || (env.LOCALAPPDATA && join(env.LOCALAPPDATA, "ZhihuCLI"));
  const cli = env.ZHIHU_CLI_PATH || (process.platform === "win32" && cliHome && join(cliHome, "current", "zhihu-cli.exe"));
  const cliReady = Boolean(cli && existsSync(cli));
  const ready = Boolean(secret || cliReady);

  const searchCache = createTtlLruCache({
    maxEntries: clampInt(searchCacheMax, MAX_SEARCH_CACHE_ENTRIES, 1, 5000),
    now
  });
  const zhidaCache = createTtlLruCache({
    maxEntries: clampInt(zhidaCacheMax, MAX_ZHIDA_CACHE_ENTRIES, 1, 2000),
    now
  });
  const hotListCache = createTtlLruCache({ maxEntries: MAX_HOT_LIST_LIMIT + 1, now });

  const createQuotaGroup = ({ defaultIntervalMs, maxConcurrent, exhaustedError }) => {
    let exhaustedDay = null;
    const interval = typeof minIntervalMs === "number" ? Math.max(0, minIntervalMs) : defaultIntervalMs;
    return {
      limiter: createGroupLimiter({ minIntervalMs: interval, maxConcurrent, now }),
      isExhausted: () => exhaustedDay !== null && exhaustedDay === shanghaiDay(now()),
      markExhausted: () => { exhaustedDay = shanghaiDay(now()); },
      exhaustedError
    };
  };

  const groups = {
    search: createQuotaGroup({ defaultIntervalMs: 350, maxConcurrent: 3, exhaustedError: quotaExhaustedError }),
    globalSearch: createQuotaGroup({ defaultIntervalMs: 350, maxConcurrent: 2, exhaustedError: globalSearchExhaustedError }),
    questionDiscovery: createQuotaGroup({ defaultIntervalMs: 450, maxConcurrent: 2, exhaustedError: questionDiscoveryExhaustedError }),
    zhida: createQuotaGroup({ defaultIntervalMs: 400, maxConcurrent: 2, exhaustedError: zhidaExhaustedError }),
    hotList: createQuotaGroup({ defaultIntervalMs: 450, maxConcurrent: 1, exhaustedError: hotListExhaustedError })
  };

  async function fetchItems(routeName, params, upstreamSignal, group) {
    const spec = routes[routeName];
    const parseReply = (reply, status) => interpretItems(reply, status, {
      onQuotaExhausted: group.markExhausted,
      exhaustedError: group.exhaustedError,
      readItems: spec.readItems
    });
    if (secret) {
      const url = new URL(spec.path, DEVELOPER_ORIGIN);
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
      }
      const attemptTimeout = createUpstreamTimeout(spec.timeoutMs);
      try {
        const response = await fetchImpl(url, {
          redirect: "error",
          headers: {
            Authorization: "Bearer " + secret,
            "X-Request-Timestamp": String(Math.floor(now() / 1000)),
            "Content-Type": "application/json"
          },
          signal: upstreamSignal ? AbortSignal.any([upstreamSignal, attemptTimeout.signal]) : attemptTimeout.signal
        });
        return parseReply(await response.json().catch(() => null), response.status);
      } finally {
        attemptTimeout.clear();
      }
    }

    let stdout = "";
    let stderr = "";
    try {
      const res = await runCli(cli, spec.cliArgs(params), {
        windowsHide: true,
        timeout: spec.cliTimeoutMs,
        maxBuffer: 3 * 1024 * 1024,
        signal: upstreamSignal
      });
      stdout = res?.stdout ?? "";
      stderr = res?.stderr ?? "";
    } catch (error) {
      if (upstreamSignal?.aborted) throw error;
      stdout = error?.stdout ?? "";
      stderr = error?.stderr ?? "";
    }
    return parseReply(parseJsonOutput(stdout, stderr), 200);
  }

  async function request(routeName, params, signal) {
    signal?.throwIfAborted();
    if (!ready) throw new AppError("ZHIHU_AUTH", "实时问路正在等待知乎数据连接。", 503);
    const spec = routes[routeName];
    const group = groups[spec.group];
    const key = JSON.stringify([routeName, params]);
    const cache = routeName === "hotList" ? hotListCache : searchCache;
    const ttl = routeName === "hotList" ? HOT_LIST_CACHE_TTL_MS : SEARCH_CACHE_TTL_MS;
    const old = cache.get(key);
    if (old) return awaitWithSignal(old.promise, signal);
    if (group.isExhausted()) throw group.exhaustedError();

    const entry = { expires: now() + ttl, promise: null };
    const overallTimeoutMs = Math.max(spec.timeoutMs, spec.cliTimeoutMs) * 2 + Math.max(0, retryDelayMs) + 5000;
    const execute = async () => {
      const upstream = createUpstreamTimeout(overallTimeoutMs);
      try {
        const attempt = () => group.limiter.run(async () => {
          if (group.isExhausted()) throw group.exhaustedError();
          return fetchItems(routeName, params, upstream.signal, group);
        }, upstream.signal);

        try {
          return await attempt();
        } catch (error) {
          if (!error?.[RETRYABLE] || upstream.signal.aborted || group.isExhausted()) throw error;
          if (retryDelayMs > 0) await delay(retryDelayMs, undefined, { signal: upstream.signal });
          if (group.isExhausted()) throw group.exhaustedError();
          return await attempt();
        }
      } finally {
        upstream.clear();
      }
    };

    const pending = execute().catch((error) => {
      cache.deleteIfSame(key, entry);
      if (error instanceof AppError) throw error;
      throw new AppError("ZHIHU_ERROR", "知乎数据连接超时或暂时不可用。", 502);
    });
    pending.catch(() => {});
    entry.promise = pending;
    cache.set(key, entry);

    return awaitWithSignal(pending, signal);
  }

  async function fetchZhida(messages, model, upstreamSignal, timeoutMs) {
    const group = groups.zhida;

    if (secret) {
      const url = new URL("/v1/chat/completions", DEVELOPER_ORIGIN);
      const attemptTimeout = createUpstreamTimeout(timeoutMs);
      try {
        const response = await fetchImpl(url, {
          method: "POST",
          redirect: "error",
          headers: {
            Authorization: "Bearer " + secret,
            "X-Request-Timestamp": String(Math.floor(now() / 1000)),
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ model, messages, stream: false }),
          signal: upstreamSignal ? AbortSignal.any([upstreamSignal, attemptTimeout.signal]) : attemptTimeout.signal
        });
        const reply = await response.json().catch(() => null);
        return interpretZhida(reply, response.status, model, group.markExhausted);
      } catch (error) {
        if (error instanceof AppError) throw error;
        if (attemptTimeout.signal.aborted || upstreamSignal?.aborted || error?.name === "TimeoutError") {
          throw new AppError("ZHIDA_TIMEOUT", "知乎直答响应超时，请稍后再试。", 504);
        }
        throw new AppError("ZHIDA_ERROR", "知乎直答连接暂时不可用。", 502);
      } finally {
        attemptTimeout.clear();
      }
    }

    const args = [
      "answer",
      "--query", flattenMessagesForCli(messages),
      "--model", model,
      "--output", "json",
      "--timeout", `${Math.ceil(timeoutMs / 1000)}s`
    ];
    let stdout = "";
    let stderr = "";
    try {
      const res = await runCli(cli, args, {
        windowsHide: true,
        timeout: timeoutMs + 2000,
        maxBuffer: 3 * 1024 * 1024,
        signal: upstreamSignal
      });
      stdout = res?.stdout ?? "";
      stderr = res?.stderr ?? "";
    } catch (error) {
      if (upstreamSignal?.aborted || error?.killed || error?.code === "ETIMEDOUT" || error?.name === "TimeoutError") {
        throw new AppError("ZHIDA_TIMEOUT", "知乎直答响应超时，请稍后再试。", 504);
      }
      stdout = error?.stdout ?? "";
      stderr = error?.stderr ?? "";
    }
    return interpretZhida(parseJsonOutput(stdout, stderr), 200, model, group.markExhausted);
  }

  async function zhida(messages, { model = DEFAULT_ZHIDA_MODEL, signal } = {}) {
    signal?.throwIfAborted();
    if (!ready) throw new AppError("ZHIHU_AUTH", "知乎直答暂不可用。", 503);
    const resolvedModel = typeof model === "string" && model.trim() ? model.trim() : DEFAULT_ZHIDA_MODEL;
    if (!ZHIDA_MODEL_RE.test(resolvedModel)) {
      throw new AppError("ZHIDA_INVALID", "不支持的知乎直答模型档位。", 400);
    }
    const normalizedMessages = normalizeZhidaMessages(messages);
    const key = JSON.stringify([resolvedModel, normalizedMessages]);
    const old = zhidaCache.get(key);
    if (old) return awaitWithSignal(old.promise, signal);

    const group = groups.zhida;
    if (group.isExhausted()) throw group.exhaustedError();

    const timeoutMs = resolvedModel === "zhida-fast-1p5" ? 20000 : 35000;
    const entry = { expires: now() + ZHIDA_CACHE_TTL_MS, promise: null };
    const execute = async () => {
      const upstream = createUpstreamTimeout(timeoutMs + 5000);
      try {
        return await group.limiter.run(async () => {
          if (group.isExhausted()) throw group.exhaustedError();
          return fetchZhida(normalizedMessages, resolvedModel, upstream.signal, timeoutMs);
        }, upstream.signal);
      } finally {
        upstream.clear();
      }
    };

    const pending = execute().catch((error) => {
      zhidaCache.deleteIfSame(key, entry);
      if (error instanceof AppError) throw error;
      if (error?.name === "TimeoutError") {
        throw new AppError("ZHIDA_TIMEOUT", "知乎直答响应超时，请稍后再试。", 504);
      }
      throw new AppError("ZHIDA_ERROR", "知乎直答连接超时或暂时不可用。", 502);
    });
    pending.catch(() => {});
    entry.promise = pending;
    zhidaCache.set(key, entry);

    return awaitWithSignal(pending, signal);
  }

  function hasCachedZhida(messages, model = DEFAULT_ZHIDA_MODEL) {
    const key = buildZhidaKey(messages, model);
    if (!key) return false;
    return zhidaCache.hasValid(key);
  }

  return {
    ready,
    get quotaExhausted() {
      return groups.search.isExhausted();
    },
    get globalSearchExhausted() {
      return groups.globalSearch.isExhausted();
    },
    get questionDiscoveryExhausted() {
      return groups.questionDiscovery.isExhausted();
    },
    get zhidaExhausted() {
      return groups.zhida.isExhausted();
    },
    get hotListExhausted() {
      return groups.hotList.isExhausted();
    },
    hasCachedZhida,
    search: (query, signalOrOptions, maybeOptions) => {
      const { signal, options } = resolveSearchArgs(signalOrOptions, maybeOptions);
      const count = clampInt(options.count, 10, 1, 10);
      return request("search", { Query: query, Count: count }, signal);
    },
    globalSearch: (query, signalOrOptions, maybeOptions) => {
      const { signal, options } = resolveSearchArgs(signalOrOptions, maybeOptions);
      const trimmed = typeof query === "string" ? query.trim() : "";
      if (!trimmed) return Promise.resolve([]);
      const count = clampInt(options.count, 10, 1, 20);
      const searchDb = VALID_SEARCH_DBS.has(options.searchDb) ? options.searchDb : "all";
      const params = { Query: trimmed, Count: count, SearchDB: searchDb };
      if (typeof options.filter === "string" && options.filter.trim()) {
        params.Filter = options.filter.trim();
      }
      return request("globalSearch", params, signal);
    },
    recommend: (query, signalOrOptions, maybeOptions) => {
      const { signal, options } = resolveSearchArgs(signalOrOptions, maybeOptions);
      const count = clampInt(options.count, 2, 1, 20);
      return request("recommend", { Query: query, Count: count }, signal);
    },
    answers: (url, signalOrOptions, maybeOptions) => {
      const { signal, options } = resolveSearchArgs(signalOrOptions, maybeOptions);
      const limit = clampInt(options.limit, 20, 1, 50);
      return request("answers", { QuestionUrl: url, Limit: limit }, signal);
    },
    hotList: (signalOrOptions, maybeOptions) => {
      const { signal, options } = resolveSearchArgs(signalOrOptions, maybeOptions);
      const limit = options.limit ?? options.Limit;
      const params = limit == null ? {} : { Limit: clampInt(limit, MAX_HOT_LIST_LIMIT, 1, MAX_HOT_LIST_LIMIT) };
      return request("hotList", params, signal);
    },
    zhida
  };
}

function numericId(value) {
  if (typeof value === "string" && /^\d+$/.test(value)) return value;
  return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
}

export function normalizeSources(items, nowMs = Date.now()) {
  const sources = new Map();
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    let url = zhihuUrl(item.Url) ?? zhihuUrl(item.AnswerUrl);
    if (!url) {
      const questionId = numericId(item.QuestionId ?? item.QuestionID);
      const answerId = numericId(item.AnswerId ?? item.AnswerID ?? item.ContentToken);
      if (questionId && answerId) url = `https://www.zhihu.com/question/${questionId}/answer/${answerId}`;
    }
    const excerpt = plainExcerpt(item.ContentText) || plainExcerpt(item.Excerpt) || plainExcerpt(item.Content) || plainExcerpt(item.Summary);
    if (!url || !excerpt) continue;
    const key = contentKey(url);
    const source = {
      key,
      url,
      excerpt,
      year: shanghaiYear(item.EditTime, nowMs),
      title: plainExcerpt(item.Title) || plainExcerpt(item.QuestionTitle),
      handle: typeof item.AuthorSignature === "string" ? item.AuthorSignature : "",
      author: plainExcerpt(item.AuthorName) || plainExcerpt(item.Author?.Name) || "知乎用户",
      badge: plainExcerpt(item.AuthorBadgeText),
      votes: Number.isSafeInteger(item.VoteUpCount) && item.VoteUpCount >= 0 ? item.VoteUpCount : null
    };
    if (!sources.has(key) || sources.get(key).excerpt.length < excerpt.length) sources.set(key, source);
  }
  return [...sources.values()];
}

function normalizeWebYear(rawTime, nowMs) {
  if (rawTime === undefined || rawTime === null || rawTime === "") return null;
  const num = Number(rawTime);
  if (Number.isFinite(num) && num > 0) {
    return shanghaiYear(num > 1e11 ? Math.floor(num / 1000) : num, nowMs);
  }
  if (typeof rawTime === "string") {
    const parsed = Date.parse(rawTime);
    if (Number.isFinite(parsed) && parsed > 0) {
      return shanghaiYear(Math.floor(parsed / 1000), nowMs);
    }
  }
  return null;
}

export function normalizeWebSources(items, nowMs = Date.now()) {
  if (!Array.isArray(items)) return [];
  const sources = new Map();
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const url = safePublicWebUrl(item.Url ?? item.url);
    const excerpt = plainExcerpt(item.ContentText ?? item.content_text ?? item.Summary ?? item.summary ?? "");
    if (!url || !excerpt) continue;

    const strictZhihuUrl = zhihuUrl(url);
    const host = new URL(url).hostname;
    const zhihuHost = isZhihuHost(host);
    const key = strictZhihuUrl ? contentKey(strictZhihuUrl) : webContentKey(url);
    const site = plainExcerpt(item.SiteName ?? item.site_name ?? item.Site ?? "") || siteNameFromUrl(url);
    const rawTitle = plainExcerpt(item.Title ?? item.title ?? "");
    const title = zhihuHost ? (rawTitle.replace(/\s*[-－|]\s*知乎$/u, "").trim() || rawTitle) : rawTitle;
    const author = plainExcerpt(item.AuthorName ?? item.author_name ?? "") || (zhihuHost ? "知乎用户" : site);

    const source = {
      key,
      kind: zhihuHost ? "zhihu" : "web",
      url,
      title,
      site,
      excerpt,
      year: normalizeWebYear(item.EditTime ?? item.edit_time ?? item.PublishTime ?? item.publish_time, nowMs),
      author,
      handle: typeof item.AuthorSignature === "string" ? item.AuthorSignature : "",
      badge: plainExcerpt(item.AuthorBadgeText ?? ""),
      votes: Number.isSafeInteger(item.VoteUpCount) && item.VoteUpCount >= 0 ? item.VoteUpCount : null,
      isZhihu: zhihuHost,
      isZhihuContent: Boolean(strictZhihuUrl)
    };
    if (!sources.has(key) || sources.get(key).excerpt.length < excerpt.length) sources.set(key, source);
  }
  return [...sources.values()];
}
