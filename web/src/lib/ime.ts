/**
 * 中文输入法（IME）零切换支持引擎（v2.1）：
 * 1. 组合态检测（isImeComposing），防止中文候选上屏回车误提交；
 * 2. 全角符号/数字与中文自然语言检索词自动归一化（无需切英文即可输入 》500、！待确认、＃餐饮、＠招行、大于500 等）；
 * 3. 金额输入法归一化（支持中文句号 12。5 与全角数字 １２８）；
 * 4. 物理键位（event.code）兜底解析，中文输入法开启时仍可直接触发 ?（？）、/（、）、g+l、j/k/c/x、⌘\ 等全局快捷键。
 */

export interface KeyboardLikeEvent {
  key?: string;
  code?: string;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
  };
}

/** 判断键盘事件是否处于中文/日文/韩文 IME 组词阶段 */
export function isImeComposing(event: KeyboardLikeEvent | null | undefined): boolean {
  if (!event) return false;
  if (event.isComposing === true) return true;
  if (event.nativeEvent?.isComposing === true) return true;
  if (event.key === "Process") return true;
  if (event.keyCode === 229 || event.nativeEvent?.keyCode === 229) return true;
  return false;
}

/** 将全角数字 ０-９ 转为半角 0-9 */
export function normalizeFullWidthDigits(input: string): string {
  return input.replace(/[\uFF10-\uFF19]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xff10 + 0x30),
  );
}

/**
 * 金额输入法归一化：
 * - 全角数字 ０-９ → 0-9
 * - 中文句号/全角点号 12。5 / 12．5 → 12.5
 * - 全角逗号/正负号/货币符归一化，避免中文输入法下输入金额报错
 */
export function normalizeNumericInput(raw: string): string {
  if (!raw) return "";
  let s = normalizeFullWidthDigits(raw);
  s = s.replace(/[，]/g, ",");
  s = s.replace(/[＋]/g, "+").replace(/[－]/g, "-");
  s = s.replace(/￥/g, "¥");
  // 将中文句号「。」或全角点「．」在数字上下文中转为小数点
  s = s.replace(/[。．]/g, ".");
  return s;
}

/**
 * 一句话自然语言快记输入法归一化：
 * - ＃标签 → #标签
 * - ＠账户 → @账户
 * - 全角数字与数字间中文句号 ２４０。５ → 240.5
 * - 全角货币符 ￥/＄ → ¥/$
 */
export function normalizeQuickEntryInput(raw: string): string {
  if (!raw) return "";
  let s = normalizeFullWidthDigits(raw);
  s = s.replace(/＃/g, "#").replace(/＠/g, "@");
  s = s.replace(/＄/g, "$").replace(/￥/g, "¥");
  s = s.replace(/(\d)[。．](\d)/g, "$1.$2");
  return s;
}

/**
 * 全局命令面板（⌘K / Ctrl+K）中文输入法与自然语言谓词归一化：
 * - 全角符号映射：》/＞/〉 → >，《/＜/〈 → <，＝ → =，！ → !，＃ → #，＠ → @，＄ → $，： → :，？ → ?
 * - 中文自然语言谓词：
 *   - 「大于500 / 超过500 / 高于500」→ `>500`
 *   - 「大于等于500 / 不少于500 / 至少500」→ `>=500`
 *   - 「小于100 / 低于100 / 少于100」→ `<100`
 *   - 「小于等于100 / 不超过100 / 最多100」→ `<=100`
 *   - 「命令 切换 / 命令：切换 / 命令」→ `> 切换` / `>`
 *   - 「账户：招行 / 账户:招行」→ `@招行`
 *   - 「分类：餐饮 / 分类:餐饮」→ `#餐饮`
 *   - 「有凭证 / 带凭证 / 含凭证」→ `!凭证`
 *   - 「待结算」→ `!待结算`
 *   - 「外币」→ `$外币`
 */
