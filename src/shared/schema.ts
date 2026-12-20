import { z } from "zod";

const money = z.number().finite().min(0).max(1e12);
const text = (max: number) => z.string().max(max);
const id = z.string().min(1).max(40);
const MAX_ROWS = 80;

export const itemSchema = z.object({ id, name: text(80), monthly: money });
/** Pagos guardados por deuda (se descartan los más antiguos). */
export const MAX_PAYMENTS = 60;
/** Pagos en total sumando todas las deudas: mantiene el presupuesto lejos del límite de 256 KB. */
export const MAX_TOTAL_PAYMENTS = 1000;

/** true si es una fecha real AAAA-MM-DD entre 2000 y 2100. */
export function isValidIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const y = Number(s.slice(0, 4));
  if (y < 2000 || y > 2100) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
const isoDate = z.string().max(10).refine(isValidIsoDate, "Fecha AAAA-MM-DD no válida");

/** Pago registrado. El reparto (intereses / al saldo) se fija al registrarlo y no cambia después. */
export const paymentSchema = z.object({
  id,
  date: isoDate,
  amount: money,
  interest: money,
  /** Lo que bajó el saldo. Negativo si el pago no cubrió los intereses (el saldo subió). */
  principal: z.number().finite().min(-1e12).max(1e12),
  /** Parte del principal aplicada al saldo en colones (pagos bimoneda; negativa si el saldo subió). */
  principalCrc: z.number().finite().min(-1e12).max(1e12).optional(),
  /** Parte del principal aplicada al saldo en dólares (pagos bimoneda; negativa si el saldo subió). */
  principalUsd: z.number().finite().min(-1e12).max(1e12).optional(),
});

export const debtKindSchema = z.enum(["loan", "card"]);
export type DebtKind = z.infer<typeof debtKindSchema>;

export const debtSchema = z.object({
  id,
  name: text(80),
  payment: money,
  rate: z.number().finite().min(0).max(1000),
  balance: money,
  /** "card" = tarjeta de crédito; "loan" o ausente = préstamo / deuda general. */
  kind: debtKindSchema.optional(),
  /** Saldo adicional en dólares (para tarjetas bimoneda ₡ y $). */
  balanceUsd: money.optional(),
  /** Límite de crédito total en colones (CRC). */
  creditLimit: money.optional(),
  /** Día de corte al mes (1–31; 31 = último día). */
  cutoffDay: z.number().int().min(1).max(31).optional(),
  /** Día límite de pago al mes (1–31; 31 = último día). */
  dueDay: z.number().int().min(1).max(31).optional(),
  /** true = se paga de contado cada mes (no genera intereses ni exige cuota fija aparte). */
  payInFull: z.boolean().optional(),
  /** Saldo cuando se empezó a registrar pagos (para medir el avance). */
  original: money.optional(),
  /** Pagos registrados, del más reciente al más antiguo. */
  payments: z.array(paymentSchema).max(MAX_PAYMENTS).optional(),
});
/** Gastos reales guardados en total: junto con los pagos, mantiene el presupuesto bajo 256 KB. */
export const MAX_EXPENSES = 800;
/** Metas de ahorro. */
export const MAX_GOALS = 20;

/** true si es un mes real AAAA-MM entre 2000 y 2100. */
export function isValidMonth(s: string): boolean {
  return /^\d{4}-\d{2}$/.test(s) && isValidIsoDate(`${s}-01`);
}

/** Gasto real. `cat` es el id de un rubro (esenciales, ahorros o lujos); "" = sin rubro. */
export const expenseSchema = z.object({
  id,
  date: isoDate,
  cat: z.string().max(40),
  amount: money,
  note: text(60),
});

/** Ingresos variables guardados en total. */
export const MAX_INCOMES = 400;

/** Ingreso variable recibido (trabajo independiente, comisiones, ventas…). */
export const incomeSchema = z.object({
  id,
  date: isoDate,
  amount: money,
  note: text(60),
});

/** Meta de ahorro. `due` = mes límite AAAA-MM, o "" si no tiene fecha. */
export const goalSchema = z.object({
  id,
  name: text(80),
  target: money,
  saved: money,
  due: z.string().max(7).refine((v) => v === "" || isValidMonth(v), "Mes AAAA-MM no válido"),
});

export const accountKindSchema = z.enum(["available", "savings"]);
export type AccountKind = z.infer<typeof accountKindSchema>;

export const accountSchema = z.object({
  id,
  name: text(80),
  bank: text(80),
  crc: money,
  usd: money,
  /** "available" = disponible hoy (efectivo, cuenta del día a día); "savings" o ausente = ahorro. */
  kind: accountKindSchema.optional(),
});
export const assetSchema = z.object({
  id,
  kind: z.enum(["property", "vehicle", "investment"]),
  name: text(80),
  value: money,
});
export const stepSchema = z.object({ id, text: text(300), done: z.boolean() });
export const resourceSchema = z.object({
  id,
  group: text(60),
  name: text(80),
  url: text(300).refine((v) => v === "" || /^https?:\/\/\S+$/i.test(v), "URL http(s) no válida"),
  note: text(160),
});

