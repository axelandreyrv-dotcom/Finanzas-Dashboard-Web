import { MAX_EXPENSES, MAX_INCOMES, MAX_PAYMENTS, type Account, type AccountKind, type BaseCurrency, type Budget, type Debt, type DebtKind, type Expense, type Goal, type GuideSkippable, type Income, type IncomeBasis, type Item, type ItemSection, type Payment, type ProfileKind } from "./schema";

export type Period = "monthly" | "biweekly";
export type Currency = BaseCurrency;

export const baseCurrency = (b: Pick<Budget, "baseCurrency">): BaseCurrency => b.baseCurrency ?? "CRC";
export const secondaryCurrency = (base: BaseCurrency): BaseCurrency => (base === "USD" ? "EUR" : "USD");

export const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const sumItems = (xs: readonly Item[]) => sum(xs.map((x) => x.monthly));

export interface Totals {
  net: number;
  essentials: number;
  debts: number;
  savings: number;
  luxuries: number;
  spent: number;
  balance: number;
  pct: { essentials: number; debts: number; savings: number; luxuries: number };
}

/**
 * Todos los importes están en colones y por mes. Para independiente o mixto, los extras
 * salen de los ingresos variables registrados (ver `variableIncome`).
 */
/** Tipo de deuda: las anteriores sin `kind` cuentan como préstamo/deuda general. */
export const debtKind = (d: Pick<Debt, "kind">): DebtKind => d.kind ?? "loan";

/** Saldo total de una deuda o tarjeta en colones (suma `balance` en ₡ + `balanceUsd` convertido). */
export const debtBalance = (d: Pick<Debt, "balance" | "balanceUsd">, exchangeRate: number): number =>
  round2(d.balance + (d.balanceUsd ?? 0) * exchangeRate);

export interface CardMetrics {
  used: number;
  limit: number;
  /** Crédito disponible (null si no hay límite configurado). */
  available: number | null;
  /** Porcentaje de uso 0..∞ (null si no hay límite configurado). */
  utilization: number | null;
}

/** Uso y crédito disponible de una tarjeta en colones. */
export function cardMetrics(d: Pick<Debt, "balance" | "balanceUsd" | "creditLimit">, exchangeRate: number): CardMetrics {
  const used = debtBalance(d, exchangeRate);
  const limit = d.creditLimit ?? 0;
  if (!(limit > 0)) return { used, limit: 0, available: null, utilization: null };
  return { used, limit, available: round2(Math.max(0, limit - used)), utilization: used / limit };
}

export function totals(b: Budget, month: string = monthOf(localToday())): Totals {
  const extras = profileKind(b) === "salaried" ? b.income.extras : variableIncome(b, month).estimate;
  const net = Math.max(0, b.income.fixed + extras - b.income.taxes);
  const essentials = sumItems(b.essentials);
  // Las tarjetas que se pagan de contado no suman una cuota fija aparte (sus compras van en los rubros).
  const debts = sum(b.debts.map((d) => (debtKind(d) === "card" && d.payInFull ? 0 : d.payment)));
  const savings = sumItems(b.savings);
  const luxuries = sumItems(b.luxuries);
  const spent = essentials + debts + savings + luxuries;
  const p = (x: number) => (net > 0 ? x / net : 0);
  return {
    net,
    essentials,
    debts,
    savings,
    luxuries,
    spent,
    balance: net - spent,
    pct: { essentials: p(essentials), debts: p(debts), savings: p(savings), luxuries: p(luxuries) },
  };
}

/** Las cuentas sin tipo (creadas antes de separar disponible y ahorro) cuentan como ahorro. */
export const accountKind = (a: Pick<Account, "kind">): AccountKind => a.kind ?? "savings";

export interface NetWorth {
  /** Dinero disponible hoy (efectivo, SINPE, cuenta corriente/planilla). */
  available: number;
  /** Dinero guardado como ahorro (fondo de emergencia y cuentas de ahorro). */
  savings: number;
  /** Todo tu dinero líquido actual (available + savings). */
  liquid: number;
  property: number;
  vehicle: number;
  investment: number;
  debts: number;
  total: number;
}

