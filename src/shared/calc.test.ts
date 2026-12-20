import { describe, expect, it } from "vitest";
import { emptyBudget } from "./defaults";
import { applyPayment, cardMetrics, debtBalance, debtProgress, debtsWithoutPayment, hasAssets, monthSpending, totalPayments, emergencyCoverage, fromDisplay, monthsToPayoff, netWorth, nextPayday, previewPayment, removePayment, toDisplay, totals } from "./calc";
import type { Debt } from "./schema";

describe("totals", () => {
  it("un presupuesto limpio está en cero y no divide entre cero", () => {
    const t = totals(emptyBudget());
    expect(t.net).toBe(0);
    expect(t.balance).toBe(0);
    expect(t.pct.essentials).toBe(0);
  });

  it("calcula balance y porcentajes sobre el ingreso neto", () => {
    const b = emptyBudget();
    b.income = { fixed: 1_000_000, extras: 100_000, taxes: 100_000 };
    b.essentials = [{ id: "e", name: "Vivienda", monthly: 400_000 }];
    b.savings = [{ id: "s", name: "Ahorro", monthly: 100_000 }];
    b.luxuries = [{ id: "l", name: "Ocio", monthly: 200_000 }];
    b.debts = [{ id: "d", name: "Tarjeta", payment: 50_000, rate: 30, balance: 500_000 }];
    const t = totals(b);
    expect(t.net).toBe(1_000_000);
    expect(t.spent).toBe(750_000);
    expect(t.balance).toBe(250_000);
    expect(t.pct.essentials).toBeCloseTo(0.4);
    expect(t.pct.debts).toBeCloseTo(0.05);
  });
});

describe("presupuesto nuevo", () => {
  it("no trae ninguna fila ni recurso precargado", () => {
    const b = emptyBudget();
    expect([b.essentials, b.savings, b.luxuries, b.debts, b.accounts, b.assets, b.steps, b.resources].every((l) => l.length === 0)).toBe(true);
  });
});

describe("monthsToPayoff", () => {
  it("sin interés divide saldo entre cuota", () => {
    expect(monthsToPayoff({ id: "x", name: "", payment: 100, rate: 0, balance: 1000 })).toBe(10);
  });
  it("detecta cuota que no cubre intereses", () => {
    expect(monthsToPayoff({ id: "x", name: "", payment: 10, rate: 60, balance: 10_000 })).toBe(Infinity);
  });
  it("con interés tarda más que sin interés", () => {
    const m = monthsToPayoff({ id: "x", name: "", payment: 100, rate: 24, balance: 1000 })!;
    expect(m).toBeGreaterThan(10);
    expect(m).toBeLessThan(14);
  });
  it("sin cuota devuelve null y sin saldo 0", () => {
    expect(monthsToPayoff({ id: "x", name: "", payment: 0, rate: 5, balance: 100 })).toBeNull();
    expect(monthsToPayoff({ id: "x", name: "", payment: 0, rate: 5, balance: 0 })).toBe(0);
  });
});

describe("deudas sin pago mensual", () => {
  it("lista solo las que tienen saldo y no tienen pago", () => {
    const b = emptyBudget();
    b.debts = [
      { id: "a", name: "Sin pago", payment: 0, rate: 20, balance: 1000 },
      { id: "b", name: "Con pago", payment: 100, rate: 20, balance: 1000 },
      { id: "c", name: "Pagada", payment: 0, rate: 20, balance: 0 },
    ];
    expect(debtsWithoutPayment(b).map((d) => d.id)).toEqual(["a"]);
  });
});