/** Pasos de la guía que se pueden marcar como «no aplica» (no todos tienen deudas o ahorros). */
export const GUIDE_SKIPPABLE = ["debts", "saved"] as const;
export type GuideSkippable = (typeof GUIDE_SKIPPABLE)[number];

export const CURRENCIES = ["CRC", "USD", "EUR", "MXN", "COP", "CLP", "PEN", "ARS"] as const;
export type BaseCurrency = (typeof CURRENCIES)[number];

export const budgetSchema = z.object({
  /** Moneda principal del presupuesto (por defecto CRC). */
  baseCurrency: z.enum(CURRENCIES).optional(),
  profile: z.object({
    name: text(80),
    age: text(10),
    profession: text(80),
    goals: text(800),
    motivators: text(800),
    notes: text(800),
    /** Cómo recibe sus ingresos. Ausente = aún no eligió (presupuestos anteriores cuentan como asalariado). */
    kind: z.enum(["salaried", "independent", "mixed"]).optional(),
  }),
  exchangeRate: z.number().finite().min(1).max(100000),
  /** true (o ausente) = se sincroniza con el tipo de cambio oficial; false = el que escribe la persona. */
  exchangeAuto: z.boolean().optional(),
  /** Fecha AAAA-MM-DD del tipo de cambio oficial aplicado por última vez. */
  exchangeDate: z.string().max(10).optional(),
  income: z.object({
    fixed: money,
    extras: money,
    taxes: money,
    /** Días del mes en que entra el ingreso (1–31; 31 = último día del mes). Máximo 2 fechas. */
    payDays: z.array(z.number().int().min(1).max(31)).max(2).optional(),
  }),
  essentials: z.array(itemSchema).max(MAX_ROWS),
  savings: z.array(itemSchema).max(MAX_ROWS),
  luxuries: z.array(itemSchema).max(MAX_ROWS),
  debts: z.array(debtSchema).max(MAX_ROWS),
  accounts: z.array(accountSchema).max(MAX_ROWS),
  assets: z.array(assetSchema).max(MAX_ROWS),
  steps: z.array(stepSchema).max(MAX_ROWS),
  resources: z.array(resourceSchema).max(MAX_ROWS),
  /** Gastos reales, del más reciente al más antiguo (opcional: presupuestos anteriores no lo tienen). */
  expenses: z.array(expenseSchema).max(MAX_EXPENSES).optional(),
  /** Ingresos variables (independiente o mixto), del más reciente al más antiguo. */
  incomes: z.array(incomeSchema).max(MAX_INCOMES).optional(),
  /** Con qué ingreso variable se arma el presupuesto: promedio de los últimos 3 meses o el más bajo. */
  incomeBasis: z.enum(["average", "lowest"]).optional(),
  goals: z.array(goalSchema).max(MAX_GOALS).optional(),
  /** Guía de primeros pasos: pasos marcados como «no aplica» y si la persona la ocultó. */
  guide: z.object({ skipped: z.array(z.enum(GUIDE_SKIPPABLE)).max(GUIDE_SKIPPABLE.length), hidden: z.boolean() }).optional(),
}).refine((b) => b.debts.reduce((n, d) => n + (d.payments?.length ?? 0), 0) <= MAX_TOTAL_PAYMENTS, "Demasiados pagos registrados");

export const saveRequestSchema = z.object({
  baseVersion: z.number().int().min(0),
  budget: budgetSchema,
});

export type Budget = z.infer<typeof budgetSchema>;
export type Item = z.infer<typeof itemSchema>;
export type Debt = z.infer<typeof debtSchema>;
export type Payment = z.infer<typeof paymentSchema>;
export type Expense = z.infer<typeof expenseSchema>;
export type Income = z.infer<typeof incomeSchema>;
export type ProfileKind = "salaried" | "independent" | "mixed";
export type IncomeBasis = "average" | "lowest";
export type Goal = z.infer<typeof goalSchema>;
export type Account = z.infer<typeof accountSchema>;
export type Asset = z.infer<typeof assetSchema>;
export type Step = z.infer<typeof stepSchema>;
export type Resource = z.infer<typeof resourceSchema>;
export type ItemSection = "essentials" | "savings" | "luxuries";

/** Tamaño máximo del cuerpo que acepta el Worker al guardar el presupuesto. */
export const MAX_BODY_BYTES = 256 * 1024;

/** true si el presupuesto cabe en lo que acepta el Worker (con 4 KB de margen). */
export function fitsBodyLimit(b: Budget): boolean {
  const body = JSON.stringify({ baseVersion: Number.MAX_SAFE_INTEGER, budget: b });
  return new TextEncoder().encode(body).length <= MAX_BODY_BYTES - 4096;
}
