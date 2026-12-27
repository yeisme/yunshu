function baseUrl(hubUrl: string): string {
  const raw = (hubUrl || "https://<mac>.<tailnet>.ts.net").trim();
  return raw
    .replace(/\/v1\/shortcuts\/quick-capture\/?$/i, "")
    .replace(/\/v1\/widgets\/snapshot\/?$/i, "")
    .replace(/\/+$/, "");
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
          amount_minor: 3500,
          currency: "CNY",
          direction: "expense",
          merchant_name: "咖啡",
          confirm: true,
          idempotency_key: "shortcut_{{timestamp}}",
        },
      },
      steps: [
        "创建金额输入变量（单位：元）并按整数分（× 100 取整）填入 amount_minor",
        "将 Authorization 中的 yst_ 替换为「自动化令牌管理」新签发的令牌",
        "发送 POST JSON 请求并查看返回的 entry_id 与 status",
      ],
    },
    null,
    2,
  );
}

export function buildIosShortcutsGuide(hubUrl: string): string {
  const url = baseUrl(hubUrl);
  return [
    `云枢快捷指令一键记一笔`,
    `1. 询问输入金额（元）与商户备注`,
    `2. 将金额乘以 100 取整为整数分（amount_minor），不使用浮点数`,
    `3. POST ${url}/v1/shortcuts/quick-capture`,
    `4. Authorization: Bearer yst_…（scope: capture:confirm）`,
    `5. JSON 体传入 amount_minor / currency / direction / confirm / idempotency_key，显示服务端结果`,
  ].join("\n");
}
