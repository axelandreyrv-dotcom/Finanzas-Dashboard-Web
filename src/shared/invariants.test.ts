import { describe, expect, it } from "vitest";
import { formatTyped } from "./format";
import { emptyBudget } from "./defaults";
import {
  addExpense,
  addIncome,
  applyPayment,
  baseCurrency,
  debtBalance,
  debtProgress,
  emergencyCoverage,
  fromDisplay,
  goalPlan,
  goalsMonthly,
  guideSteps,
  hasAssets,
  monthProgress,
  monthSpending,
  monthsBetween,
  netWorth,
  nextPayday,
  previewPayment,
  removeExpense,
  removeMonthExpenses,
  removePayment,
  secondaryCurrency,
  setGuideHidden,
  shiftMonth,
  skipGuideStep,
  toDisplay,
  totals,
} from "./calc";
import {
  CURRENCIES,
  MAX_EXPENSES,
  isValidIsoDate,
  isValidMonth,
  type Account,
  type Asset,
  type Budget,
  type Debt,
  type Expense,
  type Goal,
  type Item,
  type Payment,
} from "./schema";

type Rng = () => number;
type Period = "monthly" | "biweekly";

function makeRng(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

const int = (rng: Rng, min: number, max: number): number =>
  Math.floor(rng() * (max - min + 1)) + min;

function pick<T>(rng: Rng, values: readonly T[]): T {
  return values[Math.floor(rng() * values.length)]!;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

// Compatible antes y después de que se añada el parámetro exchangeRate a debtProgress (issue #1 / PR #2).
const progressOf = (d: Debt): ReturnType<typeof debtProgress> =>
  (debtProgress as unknown as (debt: Debt, exchangeRate?: number) => ReturnType<typeof debtProgress>)(d, 1);

const pad2 = (n: number): string => String(n).padStart(2, "0");

function isoDay(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function items(rng: Rng, prefix: string, count: number): Item[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}${i}`,
    name: `${prefix} ${i}`,
    monthly: int(rng, 1, 500_000),
  }));
}

function debts(rng: Rng, count: number, withPayments = false): Debt[] {
  return Array.from({ length: count }, (_, i) => {
    const kind = pick(rng, ["card", "loan"] as const);
    const base: Debt = {
      id: `debt-${i}`,
      name: `Deuda ${i}`,
      payment: int(rng, 0, 500_000),
      rate: pick(rng, [0, 12, 24, 36, 60]),
      balance: int(rng, 0, 2_000_000),
      kind,
      ...(kind === "card"
        ? {
            balanceUsd: rng() < 0.5 ? int(rng, 0, 5_000) : 0,
            payInFull: rng() < 0.3,
          }
        : {}),
    };
    if (withPayments && rng() < 0.7) {
      const payments: Payment[] = Array.from({ length: int(rng, 1, 3) }, (_, j) => {
        const inMonth = rng() < 0.7;
        return {
          id: `pay-${i}-${j}`,
          date: inMonth ? isoDay(2026, 12, int(rng, 1, 28)) : isoDay(2026, 11, int(rng, 1, 28)),
          amount: int(rng, 1, 100_000),
          interest: 0,
          principal: 0,
        };
      });
      return { ...base, payments };
    }
    return base;
  });
}

describe("invariantes de moneda y periodo", () => {
  const periods: readonly Period[] = ["monthly", "biweekly"];

  it("baseCurrency por defecto es CRC y secondaryCurrency siempre es otra moneda válida", () => {
    expect(baseCurrency(emptyBudget())).toBe("CRC");
    for (const currency of CURRENCIES) {
      const secondary = secondaryCurrency(currency);
      expect(secondary).not.toBe(currency);
      expect(CURRENCIES).toContain(secondary);
    }
  });

  it("toDisplay/fromDisplay ida y vuelta en base CRC respeta el redondeo de centavos", () => {
    const rng = makeRng(101);
    const rates = [1, 445, 500.5, 1000];
    for (let i = 0; i < 120; i++) {
      const monthly = int(rng, 0, 10_000_000);
      const period = pick(rng, periods);
      const currency = pick(rng, CURRENCIES);
      const rate = pick(rng, rates);
      const shown = toDisplay(monthly, period, currency, rate, "CRC");
      expect(Number.isFinite(shown)).toBe(true);
      expect(shown).toBeGreaterThanOrEqual(0);

      const rounded = round2(shown);
      const back = fromDisplay(rounded, period, currency, rate, "CRC");
      const factor = period === "monthly" ? 1 : 0.5;
      const tolerance = currency === "CRC" ? 0.011 : (0.005 * rate) / factor + 0.011;
      expect(Math.abs(back - monthly)).toBeLessThanOrEqual(tolerance);
    }
  });

  it.todo("multimoneda: la ida y vuelta de toDisplay/fromDisplay funciona con baseCurrency distinta de CRC (issue #3)");
});

describe("invariantes de totales, patrimonio y cobertura", () => {
  it("totals conserva neto, gasto, balance y porcentajes", () => {
    const rng = makeRng(202);
    for (let iter = 0; iter < 80; iter++) {
      const b = emptyBudget();
      b.profile.kind = pick(rng, ["salaried", "independent", "mixed"] as const);
      b.income = {
        fixed: int(rng, 0, 2_000_000),
        extras: int(rng, 0, 500_000),
        taxes: int(rng, 0, 500_000),
      };
      b.essentials = items(rng, "ess", int(rng, 0, 5));
      b.savings = items(rng, "sav", int(rng, 0, 5));
      b.luxuries = items(rng, "lux", int(rng, 0, 5));
      b.debts = debts(rng, int(rng, 0, 5));

      const t = totals(b, "2026-12");
      const sum = (xs: readonly number[]) => xs.reduce((a, x) => a + x, 0);
      const expectedDebts = sum(
        b.debts.map((d) => (d.kind === "card" && d.payInFull ? 0 : d.payment)),
      );
      expect(t.essentials).toBeCloseTo(sum(b.essentials.map((i) => i.monthly)), 6);
      expect(t.savings).toBeCloseTo(sum(b.savings.map((i) => i.monthly)), 6);
      expect(t.luxuries).toBeCloseTo(sum(b.luxuries.map((i) => i.monthly)), 6);
      expect(t.debts).toBeCloseTo(expectedDebts, 6);
      expect(t.net).toBeGreaterThanOrEqual(0);
      expect(t.spent).toBeCloseTo(t.essentials + t.debts + t.savings + t.luxuries, 6);
      expect(t.balance).toBeCloseTo(t.net - t.spent, 6);
      if (t.net > 0) {
        expect(t.pct.essentials).toBeCloseTo(t.essentials / t.net, 8);
        expect(t.pct.debts).toBeCloseTo(t.debts / t.net, 8);
        expect(t.pct.savings).toBeCloseTo(t.savings / t.net, 8);
        expect(t.pct.luxuries).toBeCloseTo(t.luxuries / t.net, 8);
      } else {
        expect([t.pct.essentials, t.pct.debts, t.pct.savings, t.pct.luxuries]).toEqual([0, 0, 0, 0]);
      }
    }
  });

  it("netWorth y emergencyCoverage respetan sus fórmulas", () => {
    const rng = makeRng(303);
    for (let iter = 0; iter < 80; iter++) {
      const b = emptyBudget();
      b.exchangeRate = int(rng, 1, 2000);
      b.accounts = Array.from({ length: int(rng, 0, 5) }, (_, i): Account => ({
        id: `acc-${i}`,
        kind: pick(rng, ["available", "savings"] as const),
        name: `Cuenta ${i}`,
        bank: "",
        crc: int(rng, 0, 2_000_000),
        usd: int(rng, 0, 5_000),
      }));
      b.assets = Array.from({ length: int(rng, 0, 4) }, (_, i): Asset => ({
        id: `asset-${i}`,
        kind: pick(rng, ["property", "vehicle", "investment"] as const),
        name: `Bien ${i}`,
        value: int(rng, 0, 5_000_000),
      }));
      b.debts = debts(rng, int(rng, 0, 4));

      const nw = netWorth(b);
      expect(nw.liquid).toBeCloseTo(nw.available + nw.savings, 6);
      expect(nw.total).toBeCloseTo(
        nw.liquid + nw.property + nw.vehicle + nw.investment - nw.debts,
        6,
      );
      expect(hasAssets(nw)).toBe(
        nw.liquid + nw.property + nw.vehicle + nw.investment > 0,
      );

      const t = totals(b);
      const monthly = t.essentials + t.debts;
      const cov = emergencyCoverage(b);
      if (monthly <= 0) {
        expect(cov).toBeNull();
      } else {
        expect(cov).not.toBeNull();
        expect(cov!).toBeCloseTo(nw.savings / monthly, 8);
      }
    }
  });
});

describe("invariantes de pagos (CRC)", () => {
  it("previewPayment, applyPayment y removePayment conservan saldo, reparto e inversa", () => {
    const rng = makeRng(404);
    for (let iter = 0; iter < 120; iter++) {
      const debt: Debt = {
        id: "d",
        name: "Deuda",
        payment: 0,
        rate: pick(rng, [0, 12, 24, 36, 60, 100]),
        balance: int(rng, 0, 1_000_000),
      };
      const amount = rng() < 0.1 ? 0 : int(rng, 0, 2_000_000);
      const date = "2026-12-05";
      const pv = previewPayment(debt, amount, date);

      expect(pv.amount).toBeGreaterThanOrEqual(0);
      expect(pv.interest).toBeGreaterThanOrEqual(0);
      expect(pv.balance).toBeGreaterThanOrEqual(0);
      expect(pv.payoff).toBeCloseTo(round2(debtBalance(debt, 1) + pv.interest), 6);
      expect(pv.interest + pv.principal).toBeCloseTo(pv.amount, 6);
      if (pv.capped) {
        expect(pv.amount).toBe(pv.payoff);
        expect(amount).toBeGreaterThan(pv.payoff + 0.005);
      }

      if (pv.amount <= 0) {
        expect(applyPayment(debt, amount, date, "p1")).toBe(debt);
        continue;
      }

      const applied = applyPayment(debt, amount, date, "p1");
      expect(applied.balance).toBe(pv.balance);
      expect(applied.original).toBe(debt.balance);
      expect(applied.payments).toHaveLength(1);
      expect(applied.payments![0]).toMatchObject({
        id: "p1",
        date,
        amount: pv.amount,
        interest: pv.interest,
        principal: pv.principal,
      });

      const undone = removePayment(applied, "p1");
      expect(undone.balance).toBe(round2(debt.balance));
      expect(undone.payments).toEqual([]);

      const prog = progressOf(applied);
      expect(prog.count).toBe(1);
      expect(prog.paid).toBeCloseTo(pv.amount, 6);
      expect(prog.interest).toBeCloseTo(pv.interest, 6);
      expect(prog.ratio).not.toBeNull();
      expect(prog.ratio!).toBeGreaterThanOrEqual(0);
      expect(prog.ratio!).toBeLessThanOrEqual(1);
      if (applied.original! > 0) {
        const expected = Math.min(Math.max((applied.original! - applied.balance) / applied.original!, 0), 1);
        expect(prog.ratio!).toBeCloseTo(expected, 8);
      }
    }
  });

  it("el historial de pagos se mantiene ordenado y acotado", () => {
    const rng = makeRng(405);
    let debt: Debt = { id: "d", name: "D", payment: 0, rate: 0, balance: 1_000_000 };
    for (let i = 0; i < 70; i++) {
      const month = int(rng, 1, 12);
      const day = int(rng, 1, 28);
      debt = applyPayment(debt, 100, isoDay(2026, month, day), `p-${i}`, 1);
    }
    const payments = debt.payments ?? [];
    expect(payments).toHaveLength(60);
    for (let i = 1; i < payments.length; i++) {
      expect(payments[i - 1]!.date >= payments[i]!.date).toBe(true);
    }
  });

  it.todo("bimoneda: removePayment restaura balanceUsd y el reparto exacto (issue #1 / PR #2)");
});

describe("invariantes de gastos del mes", () => {
  it("monthSpending conserva presupuesto, gastado, restante y filas", () => {
    const rng = makeRng(505);
    for (let iter = 0; iter < 80; iter++) {
      const b = emptyBudget();
      b.essentials = items(rng, "ess", int(rng, 0, 4));
      b.savings = items(rng, "sav", int(rng, 0, 4));
      b.luxuries = items(rng, "lux", int(rng, 0, 4));
      const allItems = [...b.essentials, ...b.savings, ...b.luxuries];
      const itemIds = new Set(allItems.map((i) => i.id));
      const catChoices = [...allItems.map((i) => i.id), "", "rubro-borrado"];

      const expenseList: Expense[] = Array.from({ length: int(rng, 0, 12) }, (_, i) => {
        const inMonth = rng() < 0.75;
        return {
          id: `exp-${i}`,
          date: inMonth ? isoDay(2026, 12, int(rng, 1, 28)) : isoDay(2026, 11, int(rng, 1, 28)),
          cat: pick(rng, catChoices),
          amount: int(rng, 1, 200_000),
          note: "",
        };
      });
      b.expenses = expenseList;
      b.debts = debts(rng, int(rng, 0, 4), true);

      const month = "2026-12";
      const sp = monthSpending(b, month);
      const inMonth = expenseList.filter((e) => e.date.startsWith(month));
      const sum = (xs: readonly number[]) => xs.reduce((a, x) => a + x, 0);

      const expectedDebtPaid = sum(
        b.debts.flatMap((d) =>
          (d.payments ?? []).filter((p) => p.date.startsWith(month)).map((p) => p.amount),
        ),
      );
      const expectedDebtBudget = sum(
        b.debts.map((d) => (d.kind === "card" && d.payInFull ? 0 : d.payment)),
      );
      const expectedUncategorized = sum(
        inMonth.filter((e) => !itemIds.has(e.cat)).map((e) => e.amount),
      );
      const expectedRows = new Map<string, number>();
      for (const e of inMonth) {
        if (itemIds.has(e.cat)) {
          expectedRows.set(e.cat, (expectedRows.get(e.cat) ?? 0) + e.amount);
        }
      }

      expect(sp.rows).toHaveLength(allItems.length);
      expect(sp.count).toBe(inMonth.length);
      expect(sp.debtPaid).toBeCloseTo(round2(expectedDebtPaid), 6);
      expect(sp.uncategorized).toBeCloseTo(round2(expectedUncategorized), 6);
      expect(sp.budget).toBeCloseTo(
        round2(sum(sp.rows.map((r) => r.budget)) + expectedDebtBudget),
        6,
      );
      expect(sp.spent).toBeCloseTo(
        round2(sum(sp.rows.map((r) => r.spent)) + sp.uncategorized + sp.debtPaid),
        6,
      );
      expect(sp.remaining).toBeCloseTo(sp.budget - sp.spent, 6);
      expect(sum(sp.rows.map((r) => r.spent)) + sp.uncategorized).toBeCloseTo(
        round2(sum(inMonth.map((e) => e.amount))),
        6,
      );

      for (const row of sp.rows) {
        const spent = round2(expectedRows.get(row.id) ?? 0);
        expect(row.spent).toBeCloseTo(spent, 6);
        expect(row.remaining).toBeCloseTo(round2(row.budget - row.spent), 6);
        expect(row.ratio).toBe(row.budget > 0 ? row.spent / row.budget : null);
        expect(row.over).toBe(row.spent > row.budget + 0.005);
      }
    }
  });

  it("addExpense/removeExpense/removeMonthExpenses conservan orden, tope y meses", () => {
    const rng = makeRng(506);
    let b: Budget = emptyBudget();
    for (let i = 0; i < 40; i++) {
      const amount = rng() < 0.15 ? 0 : int(rng, 1, 50_000);
      const e: Expense = {
        id: `e-${i}`,
        date: isoDay(2026, int(rng, 1, 12), int(rng, 1, 28)),
        cat: pick(rng, ["ess0", "", "sav0"]),
        amount,
        note: "",
      };
      const before = b;
      b = addExpense(b, e);
      if (amount <= 0) expect(b).toBe(before);
      else expect(b.expenses).toHaveLength((before.expenses ?? []).length + 1);
    }
    const list = b.expenses ?? [];
    for (let i = 1; i < list.length; i++) {
      expect(list[i - 1]!.date >= list[i]!.date).toBe(true);
    }

    const first = list[0];
    expect(first).toBeDefined();
    if (first) {
      const removed = removeExpense(b, first.id);
      expect(removed.expenses).toHaveLength(list.length - 1);
      expect(removed.expenses?.some((e) => e.id === first.id)).toBe(false);
    }

    expect(removeMonthExpenses(b, "2026-06").expenses?.every((e) => !e.date.startsWith("2026-06"))).toBe(true);

    let capped: Budget = emptyBudget();
    for (let i = 0; i < MAX_EXPENSES + 10; i++) {
      const e: Expense = {
        id: `cap-${i}`,
        date: isoDay(2024, 1, 1),
        cat: "",
        amount: i + 1,
        note: "",
      };
      capped = addExpense(capped, e);
    }
    expect(capped.expenses).toHaveLength(MAX_EXPENSES);
  });
});

describe("invariantes de fechas, metas, guía y formato", () => {
  const periods: readonly [number, number][] = [
    [1, 0],
    [15, 0],
    [31, 0],
    [15, 31],
    [10, 25],
    [29, 31],
  ];

  it("shiftMonth y monthsBetween son inversos y conservan meses válidos", () => {
    const rng = makeRng(606);
    for (let i = 0; i < 120; i++) {
      const month = isoDay(int(rng, 2002, 2097), int(rng, 1, 12), 1).slice(0, 7);
      const delta = int(rng, -24, 24);
      const shifted = shiftMonth(month, delta);
      expect(isValidMonth(shifted)).toBe(true);
      expect(shiftMonth(shifted, -delta)).toBe(month);
      expect(monthsBetween(month, shifted)).toBe(delta);
      expect(monthsBetween(shifted, month)).toBe(0 - delta);
    }
  });

  it("nextPayday nunca retrocede y es consistente al re-consultar desde su propia fecha", () => {
    const start = Date.UTC(2026, 0, 1);
    for (let offset = 0; offset < 730; offset += 13) {
      const day = new Date(start + offset * 86_400_000);
      const today = isoDay(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate());
      for (const [first, second] of periods) {
        const payDays = second ? [first, second] : [first];
        const next = nextPayday(payDays, today);
        expect(next).not.toBeNull();
        expect(isValidIsoDate(next!.date)).toBe(true);
        expect(next!.date >= today).toBe(true);
        expect(Number.isInteger(next!.daysUntil)).toBe(true);
        expect(next!.daysUntil).toBeGreaterThanOrEqual(0);
        const expectedDays = Math.round(
          (Date.parse(`${next!.date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000,
        );
        expect(next!.daysUntil).toBe(expectedDays);
        const again = nextPayday(payDays, next!.date);
        expect(again).not.toBeNull();
        expect(again!.date).toBe(next!.date);
        expect(again!.daysUntil).toBe(0);
      }
    }
    expect(nextPayday([], "2026-12-15")).toBeNull();
    expect(nextPayday(undefined, "2026-12-15")).toBeNull();
    expect(nextPayday([0, 32], "2026-12-15")).toBeNull();
  });

  it("monthProgress es monótona, empieza en positivo y termina en 1", () => {
    for (const month of ["2026-01", "2026-02", "2026-04", "2028-02", "2026-12"]) {
      const year = Number(month.slice(0, 4));
      const monthNumber = Number(month.slice(5, 7));
      const days = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
      let previous = 0;
      for (let day = 1; day <= days; day++) {
        const progress = monthProgress(`${month}-${pad2(day)}`);
        expect(progress).toBeGreaterThan(0);
        expect(progress).toBeLessThanOrEqual(1);
        expect(progress).toBeGreaterThanOrEqual(previous);
        previous = progress;
      }
      expect(previous).toBe(1);
    }
  });

  it("goalPlan y goalsMonthly conservan todas las ramas", () => {
    const rng = makeRng(707);
    const currentMonth = "2026-12";
    const goals: Goal[] = [];
    for (let i = 0; i < 100; i++) {
      const target = int(rng, 0, 5_000_000);
      const saved = int(rng, 0, 5_000_000);
      const due = rng() < 0.25 ? "" : isoDay(int(rng, 2025, 2030), int(rng, 1, 12), 1).slice(0, 7);
      const goal: Goal = { id: `g-${i}`, name: `Meta ${i}`, target, saved, due };
      goals.push(goal);

      const plan = goalPlan(goal, currentMonth);
      expect(plan.remaining).toBe(round2(Math.max(0, target - saved)));
      expect(plan.ratio).toBeGreaterThanOrEqual(0);
      expect(plan.ratio).toBeLessThanOrEqual(1);
      expect(plan.done).toBe(target > 0 && plan.remaining === 0);
      if (plan.done || target <= 0 || !due) {
        expect(plan.monthly).toBeNull();
        expect(plan.overdue).toBe(false);
      }
      if (plan.overdue) expect(plan.monthly).toBeNull();
      if (plan.monthly !== null) {
        expect(plan.monthsLeft).not.toBeNull();
        expect(plan.monthsLeft!).toBeGreaterThanOrEqual(1);
        expect(plan.monthly).toBeCloseTo(round2(plan.remaining / plan.monthsLeft!), 6);
      }
    }
    const b = emptyBudget();
    b.goals = goals;
    const expected = round2(
      goals.reduce((acc, goal) => acc + (goalPlan(goal, currentMonth).monthly ?? 0), 0),
    );
    expect(goalsMonthly(b, currentMonth)).toBeCloseTo(expected, 6);
  });

  it("la guía de pasos y su estado de saltados/oculto son consistentes", () => {
    const b = emptyBudget();
    const steps = guideSteps(b);
    expect(steps).toHaveLength(5);
    expect(new Set(steps.map((s) => s.id)).size).toBe(5);
    for (const step of steps) expect(step.done && step.skipped).toBe(false);

    let next = skipGuideStep(b, "debts", true);
    expect(next.guide?.skipped).toContain("debts");
    expect(guideSteps(next).find((s) => s.id === "debts")?.skipped).toBe(true);

    next = skipGuideStep(next, "debts", false);
    expect(next.guide?.skipped).not.toContain("debts");

    const hidden = setGuideHidden(next, true);
    expect(hidden.guide).toEqual({ skipped: next.guide?.skipped ?? [], hidden: true });
  });

  it("formatTyped solo emite dígitos, puntos de miles y una coma decimal; es idempotente", () => {
    const rng = makeRng(808);
    for (let i = 0; i < 100; i++) {
      const raw = `${int(rng, 0, 999_999_999)}${rng() < 0.5 ? "," : ""}${int(rng, 0, 999)}`;
      const formatted = formatTyped(raw);
      expect(formatted).toMatch(/^\d{1,3}(\.\d{3})*(,\d{0,2})?$/);
      expect(formatTyped(formatted)).toBe(formatted);
    }
    expect(formatTyped("abc")).toBe("");
    expect(formatTyped("00123,456")).toBe("123,45");
  });

  it("addIncome conserva orden y solo acepta montos positivos", () => {
    const rng = makeRng(909);
    let b: Budget = emptyBudget();
    for (let i = 0; i < 30; i++) {
      const amount = rng() < 0.15 ? 0 : int(rng, 1, 50_000);
      const income = {
        id: `i-${i}`,
        date: isoDay(2026, int(rng, 1, 12), int(rng, 1, 28)),
        amount,
        note: "",
      };
      const before = b;
      b = addIncome(b, income);
      if (amount <= 0) expect(b).toBe(before);
    }
    const incomes = b.incomes ?? [];
    for (let i = 1; i < incomes.length; i++) {
      expect(incomes[i - 1]!.date >= incomes[i]!.date).toBe(true);
    }
  });
});
