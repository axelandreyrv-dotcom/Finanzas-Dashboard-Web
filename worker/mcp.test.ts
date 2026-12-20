import { beforeEach, describe, expect, it } from "vitest";
import app from "./index";

function fakeDB() {
  const budgets = new Map<string, { data: string; version: number; updated_at: string }>();
  const db = {
    prepare(sql: string) {
      return {
        bind(...a: any[]) {
          return {
            async first() {
              const r = budgets.get(a[0]);
              return r ? { ...r } : null;
            },
            async run() {
              if (sql.startsWith("INSERT INTO budget")) {
                if (budgets.has(a[0])) return { meta: { changes: 0 } };
                budgets.set(a[0], { data: a[1], version: 1, updated_at: a[2] });
                return { meta: { changes: 1 } };
              }
              if (sql.startsWith("UPDATE budget")) {
                const r = budgets.get(a[2]);
                if (!r || r.version !== a[3]) return { meta: { changes: 0 } };
                budgets.set(a[2], { data: a[0], version: r.version + 1, updated_at: a[1] });
                return { meta: { changes: 1 } };
              }
              throw new Error("run no esperado: " + sql);
            },
          };
        },
      };
    },
  };
  return { db, budgets };
}

const ORIGIN = "https://budget.example.com";
const TOKEN = "test-mcp-token-123456";
let fake: ReturnType<typeof fakeDB>;
const env = (overrides: Record<string, unknown> = {}) => ({ DB: fake.db, MCP_TOKEN: TOKEN, ASSETS: { fetch: async () => new Response("spa") }, ...overrides });

async function mcpCall(token: string | null, body: unknown, envOverrides: Record<string, unknown> = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await app.request(ORIGIN + "/mcp", { method: "POST", headers, body: JSON.stringify(body) }, env(envOverrides) as never);
  return { status: res.status, json: (await res.json()) as any };
}

beforeEach(() => {
  fake = fakeDB();
});

describe("Servidor MCP en modo self-hosted", () => {
  it("falla cerrado (503) sin MCP_TOKEN, rechaza token incorrecto (401) y rechaza lotes JSON-RPC (400)", async () => {
    expect((await mcpCall(null, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { MCP_TOKEN: undefined })).status).toBe(503);
    expect((await mcpCall("wrong", { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
    expect((await mcpCall(TOKEN, [{ jsonrpc: "2.0", id: 1, method: "tools/list" }])).status).toBe(400);
  });

  it("expone las 31 herramientas y permite CRUD completo", async () => {
    const listed = await mcpCall(TOKEN, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(listed.status).toBe(200);
    expect(listed.json.result.tools).toHaveLength(31);

    const created = await mcpCall(TOKEN, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "create_budget_item", arguments: { section: "essentials", name: "Comida", monthly: 200_000 } },
    });
    expect(created.json.result.isError).toBeUndefined();

    const exp = await mcpCall(TOKEN, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "add_expense", arguments: { amount: 15_000, category: "Comida", date: "2026-12-15", note: "Almuerzo" } },
    });
    expect(exp.json.result.isError).toBeUndefined();

    const sum = await mcpCall(TOKEN, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "get_summary", arguments: { month: "2026-12" } },
    });
    expect(JSON.parse(sum.json.result.content[0].text).monthSpending.spent).toBe(15_000);
  });

  it("borrar un pago bimoneda por MCP restaura los saldos en colones y dólares", async () => {
    await mcpCall(TOKEN, {
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "update_profile_and_settings", arguments: { exchangeRate: 500, exchangeAuto: false } },
    });
    const created = await mcpCall(TOKEN, {
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "create_debt", arguments: { kind: "card", name: "Visa USD", balance: 0, balanceUsd: 100, rate: 0 } },
    });
    expect(created.json.result.isError).toBeUndefined();
    const debtId = JSON.parse(created.json.result.content[0].text).debt.id;

    const paid = await mcpCall(TOKEN, {
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: { name: "record_debt_payment", arguments: { debt: "Visa USD", amount: 10_000, date: "2026-12-05" } },
    });
    expect(paid.json.result.isError).toBeUndefined();

    const afterPay = JSON.parse(
      (await mcpCall(TOKEN, { jsonrpc: "2.0", id: 13, method: "tools/call", params: { name: "get_debts", arguments: {} } })).json.result.content[0].text,
    ).debts[0];
    expect(afterPay.balanceCrc).toBe(0);
    expect(afterPay.balanceUsd).toBe(80);
    expect(afterPay.progress.ratio).toBeCloseTo(0.2);
    const paymentId = afterPay.recentPayments[0].id;

    const deleted = await mcpCall(TOKEN, {
      jsonrpc: "2.0",
      id: 14,
      method: "tools/call",
      params: { name: "delete_debt_payment", arguments: { debt: debtId, paymentId } },
    });
    expect(deleted.json.result.isError).toBeUndefined();

    const afterUndo = JSON.parse(
      (await mcpCall(TOKEN, { jsonrpc: "2.0", id: 15, method: "tools/call", params: { name: "get_debts", arguments: {} } })).json.result.content[0].text,
    ).debts[0];
    expect(afterUndo.balanceCrc).toBe(0);
    expect(afterUndo.balanceUsd).toBe(100);
    expect(afterUndo.totalBalanceCrc).toBe(50_000);
  });
});
