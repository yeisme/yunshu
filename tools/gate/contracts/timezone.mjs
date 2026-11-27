import { checkGoSource, runStandalone } from "./go-source.mjs";

export async function check(ctx) {
  return checkGoSource(ctx, "timezone");
}

await runStandalone(import.meta.url, "timezone", check);
