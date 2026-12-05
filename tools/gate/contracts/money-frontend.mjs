import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

const componentAmounts = new Map([["MoneyCell", "minor"], ["DeltaBadge", "deltaMinor"], ["AnimatedAmount", "minor"]]);
const nullable = new Set(["money", "moneyLabel", "formatChartMoneyAxis", "formatKpiAmount", ...componentAmounts.keys()]);
const formatters = new Set([...nullable, "moneyCompact", "moneyAxis", "phoneCellAmount"]);
const numeric = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?)n?$/;

// Keep offsets, skip comments and literal contents, and visit executable
// substitutions inside template strings. Only the money-related tokens are
// interpreted. TypeScript/JSX syntax outside those expressions is left alone.
function tokenize(source) {
  const tokens = [];
  const token = /\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\[^]|[^"\\\r\n])*"|'(?:\\[^]|[^'\\\r\n])*'|(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?)n?|[A-Za-z_$][\w$]*|\?\?|\?\.|===|!==|==|!=|>=|<=|\*\*|&&|\|\||[^]/gy;
  let i = 0;

  function emit(text, at) {
    tokens.push({ text, at });
  }

  function code(interpolation = false) {
    let braces = 0;
    while (i < source.length) {
      const at = i;
      if (source[i] === "`") {
        template();
        continue;
      }
      token.lastIndex = i;
      const [text] = token.exec(source);
      i = token.lastIndex;
      if (/^\s|^\/\/|^\/\*/.test(text)) continue;
      emit(text, at);
      if (text === "{") braces += 1;
      if (text === "}") {
        if (braces === 0 && interpolation) return;
        braces -= 1;
      }
    }
  }

  function template() {
    emit("`", i++);
    while (i < source.length) {
      if (source[i] === "\\") {
        i += 2;
      } else if (source[i] === "`") {
        emit("`", i++);
        return;
      } else if (source.startsWith("${", i)) {
        emit("{", i + 1);
        i += 2;
        code(true);
      } else {
        i += 1;
      }
    }
  }

  code();
  return tokens;
}

function expressionEnd(tokens, start, delimiters) {
  const close = { "(": ")", "[": "]", "{": "}" };
  const stack = [];
  for (let i = start; i < tokens.length; i += 1) {
    const { text } = tokens[i];
    if (stack.length === 0 && delimiters.has(text)) return i;
    if (text === stack.at(-1)) stack.pop();
    else if (Object.hasOwn(close, text)) stack.push(close[text]);
  }
  return tokens.length;
}

// Only evaluate a closed grammar of primitive literals, numeric operators
// and these pure intrinsics. Never execute an arbitrary source expression.
const unknown = Symbol("runtime value");
const numbers = new Set(["NaN", "Infinity", "null", "undefined", "true", "false"]);
const operators = new Set(["(", ")", "+", "-", "*", "/", "%", "**", "?", ":", "??", "||", "&&", "===", "!==", "<", ">", "<=", ">=", ","]);
const intrinsics = new Set([
  "Math.abs", "Math.round", "Math.trunc", "Math.floor", "Math.ceil",
  "Math.min", "Math.max", "Number.MAX_SAFE_INTEGER", "Number.MIN_SAFE_INTEGER",
  "Number.NaN", "Number.POSITIVE_INFINITY", "Number.NEGATIVE_INFINITY",
]);

