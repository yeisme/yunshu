// Use this file as an agent-browser --init-script, then eval --stdin on #/today.
// Seed only the browser preview's private, cloned replay snapshot. The actual
// QueryEntriesPage and EntriesSummary handlers do all filtering and aggregation.
(async () => {
  if (!window.mygo) {
    if (!new URLSearchParams(location.search).has("bench50k")) return;
    const clone = window.structuredClone;
    window.structuredClone = function (source, options) {
      const copy = clone(source, options);
      const entries = copy?.demo?.["Ledger.Entries"];
      if (entries) {
        window.structuredClone = clone;
        const sample = entries.rows;
        entries.rows = Array.from({ length: 50_000 }, (_, i) => ({
          ...sample[i % sample.length], entry_id: "bench_" + String(i).padStart(5, "0"),
          merchant_name: "样本商户" + (i % 16), currency: "CNY", amount_minor: i + 100,
          direction: "expense", status: i % 50 === 0 ? "confirmed" : "excluded", pending_reason: null,
        }));
        window.ledgerBenchSeeded = entries.rows.length;
      }
      return copy;
    };
    return;
  }
  if (!window.mygo.preview || location.hash !== "#/today" || window.ledgerBenchSeeded !== 50_000) {
    throw Error("Open the built preview at /?bench50k=1&dataset=real#/today with ledger-render-bench.js as an init script");
  }
  const rt = window.mygo;
  const original = rt.callWith;
  const methods = {};
  const encoder = new TextEncoder();
  const bytes = value => encoder.encode(JSON.stringify(value) ?? "null").length;
  const tasks = [];
  const observer = new PerformanceObserver(list => tasks.push(...list.getEntries().map(e => e.duration)));
  let total;
  rt.callWith = async function (method, params, options) {
    const stats = methods[method] ??= { calls: 0, requestBytes: 0, responseBytes: 0 };
    stats.calls++;
    stats.requestBytes += bytes([method, params]);
    const response = await original.call(rt, method, params, options);
    stats.responseBytes += bytes(response);
    if (method === "Ledger.EntriesSummary") total = response.total;
    return response;
  };
  try {
    observer.observe({ type: "longtask" });
    const start = performance.now();
    location.hash = "/ledger";
    const selector = 'tr[data-entry-id^="bench_"]';
    while (document.querySelectorAll(selector).length !== 50) {
      if (performance.now() - start > 30000) throw Error("Timed out waiting for the first 50 benchmark rows");
      await new Promise(requestAnimationFrame);
    }
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const readyMs = performance.now() - start;
    tasks.push(...observer.takeRecords().map(e => e.duration));
    if (total !== 50_000 || !methods["Ledger.QueryEntriesPage"] || methods["Ledger.Entries"]) throw Error("Unexpected ledger RPC flow");
    const sum = k => Object.values(methods).reduce((n, m) => n + m[k], 0);
    return { rows: total, tableRows: document.querySelectorAll(selector).length, readyMs, maxLongTaskMs: Math.max(0, ...tasks),
      longTasks: tasks.length, rpcCount: sum("calls"), requestBytes: sum("requestBytes"), responseBytes: sum("responseBytes"), methods };
  } finally {
    observer.disconnect();
    rt.callWith = original;
  }
})()
