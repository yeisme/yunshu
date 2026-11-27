import { checkGoSource, runStandalone } from "./go-source.mjs";
import { checkFrontendMoney } from "./money-frontend.mjs";

export async function check(ctx) {
  const [go, frontend] = await Promise.all([
    checkGoSource(ctx, "money"),
    checkFrontendMoney(ctx.root),
  ]);
  return [...go, ...frontend];
}

await runStandalone(import.meta.url, "money", check);
