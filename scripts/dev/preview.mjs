// 开发专用离线预览：不读 .env，不借用本机知乎 CLI，所有知乎和模型调用一律失败。
// 用法：node scripts/dev/preview.mjs   （PORT 默认 5188）
import { readFileSync } from "node:fs";
import { createAuth } from "../../server/auth.js";
import { createApp } from "../../server/index.js";
import { loadPrepared } from "../../server/prepared.js";
import { stageNames, undatedStageName } from "../../server/presets.js";
import { plainExcerpt } from "../../server/verify.js";
import { applyPhdFixture, applyStageFallback } from "./tree-spec-phd.mjs";

const excerptsOf = (id) => new Map(
  JSON.parse(readFileSync(new URL(`../../cache/crossroads/${id}.json`, import.meta.url), "utf8"))
    .sources.map((s) => [String(s.Url).split("?")[0], plainExcerpt(s.ContentText)])
);

const { prepared, opening } = await loadPrepared();
prepared.set("phd", applyPhdFixture(prepared.get("phd"), excerptsOf("phd")));
for (const id of ["city", "exam"]) prepared.set(id, applyStageFallback(prepared.get(id), stageNames, undatedStageName));

const blocked = (name) => async () => {
  console.log("[离线预览拦下外部调用] " + name);
  throw new Error("离线预览：外部调用已禁用");
};
const zhihu = {
  ready: true, quotaExhausted: false, zhidaExhausted: false, globalSearchExhausted: false,
  questionDiscoveryExhausted: false, hotListExhausted: false, hasCachedZhida: () => false,
  search: blocked("zhihu.search"), globalSearch: blocked("zhihu.globalSearch"), answers: blocked("zhihu.answers"),
  recommend: blocked("zhihu.recommend"), hotList: blocked("zhihu.hotList"), zhida: blocked("zhihu.zhida")
};
const llm = { ready: true, json: blocked("llm.json"), streamText: blocked("llm.streamText") };

const server = await createApp({ zhihu, llm, auth: createAuth({}, { llm }), snapshots: { prepared, opening } });
const port = Number(process.env.PORT || 5188);
server.listen(port, "127.0.0.1", () => console.log(`离线预览（读博路口为开发样例数据） http://127.0.0.1:${port}`));
