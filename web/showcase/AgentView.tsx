import { useCallback, useEffect, useRef, useState } from "react";
import { AgentWorkflowTemplatesCard } from "@/components/yunshu/agent/AgentWorkflowTemplatesCard";
import { money } from "@/lib/format";
import { usePrivacy } from "@/lib/privacy";
import { agentQueue, type PendingEntry } from "./fixtures/agentQueue";

type Decision = "confirm" | "reject";
interface Receipt {
  id: string;
  merchant: string;
  decision: Decision;
  hash: string;
}
export async function auditHash(previous: string, entry: PendingEntry, decision: Decision) {
  const bytes = new TextEncoder().encode(
    JSON.stringify([previous, entry.id, entry.date, entry.merchant, entry.category, entry.minor, decision]),
  );
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function AgentView() {
  const { masked } = usePrivacy();
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const pending = agentQueue.filter((row) => !receipts.some((r) => r.id === row.id));
  const selected = Math.max(0, Math.min(index, pending.length - 1));
  const current = pending[selected];
  const confirmed = receipts.filter((r) => r.decision === "confirm").length;
  const decide = useCallback(
    async (decision: Decision) => {
      if (paused || busy.current || !current) return;
      busy.current = true;
      try {
        const hash = await auditHash(receipts.at(-1)?.hash ?? "0".repeat(64), current, decision);
        setReceipts([...receipts, { id: current.id, merchant: current.merchant, decision, hash }]);
        setError("");
      } catch {
        setError("未能生成审计记录。请使用 HTTPS 或 localhost 后重试。");
      } finally {
        busy.current = false;
      }
    },
    [paused, current, receipts],
  );

  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      if (
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.repeat ||
        e.isComposing ||
        document.querySelector('[role="dialog"]') ||
        (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"]'))
      )
        return;
      switch (e.key.toLowerCase()) {
        case "j":
          setIndex(Math.min(selected + 1, pending.length - 1));
          break;
        case "k":
          setIndex(Math.max(0, selected - 1));
          break;
        case "c":
          void decide("confirm");
          break;
        case "x":
          void decide("reject");
          break;
        default:
          return;
      }
      e.preventDefault();
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [decide, selected, pending.length]);

  return (
    <>
      <header className="page-intro">
        <h1>Agent 连接与审阅</h1>
        <p>草稿先进入待审队列。每次确认或驳回，都会留下一条可核对的记录。</p>
      </header>
      <section className="exhibit">
        <div>
          <h2>核对待审流水</h2>
          <p>用 J / K 选择下一笔或上一笔，用 C 确认、X 驳回。本页练习只保留在当前页面。</p>
          <dl className="scope-list">
            <dt>密钥校验</dt>
            <dd>Argon2id</dd>
            <dt>R</dt>
            <dd>读取账目</dd>
            <dt>D</dt>
            <dd>创建草稿</dd>
            <dt>C</dt>
            <dd>逐笔人工确认</dd>
          </dl>
        </div>
        <div className="review-desk">
          <div className="desk-head">
            <span aria-live="polite">
              待审 {pending.length} · 已确认 <b data-testid="confirmed-count">{confirmed}</b> · 已驳回{" "}
              {receipts.length - confirmed}
            </span>
            <button className="quiet-button" aria-pressed={paused} onClick={() => setPaused(!paused)}>
              {paused ? "恢复写入" : "暂停写入"}
            </button>
          </div>
          {paused && <p role="status">写入已暂停，仍可浏览待审条目。</p>}
          {pending.map((r, i) => (
            <button
              className="entry-row"
              aria-pressed={i === selected}
              key={r.id}
              onClick={() => setIndex(i)}
            >
              <time>{r.date}</time>
              <strong>{r.merchant}</strong>
              <span>{r.category}</span>
              <b>{masked ? "****" : money(r.minor)}</b>
            </button>
          ))}
          {!pending.length && <p role="status">所有流水已核对。</p>}
          <div className="desk-actions">
            <button
              className="primary-action"
              disabled={!current || paused}
              onClick={() => void decide("confirm")}
            >
              确认入账 <kbd>C</kbd>
            </button>
            <button
              className="quiet-button"
              disabled={!current || paused}
              onClick={() => void decide("reject")}
            >
              驳回 <kbd>X</kbd>
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
          <h3>SHA-256 审计记录</h3>
          {receipts.length === 0 ? (
            <p>核对第一笔后，可在这里查看哈希值。</p>
          ) : (
            <ol className="audit-log" aria-live="polite">
              {receipts.map((r) => (
                <li key={r.id}>
                  <strong>{r.merchant}</strong> · {r.decision === "confirm" ? "已确认" : "已驳回"}
                  <code>{r.hash}</code>
                </li>
              ))}
            </ol>
          )}
        </div>
      </section>
      <section className="exhibit template-band">
        <div>
          <h2>连接本地账本</h2>
          <p>选择客户端，复制配置后填入自己签发的密钥。</p>
        </div>
        <AgentWorkflowTemplatesCard />
      </section>
    </>
  );
}
