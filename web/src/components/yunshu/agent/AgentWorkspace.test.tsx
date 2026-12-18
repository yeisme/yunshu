import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { RunSnapshot } from "@/mygo";
import { MarkdownBlock } from "./MarkdownBlock";
import { AgentRunCard } from "./AgentRunCard";

describe("Native Agent Workspace UI", () => {
  test("MarkdownBlock renders headings, lists, tables, and code safely without raw HTML injection", () => {
    const md = [
      "# 2026年11月财务复盘",
      "",
      "本月支出 **¥7,728.71**，共 `467` 笔，含 `<script>alert(1)</script>` 商户名。",
      "",
      "| 分类 | 金额 |",
      "| --- | --- |",
      "| 住房 | ¥3,800.00 |",
      "| 餐饮 | ¥1,240.50 |",
      "",
      "- 核对 25 笔待确认账目",
      "- 检查微信来源覆盖缺口",
    ].join("\n");

    const html = renderToStaticMarkup(<MarkdownBlock content={md} />);
    expect(html.includes("<h1")).toBe(false);
    expect(html.includes("<h2")).toBe(true);
    expect(html.includes("<table")).toBe(true);
    expect(html.includes("¥3,800.00")).toBe(true);
    expect(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;")).toBe(true);
    expect(html.includes("<script>")).toBe(false);
  });

  test("AgentRunCard renders execution plan, tool trace, D-to-C approval actions, and artifact card", () => {
    const run: RunSnapshot = {
      run_id: "agr_test_1",
      session_id: "ags_test_1",
      prompt: "分析本月预算并记一笔蓝瓶咖啡",
      context: { route: "overview", month: "2026-11" },
      provider: "deepseek",
      model: "deepseek-chat",
      status: "completed",
      plan: [
        { id: "p1", title: "读取工作空间与预算", status: "completed", detail: "完成" },
        { id: "p2", title: "创建待确认草稿并发布报告", status: "completed" },
      ],
      steps: [
        {
          step_id: "agst_1",
          run_id: "agr_test_1",
          seq: 1,
          kind: "tool_call",
          tool_name: "workspace_overview",
          title: "读取工作空间与基础目录",
          status: "completed",
          input_json: "{}",
          output_json: '{"ok":true}',
          refs: ["workspace:2026-11"],
          summary: "本月支出 ¥7,728.71",
          duration_ms: 18,
          created_at: "2026-11-30T10:00:00+08:00",
          updated_at: "2026-11-30T10:00:00+08:00",
        },
      ],
      proposals: [
        {
          proposal_id: "prop_1",
          kind: "ledger_draft",
          action: "yunshu.ledger.confirm",
          target_id: "ent_draft_1",
          title: "待确认记账 · 蓝瓶咖啡",
          summary: "2026-11-30 · ¥68.00 · 蓝瓶咖啡",
          amount_minor: 6800,
          currency: "CNY",
          needs_approval: true,
          status: "pending",
          refs: ["ent_draft_1"],
        },
      ],
      artifacts: [
        {
          artifact_id: "aga_1",
          session_id: "ags_test_1",
          run_id: "agr_test_1",
          kind: "report",
          title: "11月财务体检报告",
          summary: "包含关键指标与待办清单",
          content_md: "## 结论\n\n一切可控。",
          data_json: "{}",
          refs: ["workspace:2026-11"],
          pinned: false,
          created_at: "2026-11-30T10:00:01+08:00",
          updated_at: "2026-11-30T10:00:01+08:00",
        },
      ],
      final_answer: "已完成分析，请点击上方按钮批准落印蓝瓶咖啡草稿。",
      tool_call_count: 1,
      draft_count: 1,
      artifact_count: 1,
      prompt_tokens: 320,
      completion_tokens: 80,
      started_at: "2026-11-30T10:00:00+08:00",
      finished_at: "2026-11-30T10:00:02+08:00",
      updated_at: "2026-11-30T10:00:02+08:00",
    };

    const html = renderToStaticMarkup(
      <AgentRunCard
        run={run}
        onCancel={() => undefined}
        onRetry={() => undefined}
        onOpenArtifact={() => undefined}
        onProposalMutated={() => undefined}
      />,
    );

    expect(html.includes('data-testid="agent-run-plan-agr_test_1"')).toBe(true);
    expect(html.includes("读取工作空间与预算")).toBe(true);
    expect(html.includes('data-testid="agent-proposal-approve-ent_draft_1"')).toBe(true);
    expect(html.includes("批准落印")).toBe(true);
    expect(html.includes("¥68.00")).toBe(true);
    expect(html.includes('data-testid="agent-artifact-card-aga_1"')).toBe(true);
    expect(html.includes("11月财务体检报告")).toBe(true);
  });
});