describe("patrimonio y cobertura", () => {
  it("sin ahorros ni bienes anotados el patrimonio no se considera calculable", () => {
    const b = emptyBudget();
    b.debts = [{ id: "a", name: "", payment: 0, rate: 0, balance: 5000 }];
    expect(hasAssets(netWorth(b))).toBe(false);
    b.accounts = [{ id: "c", name: "", bank: "", crc: 100, usd: 0 }];
    expect(hasAssets(netWorth(b))).toBe(true);
  });

  it("suma ahorros en ambas monedas, activos y resta deudas", () => {
    const b = emptyBudget();
    b.exchangeRate = 500;
    b.accounts = [{ id: "a", name: "SOS", bank: "", crc: 100_000, usd: 100 }];
    b.assets = [{ id: "v", kind: "vehicle", name: "Auto", value: 2_000_000 }];
    b.debts = [{ id: "d", name: "", payment: 0, rate: 0, balance: 300_000 }];
    const n = netWorth(b);
    expect(n.savings).toBe(150_000);
    expect(n.total).toBe(150_000 + 2_000_000 - 300_000);
  });
  it("cobertura en meses de gastos obligatorios", () => {
    const b = emptyBudget();
    b.essentials = [{ id: "e", name: "Vivienda", monthly: 100_000 }];
    b.accounts = [{ id: "a", name: "", bank: "", crc: 300_000, usd: 0 }];
    expect(emergencyCoverage(b)).toBe(3);
    expect(emergencyCoverage(emptyBudget())).toBeNull();
  });

  it("separa dinero disponible y ahorro: ambos suman al patrimonio, solo ahorro al colchón", async () => {
    const { budgetSchema } = await import("./schema");
    const b = emptyBudget();
    b.exchangeRate = 500;
    b.essentials = [{ id: "e", name: "Vivienda", monthly: 100_000 }];
    b.accounts = [
      { id: "c1", kind: "available", name: "Planilla", bank: "BAC", crc: 200_000, usd: 100 }, // 250.000
      { id: "c2", kind: "savings", name: "SOS", bank: "BN", crc: 300_000, usd: 0 }, // 300.000
      { id: "c3", name: "Cuenta vieja", bank: "", crc: 100_000, usd: 0 }, // sin kind → ahorro (100.000)
    ];
    const n = netWorth(b);
    expect(n.available).toBe(250_000);
    expect(n.savings).toBe(400_000);
    expect(n.liquid).toBe(650_000);
    expect(n.total).toBe(650_000);
    expect(hasAssets(n)).toBe(true);
    // Solo los 400.000 de ahorro cuentan para el colchón (400.000 / 100.000 = 4 meses)
    expect(emergencyCoverage(b)).toBe(4);
    expect(budgetSchema.safeParse(b).success).toBe(true);
    expect(budgetSchema.safeParse({ ...b, accounts: [{ id: "x", kind: "otro", name: "", bank: "", crc: 0, usd: 0 }] }).success).toBe(false);
  });

  it("solo dinero disponible también hace calculable el patrimonio y deja el colchón en 0", () => {
    const b = emptyBudget();
    b.essentials = [{ id: "e", name: "Vivienda", monthly: 100_000 }];
    b.accounts = [{ id: "c1", kind: "available", name: "Efectivo", bank: "", crc: 150_000, usd: 0 }];
    const n = netWorth(b);
    expect(hasAssets(n)).toBe(true);
    expect(n.total).toBe(150_000);
    expect(emergencyCoverage(b)).toBe(0);
  });
});

describe("conversión de visualización", () => {
  it("ida y vuelta es consistente", () => {
    const shown = toDisplay(600_000, "biweekly", "USD", 500);
    expect(shown).toBe(600);
    expect(fromDisplay(shown, "biweekly", "USD", 500)).toBe(600_000);
  });
});

describe("pagos de deudas", () => {
  const card = (): Debt => ({ id: "d", name: "Tarjeta", payment: 50_000, rate: 36, balance: 500_000 });

  it("primero cubre los intereses del mes y el resto baja el saldo", () => {
    const pv = previewPayment(card(), 100_000, "2026-12-05");
    expect(pv.interest).toBe(15_000);
    expect(pv.principal).toBe(85_000);
    expect(pv.balance).toBe(415_000);
  });

  it("registra el pago, guarda el saldo original y el reparto", () => {
    const d = applyPayment(card(), 100_000, "2026-12-05", "p1");
    expect(d.balance).toBe(415_000);
    expect(d.original).toBe(500_000);
    expect(d.payments).toEqual([{ id: "p1", date: "2026-12-05", amount: 100_000, interest: 15_000, principal: 85_000 }]);
  });

  it("un segundo abono en el mismo mes va completo al saldo", () => {
    let d = applyPayment(card(), 100_000, "2026-12-05", "p1");
    d = applyPayment(d, 50_000, "2026-12-20", "p2");
    expect(d.balance).toBe(365_000);
    expect(d.payments?.[0]).toMatchObject({ id: "p2", interest: 0, principal: 50_000 });
    // al mes siguiente vuelve a cobrar intereses sobre el saldo nuevo
    expect(previewPayment(d, 50_000, "2027-01-05").interest).toBe(10_950);
  });

  it("no deja pagar más de lo adeudado y la deuda queda en cero", () => {
    const pv = previewPayment(card(), 900_000, "2026-12-05");
    expect(pv.capped).toBe(true);
    expect(pv.amount).toBe(515_000);
    expect(applyPayment(card(), 900_000, "2026-12-05", "p").balance).toBe(0);
  });

  it("si el pago no cubre los intereses, el saldo sube", () => {
    const d = applyPayment(card(), 10_000, "2026-12-05", "p");
    expect(d.payments?.[0]?.principal).toBe(-5_000);
    expect(d.balance).toBe(505_000);
  });

  it("sin tasa todo el pago va al saldo; monto cero no registra nada", () => {
    const d = { ...card(), rate: 0 };
    expect(applyPayment(d, 100_000, "2026-12-05", "p").balance).toBe(400_000);
    expect(applyPayment(d, 0, "2026-12-05", "p")).toBe(d);
  });

  it("borrar un pago devuelve su parte al saldo", () => {
    const d = applyPayment(card(), 100_000, "2026-12-05", "p1");
    const back = removePayment(d, "p1");
    expect(back.balance).toBe(500_000);
    expect(back.payments).toEqual([]);
  });

  it("calcula el avance, lo pagado y los intereses", () => {
    let d = applyPayment(card(), 100_000, "2026-12-05", "p1");
    d = applyPayment(d, 115_000, "2027-01-05", "p2");
    const pr = debtProgress(d, 1);
    expect(pr.count).toBe(2);
    expect(pr.paid).toBe(215_000);
    expect(pr.interest).toBe(15_000 + 12_450);
    expect(pr.ratio).toBeCloseTo((500_000 - d.balance) / 500_000);
    expect(debtProgress(card(), 1).ratio).toBeNull();
  });
});