export function netWorth(b: Budget): NetWorth {
  const accValue = (a: Account) => a.crc + a.usd * b.exchangeRate;
  const available = sum(b.accounts.filter((a) => accountKind(a) === "available").map(accValue));
  const savings = sum(b.accounts.filter((a) => accountKind(a) === "savings").map(accValue));
  const liquid = available + savings;
  const by = (k: "property" | "vehicle" | "investment") =>
    sum(b.assets.filter((a) => a.kind === k).map((a) => a.value));
  const property = by("property");
  const vehicle = by("vehicle");
  const investment = by("investment");
  const debts = sum(b.debts.map((d) => debtBalance(d, b.exchangeRate)));
  return { available, savings, liquid, property, vehicle, investment, debts, total: liquid + property + vehicle + investment - debts };
}

/** true si hay algo anotado en cuentas o bienes; sin eso el patrimonio solo reflejaría las deudas. */
export const hasAssets = (nw: NetWorth) => nw.liquid + nw.property + nw.vehicle + nw.investment > 0;

/** Meses de gastos obligatorios (esenciales + cuotas) cubiertos por los ahorros líquidos. */
export function emergencyCoverage(b: Budget): number | null {
  const t = totals(b);
  const monthly = t.essentials + t.debts;
  if (monthly <= 0) return null;
  return netWorth(b).savings / monthly;
}

/** Meses para liquidar una deuda con cuota fija. null = sin datos; Infinity = la cuota no cubre intereses. */
export function monthsToPayoff(d: Debt): number | null {
  if (d.balance <= 0) return 0;
  if (d.payment <= 0) return null;
  const r = d.rate / 100 / 12;
  if (r === 0) return Math.ceil(d.balance / d.payment);
  if (d.payment <= r * d.balance) return Infinity;
  return Math.ceil(-Math.log(1 - (r * d.balance) / d.payment) / Math.log(1 + r));
}

/** Deudas con saldo pero sin pago mensual (excluye tarjetas de crédito marcadas como «pago de contado»). */
export const debtsWithoutPayment = (b: Budget) =>
  b.debts.filter((d) => !(debtKind(d) === "card" && d.payInFull) && debtBalance(d, b.exchangeRate) > 0 && !(d.payment > 0));

export const periodFactor = (p: Period) => (p === "monthly" ? 1 : 0.5);

/** De moneda base/mes al importe mostrado según periodo y moneda elegida. */
export function toDisplay(monthlyBase: number, p: Period, c: Currency, rate: number, base: BaseCurrency = "CRC") {
  const v = monthlyBase * periodFactor(p);
  return c === base ? v : v / rate;
}

