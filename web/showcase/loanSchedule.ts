// Mirrors the two mortgage methods in internal/app/loan_schedule.go.
// Principal and interest stay in cents. Even the annuity factor is an exact fraction.
export type LoanMethod = "equal_installment" | "equal_principal";
export type PrepaymentMode = "reduce_term" | "reduce_payment";
export interface LoanTerms {
  principal: bigint;
  annualBps: bigint;
  months: number;
  method: LoanMethod;
}
export interface LoanMonth {
  principal: bigint;
  interest: bigint;
  balance: bigint;
  cumulativeInterest: bigint;
}
interface Prepayment {
  period: number;
  amount: bigint;
  mode: PrepaymentMode;
  original: readonly LoanMonth[];
}

const scale = 120_000n;
const round = (numerator: bigint, denominator: bigint) => (numerator + denominator / 2n) / denominator;

function payment(terms: LoanTerms, balance: bigint, periods: number) {
  if (terms.method === "equal_principal" || terms.annualBps === 0n) return balance / BigInt(periods);
  const power = (scale + terms.annualBps) ** BigInt(periods);
  return round(balance * terms.annualBps * power, scale * (power - scale ** BigInt(periods)));
}

export function loanSchedule(terms: LoanTerms, extra?: Prepayment): LoanMonth[] {
  let balance = terms.principal;
  let regular = payment(terms, balance, terms.months);
  let cumulativeInterest = 0n;
  const rows: LoanMonth[] = [];
  for (let period = 1; period <= terms.months && balance > 0n; period++) {
    const interest = round(balance * terms.annualBps, scale);
    let principal = terms.method === "equal_principal" ? regular : regular - interest;
    if (principal < 0n) principal = 0n;
    if (extra?.mode === "reduce_payment" && period > extra.period) {
      const minimum = balance - extra.original[period - 1]!.balance;
      if (principal < minimum) principal = minimum;
    }
    if (period === terms.months || principal > balance) principal = balance;
    balance -= principal;
    if (extra && period === extra.period) {
      if (extra.amount < 0n || extra.amount > balance) throw new RangeError("提前还款金额超出剩余本金");
      balance -= extra.amount;
      principal += extra.amount;
      if (extra.amount > 0n && balance > 0n && extra.mode === "reduce_payment") {
        regular = payment(terms, balance, terms.months - period);
      }
    }
    cumulativeInterest += interest;
    rows.push({ principal, interest, balance, cumulativeInterest });
  }
  return rows;
}