describe("esquema de pagos", () => {
  it("acepta deudas antiguas sin pagos y rechaza fechas inválidas", async () => {
    const { budgetSchema } = await import("./schema");
    const b = emptyBudget();
    b.debts = [{ id: "d", name: "", payment: 0, rate: 0, balance: 1 }];
    expect(budgetSchema.safeParse(b).success).toBe(true);
    b.debts[0]!.payments = [{ id: "p", date: "5/12/2026", amount: 1, interest: 0, principal: 1 }];
    expect(budgetSchema.safeParse(b).success).toBe(false);
  });
});

describe("casos borde de pagos (revisión)", () => {
  const card = (): Debt => ({ id: "d", name: "Tarjeta", payment: 50_000, rate: 36, balance: 500_000 });

  it("borrar el pago que llevó los intereses los pasa al otro pago del mes", () => {
    let d = applyPayment(card(), 100_000, "2026-12-05", "p1"); // 15.000 int + 85.000
    d = applyPayment(d, 50_000, "2026-12-20", "p2"); // 0 int + 50.000 → 365.000
    d = removePayment(d, "p1");
    // como si solo se hubiera pagado 50.000 el 20/12: 500.000 + 15.000 − 50.000
    expect(d.balance).toBe(465_000);
    expect(d.payments).toEqual([{ id: "p2", date: "2026-12-20", amount: 50_000, interest: 15_000, principal: 35_000 }]);
  });

  it("borrar un pago que no cubrió intereses baja el saldo de vuelta", () => {
    const d = applyPayment(card(), 10_000, "2026-12-05", "p");
    expect(removePayment(d, "p").balance).toBe(500_000);
  });

  it("a menos de ₡1 del total se toma como pago total", () => {
    const pv = previewPayment(card(), 514_999.4, "2026-12-05");
    expect(pv.amount).toBe(515_000);
    expect(pv.balance).toBe(0);
    expect(pv.capped).toBe(false);
  });

  it("el saldo nunca supera el máximo permitido", () => {
    const d: Debt = { id: "x", name: "", payment: 0, rate: 1000, balance: 9.9e11 };
    expect(applyPayment(d, 1, "2026-12-05", "p").balance).toBeLessThanOrEqual(1e12);
  });

  it("con el historial lleno no registra un pago más antiguo que todos", () => {
    let d: Debt = { ...card(), rate: 0, balance: 1e9 };
    for (let i = 0; i < 60; i++) d = applyPayment(d, 1, `2026-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`, `p${i}`);
    expect(d.payments).toHaveLength(60);
    expect(applyPayment(d, 1, "2020-01-01", "old")).toBe(d);
  });

  it("sin pagos no hay avance aunque exista saldo original", () => {
    const d = removePayment(applyPayment(card(), 100_000, "2026-12-05", "p"), "p");
    expect(debtProgress(d, 1).ratio).toBeNull();
    expect(totalPayments({ ...emptyBudget(), debts: [d] })).toBe(0);
  });

  it("el esquema rechaza fechas que no existen", async () => {
    const { budgetSchema, isValidIsoDate } = await import("./schema");
    expect(isValidIsoDate("2026-13-01")).toBe(false);
    expect(isValidIsoDate("2026-02-31")).toBe(false);
    expect(isValidIsoDate("0000-00-00")).toBe(false);
    expect(isValidIsoDate("2026-02-28")).toBe(true);
    const b = emptyBudget();
    b.debts = [{ id: "d", name: "", payment: 0, rate: 0, balance: 1, payments: [{ id: "p", date: "2026-13-01", amount: 1, interest: 0, principal: 1 }] }];
    expect(budgetSchema.safeParse(b).success).toBe(false);
  });
});

