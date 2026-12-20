/**
 * Servidor MCP remoto (Streamable HTTP, stateless) para Finanzas.
 * Expone 5 herramientas de lectura y 3 de registro rápido, todas aisladas al `userId` autenticado
 * y validadas con el mismo esquema Zod y control de versiones de la app web.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import {
  accountKind,
  addExpense,
  addIncome,
  applyPayment,
  cardMetrics,
  debtBalance,
  debtKind,
  debtProgress,
  emergencyCoverage,
  goalPlan,
  hasAssets,
  localToday,
  monthOf,
  monthSpending,
  monthsToPayoff,
  netWorth,
  nextPayday,
  previewPayment,
  profileKind,
  spendingHighlights,
  totals,
  variableIncome,
} from "../src/shared/calc";
import { emptyBudget, uid } from "../src/shared/defaults";
import { budgetSchema, fitsBodyLimit, isValidIsoDate, isValidMonth, type Budget } from "../src/shared/schema";
import { resolveByIdOrName, registerCrudTools } from "./mcp-tools";

const DEFAULT_SCOPE = "budget:read budget:write";

interface StoredBudget {
  budget: Budget;
  version: number;
}

async function loadBudget(db: D1Database, userId: string): Promise<StoredBudget> {
  const row = await db
    .prepare("SELECT data, version FROM budget WHERE user_id = ?")
    .bind(userId)
    .first<{ data: string; version: number }>();
  if (!row) return { budget: emptyBudget(), version: 0 };
  return { budget: JSON.parse(row.data) as Budget, version: row.version };
}

/**
 * Aplica una transformación al presupuesto del usuario con control de versiones optimista
 * (reintenta una vez si hubo una escritura simultánea desde la app web).
 */
async function mutateBudget<T>(
  db: D1Database,
  userId: string,
  fn: (b: Budget) => { next: Budget; result: T } | { error: string },
): Promise<{ ok: true; result: T } | { ok: false; error: string }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { budget, version } = await loadBudget(db, userId);
    const out = fn(budget);
    if ("error" in out) return { ok: false, error: out.error };
    const parsed = budgetSchema.safeParse(out.next);
    if (!parsed.success) return { ok: false, error: "Los datos resultantes no cumplen el esquema del presupuesto." };
    if (!fitsBodyLimit(parsed.data)) return { ok: false, error: "El presupuesto alcanzó el límite de tamaño (256 KB)." };

    const data = JSON.stringify(parsed.data);
    const now = new Date().toISOString();
    const stmt =
      version === 0
        ? db.prepare("INSERT INTO budget (user_id, data, version, updated_at) VALUES (?, ?, 1, ?) ON CONFLICT(user_id) DO NOTHING").bind(userId, data, now)
        : db.prepare("UPDATE budget SET data = ?, version = version + 1, updated_at = ? WHERE user_id = ? AND version = ?").bind(data, now, userId, version);
    const res = await stmt.run();
    if (res.meta.changes) return { ok: true, result: out.result };
  }
  return { ok: false, error: "Hubo un cambio simultáneo en tu presupuesto; intenta de nuevo." };
}

const jsonResult = (data: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
});

const errorResult = (message: string) => ({
  isError: true,
  content: [{ type: "text" as const, text: message }],
});

const norm = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