/** Del importe mostrado a moneda base/mes (inversa de toDisplay), redondeado a 2 decimales. */
export function fromDisplay(shown: number, p: Period, c: Currency, rate: number, base: BaseCurrency = "CRC") {
  const baseAmt = (c === base ? shown : shown * rate) / periodFactor(p);
  return Math.round(baseAmt * 100) / 100;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const MAX_MONEY = 1e12;

export interface PaymentPreview {
  /** Intereses del mes que cubre este pago (0 si ya se cobraron este mes). */
  interest: number;
  /** Lo que baja el saldo (negativo si no alcanza para los intereses). */
  principal: number;
  /** Monto que realmente se aplica (limitado a lo adeudado). */
  amount: number;
  /** Saldo después del pago. */
  balance: number;
  /** Lo máximo que se puede pagar: saldo + intereses del mes. */
  payoff: number;
  /** true si se pidió pagar más de lo adeudado y se limitó. */
  capped: boolean;
}

/**
 * Cómo se reparte un pago. Los intereses se cobran una vez por mes calendario
 * (saldo × tasa anual ÷ 12): un segundo abono en el mismo mes va completo al saldo.
 */
export function previewPayment(d: Debt, amount: number, date: string, exchangeRate = 1): PaymentPreview {
  const curBalance = debtBalance(d, exchangeRate);
  const month = date.slice(0, 7);
  const charged = (d.payments ?? []).some((p) => p.date.slice(0, 7) === month);
  const interest = charged ? 0 : round2(curBalance * (d.rate / 100 / 12));
  const payoff = round2(curBalance + interest);
  const want = Math.max(amount, 0);
  // A menos de ₡1 del total (p. ej. por redondeo al pagar en dólares) se toma como pago total.
  const amt = round2(want >= payoff - 1 ? payoff : want);
  const principal = round2(amt - interest);
  return {
    interest,
    principal,
    amount: amt,
    balance: round2(Math.min(Math.max(0, curBalance - principal), MAX_MONEY)),
    payoff,
    capped: want > payoff + 0.005,
  };
}

/**
 * Registra un pago: baja el saldo y lo agrega al historial (del más reciente al más antiguo).
 * Si el historial está lleno y el pago es más antiguo que todos, no se registra (no se podría deshacer).
 */
export function applyPayment(d: Debt, amount: number, date: string, id: string, exchangeRate = 1): Debt {
  const curBalance = debtBalance(d, exchangeRate);
  const pv = previewPayment(d, amount, date, exchangeRate);
  if (pv.amount <= 0) return d;

  // En tarjetas bimoneda (balanceUsd > 0), descuenta primero colones y el remanente de dólares.
  if (d.balanceUsd && d.balanceUsd > 0 && exchangeRate > 0) {
    let nextCrc = d.balance;
    let nextUsd = d.balanceUsd;
    if (pv.principal >= 0) {
      if (pv.principal <= nextCrc) {
        nextCrc = round2(nextCrc - pv.principal);
      } else {
        const remCrc = pv.principal - nextCrc;
        nextCrc = 0;
        nextUsd = round2(Math.max(0, nextUsd - remCrc / exchangeRate));
      }
    } else {
      nextCrc = round2(Math.min(nextCrc - pv.principal, MAX_MONEY));
    }
    const payment: Payment = {
      id,
      date,
      amount: pv.amount,
      interest: pv.interest,
      principal: pv.principal,
      principalCrc: round2(d.balance - nextCrc),
      principalUsd: round2(d.balanceUsd - nextUsd),
    };
    const payments = [payment, ...(d.payments ?? [])].sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_PAYMENTS);
    if (!payments.some((p) => p.id === id)) return d;
    return { ...d, original: d.original ?? curBalance, balance: nextCrc, balanceUsd: nextUsd, payments };
  }

  const payment: Payment = { id, date, amount: pv.amount, interest: pv.interest, principal: pv.principal };
  const payments = [payment, ...(d.payments ?? [])].sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_PAYMENTS);
  if (!payments.some((p) => p.id === id)) return d;
  return { ...d, original: d.original ?? d.balance, balance: pv.balance, payments };
}

/** Ajusta el reparto del pago heredado cuando recibe los intereses de un pago borrado. */
function reassignInterest(heir: Payment, interest: number): { payment: Payment; crcBack: number; usdBack: number } {
  const principal = round2(heir.amount - interest);
  if (heir.principalCrc === undefined && heir.principalUsd === undefined) {
    return { payment: { ...heir, interest, principal }, crcBack: interest, usdBack: 0 };
  }
  const crc = heir.principalCrc ?? 0;
  const usd = heir.principalUsd ?? 0;
  let nextCrc = crc;
  let nextUsd = usd;
  if (interest <= crc) {
    nextCrc = round2(crc - interest);
  } else if (usd > 0) {
    const remCrc = round2(interest - crc);
    const rate = (round2(heir.principal) - crc) / usd;
    nextCrc = 0;
    if (rate > 0) nextUsd = round2(usd - remCrc / rate);
  } else {
    nextCrc = round2(crc - interest);
  }
  return {
    payment: { ...heir, interest, principal, principalCrc: nextCrc, principalUsd: nextUsd },
    crcBack: round2(crc - nextCrc),
    usdBack: round2(usd - nextUsd),
  };
}

/**
 * Borra un pago y deja el saldo como si no se hubiera hecho. Si ese pago llevaba los intereses
 * del mes y hay otro pago en el mismo mes, los intereses pasan al más antiguo de ellos.
 */