describe("días de cobro (nextPayday)", () => {
  it("sin días configurados devuelve null", () => {
    expect(nextPayday(undefined, "2026-12-15")).toBeNull();
    expect(nextPayday([], "2026-12-15")).toBeNull();
  });

  it("calcula hoy, mañana, siguiente fecha y cambio de mes/año", () => {
    expect(nextPayday([15, 31], "2026-12-15")).toEqual({ date: "2026-12-15", daysUntil: 0 });
    expect(nextPayday([15, 31], "2026-12-14")).toEqual({ date: "2026-12-15", daysUntil: 1 });
    expect(nextPayday([15, 31], "2026-12-16")).toEqual({ date: "2026-12-31", daysUntil: 15 });
    expect(nextPayday([10], "2026-12-20")).toEqual({ date: "2027-01-10", daysUntil: 21 });
  });

  it("ajusta el día 31 al último día de febrero (normal y bisiesto) y meses de 30 días", () => {
    expect(nextPayday([15, 31], "2026-02-16")).toEqual({ date: "2026-02-28", daysUntil: 12 });
    expect(nextPayday([15, 31], "2028-02-16")).toEqual({ date: "2028-02-29", daysUntil: 13 });
    expect(nextPayday([31], "2026-04-01")).toEqual({ date: "2026-04-30", daysUntil: 29 });
  });

  it("el esquema valida payDays entre 1 y 31 (máx 2) y mantiene retrocompatibilidad", async () => {
    const { budgetSchema } = await import("./schema");
    const b = emptyBudget();
    expect(budgetSchema.safeParse(b).success).toBe(true);
    expect(budgetSchema.safeParse({ ...b, income: { ...b.income, payDays: [15, 31] } }).success).toBe(true);
    expect(budgetSchema.safeParse({ ...b, income: { ...b.income, payDays: [0] } }).success).toBe(false);
    expect(budgetSchema.safeParse({ ...b, income: { ...b.income, payDays: [32] } }).success).toBe(false);
    expect(budgetSchema.safeParse({ ...b, income: { ...b.income, payDays: [1, 15, 30] } }).success).toBe(false);
  });
});

describe("tarjetas de crédito", () => {
  it("calcula saldo bimoneda, límite, disponible y uso", async () => {
    const { budgetSchema } = await import("./schema");
    const b = emptyBudget();
    b.exchangeRate = 500;
    b.accounts = [{ id: "a1", kind: "available", name: "Banco", bank: "", crc: 1_000_000, usd: 0 }];
    b.debts = [
      { id: "tc", kind: "card", name: "Visa BAC", balance: 150_000, balanceUsd: 100, creditLimit: 1_000_000, cutoffDay: 10, dueDay: 25, payInFull: true, payment: 50_000, rate: 36 },
    ];
    expect(debtBalance(b.debts[0]!, 500)).toBe(200_000);
    const cm = cardMetrics(b.debts[0]!, 500);
    expect(cm.used).toBe(200_000);
    expect(cm.available).toBe(800_000);
    expect(cm.utilization).toBeCloseTo(0.2);
    // Pago de contado: resta del patrimonio, no suma a cuotas mensuales y no dispara aviso de sin pago
    expect(netWorth(b).debts).toBe(200_000);
    expect(netWorth(b).total).toBe(800_000);
    expect(totals(b).debts).toBe(0);
    expect(debtsWithoutPayment(b)).toEqual([]);
    expect(budgetSchema.safeParse(b).success).toBe(true);
  });

  it("una tarjeta rotativa (no de contado) sí entra en cuotas y en aviso si falta pago mensual", () => {
    const b = emptyBudget();
    b.exchangeRate = 500;
    b.debts = [{ id: "tc", kind: "card", name: "Mastercard", balance: 0, balanceUsd: 200, creditLimit: 500_000, payInFull: false, payment: 0, rate: 30 }];
    expect(debtsWithoutPayment(b).map((d) => d.id)).toEqual(["tc"]);
    b.debts[0]!.payment = 25_000;
    expect(totals(b).debts).toBe(25_000);
    expect(debtsWithoutPayment(b)).toEqual([]);
  });

  it("monthSpending excluye tarjetas de contado y applyPayment descuenta también saldo en dólares", () => {
    const b = emptyBudget();
    b.exchangeRate = 500;
    b.debts = [
      { id: "tc1", kind: "card", name: "De contado", balance: 100_000, balanceUsd: 0, payInFull: true, payment: 40_000, rate: 0 },
      { id: "tc2", kind: "card", name: "Rotativa USD", balance: 20_000, balanceUsd: 100, payInFull: false, payment: 30_000, rate: 0 },
    ];
    expect(monthSpending(b, "2026-12").debtBudget).toBe(30_000);
    // Pago de ₡45.000 sobre ₡20.000 + US$100 (₡70.000 total) → ₡0 y US$50
    const updated = applyPayment(b.debts[1]!, 45_000, "2026-12-15", "p1", 500);
    expect(updated.balance).toBe(0);
    expect(updated.balanceUsd).toBe(50);
  });
});

