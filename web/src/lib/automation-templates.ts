function baseUrl(hubUrl: string): string {
  return (hubUrl || "https://<mac>.<tailnet>.ts.net").replace(/\/$/, "");
}
export function buildScriptableWidgetScript(hubUrl: string): string {
  const url = baseUrl(hubUrl);
  return `// Yunshu Widget v2\nconst HUB = ${JSON.stringify(`${url}/v1/widgets/snapshot`)};\nconst TOKEN = args.widgetParameter || "yst_";\nconst request = new Request(HUB);\nrequest.headers = { Authorization: "Bearer " + TOKEN };\nrequest.url += "?masked=1";\nconst snapshot = await request.loadJSON();\nconst widget = new ListWidget();\nwidget.addText(snapshot.today?.safe_to_spend_text || "—");\nScript.setWidget(widget);\nScript.complete();`;
}
export function buildHttpShortcutsConfig(hubUrl: string): string {
  const url = baseUrl(hubUrl);
  return JSON.stringify(
    {
      name: "云枢快速记账",
      request: {
        method: "POST",
        url: `${url}/v1/shortcuts/quick-capture`,
        headers: {
          Authorization: "Bearer yst_",
          "Content-Type": "application/json",
        },
        body: {
          amount_minor: "整数分",
          currency: "CNY",
          text: "输入内容",
          idempotency_key: "shortcut_时间戳",
        },
      },
      steps: ["获取输入", "金额乘以 100 并取整", "发送 JSON 请求"],
    },
    null,
    2,
  );
}
export function buildIosShortcutsGuide(hubUrl: string): string {
  const url = baseUrl(hubUrl);
  return [
    `云枢快捷指令一键记一笔`,
    `1. 询问输入并解析金额`,
    `2. 使用整数分，不使用浮点数`,
    `3. POST ${url}/v1/shortcuts/quick-capture`,
    `4. Authorization: Bearer yst_…（scope: capture:confirm）`,
    `5. 传入 idempotency_key，显示服务端结果`,
  ].join("\n");
}
