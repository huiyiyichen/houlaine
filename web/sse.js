// 发一个 POST，把回来的 SSE 一条一条交出去（docs/13 4.3：每个事件一行 data: JSON，空行分隔，冒号开头的是心跳）。
// 开流前的错误和别的接口一样是 JSON，抛出去时带上 status、code、message。

function failure(message, code, status) {
  return Object.assign(new Error(message), { code, status });
}

function eventOf(frame) {
  const data = frame.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
  if (!data) return null;
  try {
    const event = JSON.parse(data);
    return typeof event?.type === "string" ? event : null;
  } catch {
    return null;
  }
}

// 走到 done 才算完整。中途断掉、或者流完了也没见到 done，都抛 NETWORK_ERROR。
export async function postEvents(path, body, onEvent) {
  let response;
  try {
    response = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(body)
    });
  } catch {
    throw failure("网络连接断开，请稍后再试。", "NETWORK_ERROR", 0);
  }
  if (!response.ok) {
    let error = null;
    try {
      error = JSON.parse(await response.text()).error;
    } catch {}
    throw failure(error?.message ?? "", error?.code ?? "HTTP_ERROR", response.status);
  }
  const interrupted = () => failure("连接中断了，这次没收完。", "NETWORK_ERROR", response.status);
  if (!response.body?.getReader) throw interrupted();

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let done = false;
  while (!done) {
    let chunk;
    try {
      chunk = await reader.read();
    } catch {
      throw interrupted();
    }
    buffer += chunk.done ? decoder.decode() + "\n\n" : decoder.decode(chunk.value, { stream: true });
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop();
    for (const frame of frames) {
      const event = eventOf(frame);
      if (!event) continue;
      if (event.type === "done") {
        done = true;
        break;
      }
      onEvent(event);
    }
    if (chunk.done) break;
  }
  if (!done) throw interrupted();
  // 见到 done 就算收完，不再等；后端随后会自己关流，这里把尾巴读掉，免得硬掐连接在控制台报错。2 秒还没关就掐掉。
  const timer = setTimeout(() => Promise.resolve(reader.cancel?.()).catch(() => {}), 2000);
  (async () => {
    try {
      while (!(await reader.read()).done);
    } catch {}
    clearTimeout(timer);
  })();
}