describe("pagos bimoneda (₡ y $)", () => {
  const usdCard = (): Debt => ({ id: "d", name: "Tarjeta USD", payment: 0, rate: 0, balance: 0, balanceUsd: 100 });

  it("borrar un pago devuelve su parte exacta al saldo en colones y en dólares", () => {
    const rate = 500;
    const d = applyPayment(usdCard(), 10_000, "2026-12-05", "p1", rate);
    expect(d.balance).toBe(0);
    expect(d.balanceUsd).toBe(80);
    expect(d.payments?.[0]).toMatchObject({ principalCrc: 0, principalUsd: 20 });
    const back = removePayment(d, "p1");
    expect(back.balance).toBe(0);
    expect(back.balanceUsd).toBe(100);
    expect(back.payments).toEqual([]);
  });

  it("con intereses también restaura el reparto original sin depender del tipo de cambio actual", () => {
    const rate = 500;
    const d = applyPayment({ ...usdCard(), rate: 36 }, 10_000, "2026-12-05", "p1", rate);
    expect(d.balanceUsd).toBe(83);
    expect(d.payments?.[0]).toMatchObject({ interest: 1500, principal: 8500 });
    const back = removePayment(d, "p1");
    expect(back.balance).toBe(0);
    expect(back.balanceUsd).toBe(100);
    expect(debtBalance(back, 600)).toBe(60_000);
  });

  it("el avance usa el saldo total (colones + dólares) y no solo los colones", () => {
    const rate = 500;
    const d = applyPayment(usdCard(), 10_000, "2026-12-05", "p1", rate);
    expect(debtProgress(d, rate).ratio).toBeCloseTo(0.2);
  });

  it("al borrar el pago que llevó los intereses, el heredero conserva el reparto bimoneda", () => {
    const rate = 500;
    let d = applyPayment({ ...usdCard(), rate: 36 }, 10_000, "2026-12-05", "p1", rate); // 1500 int + 8500 cap → USD 83
    d = applyPayment(d, 5_000, "2026-12-20", "p2", rate); // 0 int + 5000 cap → USD 73
    expect(d.balanceUsd).toBe(73);
    const back = removePayment(d, "p1");
    // como si solo se hubiera pagado 5000 el 20/12: 1500 int + 3500 cap → USD 100 − 7
    expect(back.balance).toBe(0);
    expect(back.balanceUsd).toBe(93);
    expect(back.payments).toHaveLength(1);
    expect(back.payments?.[0]).toMatchObject({ id: "p2", interest: 1500, principal: 3500, principalCrc: 0, principalUsd: 7 });
    const final = removePayment(back, "p2");
    expect(final.balance).toBe(0);
    expect(final.balanceUsd).toBe(100);
  });

  it("acepta pagos bimoneda antiguos sin reparto guardado", async () => {
    const { budgetSchema } = await import("./schema");
    const b = emptyBudget();
    b.debts = [{ id: "d", name: "", payment: 0, rate: 0, balance: 0, balanceUsd: 100, payments: [{ id: "p", date: "2026-12-05", amount: 1, interest: 0, principal: 1 }] }];
    expect(budgetSchema.safeParse(b).success).toBe(true);
  });
});