export function createFinanzasMcpServer(db: D1Database, userId: string, scope: string = DEFAULT_SCOPE): McpServer {
  const server = new McpServer({
    name: "finanzas",
    version: "1.0.0",
  });
  const scopes = new Set(scope.split(/\s+/).filter(Boolean));
  const canRead = scopes.has("budget:read");
  const canWrite = scopes.has("budget:write");

  if (canRead) {
  server.registerTool(
    "get_summary",
    {
      description:
        "Devuelve el resumen financiero completo del usuario en colones (CRC): ingresos netos, próximo día de cobro, total asignado, balance, guía 50/30/20, dinero actual (disponible hoy vs. ahorrado), patrimonio neto, colchón de emergencia y gastado vs. presupuestado del mes.",
      inputSchema: {
        month: z.string().optional().describe("Mes AAAA-MM para el resumen de gastos (opcional; por defecto el mes actual)."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ month }) => {
      const today = localToday();
      const targetMonth = month?.trim() || monthOf(today);
      if (!isValidMonth(targetMonth)) return errorResult("Mes inválido; usa formato AAAA-MM (ej. 2026-12).");
      const { budget: b } = await loadBudget(db, userId);
      const t = totals(b, targetMonth);
      const nw = netWorth(b);
      const sp = monthSpending(b, targetMonth);
      return jsonResult({
        currency: "CRC",
        exchangeRate: b.exchangeRate,
        profileKind: profileKind(b),
        today,
        month: targetMonth,
        nextPayday: nextPayday(b.income.payDays, today),
        totals: t,
        rule50_30_20: {
          needsPct: t.pct.essentials + t.pct.debts,
          wantsPct: t.pct.luxuries,
          savingsPct: t.pct.savings,
        },
        moneyNow: { available: nw.available, savings: nw.savings, liquid: nw.liquid },
        netWorth: hasAssets(nw) ? nw : { ...nw, total: null, note: "Sin cuentas ni bienes registrados aún." },
        emergencyCoverageMonths: emergencyCoverage(b),
        monthSpending: {
          spent: sp.spent,
          budget: sp.budget,
          remaining: sp.remaining,
          expenseCount: sp.count,
          debtPaid: sp.debtPaid,
          highlights: spendingHighlights(sp),
        },
      });
    },
  );

  server.registerTool(
    "get_budget",
    {
      description: "Devuelve el presupuesto mensual configurado: ingresos (fijo, variable, impuestos y días de cobro), tipo de cambio y rubros de Esenciales, Ahorro del mes y Lujos.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      const today = localToday();
      const { budget: b } = await loadBudget(db, userId);
      return jsonResult({
        currency: "CRC",
        exchangeRate: b.exchangeRate,
        exchangeDate: b.exchangeDate ?? null,
        profileKind: profileKind(b),
        income: b.income,
        variableIncome: variableIncome(b, monthOf(today)),
        essentials: b.essentials,
        savings: b.savings,
        luxuries: b.luxuries,
        debtsMonthlyTotal: totals(b).debts,
      });
    },
  );

  server.registerTool(
    "get_expenses",
    {
      description: "Lista los gastos reales anotados en un mes (AAAA-MM) y la comparación gastado vs. presupuestado por rubro.",
      inputSchema: {
        month: z.string().optional().describe("Mes AAAA-MM (opcional; por defecto el mes actual)."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ month }) => {
      const targetMonth = month?.trim() || monthOf(localToday());
      if (!isValidMonth(targetMonth)) return errorResult("Mes inválido; usa formato AAAA-MM (ej. 2026-12).");
      const { budget: b } = await loadBudget(db, userId);
      const sp = monthSpending(b, targetMonth);
      const catNames = new Map<string, string>([
        ...b.essentials.map((i) => [i.id, i.name || "Sin nombre"] as const),
        ...b.savings.map((i) => [i.id, i.name || "Sin nombre"] as const),
        ...b.luxuries.map((i) => [i.id, i.name || "Sin nombre"] as const),
      ]);
      const items = (b.expenses ?? [])
        .filter((e) => monthOf(e.date) === targetMonth)
        .map((e) => ({
          id: e.id,
          date: e.date,
          amount: e.amount,
          categoryId: e.cat,
          categoryName: e.cat ? (catNames.get(e.cat) ?? "Rubro eliminado") : "Sin rubro",
          note: e.note,
        }));
      return jsonResult({
        currency: "CRC",
        month: targetMonth,
        summary: {
          spent: sp.spent,
          budget: sp.budget,
          remaining: sp.remaining,
          debtPaid: sp.debtPaid,
          uncategorized: sp.uncategorized,
          byCategory: sp.rows,
        },
        expenses: items,
      });
    },
  );

  server.registerTool(
    "get_debts",
    {
      description: "Devuelve todas las tarjetas de crédito y deudas registradas con saldo en colones y dólares, límite de crédito, crédito disponible, fechas de corte/pago, cuota mensual, tasa anual y últimos pagos.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      const today = localToday();
      const { budget: b } = await loadBudget(db, userId);
      return jsonResult({
        currency: "CRC",
        exchangeRate: b.exchangeRate,
        debts: b.debts.map((d) => {
          const kind = debtKind(d);
          const totalBalanceCrc = debtBalance(d, b.exchangeRate);
          const cm = kind === "card" ? cardMetrics(d, b.exchangeRate) : null;
          return {
            id: d.id,
            kind,
            name: d.name || (kind === "card" ? "Tarjeta sin nombre" : "Deuda sin nombre"),
            balanceCrc: d.balance,
            balanceUsd: d.balanceUsd ?? 0,
            totalBalanceCrc,
            creditLimit: cm ? cm.limit : null,
            availableCredit: cm ? cm.available : null,
            utilizationPct: cm?.utilization !== null && cm?.utilization !== undefined ? Math.round(cm.utilization * 1000) / 10 : null,
            cutoffDay: d.cutoffDay ?? null,
            dueDay: d.dueDay ?? null,
            nextDue: d.dueDay ? nextPayday([d.dueDay], today) : null,
            payInFull: kind === "card" ? Boolean(d.payInFull) : false,
            monthlyPayment: d.payment,
            annualRatePct: d.rate,
            monthsToPayoff: kind === "card" && d.payInFull ? null : monthsToPayoff({ ...d, balance: totalBalanceCrc }),
            progress: debtProgress(d, b.exchangeRate),
            recentPayments: (d.payments ?? []).slice(0, 10),
          };
        }),
      });
    },
  );

  server.registerTool(
    "get_accounts_and_goals",
    {
      description: "Devuelve el dinero actual en cuentas/efectivo (separado entre disponible hoy y ahorro), las metas de ahorro con cuánto apartar al mes y los bienes registrados.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      const { budget: b } = await loadBudget(db, userId);
      const nw = netWorth(b);
      const curMonth = monthOf(localToday());
      return jsonResult({
        currency: "CRC",
        exchangeRate: b.exchangeRate,
        moneyNow: { available: nw.available, savings: nw.savings, liquid: nw.liquid },
        accounts: b.accounts.map((a) => ({
          id: a.id,
          kind: accountKind(a),
          name: a.name || "Cuenta sin nombre",
          bank: a.bank,
          crc: a.crc,
          usd: a.usd,
          totalCrc: Math.round((a.crc + a.usd * b.exchangeRate) * 100) / 100,
        })),
        goals: (b.goals ?? []).map((g) => ({
          ...g,
          plan: goalPlan(g, curMonth),
        })),
        assets: b.assets,
      });
    },
  );

  }

  if (canWrite) {
  server.registerTool(
    "add_expense",
    {
      description: "Registra un gasto real en colones (CRC). Opcionalmente asócialo a un rubro del presupuesto por su nombre o id.",
      inputSchema: {
        amount: z.number().positive().max(1e12).describe("Monto del gasto en colones (CRC)."),
        category: z.string().max(80).optional().describe("Nombre o id de un rubro existente (opcional; si se omite queda sin rubro)."),
        date: z.string().optional().describe("Fecha AAAA-MM-DD (opcional; por defecto hoy)."),
        note: z.string().max(60).optional().describe("Nota corta del gasto (máx. 60 caracteres)."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ amount, category, date, note }) => {
      const targetDate = date?.trim() || localToday();
      if (!isValidIsoDate(targetDate)) return errorResult("Fecha inválida; usa formato AAAA-MM-DD (ej. 2026-12-15).");
      const res = await mutateBudget(db, userId, (b) => {
        const allCats = [...b.essentials, ...b.savings, ...b.luxuries];
        let catId = "";
        let catName = "Sin rubro";
        if (category && category.trim()) {
          const found = resolveByIdOrName(allCats, category, "rubro", false);
          if (!found.ok) return { error: found.error };
          catId = found.item.id;
          catName = found.item.name || "Sin nombre";
        }
        const entry = { id: uid(), date: targetDate, cat: catId, amount: Math.round(amount * 100) / 100, note: (note ?? "").trim().slice(0, 60) };
        const next = addExpense(b, entry);
        if (next === b) return { error: "No se pudo registrar el gasto (el historial de 800 gastos está lleno con fechas más recientes)." };
        return { next, result: { saved: entry, categoryName: catName } };
      });
      return res.ok ? jsonResult(res.result) : errorResult(res.error);
    },
  );

  server.registerTool(
    "add_variable_income",
    {
      description: "Registra un ingreso variable recibido en colones (CRC) — útil para perfiles Independiente o Mixto.",
      inputSchema: {
        amount: z.number().positive().max(1e12).describe("Monto recibido en colones (CRC)."),
        date: z.string().optional().describe("Fecha AAAA-MM-DD (opcional; por defecto hoy)."),
        note: z.string().max(60).optional().describe("Descripción corta (ej. cliente o proyecto, máx. 60 caracteres)."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ amount, date, note }) => {
      const targetDate = date?.trim() || localToday();
      if (!isValidIsoDate(targetDate)) return errorResult("Fecha inválida; usa formato AAAA-MM-DD (ej. 2026-12-15).");
      const res = await mutateBudget(db, userId, (b) => {
        const entry = { id: uid(), date: targetDate, amount: Math.round(amount * 100) / 100, note: (note ?? "").trim().slice(0, 60) };
        const next = addIncome(b, entry);
        if (next === b) return { error: "No se pudo registrar el ingreso (el historial de 400 ingresos está lleno con fechas más recientes)." };
        return { next, result: { saved: entry } };
      });
      return res.ok ? jsonResult(res.result) : errorResult(res.error);
    },
  );

  server.registerTool(
    "record_debt_payment",
    {
      description: "Registra un abono a una deuda existente en colones (CRC). Calcula automáticamente los intereses del mes y lo que baja el saldo.",
      inputSchema: {
        debt: z.string().min(1).max(80).describe("Nombre o id de la deuda a la que se aplica el pago."),
        amount: z.number().positive().max(1e12).describe("Monto pagado en colones (CRC)."),
        date: z.string().optional().describe("Fecha AAAA-MM-DD del pago (opcional; por defecto hoy)."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ debt, amount, date }) => {
      const targetDate = date?.trim() || localToday();
      if (!isValidIsoDate(targetDate)) return errorResult("Fecha inválida; usa formato AAAA-MM-DD (ej. 2026-12-15).");
      const res = await mutateBudget(db, userId, (b) => {
        const lookup = resolveByIdOrName(b.debts, debt, "deuda", false);
        if (!lookup.ok) return { error: lookup.error };
        const found = lookup.item;
        const pv = previewPayment(found, amount, targetDate, b.exchangeRate);
        if (pv.amount <= 0) return { error: "La deuda ya está en ₡0 o el monto no es válido." };
        const updated = applyPayment(found, amount, targetDate, uid(), b.exchangeRate);
        if (updated === found) return { error: "No se pudo registrar el pago (historial de la deuda lleno con fechas más recientes)." };
        const next = { ...b, debts: b.debts.map((d) => (d.id === found.id ? updated : d)) };
        return {
          next,
          result: {
            debtName: updated.name,
            appliedAmount: pv.amount,
            interest: pv.interest,
            principal: pv.principal,
            newBalance: updated.balance,
            capped: pv.capped,
          },
        };
      });
      return res.ok ? jsonResult(res.result) : errorResult(res.error);
    },
  );

  }

  registerCrudTools(
    server,
    {
      loadBudget: () => loadBudget(db, userId),
      mutateBudget: (fn) => mutateBudget(db, userId, fn),
    },
    { canRead, canWrite },
  );

  return server;
}

export async function handleMcpRequest(req: Request, db: D1Database, userId: string, scope: string = DEFAULT_SCOPE, parsedBody?: unknown): Promise<Response> {
  const server = createFinanzasMcpServer(db, userId, scope);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req, parsedBody !== undefined ? { parsedBody } : undefined);
  } finally {
    await server.close();
  }
}
