import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const serverEntry = join(projectRoot, "server", "index.js");
const selfCheckEntry = join(projectRoot, "scripts", "self-check.js");

function parseArgs(argv) {
  const options = { host: null, port: null, open: true, check: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--no-open") {
      options.open = false;
    } else if (arg === "--check") {
      options.check = true;
    } else if (arg === "--port" || arg === "-p") {
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value < 1 || value > 65535) {
        throw new Error("端口号必须是 1 到 65535 之间的整数。");
      }
      options.port = value;
    } else if (arg.startsWith("--port=")) {
      const value = Number(arg.slice(7));
      if (!Number.isInteger(value) || value < 1 || value > 65535) {
        throw new Error("端口号必须是 1 到 65535 之间的整数。");
      }
      options.port = value;
    } else if (arg === "--host") {
      const value = (argv[++i] || "").trim();
      if (!value) throw new Error("--host 后面需要填写监听地址。");
      options.host = value;
    } else if (arg.startsWith("--host=")) {
      const value = arg.slice(7).trim();
      if (!value) throw new Error("--host 后面需要填写监听地址。");
      options.host = value;
    } else {
      throw new Error(`不认识的参数：${arg}（可用 --help 查看用法）`);
    }
  }
  return options;
}

function printHelp() {
  console.log([
    "《后来呢》快速启动脚本",
    "",
    "用法：",
    "  npm run dev                          启动服务并自动打开浏览器",
    "  node scripts/quick-start.mjs [选项]",
    "",
    "常用选项：",
    "  --port <端口>   指定端口（默认 5178，被其他程序占用时自动顺延）",
    "  --host <地址>   指定监听地址（默认 127.0.0.1）",
    "  --no-open       只启动服务，不自动打开浏览器",
    "  --check         启动前先跑一遍上线前红线自查（scripts/self-check.js）",
    "  -h, --help      显示这段帮助"
  ].join("\n"));
}

function browserHost(host) {
  return !host || host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
}

async function fetchStatus(url, timeoutMs = 1000) {
  try {
    const response = await fetch(new URL("/api/crossroads", url), {
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (data && Array.isArray(data.crossroads)) return data;
  } catch {}
  return null;
}

function canBind(host, port) {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.unref();
    probe.once("error", () => resolve(false));
    probe.once("listening", () => {
      probe.close(() => resolve(true));
    });
    probe.listen(port, host);
  });
}

async function findFreePort(host, startPort, maxTries = 20) {
  for (let offset = 1; offset <= maxTries; offset++) {
    const candidate = startPort + offset;
    if (candidate > 65535) break;
    if (await canBind(host, candidate)) return candidate;
  }
  return null;
}

function openBrowser(url) {
  try {
    let command;
    let args;
    if (process.platform === "win32") {
      command = "cmd";
      args = ["/c", "start", "", url];
    } else if (process.platform === "darwin") {
      command = "open";
      args = [url];
    } else {
      command = "xdg-open";
      args = [url];
    }
    const launcher = spawn(command, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true
    });
    launcher.on("error", () => {});
    launcher.unref();
  } catch {}
}

function printSummary(url, status, { reused = false, opened = false } = {}) {
  const readyPresets = status.crossroads.filter((item) => item.ready);
  const totalStories = readyPresets.reduce((sum, item) => sum + (Number(item.people) || 0), 0);
  const liveText = status.live
    ? "已就绪"
    : status.quotaExhausted
      ? "今日知乎额度已满（预置路口与免登录采访照常可用）"
      : "未配置或暂未连通（预置路口与免登录采访照常可用）";
  const oauthText = status.oauthReady
    ? "已就绪（支持登录找回本人线索）"
    : "未配置（自动隐藏登录入口，直接走免登录采访）";

  console.log("");
  console.log("========================================");
  console.log(reused ? "《后来呢》已在运行" : "《后来呢》已启动");
  console.log("----------------------------------------");
  console.log(`体验地址：${url}`);
  console.log(`预置路口：${readyPresets.length} 个已就绪（共 ${totalStories} 段核对经历）`);
  console.log(`实时问路：${liveText}`);
  console.log(`知乎登录：${oauthText}`);
  if (opened) console.log("浏览器  ：已自动打开，若未弹出请手动点击上方地址");
  if (!reused) console.log("停止服务：按 Ctrl+C 或直接关闭此窗口");
  console.log("========================================");
  console.log("");
}

