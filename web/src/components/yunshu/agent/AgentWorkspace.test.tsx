import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { RunSnapshot } from "@/mygo";
import { MarkdownBlock } from "./MarkdownBlock";
import { AgentRunCard, isSubstantiveAnswer } from "./AgentRunCard";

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
    // Short single-line reply stays quiet and does not show the fullscreen folio button
    expect(html.includes('data-testid="agent-run-folio-btn"')).toBe(false);
  });

  test("MarkdownBlock neutralizes unsafe javascript: links and renders editorial directives cleanly", () => {
    const md = [
      "## 核验要点",
      "",
      "请勿点击 [恶意链接](javascript:alert(1))，可查看 [安全文档](https://example.com/report)。",
      "",
      ":::kpi",
      "已核支出 | ¥7,728.71 | −8.4% | pos",
      ":::",
      "",
      ":::callout 口径说明",
      "仅统计已确认流水。",
      ":::",
    ].join("\n");

    const html = renderToStaticMarkup(<MarkdownBlock content={md} />);
    expect(html.includes("javascript:")).toBe(false);
    expect(html.includes('href="https://example.com/report"')).toBe(true);
    expect(html.includes("ys-ed-kpi-strip")).toBe(true);
    expect(html.includes("ys-ed-callout")).toBe(true);
    expect(html.includes("is-dropcap")).toBe(false);
  });

  test("AgentRunCard exposes 展开成册 button only for substantive completed answers", () => {
    expect(isSubstantiveAnswer("")).toBe(false);
    expect(isSubstantiveAnswer("已完成记账。")).toBe(false);
    expect(isSubstantiveAnswer("## 本月财务摘要\n\n支出受控。")).toBe(true);
    expect(isSubstantiveAnswer("- 核对餐饮支出\n- 检查订阅续费")).toBe(true);
    expect(isSubstantiveAnswer("| 分类 | 金额 |\n| --- | --- |\n| 餐饮 | ¥500 |")).toBe(true);
    expect(isSubstantiveAnswer("云".repeat(260))).toBe(true);

    const longRun: RunSnapshot = {
      run_id: "agr_test_long",
      session_id: "ags_test_1",
      prompt: "生成本月消费结构深度复盘",
      context: { route: "overview", month: "2026-12" },
      provider: "deepseek",
      model: "deepseek-chat",
      status: "completed",
      plan: [],
      steps: [],
      proposals: [],
      artifacts: [],
      final_answer: "## 本月核心结论\n\n- 居住支出保持稳定\n- 餐饮环比下降 14.2%",
      tool_call_count: 1,
      draft_count: 0,
      artifact_count: 0,
      prompt_tokens: 200,
      completion_tokens: 180,
      started_at: "2026-12-18T10:00:00+08:00",
      finished_at: "2026-12-18T10:00:02+08:00",
      updated_at: "2026-12-18T10:00:02+08:00",
    };

    const completedHtml = renderToStaticMarkup(
      <AgentRunCard
        run={longRun}
        onCancel={() => undefined}
        onRetry={() => undefined}
        onOpenArtifact={() => undefined}
        onProposalMutated={() => undefined}
      />,
    );
    expect(completedHtml.includes('data-testid="agent-run-folio-btn"')).toBe(true);
    expect(completedHtml.includes("展开成册")).toBe(true);

    const runningHtml = renderToStaticMarkup(
      <AgentRunCard
        run={{ ...longRun, status: "running" }}
        onCancel={() => undefined}
        onRetry={() => undefined}
        onOpenArtifact={() => undefined}
        onProposalMutated={() => undefined}
      />,
    );
    expect(runningHtml.includes('data-testid="agent-run-folio-btn"')).toBe(false);
  });
});
