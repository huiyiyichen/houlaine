import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { buildJourney } from "../server/journey.js";
import { createLlm } from "../server/llm.js";
import { assemblePrepared } from "../server/prepared.js";
import { presets } from "../server/presets.js";
import { buildTree, groupByStage } from "../server/tree.js";

const cacheDir = fileURLToPath(new URL("../cache/crossroads/", import.meta.url));
const defaultOut = fileURLToPath(new URL("../cache/next/", import.meta.url));

function parseArgs(args) {
  const ids = new Set();
  let out;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--out") {
      const directory = args[++index];
      if (out || !directory?.trim() || directory.startsWith("--")) throw new Error("--out 需要一个输出目录");
      out = directory;
    } else {
      if (!presets.some(({ id }) => id === arg)) throw new Error(`未知路口 ${arg}，可选 phd、city、exam`);
      ids.add(arg);
    }
  }
  return {
    targets: ids.size ? [...ids].map((id) => presets.find((preset) => preset.id === id)) : presets,
    out: resolve(out ?? defaultOut)
  };
}

function isInside(directory, candidate) {
  const path = relative(directory, candidate);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

async function resolveOutput(out, protectedDirectories) {
  const check = (path) => {
    if (protectedDirectories.some((directory) => isInside(directory, path))) {
      throw new Error("--out 不能指向原缓存目录或其子目录");
    }
    return path;
  };
  check(out);
  try {
    return check(await realpath(out));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const parent = dirname(out);
    if (parent === out) throw error;
    return check(resolve(await resolveOutput(parent, protectedDirectories), relative(parent, out)));
  }
}

function prepareSnapshotForWrite(input, assessments, tree) {
  // BE-3 合入后，在这里接旁白与后悔的 AI 内容核对。
  return { ...input, assessments, tree };
}

async function writeSnapshot(out, id, snapshot) {
  const temporary = join(out, `${id}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, JSON.stringify(snapshot, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
    await rename(temporary, join(out, `${id}.json`));
  } finally {
    await rm(temporary, { force: true });
  }
}

function stats({ cards, tree }) {
  return {
    卡数: cards.length,
    有后来: cards.filter(({ later }) => later).length,
    带在意原话: cards.filter(({ concerns }) => concerns.length).length,
    换路卡: cards.filter(({ transition }) => transition).length,
    路牌数: tree.pins.length,
    支路路牌数: tree.pins.filter(({ parent }) => parent.type === "later").length
  };
}

async function rebuildPreset(preset, input, llm) {
  const before = assemblePrepared(preset, input);
  if (!before) throw new Error(`路口 ${preset.id} 的旧缓存缺少路线`);
  const tags = preset.questions.flatMap(({ options }) => options.map(({ tag }) => tag).filter(Boolean));
  const searches = [];
  const zhihu = {
    async search(query) {
      searches.push(query);
      return input.sources;
    }
  };
  const live = await buildJourney(preset, tags, zhihu, llm);
  const liveCards = new Map(live.cards.map((card) => [card.id, card]));
  const additions = new Map();
  const skipped = new Map();
  for (const { id, path } of before.cards) {
    const card = liveCards.get(id);
    if (!card) {
      skipped.set(id, "现场流程未返回该卡（抽取、复核或入选未通过）");
    } else if (card.path !== path) {
      skipped.set(id, `现场流程归到路线 ${card.path}，原路线为 ${path}`);
    } else {
      const { event, later, concerns } = card;
      additions.set(id, { event, later, concerns });
    }
  }
  const assessments = input.assessments.map((assessment) => {
    const fields = typeof assessment?.key === "string" && additions.get(assessment.key.replace(":", "-"));
    return fields ? { ...assessment, ...fields } : assessment;
  });

  // 沿用现场按事件起名的路牌，其余人按原来的阶段归组。
  const groups = live.tree.pins.filter(({ labelByAI }) => labelByAI)
    .map(({ path, label, cardIds }) => ({ path, label, cardIds: cardIds.filter((id) => additions.has(id)) }))
    .filter(({ cardIds }) => cardIds.length);
  const assigned = new Set(groups.flatMap(({ cardIds }) => cardIds));
  groups.push(...groupByStage(before.cards.filter(({ id }) => !assigned.has(id))));
  const tree = buildTree({ cards: before.cards, groups, origin: "preset" });

  const snapshot = await prepareSnapshotForWrite(input, assessments, tree);
  const after = assemblePrepared(preset, snapshot);
  if (!after) throw new Error(`路口 ${preset.id} 重做后缺少路线`);
  return { snapshot, before, after, skipped, searchCount: searches.length };
}

export async function rebuildPresets(args, { llm, cacheDirectory = cacheDir, log = console.log } = {}) {
  const { targets, out } = parseArgs(args);
  const input = resolve(cacheDirectory);
  const protectedDirectories = [resolve(cacheDir), input, await realpath(cacheDir), await realpath(input)];
  const output = await resolveOutput(out, protectedDirectories);
  const model = llm ?? createLlm(process.env, { timeoutMs: 45000 });
  if (!model.ready) throw new Error("大模型接口未就绪，请先配置环境变量");
  await mkdir(output, { recursive: true });
  for (const preset of targets) {
    const inputSnapshot = JSON.parse(await readFile(join(input, `${preset.id}.json`), "utf8"));
    const { snapshot, before, after, skipped, searchCount } = await rebuildPreset(preset, inputSnapshot, model);
    const outputDirectory = await resolveOutput(output, protectedDirectories);
    await writeSnapshot(outputDirectory, preset.id, snapshot);
    log(`${preset.id} 重做前 ${JSON.stringify(stats(before))}`);
    log(`${preset.id} 重做后 ${JSON.stringify(stats(after))}`);
    log(`知乎请求 0 次，缓存回放 ${searchCount} 次`);
    for (const { id, later, concerns } of after.cards) {
      if (skipped.has(id)) {
        log(`  ${id} 原样保留：${skipped.get(id)}`);
        continue;
      }
      const missing = [!later && "后来", !concerns.length && "在意原话"].filter(Boolean);
      if (missing.length) log(`  ${id} 未补上${missing.join("、")}：现场流程及回读未核对出可用引文`);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await rebuildPresets(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