function runSelfCheck() {
  return new Promise((resolve, reject) => {
    console.log("正在执行启动前红线自查…");
    const child = spawn(process.execPath, [selfCheckEntry], {
      cwd: projectRoot,
      stdio: "inherit"
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`红线自查未通过（退出码 ${code ?? 1}），已中止启动。`));
    });
  });
}

async function main() {
  const major = Number(process.versions.node.split(".")[0]);
  if (!Number.isFinite(major) || major < 22) {
    console.error(`需要 Node.js 22 或更新版本，当前为 v${process.versions.node}。`);
    process.exit(1);
  }

  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }

  if (options.help) {
    printHelp();
    return;
  }

  if (options.check) {
    try {
      await runSelfCheck();
    } catch (error) {
      console.error(error.message);
      process.exit(1);
    }
  }

  const host = options.host || process.env.HOST || "127.0.0.1";
  const desiredPort = options.port ?? Number(process.env.PORT || 5178);
  const probeUrl = `http://${browserHost(host)}:${desiredPort}/`;

  // 若目标端口上已经在跑《后来呢》，直接复用并打开页面
  const existing = await fetchStatus(probeUrl, 800);
  if (existing) {
    if (options.open) openBrowser(probeUrl);
    printSummary(probeUrl, existing, { reused: true, opened: options.open });
    return;
  }

  // 检查端口是否被其他程序占用，必要时自动顺延找空闲端口
  const env = { ...process.env };
  if (options.host) env.HOST = options.host;
  let chosenPort = options.port;
  if (!(await canBind(host, desiredPort))) {
    const freePort = await findFreePort(host, desiredPort);
    if (!freePort) {
      console.error(`端口 ${desiredPort} 及其后 20 个端口均被占用，请用 --port 指定空闲端口。`);
      process.exit(1);
    }
    console.log(`端口 ${desiredPort} 已被其他程序占用，自动改用端口 ${freePort}。`);
    chosenPort = freePort;
  }
  if (chosenPort !== null) env.PORT = String(chosenPort);

  console.log("正在启动《后来呢》本地服务…");
  const child = spawn(process.execPath, [serverEntry], {
    cwd: projectRoot,
    env,
    stdio: ["inherit", "pipe", "pipe"]
  });

  let actualUrl = `http://${browserHost(host)}:${chosenPort ?? desiredPort}/`;
  let readyReported = false;
  let shuttingDown = false;

  const stopChild = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log("\n正在停止《后来呢》服务…");
    if (!child.killed) child.kill("SIGTERM");
  };
  process.on("SIGINT", stopChild);
  process.on("SIGTERM", stopChild);

  child.stdout.on("data", (chunk) => {
    const text = chunk.toString("utf8");
    const match = /http:\/\/[^\s]+/.exec(text);
    if (match) {
      try {
        const parsed = new URL(match[0]);
        actualUrl = `http://${browserHost(parsed.hostname)}:${parsed.port || (chosenPort ?? desiredPort)}/`;
      } catch {}
    }
    if (readyReported) process.stdout.write(text);
  });

  child.stderr.on("data", (chunk) => {
    process.stderr.write(chunk);
  });

  const exitedEarly = new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });

  // 轮询等待本地接口真正就绪
  const deadline = Date.now() + 12000;
  let status = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    status = await fetchStatus(actualUrl, 500);
    if (status) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  if (!status) {
    if (child.exitCode === null) child.kill("SIGTERM");
    const exitInfo = await exitedEarly;
    console.error(`服务启动失败或超时（退出码：${exitInfo.code ?? exitInfo.signal ?? "未知"}）。`);
    process.exit(exitInfo.code || 1);
  }

  readyReported = true;
  if (options.open) openBrowser(actualUrl);
  printSummary(actualUrl, status, { reused: false, opened: options.open });

  const finalExit = await exitedEarly;
  process.exit(shuttingDown ? 0 : (finalExit.code ?? 0));
}

main().catch((error) => {
  console.error("启动脚本出错：", error?.message || error);
  process.exit(1);
});
