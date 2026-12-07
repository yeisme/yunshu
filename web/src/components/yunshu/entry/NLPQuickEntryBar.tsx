import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Bot, Calendar, CreditCard, Hash, Sparkles, Split, Tag, Wand2 } from "lucide-react";
import { QuickEntry } from "@/mygo";
import { Button } from "@/components/ui/button";
import { money } from "@/lib/format";
import { isImeComposing, normalizeQuickEntryInput } from "@/lib/ime";
import { cn } from "@/lib/utils";

export interface NLPQuickDraft {
  raw_text: string;
  direction: "expense" | "income";
  amount_minor: number | null;
  currency: string;
  business_date: string;
  merchant_name: string;
  account_hint: string | null;
  category_hint: string | null;
  tag_names: string[];
  aa_people: number | null;
  my_share_minor: number | null;
  receivable_minor: number | null;
  engine: "local" | "ai";
}

const INCOME_KEYWORDS = ["工资", "薪资", "奖金", "分红", "报销到账", "退款", "收款", "转入", "收入", "稿费", "副业收入"];
const CATEGORY_RULES: readonly [RegExp, string][] = [
  [/海底捞|午饭|晚饭|早饭|奶茶|咖啡|星巴克|瑞幸|麦当劳|肯德基|外卖|聚餐|烧烤|火锅|餐饮|吃饭/, "餐饮"],
  [/地铁|公交|打车|滴滴|高铁|机票|加油|停车|充电|交通/, "交通"],
  [/房租|水电|物业|宽带|话费|燃气/, "居住"],
  [/超市|盒马|山姆|京东|淘宝|拼多多|日用|买菜/, "日用购物"],
  [/电影|游戏|Steam|会员|订阅|Apple|iCloud|ChatGPT|Claude|音乐/, "娱乐与订阅"],
  [/医院|买药|体检|牙科|挂号/, "医疗健康"],
];
const ACCOUNT_HINTS = ["招行卡", "招行信用卡", "招商银行", "微信零钱", "微信", "支付宝", "花呗", "工行", "建行", "中行", "农行", "交行", "现金", "余额宝"];

