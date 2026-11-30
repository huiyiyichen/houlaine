// 开发专用：离线跑原版（v2-baseline），给前端对照用。不读 .env，知乎和模型调用一律失败。
// 用法：node scripts/dev/preview-v2.mjs   （PORT 默认 5189；V2_DIR 默认主目录下的 .worktrees/v2-ref）
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// 这份脚本可能在主目录里跑，也可能在 .worktrees 下的某个副本里跑，两种都指向同一个 v2-ref。
const checkout = fileURLToPath(new URL("../..", import.meta.url));
const mainDir = checkout.replace(/[\\/]\.worktrees[\\/][^\\/]+[\\/]?$/, "");
const dir = process.env.V2_DIR || join(mainDir, ".worktrees", "v2-ref");
if (!existsSync(join(dir, "server/index.js"))) throw new Error("找不到原版目录：" + dir);
const load = (path) => import(pathToFileURL(join(dir, path)).href);

const { createAuth } = await load("server/auth.js");
const { createApp } = await load("server/index.js");
const { loadPrepared } = await load("server/prepared.js");

const { prepared, opening } = await loadPrepared();
const blocked = (name) => async () => {
  console.log("[原版离线预览拦下外部调用] " + name);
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
const port = Number(process.env.PORT || 5189);
server.listen(port, "127.0.0.1", () => console.log(`原版离线预览 http://127.0.0.1:${port}/#/phd/walk`));