function constantValue(tokens) {
  const parts = tokens.map(({ text }) => text);
  // A type assertion cannot change a runtime number into integer cents.
  while (["as", "satisfies"].includes(parts.at(-2)) && numbersOrTypes.has(parts.at(-1))) {
    parts.splice(-2);
  }
  if (parts.length === 1 && /^["']/.test(parts[0])) return "";
  if (parts.length === 2 && parts.every((part) => part === "`")) return "";
  if (parts.length === 0 || parts.length > 80) return unknown;
  const expression = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    const member = parts[i + 1] === "." ? `${part}.${parts[i + 2]}` : "";
    if (intrinsics.has(member)) {
      expression.push(member);
      i += 2;
    } else if (operators.has(part) || numbers.has(part) || numeric.test(part)) {
      expression.push(part);
    } else {
      return unknown;
    }
  }
  try {
    return runInNewContext(`(${expression.join(" ")})`, Object.create(null), {
      timeout: 100,
      contextCodeGeneration: { strings: false, wasm: false },
    });
  } catch {
    return unknown;
  }
}

const callEnd = new Set([",", ")"]);
const braceEnd = new Set(["}"]);
const tagEnd = new Set([">", "/"]);
const constEnd = new Set([";", ",", "}"]);
const numbersOrTypes = new Set(["number", "unknown", "any", "const", "bigint", "string", "boolean"]);

function lineAt(source, at) {
  return source.slice(0, at).split("\n").length;
}

function checkSource(file, source) {
  const tokens = tokenize(source);
  const errors = [];
  const nameAt = (i) => tokens[i]?.text;
  const aliases = new Map();
  for (const match of source.matchAll(/\bimport\s*\{([^}]+)\}\s*from\s*["'][^"']+["']/g)) {
    for (const alias of match[1].matchAll(/\b(\w+)\s+as\s+(\w+)\b/g)) {
      if (formatters.has(alias[1])) aliases.set(alias[2], alias[1]);
    }
  }

  function report(at, entry) {
    errors.push(`${file}:${lineAt(source, at)}: [money] ${entry} 的金额入参必须是安全整数分；转换并校验 Number.isSafeInteger，未知金额保留 null（支持可空的入口）`);
  }

  // Track straight-line const initializers within the current block. Skip
  // names with multiple earlier declarations instead of guessing a binding.
  const scopes = [new Map()];
  function valueOf(arg) {
    if (arg.length === 1) {
      for (let i = scopes.length - 1; i >= 0; i -= 1) {
        if (scopes[i].has(arg[0].text)) return scopes[i].get(arg[0].text);
      }
    }
    return constantValue(arg);
  }

  function inspect(entry, start, end) {
    if (start === end || !tokens[start]) return;
    const value = valueOf(tokens.slice(start, end));
    if (value !== unknown && !Number.isSafeInteger(value) && !(value == null && nullable.has(entry))) {
      report(tokens[start].at, entry);
    }
  }

  for (let i = 0; i < tokens.length; i += 1) {
    const name = nameAt(i);
    if (name === "{") scopes.push(new Map());
    if (name === "}" && scopes.length > 1) scopes.pop();
    if (name === "const" && nameAt(i + 2) === "=") {
      const start = i + 3;
      const end = expressionEnd(tokens, start, constEnd);
      const bindings = scopes.at(-1);
      const binding = nameAt(i + 1);
      bindings.set(binding, bindings.has(binding) ? unknown : valueOf(tokens.slice(start, end)));
    }
    const entry = aliases.get(name) ?? name;
    const amountProp = componentAmounts.get(entry);
    if (amountProp && nameAt(i - 1) === "<") {
      const end = expressionEnd(tokens, i + 1, tagEnd);
      for (let j = i + 1; j < end; j += 1) {
        if (nameAt(j) === "{") {
          j = expressionEnd(tokens, j + 1, braceEnd);
        } else if (nameAt(j) === amountProp && nameAt(j + 1) === "=") {
          if (nameAt(j + 2) === "{") {
            inspect(entry, j + 3, expressionEnd(tokens, j + 3, braceEnd));
          } else {
            report(tokens[j].at, entry);
          }
        } else if (nameAt(j) === amountProp) {
          report(tokens[j].at, entry);
        }
      }
    } else if (formatters.has(entry) && !amountProp && nameAt(i + 1) === "(" &&
        nameAt(i - 1) !== "function") {
      inspect(entry, i + 2, expressionEnd(tokens, i + 2, callEnd));
    }
  }
  return errors;
}

function checkFixture(file, source) {
  try {
    JSON.parse(source);
  } catch (error) {
    return [`${file}:1: [money] 前端数据快照 JSON 无法解析；修复快照：${error.message}`];
  }
  const tokens = tokenize(source);
  const errors = [];
  for (let i = 0; i < tokens.length - 2; i += 1) {
    const { text, at } = tokens[i];
    if (!text.startsWith('"') || tokens[i + 1].text !== ":") continue;
    const name = JSON.parse(text);
    if (!name.endsWith("_minor")) continue;
    const value = tokens[i + 2].text;
    if (value === "null") continue;
    const parsed = value === "-" ? -Number(tokens[i + 3].text) : Number(value);
    if (!Number.isSafeInteger(parsed)) {
      errors.push(`${file}:${lineAt(source, at)}: [money] 数据快照的 ${name} 必须是安全整数分或 null；修正数据源并重新生成快照`);
    }
  }
  return errors;
}

async function sourceFiles(root, dir = "web/src") {
  const files = [];
  for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) files.push(...await sourceFiles(root, file));
    else if (entry.isFile() && /\.(ts|tsx|json)$/.test(file) && !/\.test\.[tj]sx?$/.test(file)) files.push(file);
  }
  return files.sort();
}

export async function checkFrontendMoney(root) {
  const files = await sourceFiles(root);
  if (files.length === 0) return ["web/src:1: [money] 未找到 TypeScript 源码；恢复前端源码"];
  const errors = [];
  for (const file of files) {
    const source = await readFile(join(root, file), "utf8");
    const check = file.endsWith(".json") ? checkFixture : checkSource;
    errors.push(...check(file, source));
  }
  return errors;
}
