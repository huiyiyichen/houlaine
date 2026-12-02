// 只给 app.test.mjs 用的最小浏览器：够 app.js 和 walk-view.js 照原样跑起来。
// 不排版（尺寸和位置全是 0）；选择器只认标签、#id、.class、[属性]、空格、>、:scope 和逗号。
// 服务器只下发 .html、.js、.css，这个 .mjs 不会发给浏览器。
import { readFileSync } from "node:fs";

const VOID = new Set(["area", "br", "col", "hr", "img", "input", "link", "meta", "source", "wbr"]);
const TOKEN = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>|([^<]+|<)/g;
const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
const decode = (text) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const encode = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/* ---------------- 选择器 ---------------- */

const splitOutside = (text, separator) => {
  const parts = [""];
  let depth = 0;
  let quote = "";
  for (const char of text) {
    if (quote) quote = char === quote ? "" : quote;
    else if (char === '"' || char === "'") quote = char;
    else if (char === "[") depth += 1;
    else if (char === "]") depth -= 1;
    if (!depth && !quote && separator.test(char)) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts;
};

function parseCompound(text) {
  const pattern = /^([a-zA-Z][\w-]*|\*)|#([\w-]+)|\.([\w-]+)|\[\s*([\w:-]+)\s*(?:=\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\]\s]+))\s*)?\]|(:scope)/y;
  const tests = [];
  while (pattern.lastIndex < text.length) {
    const at = pattern.lastIndex;
    const match = pattern.exec(text);
    if (!match) throw new Error(`假浏览器不认识这个选择器：${text}（第 ${at} 个字起）`);
    const [, tag, id, name, attr, double, single, bare, scope] = match;
    if (tag && tag !== "*") tests.push((el) => el.localName === tag);
    if (id) tests.push((el) => el.id === id);
    if (name) tests.push((el) => el.classList.contains(name));
    if (attr) {
      const value = double ?? single ?? bare;
      const wanted = value?.replace(/\\(.)/g, "$1");
      tests.push((el) => el.hasAttribute(attr) && (wanted === undefined || el.getAttribute(attr) === wanted));
    }
    if (scope) tests.push((el, root) => el === root);
  }
  return (el, root) => tests.every((test) => test(el, root));
}

function parseSelector(selector) {
  return splitOutside(selector, /,/).map((complex) => {
    const words = splitOutside(complex.trim().replace(/\s*>\s*/g, " > "), /\s/).filter(Boolean);
    const steps = [];
    let child = false;
    for (const word of words) {
      if (word === ">") child = true;
      else {
        steps.push({ test: parseCompound(word), child });
        child = false;
      }
    }
    return steps;
  });
}

function matchSteps(el, steps, index, root) {
  if (!steps[index].test(el, root)) return false;
  if (index === 0) return true;
  for (let up = el.parentElement; up; up = up.parentElement) {
    if (matchSteps(up, steps, index - 1, root)) return true;
    if (steps[index].child) return false;
  }
  return false;
}

const matches = (el, selector, root = null) => parseSelector(selector).some((steps) => matchSteps(el, steps, steps.length - 1, root));

/* ---------------- 节点 ---------------- */

class Text {
  constructor(data) {
    this.data = data;
    this.parentNode = null;
  }
  get textContent() { return this.data; }
}

class Element {
  constructor(tag, doc) {
    Object.assign(this, { localName: tag, tagName: tag.toUpperCase(), doc, parentNode: null, childNodes: [], attrs: new Map(), style: {}, listeners: new Map(), inert: false });
  }

  get children() { return this.childNodes.filter((node) => node instanceof Element); }
  get firstElementChild() { return this.children[0] ?? null; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get nextSibling() { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null; }
  get parentElement() { return this.parentNode instanceof Element ? this.parentNode : null; }
  get offsetParent() { return this.parentElement; }
  get offsetLeft() { return 0; }
  get offsetTop() { return 0; }
  get offsetWidth() { return 0; }
  get offsetHeight() { return 0; }
  get clientWidth() { return this === this.doc.documentElement ? this.doc.defaultView.innerWidth : 0; }
  get isConnected() { return this.doc.documentElement.contains(this); }
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  scrollIntoView() {}

  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  removeAttribute(name) { this.attrs.delete(name); }
  hasAttribute(name) { return this.attrs.has(name); }
  get id() { return this.getAttribute("id") ?? ""; }
  set id(value) { this.setAttribute("id", value); }
  get className() { return this.getAttribute("class") ?? ""; }
  set className(value) { this.setAttribute("class", value); }
  get hidden() { return this.hasAttribute("hidden"); }
  set hidden(value) { if (value) this.setAttribute("hidden", ""); else this.removeAttribute("hidden"); }
  get disabled() { return this.hasAttribute("disabled"); }
  set disabled(value) { if (value) this.setAttribute("disabled", ""); else this.removeAttribute("disabled"); }
  get value() { return this.typed ?? this.getAttribute("value") ?? (this.localName === "textarea" ? this.textContent : ""); }
  set value(text) { this.typed = String(text); }

  get classList() {
    const read = () => this.className.split(/\s+/).filter(Boolean);
    const write = (names) => { this.className = [...new Set(names)].join(" "); };
    return {
      contains: (name) => read().includes(name),
      add: (...names) => write([...read(), ...names]),
      remove: (...names) => write(read().filter((item) => !names.includes(item))),
      toggle: (name, force) => {
        const on = force ?? !read().includes(name);
        write(on ? [...read(), name] : read().filter((item) => item !== name));
        return on;
      }
    };
  }

  get dataset() {
    const attr = (key) => `data-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
    return new Proxy({}, {
      get: (_, key) => this.getAttribute(attr(key)) ?? undefined,
      set: (_, key, value) => { this.setAttribute(attr(key), value); return true; },
      has: (_, key) => this.hasAttribute(attr(key))
    });
  }

  get elements() {
    const named = {};
    for (const el of this.querySelectorAll("[name]")) named[el.getAttribute("name")] = el;
    return named;
  }

  appendChild(child) { return this.insertBefore(child, null); }
  insertBefore(child, before) {
    child.parentNode?.childNodes.splice(child.parentNode.childNodes.indexOf(child), 1);
    child.parentNode = this;
    const at = before ? this.childNodes.indexOf(before) : -1;
    if (at < 0) this.childNodes.push(child);
    else this.childNodes.splice(at, 0, child);
    return child;
  }
  remove() {
    this.parentNode?.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1);
    this.parentNode = null;
  }
  contains(other) {
    for (let node = other; node; node = node.parentNode) if (node === this) return true;
    return false;
  }

  get textContent() { return this.childNodes.map((node) => node.textContent).join(""); }
  set textContent(value) {
    this.innerHTML = "";
    if (value !== "") this.appendChild(new Text(String(value)));
  }
  get innerHTML() {
    return this.childNodes.map((node) => node instanceof Text ? encode(node.data)
      : `<${node.localName}${[...node.attrs].map(([k, v]) => ` ${k}="${encode(v)}"`).join("")}>` +
        (VOID.has(node.localName) ? "" : `${node.innerHTML}</${node.localName}>`)).join("");
  }
  set innerHTML(html) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    let current = this;
    for (const [, close, tag, rawAttrs, selfClose, text] of String(html).matchAll(TOKEN)) {
      if (text !== undefined) current.appendChild(new Text(decode(text)));
      else if (!tag) continue;
      else if (close) {
        if (current.localName !== tag) throw new Error(`标签没配对：</${tag}> 碰上了 <${current.localName}>`);
        current = current.parentNode;
      } else {
        const el = new Element(tag, this.doc);
        for (const [, name, double, single, bare] of rawAttrs.matchAll(ATTR)) el.setAttribute(name, decode(double ?? single ?? bare ?? ""));
        current.appendChild(el);
        if (!selfClose && !VOID.has(tag)) current = el;
      }
    }
    if (current !== this) throw new Error(`标签没关上：<${current.localName}>`);
  }

  matches(selector) { return matches(this, selector); }
  closest(selector) {
    for (let el = this; el; el = el.parentElement) if (matches(el, selector)) return el;
    return null;
  }
  querySelectorAll(selector) {
    const found = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (matches(child, selector, this)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }

  blur() {
    if (this.doc.focused === this) this.doc.focused = null;
  }

  // 和浏览器一样：不在页面上的、本来不能聚焦又没有 tabindex 的元素，都接不住焦点
  focus() {
    const able = this.hasAttribute("tabindex") || ["button", "input", "textarea", "select"].includes(this.localName) ||
      (this.localName === "a" && this.hasAttribute("href"));
    if (this.isConnected && able) this.doc.focused = this;
  }
  addEventListener(type, fn) { listen(this.listeners, type, fn); }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
}

const listen = (map, type, fn) => {
  if (!map.has(type)) map.set(type, new Set());
  map.get(type).add(fn);
};

class Target {
  constructor() { this.listeners = new Map(); }
  addEventListener(type, fn) { listen(this.listeners, type, fn); }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  emit(type, extra = {}) { for (const fn of [...(this.listeners.get(type) ?? [])]) fn({ type, target: this, preventDefault() {}, ...extra }); }
}

/* ---------------- 浏览器 ---------------- */

/**
 * routes(method, path, body)：假接口。返回要回的 JSON（可以是还没兑现的 Promise）；
 * 要回错误就返回 { __status, error: { code, message } }。
 */
export function createBrowser({ hash = "", routes, storage = new Map(), calm = true, width = 1280 }) {
  const calls = [];
  const copied = [];
  const media = new Map();
  const document = new Target();
  const window = new Target();
  const root = new Element("html", document);
  const head = root.appendChild(new Element("head", document));
  const body = root.appendChild(new Element("body", document));
  const page = readFileSync(new URL("./index.html", import.meta.url), "utf8");
  body.innerHTML = page.slice(page.indexOf(">", page.indexOf("<body")) + 1, page.indexOf("</body>")).replace(/<script[\s\S]*?<\/script>/g, "");
  Object.assign(document, {
    documentElement: root, head, body, focused: null, defaultView: window,
    getElementById: (id) => root.querySelectorAll("[id]").find((el) => el.id === id) ?? null,
    querySelector: (selector) => root.querySelector(selector),
    querySelectorAll: (selector) => root.querySelectorAll(selector),
    createElement: (tag) => new Element(tag, document),
    createElementNS: (_, tag) => new Element(tag, document)
  });
  // 焦点所在的元素被换掉以后，焦点回到 body
  Object.defineProperty(document, "activeElement", { get: () => (document.focused?.isConnected ? document.focused : body) });

  const mediaQuery = (query) => {
    if (!media.has(query)) {
      const entry = new Target();
      entry.matches = query.includes("reduced-motion") ? calm : query.includes("max-width: 760px") && width <= 760;
      media.set(query, entry);
    }
    return media.get(query);
  };
  const location = { hash, pathname: "/", search: "" };
  const moveTo = (_, __, url) => { location.hash = url.includes("#") ? url.slice(url.indexOf("#")) : ""; };
  Object.assign(window, {
    document, location, innerWidth: width, innerHeight: 800, scrollY: 0,
    matchMedia: mediaQuery,
    history: { pushState: moveTo, replaceState: moveTo },
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, String(value)); },
      removeItem: (key) => { storage.delete(key); }
    },
    scrollTo() {}, scrollBy() {}, getSelection: () => ""
  });

  const globals = {
    window, document,
    CSS: { escape: (value) => String(value).replace(/[^\w一-鿿-]/g, "\\$&") },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn) => setTimeout(() => fn(performance.now()), 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    navigator: { clipboard: { writeText: async (text) => { copied.push(text); } } },
    FormData: class { constructor(form) { this.form = form; } get(name) { return this.form.elements[name]?.value ?? null; } },
    fetch: async (path, init = {}) => {
      const method = init.method ?? "GET";
      const sent = init.body ? JSON.parse(init.body) : undefined;
      calls.push({ method, path, body: sent });
      const reply = await routes(method, path, sent);
      if (reply?.__stream) {
        return { ok: true, status: 200, text: async () => "", body: { getReader: () => ({ read: () => reply.read(), cancel: async () => {} }) } };
      }
      const status = reply?.__status ?? 200;
      const json = JSON.stringify(reply ?? {});
      return { ok: status < 400, status, text: async () => json };
    }
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }

  // 事件从目标往上冒到 document
  const fire = (target, type, extra = {}) => {
    const event = { type, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra };
    for (let node = target; node; node = node.parentElement) {
      for (const fn of [...(node.listeners.get(type) ?? [])]) fn(event);
    }
    for (const fn of [...(document.listeners.get(type) ?? [])]) fn(event);
  };
  const settle = async () => {
    for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 1));
  };
  const one = (selector) => {
    const found = root.querySelectorAll(selector);
    if (found.length !== 1) throw new Error(`页面上应该正好有一个 ${selector}，现在有 ${found.length} 个`);
    return found[0];
  };

  return {
    document, window, calls, copied, storage, settle, one,
    all: (selector) => root.querySelectorAll(selector),
    has: (selector) => Boolean(root.querySelector(selector)),
    async click(selector) {
      const el = typeof selector === "string" ? one(selector) : selector;
      el.focus();
      fire(el, "click");
      await settle();
    },
    async type(selector, text) {
      const el = one(selector);
      el.value = text;
      fire(el, "input");
    },
    async submit(selector) {
      const form = one(selector);
      fire(form, "submit", { submitter: form.querySelector('button[type="submit"]') });
      await settle();
    },
    // 浏览器的前进后退：网址先变，页面再收到事件
    async goHash(next) {
      location.hash = next;
      window.emit("hashchange");
      await settle();
    },
    async setCalm(value) {
      const query = mediaQuery("(prefers-reduced-motion: reduce)");
      query.matches = value;
      query.emit("change", { matches: value });
      await settle();
    }
  };
}

/**
 * 假的 SSE 回包（docs/13 4.3）。routes 返回它，测试一条条 push，最后 end()；
 * 传 events 就是一口气推完再发 done。fail() 是中途断线。
 */
export function sseStream(events) {
  const queue = [];
  let wake = null;
  let state = "open";
  const frame = (text) => new TextEncoder().encode(text);
  const stream = {
    __stream: true,
    push(event) { queue.push(frame(`data: ${JSON.stringify(event)}\n\n`)); wake?.(); },
    heartbeat() { queue.push(frame(": 心跳\n\n")); wake?.(); },
    end() { stream.push({ type: "done" }); state = "ended"; wake?.(); },
    fail() { state = "failed"; wake?.(); },
    async read() {
      for (;;) {
        if (queue.length) return { done: false, value: queue.shift() };
        if (state === "ended") return { done: true };
        if (state === "failed") throw new Error("断线");
        await new Promise((resolve) => { wake = resolve; });
      }
    }
  };
  if (events) {
    events.forEach((event) => stream.push(event));
    stream.end();
  }
  return stream;
}

let boots = 0;
/** 开一个新页面，加载一份新的 app.js。同一个 storage 传两次就是刷新。 */
export async function bootApp(options) {
  const browser = createBrowser(options);
  boots += 1;
  await import(`./app.js?boot=${boots}`);
  await browser.settle();
  return browser;
}
