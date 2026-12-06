// Feed to agent-browser eval --stdin from the built preview's Today page.
(async () => {
  const rt = window.mygo;
  if (!rt?.preview || location.hash !== "#/today") throw Error("Open the demo preview on #/today first");
  const original = rt.callWith;
  const args = ["", "", "all", 0];
  const sample = await original.call(rt, "Ledger.Entries", args);
  if (!sample.rows.length) throw Error("Select the demo dataset first");
  const rows = Array.from({ length: 50_000 }, (_, i) => ({
    ...sample.rows[i % sample.rows.length], entry_id: "bench_" + i, status: "confirmed",
    direction: "expense", currency: "CNY", pending_reason: null,
  }));
  const page = { ...sample, rows, meta: { ...sample.meta, source_refs: rows.map((r) => r.entry_id) } };
  const durations = [];
  const observer = new PerformanceObserver((list) => durations.push(...list.getEntries().map((e) => e.duration)));
  let entryCalls = 0;
  rt.callWith = (method, params, options) => {
    if (method !== "Ledger.Entries") return original.call(rt, method, params, options);
    entryCalls++;
    return Promise.resolve(page);
  };
  try {
    const start = performance.now();
    observer.observe({ type: "longtask" });
    location.hash = "/ledger";
    while (!document.querySelector('tr[data-entry-id^="bench_"]')) {
      if (performance.now() - start > 30_000) throw Error("Timed out waiting for a desktop ledger row");
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    durations.push(...observer.takeRecords().map((e) => e.duration));
    return { rows: rows.length, tableRows: document.querySelectorAll("tr[data-entry-id]").length,
      readyMs: performance.now() - start, maxLongTaskMs: Math.max(0, ...durations), longTasks: durations.length, entryCalls };
  } finally {
    observer.disconnect();
    rt.callWith = original;
  }
})()