export function removePayment(d: Debt, paymentId: string): Debt {
  const ps = d.payments ?? [];
  const p = ps.find((x) => x.id === paymentId);
  if (!p) return d;
  let rest = ps.filter((x) => x.id !== paymentId);
  let giveBack = p.principal;
  let backCrc = p.principalCrc ?? 0;
  let backUsd = p.principalUsd ?? 0;
  const hasSplit = p.principalCrc !== undefined || p.principalUsd !== undefined;
  if (p.interest > 0) {
    const month = p.date.slice(0, 7);
    const heir = [...rest].reverse().find((x) => x.date.slice(0, 7) === month);
    if (heir) {
      const reassigned = reassignInterest(heir, p.interest);
      rest = rest.map((x) => (x.id === heir.id ? reassigned.payment : x));
      if (hasSplit) {
        backCrc = round2(backCrc + reassigned.crcBack);
        backUsd = round2(backUsd + reassigned.usdBack);
      } else {
        giveBack = p.amount;
      }
    }
  }
  if (hasSplit) {
    return {
      ...d,
      balance: round2(Math.min(Math.max(0, d.balance + backCrc), MAX_MONEY)),
      balanceUsd: round2(Math.min(Math.max(0, (d.balanceUsd ?? 0) + backUsd), MAX_MONEY)),
      payments: rest,
    };
  }
  return { ...d, balance: round2(Math.min(Math.max(0, d.balance + giveBack), MAX_MONEY)), payments: rest };
}

export interface DebtProgress {
  /** 0 a 1: cuánto del saldo original ya se pagó. null si no hay pagos o saldo original. */
  ratio: number | null;
  paid: number;
  interest: number;
  count: number;
}

export function debtProgress(d: Debt, exchangeRate: number): DebtProgress {
  const ps = d.payments ?? [];
  const paid = round2(sum(ps.map((p) => p.amount)));
  const interest = round2(sum(ps.map((p) => p.interest)));
  const o = d.original ?? 0;
  const current = debtBalance(d, exchangeRate);
  const ratio = o > 0 && ps.length > 0 ? Math.min(Math.max((o - current) / o, 0), 1) : null;
  return { ratio, paid, interest, count: ps.length };
}

/** Pagos registrados en todas las deudas. */
export const totalPayments = (b: Budget) => sum(b.debts.map((d) => d.payments?.length ?? 0));

/* ───────────── Gastos reales ───────────── */