export function normalizeSearchInput(raw: string): string {
  if (!raw) return "";
  let s = normalizeFullWidthDigits(raw).trim();
  if (!s) return "";

  // 1. 全角比较与作用域符号归一化
  s = s
    .replace(/[》＞〉]/g, ">")
    .replace(/[《＜〈]/g, "<")
    .replace(/＝/g, "=")
    .replace(/！/g, "!")
    .replace(/＃/g, "#")
    .replace(/＠/g, "@")
    .replace(/＄/g, "$")
    .replace(/？/g, "?")
    .replace(/：/g, ":");

  // 2. 数字间中文句号与全角点归一化（如 》500。5 -> >500.5）
  s = s.replace(/(\d)[。．](\d)/g, "$1.$2");

  // 3. 处理命令行中文自然前缀：「命令 切换」 / 「命令:切换」 / 「命令」
  if (/^命令(?:\s*[:\s]\s*|$)/.test(s)) {
    const rest = s.replace(/^命令(?:\s*[:\s]\s*|$)/, "").trim();
    return rest ? `> ${rest}` : ">";
  }

  // 4. 处理「大于等于500 / 大于 500 / 小于 100」等自然语言金额门槛（保留其余检索词）
  s = s.replace(/(?:大于等于|不少于|至少)\s*[¥￥$]?\s*(\d+(?:\.\d+)?)/g, ">=$1");
  s = s.replace(/(?:小于等于|不超过|最多)\s*[¥￥$]?\s*(\d+(?:\.\d+)?)/g, "<=$1");
  s = s.replace(/(?:大于|超过|高于)\s*[¥￥$]?\s*(\d+(?:\.\d+)?)/g, ">$1");
  s = s.replace(/(?:小于|低于|少于)\s*[¥￥$]?\s*(\d+(?:\.\d+)?)/g, "<$1");

  // 5. 处理「账户:招行」「分类:餐饮」等中文作用域词
  s = s.replace(/(^|\s)账户\s*:\s*(\S*)/g, "$1@$2");
  s = s.replace(/(^|\s)分类\s*:\s*(\S*)/g, "$1#$2");

  // 6. 逐 token 处理独立中文自然过滤词（有凭证 / 待结算 / 外币 / 单独 ￥）
  const tokens = s.split(/\s+/).filter(Boolean);
  const mapped = tokens.map((tok) => {
    if (tok === "有凭证" || tok === "带凭证" || tok === "含凭证") return "!凭证";
    if (tok === "待结算") return "!待结算";
    if (tok === "外币") return "$外币";
    if (tok === "￥" || tok === "¥") return "$";
    if (/^[￥¥](外币|fx|[a-zA-Z]{3})$/i.test(tok)) return `$${tok.slice(1)}`;
    return tok;
  });

  return mapped.join(" ");
}

/**
 * 从键盘事件提取逻辑快捷键值（带物理 event.code 兜底）：
 * 用于全局快捷键（非输入框焦点时），使中文输入法开启状态下
 * `？`（Shift+Slash）、`、`（Slash）、`\`（Backslash）、字母与数字键仍可稳定触发。
 */
export function getLogicalShortcutKey(event: KeyboardLikeEvent): string {
  const key = event.key ?? "";
  const code = event.code ?? "";
  const shift = Boolean(event.shiftKey);

  // 中文全角标点直接归一化
  if (key === "？") return "?";
  if (key === "、") return "/";
  if (key === "》") return ">";
  if (key === "《") return "<";

  // 常见 ASCII 单键与功能键直接返回
  if (
    key === "Escape" ||
    key === "Enter" ||
    key === "Tab" ||
    key === "Backspace" ||
    key === "Delete" ||
    key.startsWith("Arrow")
  ) {
    return key;
  }

  // 若是可打印 ASCII 字符（且未处于 Process 态），优先采用
  if (key.length === 1 && key.charCodeAt(0) >= 0x20 && key.charCodeAt(0) <= 0x7e) {
    return key.length === 1 && /[A-Z]/.test(key) ? key.toLowerCase() : key;
  }

  // 物理键位兜底（解决 macOS / Windows 中文 IME 下 key === "Process" 或全角字符）
  if (code === "Slash") return shift ? "?" : "/";
  if (code === "Backslash") return "\\";
  if (code === "Period") return shift ? ">" : ".";
  if (code === "Comma") return shift ? "<" : ",";
  if (code === "BracketLeft") return "[";
  if (code === "BracketRight") return "]";
  if (code.startsWith("Key") && code.length === 4) {
    return code.slice(3).toLowerCase();
  }
  if (code.startsWith("Digit") && code.length === 6) {
    return code.slice(5);
  }
  if (code.startsWith("Numpad") && /^Numpad\d$/.test(code)) {
    return code.slice(6);
  }

  return key.toLowerCase();
}