function shiftDateISO(baseDate: string, deltaDays: number): string {
  const parts = baseDate.split("-").map(Number);
  const d = new Date(Date.UTC(parts[0] || 2026, (parts[1] || 1) - 1, parts[2] || 1));
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

/**
 * 0ms 纯本地中文自然语言记账解析器（对齐 spec/CONTRACT-V2.md §3.3）：
 * - 示例：「昨晚和朋友吃海底捞 AA 240 招行卡 #聚餐」
 * - 零网络请求，M3 后端上线后支持可选切换到后端本地/AI 解析引擎。
 */
export function parseQuickEntryLocal(text: string, todayISO: string): NLPQuickDraft {
  const trimmed = normalizeQuickEntryInput(text).trim();
  let working = trimmed;

  // 1. 提取 #标签
  const tagNames: string[] = [];
  working = working.replace(/#([^\s#]{1,24})/g, (_, tag: string) => {
    if (!tagNames.includes(tag)) tagNames.push(tag);
    return " ";
  });

  // 2. 日期识别
  let businessDate = todayISO;
  if (/前天|前晚/.test(working)) {
    businessDate = shiftDateISO(todayISO, -2);
    working = working.replace(/前天|前晚/g, " ");
  } else if (/昨天|昨晚|昨儿/.test(working)) {
    businessDate = shiftDateISO(todayISO, -1);
    working = working.replace(/昨天|昨晚|昨儿/g, " ");
  } else if (/今天|今晚|中午|早上|刚刚/.test(working)) {
    working = working.replace(/今天|今晚|中午|早上|刚刚/g, " ");
  } else {
    const isoMatch = working.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
    if (isoMatch) {
      businessDate = isoMatch[1]!;
      working = working.replace(isoMatch[0], " ");
    }
  }

  // 3. AA / 人数识别（带「人」字才识别人数，避免把「AA 240」中的金额 240 误当人数）
  let aaPeople: number | null = null;
  const aaNumMatch = working.match(/(?:AA|aa|平摊)\s*(\d+)\s*人|(\d+)\s*人\s*(?:AA|aa|平摊)/);
  if (aaNumMatch) {
    const n = Number(aaNumMatch[1] || aaNumMatch[2]);
    if (n >= 2 && n <= 30) aaPeople = n;
    working = working.replace(aaNumMatch[0], " ");
  } else if (/\bAA\b|平摊/i.test(working)) {
    aaPeople = 2;
    working = working.replace(/\bAA\b|平摊/gi, " ");
  }

  // 4. 账户线索
  let accountHint: string | null = null;
  for (const hint of ACCOUNT_HINTS) {
    if (working.includes(hint)) {
      accountHint = hint;
      working = working.replace(hint, " ");
      break;
    }
  }

  // 5. 金额与币种
  let currency = "CNY";
  if (/USD|美元|\$/i.test(working)) currency = "USD";
  else if (/HKD|港币|港元/i.test(working)) currency = "HKD";
  else if (/EUR|欧元|€/i.test(working)) currency = "EUR";
  else if (/JPY|日元/i.test(working)) currency = "JPY";

  let amountMinor: number | null = null;
  const amtMatch = working.match(/(?:[¥$€£]\s*)?(\d+(?:\.\d{1,2})?)\s*(?:元|块|rmb|cny|usd|hkd)?/i);
  if (amtMatch) {
    const raw = amtMatch[1]!;
    const [wholeStr, fracStr = ""] = raw.split(".");
    const padded = (fracStr + "00").slice(0, 2);
    const minor = Number(wholeStr) * 100 + Number(padded);
    if (Number.isSafeInteger(minor) && minor > 0) {
      amountMinor = minor;
      working = working.replace(amtMatch[0], " ");
    }
  }

  // 6. 方向与分类推断
  const direction: "expense" | "income" = INCOME_KEYWORDS.some((kw) => trimmed.includes(kw))
    ? "income"
    : "expense";
  let categoryHint: string | null = null;
  for (const [re, cat] of CATEGORY_RULES) {
    if (re.test(trimmed)) {
      categoryHint = cat;
      break;
    }
  }

  // 7. 清理残留词得到商户/摘要
  const merchantName = working
    .replace(/和朋友|跟同事|和同事|吃了|买了|喝了|花了|支出|消费|付了|用|刷/g, " ")
    .replace(/(?:^|\s)[吃买喝](?=\S)/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const myShareMinor =
    amountMinor != null && aaPeople != null && aaPeople >= 2
      ? Math.round(amountMinor / aaPeople)
      : null;
  const receivableMinor =
    amountMinor != null && myShareMinor != null ? Math.max(0, amountMinor - myShareMinor) : null;

  return {
    raw_text: trimmed,
    direction,
    amount_minor: amountMinor,
    currency,
    business_date: businessDate,
    merchant_name: merchantName || categoryHint || "快速记账",
    account_hint: accountHint,
    category_hint: categoryHint,
    tag_names: tagNames,
    aa_people: aaPeople,
    my_share_minor: myShareMinor,
    receivable_minor: receivableMinor,
    engine: "local",
  };
}

/**
 * 流水页顶部嵌入式「一句话自然语言快记条」
 * - 实时 0ms 预览结构化解析结果（金额、日期、账户、分类、AA 拆分、#标签）；
 * - 若用户在设置页显式启用了 Ollama / OpenAI-compatible 模型，支持主动点击「AI 解析」增强；
 * - 按回车直接触发回调原子写入流水、标签与 AA 拆分。
 */
export function NLPQuickEntryBar({
  todayISO,
  onCommitDraft,
  className,
}: {
  todayISO: string;
  onCommitDraft: (draft: NLPQuickDraft) => void;
  className?: string;
}) {
  const [text, setText] = useState("");
  const [aiEnabled, setAiEnabled] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiOverride, setAiOverride] = useState<{ raw: string; draft: NLPQuickDraft } | null>(null);

  useEffect(() => {
    let active = true;
    QuickEntry.getAIConfig()
      .then((cfg) => {
        if (active) setAiEnabled(Boolean(cfg?.enabled));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const localDraft = useMemo(
    () => (text.trim().length > 0 ? parseQuickEntryLocal(text, todayISO) : null),
    [text, todayISO],
  );
  const draft = aiOverride && aiOverride.raw === text.trim() ? aiOverride.draft : localDraft;

  const handleAIParse = async () => {
    const clean = text.trim();
    if (!clean || aiBusy) return;
    setAiBusy(true);
    try {
      const res = await QuickEntry.parseText({ text: clean, use_ai: true });
      const base = parseQuickEntryLocal(clean, todayISO);
      setAiOverride({
        raw: clean,
        draft: {
          ...base,
          direction: res.direction === "income" ? "income" : "expense",
          amount_minor: res.amount_minor ?? base.amount_minor,
          currency: res.currency || base.currency,
          business_date: res.business_date || base.business_date,
          merchant_name: res.merchant_name || base.merchant_name,
          tag_names: res.tag_names && res.tag_names.length > 0 ? res.tag_names : base.tag_names,
          aa_people: res.aa_split?.people_count ?? base.aa_people,
          my_share_minor: res.aa_split?.my_share_minor ?? base.my_share_minor,
          receivable_minor: res.aa_split?.receivable_minor ?? base.receivable_minor,
          engine: res.engine === "ai" ? "ai" : "local",
        },
      });
    } catch {
      // 优雅降级保留本地 0ms 解析结果
    } finally {
      setAiBusy(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!draft || draft.amount_minor == null) return;
    onCommitDraft(draft);
    setText("");
    setAiOverride(null);
  };

  return (
    <form
      onSubmit={handleSubmit}
      data-testid="nlp-quick-entry-bar"
      className={cn(
        "ys-spatial-card flex w-full min-w-0 flex-col gap-2.5 rounded-2xl p-3.5",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
          <Wand2 className="size-4" aria-hidden="true" />
        </div>
        <input
          type="text"
          size={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && isImeComposing(e)) {
              e.preventDefault();
            }
          }}
          placeholder="一句话快记：如「昨晚海底捞 AA 240 招行卡 #聚餐」或「地铁 6 微信」…"
          aria-label="一句话自然语言快记"
          data-testid="nlp-quick-input"
          className="h-9 w-0 min-w-0 flex-1 rounded-md bg-transparent text-sm max-md:text-base text-foreground placeholder:text-muted-foreground/75 focus-visible:ring-2 focus-visible:ring-ring/35 focus-visible:outline-none"
        />
        {aiEnabled && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!text.trim() || aiBusy}
            onClick={() => void handleAIParse()}
            data-testid="nlp-ai-parse-btn"
          >
            <Bot className="size-3.5" aria-hidden="true" />
            {aiBusy ? "AI 解析中…" : "AI 增强"}
          </Button>
        )}
        <Button
          type="submit"
          size="sm"
          disabled={!draft || draft.amount_minor == null}
          data-testid="nlp-quick-submit"
        >
          <Sparkles className="size-3.5" aria-hidden="true" />
          解析入账
        </Button>
      </div>

      {draft && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-border-hairline pt-2.5 text-xs">
          <span
            className={cn(
              "num inline-flex items-center rounded-full px-2.5 py-0.5 font-semibold",
              draft.direction === "income"
                ? "bg-positive-bg text-positive"
                : "bg-secondary text-foreground",
            )}
          >
            {draft.direction === "income" ? "收入" : "支出"}{" "}
            {draft.amount_minor != null ? money(draft.amount_minor, draft.currency) : "待识别金额"}
          </span>

          <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-foreground">
            {draft.merchant_name}
          </span>

          <span className="num inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-muted-foreground">
            <Calendar className="size-3" aria-hidden="true" />
            {draft.business_date}
          </span>

          {draft.account_hint && (
            <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-muted-foreground">
              <CreditCard className="size-3" aria-hidden="true" />
              {draft.account_hint}
            </span>
          )}

          {draft.category_hint && (
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-0.5 text-primary">
              <Tag className="size-3" aria-hidden="true" />
              {draft.category_hint}
            </span>
          )}

          {draft.aa_people != null && draft.my_share_minor != null && (
            <span className="num inline-flex items-center gap-1 rounded-full border border-warning/35 bg-warning-bg px-2.5 py-0.5 font-medium text-warning">
              <Split className="size-3" aria-hidden="true" />
              {draft.aa_people}人 AA · 自己 {money(draft.my_share_minor, draft.currency)}
            </span>
          )}

          {draft.tag_names.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center gap-0.5 rounded-full bg-muted px-2 py-0.5 text-muted-foreground"
            >
              <Hash className="size-3" aria-hidden="true" />
              {tag}
            </span>
          ))}
        </div>
      )}
    </form>
  );
}