/** Fecha de hoy en hora local como AAAA-MM-DD. */
export function localToday(now = new Date()): string {
  const p = (v: number) => String(v).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** Mes AAAA-MM de una fecha AAAA-MM-DD. */
export const monthOf = (date: string) => date.slice(0, 7);

const monthIndex = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;

/** Meses que van de `a` a `b` (b − a); negativo si `b` es anterior. */
export const monthsBetween = (a: string, b: string) => monthIndex(b) - monthIndex(a);

/** El mes `delta` meses antes (negativo) o después (positivo). */
export function shiftMonth(month: string, delta: number): string {
  const i = monthIndex(month) + delta;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
}

export interface CategorySpend {
  id: string;
  name: string;
  section: ItemSection;
  /** Presupuestado al mes. */
  budget: number;
  /** Gastado en el mes. */
  spent: number;
  /** budget − spent (negativo si se pasó). */
  remaining: number;
  /** spent ÷ budget; null si no hay presupuesto. */
  ratio: number | null;
  over: boolean;
}

export interface MonthSpending {
  rows: CategorySpend[];
  /** Gastos sin rubro o de un rubro que ya no existe. */
  uncategorized: number;
  /** Pagos de deudas registrados en el mes y cuotas presupuestadas. */
  debtPaid: number;
  debtBudget: number;
  /** Total presupuestado (rubros + cuotas) y total gastado (gastos + pagos de deudas). */
  budget: number;
  spent: number;
  remaining: number;
  /** Gastos anotados en el mes. */
  count: number;
}

const SECTION_ORDER: ItemSection[] = ["essentials", "savings", "luxuries"];

/** Cuánto se gastó en un mes frente a lo presupuestado, rubro por rubro. Importes en colones. */
export function monthSpending(b: Budget, month: string): MonthSpending {
  const list = (b.expenses ?? []).filter((e) => monthOf(e.date) === month);
  const byCat = new Map<string, number>();
  for (const e of list) byCat.set(e.cat, (byCat.get(e.cat) ?? 0) + e.amount);

  const rows: CategorySpend[] = [];
  for (const section of SECTION_ORDER) {
    for (const it of b[section]) {
      const spent = round2(byCat.get(it.id) ?? 0);
      byCat.delete(it.id);
      rows.push({
        id: it.id,
        name: it.name,
        section,
        budget: it.monthly,
        spent,
        remaining: round2(it.monthly - spent),
        ratio: it.monthly > 0 ? spent / it.monthly : null,
        over: spent > it.monthly + 0.005,
      });
    }
  }
  const uncategorized = round2(sum([...byCat.values()]));
  const debtPaid = round2(sum(b.debts.flatMap((d) => (d.payments ?? []).filter((p) => monthOf(p.date) === month).map((p) => p.amount))));
  const debtBudget = sum(b.debts.map((d) => (debtKind(d) === "card" && d.payInFull ? 0 : d.payment)));
  const budget = round2(sum(rows.map((r) => r.budget)) + debtBudget);
  const spent = round2(sum(rows.map((r) => r.spent)) + uncategorized + debtPaid);
  return { rows, uncategorized, debtPaid, debtBudget, budget, spent, remaining: round2(budget - spent), count: list.length };
}

/** Parte del mes que ya pasó (día de hoy ÷ días del mes), de 0 a 1. */
export function monthProgress(today: string): number {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const d = Number(today.slice(8, 10));
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Math.min(Math.max(d / days, 0), 1);
}

export interface SpendLine {
  key: string;
  name: string;
  budget: number;
  spent: number;
  /** spent ÷ budget; null si no hay presupuesto. */
  ratio: number | null;
  over: boolean;
}

/**
 * Los rubros del mes que conviene vigilar: primero los que se pasaron (de más a menos),
 * luego los más cerca de su límite. Solo cuenta lo que ya tiene gastos.
 */
export function spendingHighlights(sp: MonthSpending, n = 4): SpendLine[] {
  const line = (key: string, name: string, budget: number, spent: number): SpendLine => ({
    key,
    name,
    budget,
    spent,
    ratio: budget > 0 ? spent / budget : null,
    over: spent > budget + 0.005,
  });
  const lines = sp.rows.filter((r) => r.spent > 0).map((r) => line(r.id, r.name.trim() || "Sin nombre", r.budget, r.spent));
  if (sp.debtPaid > 0) lines.push(line("debts", "Cuotas de deudas", sp.debtBudget, sp.debtPaid));
  if (sp.uncategorized > 0) lines.push(line("none", "Sin rubro", 0, sp.uncategorized));
  return lines
    .sort((a, b) => (a.over !== b.over ? (a.over ? -1 : 1) : a.over ? b.spent - b.budget - (a.spent - a.budget) : (b.ratio ?? 0) - (a.ratio ?? 0)))
    .slice(0, n);
}

/**
 * Anota un gasto (del más reciente al más antiguo). Si ya hay MAX_EXPENSES y el gasto
 * es más antiguo que todos, no se anota.
 */
export function addExpense(b: Budget, e: Expense): Budget {
  if (!(e.amount > 0)) return b;
  const expenses = [e, ...(b.expenses ?? [])].sort((x, y) => y.date.localeCompare(x.date)).slice(0, MAX_EXPENSES);
  if (!expenses.some((x) => x.id === e.id)) return b;
  return { ...b, expenses };
}

export const removeExpense = (b: Budget, id: string): Budget => ({ ...b, expenses: (b.expenses ?? []).filter((e) => e.id !== id) });

/** Borra todos los gastos de un mes (para liberar espacio). */
export const removeMonthExpenses = (b: Budget, month: string): Budget => ({
  ...b,
  expenses: (b.expenses ?? []).filter((e) => monthOf(e.date) !== month),
});

/* ───────────── Metas de ahorro ───────────── */

export interface GoalPlan {
  /** Lo que falta para la meta. */
  remaining: number;
  /** 0 a 1. */
  ratio: number;
  done: boolean;
  /** Meses para ahorrar, contando el actual; null sin fecha límite. */
  monthsLeft: number | null;
  /** Cuánto apartar al mes para llegar a tiempo; null sin fecha, vencida o cumplida. */
  monthly: number | null;
  /** La fecha límite ya pasó y falta dinero. */
  overdue: boolean;
}

export function goalPlan(g: Goal, currentMonth: string): GoalPlan {
  const remaining = round2(Math.max(0, g.target - g.saved));
  const ratio = g.target > 0 ? Math.min(g.saved / g.target, 1) : 0;
  const done = g.target > 0 && remaining === 0;
  const base = { remaining, ratio, done, monthsLeft: null, monthly: null, overdue: false };
  if (done || g.target <= 0 || !g.due) return base;
  const diff = monthsBetween(currentMonth, g.due);
  if (diff < 0) return { ...base, overdue: true };
  const monthsLeft = diff + 1;
  return { ...base, monthsLeft, monthly: round2(remaining / monthsLeft) };
}

/** Suma de lo que piden al mes todas las metas con fecha. */
export const goalsMonthly = (b: Budget, currentMonth: string) =>
  round2(sum((b.goals ?? []).map((g) => goalPlan(g, currentMonth).monthly ?? 0)));

/* ───────────── Perfil e ingresos variables ───────────── */

/** Presupuestos sin perfil elegido cuentan como asalariado. */
export const profileKind = (b: Budget): ProfileKind => b.profile.kind ?? "salaried";

/** true si la persona aún no eligió perfil y no tiene ningún dato (cuenta nueva). */
export function needsOnboarding(b: Budget): boolean {
  if (b.profile.kind) return false;
  const { fixed, extras, taxes } = b.income;
  const { age, profession, goals, motivators, notes } = b.profile;
  const lists = [b.essentials, b.savings, b.luxuries, b.debts, b.accounts, b.assets, b.resources, b.expenses ?? [], b.goals ?? [], b.incomes ?? []];
  const texts = [age, profession, goals, motivators, notes];
  return (
    fixed === 0 && extras === 0 && taxes === 0 && b.exchangeAuto !== false && lists.every((l) => l.length === 0) && texts.every((t) => t.trim() === "")
  );
}

export interface VariableIncome {
  /** Últimos meses completos (hasta 3, del más antiguo al más reciente), desde el mes siguiente al primer ingreso registrado. */
  months: { month: string; total: number }[];
  average: number | null;
  lowest: number | null;
  basis: IncomeBasis;
  /** Lo que se usa en el presupuesto como ingreso variable del mes. */
  estimate: number;
  /** "manual" = aún no hay un mes completo con registros: se usa el extra estimado a mano. */
  source: "history" | "manual";
  /** Lo recibido en el mes actual hasta hoy. */
  current: number;
}

/**
 * Ingreso variable para el presupuesto: promedio (o el más bajo) de los últimos 3 meses
 * completos. El mes en curso no cuenta porque aún no termina, y el mes del primer registro
 * tampoco, porque la persona pudo empezar a anotar a medio mes. Los meses sin ingresos
 * cuentan como 0 a partir del mes siguiente al primer registro.
 */
export function variableIncome(b: Budget, currentMonth: string): VariableIncome {
  const list = b.incomes ?? [];
  const byMonth = new Map<string, number>();
  let first: string | null = null;
  for (const i of list) {
    const m = monthOf(i.date);
    byMonth.set(m, (byMonth.get(m) ?? 0) + i.amount);
    if (first === null || m < first) first = m;
  }
  const basis: IncomeBasis = b.incomeBasis ?? "average";
  const current = round2(byMonth.get(currentMonth) ?? 0);
  const since = first === null ? null : shiftMonth(first, 1);
  const months = [-3, -2, -1]
    .map((d) => shiftMonth(currentMonth, d))
    .filter((m) => since !== null && m >= since)
    .map((month) => ({ month, total: round2(byMonth.get(month) ?? 0) }));
  if (months.length === 0) {
    return { months, average: null, lowest: null, basis, estimate: b.income.extras, source: "manual", current };
  }
  const average = round2(sum(months.map((m) => m.total)) / months.length);
  const lowest = Math.min(...months.map((m) => m.total));
  return { months, average, lowest, basis, estimate: basis === "lowest" ? lowest : average, source: "history", current };
}

/** Anota un ingreso variable (del más reciente al más antiguo); con el máximo lleno no anota uno más antiguo que todos. */
export function addIncome(b: Budget, i: Income): Budget {
  if (!(i.amount > 0)) return b;
  const incomes = [i, ...(b.incomes ?? [])].sort((x, y) => y.date.localeCompare(x.date)).slice(0, MAX_INCOMES);
  if (!incomes.some((x) => x.id === i.id)) return b;
  return { ...b, incomes };
}

export const removeIncome = (b: Budget, id: string): Budget => ({ ...b, incomes: (b.incomes ?? []).filter((i) => i.id !== id) });

/* ───────────── Guía de primeros pasos ───────────── */

export type GuideStepId = "income" | "essentials" | GuideSkippable | "expense";

export interface GuideStep {
  id: GuideStepId;
  /** Cumplido con datos. */
  done: boolean;
  /** Marcado como «no aplica» (solo deudas y ahorros). */
  skipped: boolean;
}

/** Los cinco pasos para armar el presupuesto; se marcan solos según los datos. */
export function guideSteps(b: Budget): GuideStep[] {
  const skipped = new Set<string>(b.guide?.skipped ?? []);
  const step = (id: GuideStepId, done: boolean): GuideStep => ({ id, done, skipped: !done && skipped.has(id) });
  return [
    step("income", b.income.fixed > 0 || b.income.extras > 0 || (b.incomes ?? []).length > 0),
    step("essentials", b.essentials.some((i) => i.monthly > 0)),
    step("debts", b.debts.some((d) => debtBalance(d, b.exchangeRate) > 0)),
    step("saved", b.accounts.some((a) => a.crc > 0 || a.usd > 0)),
    step("expense", (b.expenses ?? []).length > 0),
  ];
}

/** Marca o desmarca un paso como «no aplica». */
export function skipGuideStep(b: Budget, id: GuideSkippable, on: boolean): Budget {
  const prev = b.guide?.skipped ?? [];
  const skipped = on ? [...new Set([...prev, id])] : prev.filter((x) => x !== id);
  return { ...b, guide: { hidden: b.guide?.hidden ?? false, skipped } };
}

export const setGuideHidden = (b: Budget, hidden: boolean): Budget => ({ ...b, guide: { skipped: b.guide?.skipped ?? [], hidden } });

/* ───────────── Días de cobro ───────────── */

export interface NextPayday {
  /** Fecha AAAA-MM-DD del próximo cobro. */
  date: string;
  /** Días calendario desde `today` (0 = hoy, 1 = mañana). */
  daysUntil: number;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Próxima fecha de cobro a partir de `today` (AAAA-MM-DD). El día 31 se ajusta al último día de cada mes. */
export function nextPayday(payDays: readonly number[] | undefined, today: string = localToday()): NextPayday | null {
  const days = [...new Set((payDays ?? []).filter((d) => Number.isInteger(d) && d >= 1 && d <= 31))].sort((a, b) => a - b);
  if (days.length === 0) return null;
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const d = Number(today.slice(8, 10));
  const todayUtc = Date.UTC(y, m - 1, d);
  const candidates: number[] = [];
  for (const offset of [0, 1]) {
    const base = new Date(Date.UTC(y, m - 1 + offset, 1));
    const cy = base.getUTCFullYear();
    const cm = base.getUTCMonth() + 1;
    const last = new Date(Date.UTC(cy, cm, 0)).getUTCDate();
    for (const target of days) {
      candidates.push(Date.UTC(cy, cm - 1, Math.min(target, last)));
    }
  }
  candidates.sort((a, b) => a - b);
  const next = candidates.find((ms) => ms >= todayUtc);
  if (next === undefined) return null;
  const dt = new Date(next);
  const date = `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
  const daysUntil = Math.round((next - todayUtc) / 86_400_000);
  return { date, daysUntil };
}
