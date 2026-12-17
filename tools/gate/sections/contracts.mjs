import { check as checkMoney } from "../contracts/money.mjs";
import { check as checkVisual } from "../contracts/visual.mjs";
import { check as checkHex } from "../contracts/hex.mjs";
import { check as checkLedgerDelete } from "../contracts/ledger-delete.mjs";
import { check as checkTimezone } from "../contracts/timezone.mjs";
import { check as checkRoutes } from "../contracts/routes.mjs";
import { check as checkSpecSync } from "../contracts/spec-sync.mjs";
import { check as checkBindingParity } from "../contracts/binding-parity.mjs";
import { check as checkFrontendCraft } from "../contracts/frontend-craft.mjs";
import { check as checkUpdateContract } from "../contracts/update-contract.mjs";

export const name = "contracts";
export const parallelGroup = 2;
export const needsBuild = false;

const checks = [
  ["money", checkMoney],
  ["visual", checkVisual],
  ["hex", checkHex],
  ["ledger-delete", checkLedgerDelete],
  ["timezone", checkTimezone],
  ["routes", checkRoutes],
  ["spec-sync", checkSpecSync],
  ["binding-parity", checkBindingParity],
  ["frontend-craft", checkFrontendCraft],
  ["update-contract", checkUpdateContract],
];

export async function run(ctx) {
  const items = await Promise.all(checks.map(async ([name, check]) => {
    const started = performance.now();
    let diagnostics;
    try {
      diagnostics = await check(ctx);
    } catch (error) {
      diagnostics = [`tools/gate/contracts/${name}.mjs:1: 检查无法执行，修复后重跑：${error.message}`];
    }
    return {
      name,
      ok: diagnostics.length === 0,
      ms: Math.round(performance.now() - started),
      output: diagnostics.join("\n"),
    };
  }));
  const passed = items.filter((item) => item.ok).length;
  return { ok: passed === checks.length, detail: `${passed}/${checks.length} 契约通过`, items };
}
