import { test, expect } from "bun:test";
const { preparePendingOp, clearPendingOp, isDefinitiveDbError } = await import("@/lib/financeiro/pending-installment");
const { detectFinance } = await import("@/lib/atlas/finance-intent");
const { answerFinanceQuery } = await import("@/lib/atlas/finance-query");
const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };

test("mesma tentativa reutiliza a chave (reload/duas abas); dados diferentes bloqueiam", () => {
  const s = mem(); let n = 0; const id = () => `k${++n}`;
  const a = preparePendingOp(s, "installment-plan", "u", "new", { total: 100 }, id);
  expect(preparePendingOp(s, "installment-plan", "u", "new", { total: 100 }, id).requestId).toBe(a.requestId);
  expect(() => preparePendingOp(s, "installment-plan", "u", "new", { total: 101 }, id)).toThrow();
  clearPendingOp(s, "installment-plan", a, "new");
  expect(preparePendingOp(s, "installment-plan", "u", "new", { total: 101 }, id).requestId).not.toBe(a.requestId);
});
test("rede preserva a chave; erro definitivo libera", () => {
  expect(isDefinitiveDbError(new TypeError("fetch failed"))).toBe(false);
  expect(isDefinitiveDbError({ code: "PT409" })).toBe(false);
  expect(isDefinitiveDbError({ code: "22023" })).toBe(true);
});
test("Composer: frases de compra parcelada trazem total e quantidade", () => {
  for (const [t, v, n] of [["Comprei um celular de R$ 1.200 em 12 vezes", 1200, 12], ["Gastei R$ 900 em 3 parcelas", 900, 3], ["Comprei um notebook por R$ 2.400 parcelado em 6 vezes", 2400, 6]]) {
    const r = detectFinance(t, new Date(2026, 10, 25));
    expect([r.kind, r.amount, r.installments]).toEqual(["saida", v, n]);
  }
});
test("consulta de parcelas não trata previsão como gasto", () => {
  expect(detectFinance("quanto tenho de parcelas?").query).toBe("parcelas");
  const msg = answerFinanceQuery("parcelas", { accounts: [], transactions: [], goals: [], installmentPlans: [{ id: "p", status: "ativo" }],
    installments: [{ id: "a", plan_id: "p", number: 1, amount: 450, due_date: "2026-12-05", status: "aberta" }] }, new Date(2026, 10, 25));
  expect(msg).toMatch(/450,00 em parcelas previstas para os próximos 30 dias/);
  expect(msg).toContain("previsões");
});

const { reconcileConfirmedInstallmentOps } = await import("@/lib/financeiro/pending-installment");
const seed = (s, kind, user, inst, requestId) => s.setItem(`atlas:pending-${kind}:v1:${user}:${inst}`, JSON.stringify({ version: 1, userId: user, requestId, payload: {} }));
test("reconciliação: pagamento e estorno confirmados (mesma chave) somem da pendência local", () => {
  const s = mem();
  seed(s, "installment-pay", "u", "i1", "k-pay"); seed(s, "installment-refund", "u", "i2", "k-ref");
  expect(reconcileConfirmedInstallmentOps(s, [
    { id: "i1", user_id: "u", status: "paga", pay_request_id: "k-pay" },
    { id: "i2", user_id: "u", status: "estornada", pay_request_id: "x", refund_request_id: "k-ref" },
  ])).toBe(2);
  expect(s.getItem("atlas:pending-installment-pay:v1:u:i1")).toBeNull();
  expect(s.getItem("atlas:pending-installment-refund:v1:u:i2")).toBeNull();
});
test("reconciliação: sem chave no banco, chave diferente ou só status pago preservam a pendência", () => {
  const s = mem();
  seed(s, "installment-pay", "u", "i1", "k1"); seed(s, "installment-pay", "u", "i2", "k2"); seed(s, "installment-refund", "u", "i3", "k3");
  expect(reconcileConfirmedInstallmentOps(s, [
    { id: "i1", user_id: "u", status: "aberta", pay_request_id: null },
    { id: "i2", user_id: "u", status: "paga", pay_request_id: "outra" },
    { id: "i3", user_id: "u", status: "paga", pay_request_id: "k3", refund_request_id: null },
  ])).toBe(0);
  for (const k of ["pay:v1:u:i1", "pay:v1:u:i2", "refund:v1:u:i3"]) expect(s.getItem(`atlas:pending-installment-${k}`)).not.toBeNull();
});
test("reconciliação: só a parcela e o usuário confirmados são afetados", () => {
  const s = mem();
  seed(s, "installment-pay", "u", "i1", "k1"); seed(s, "installment-pay", "u", "i2", "k2"); seed(s, "installment-pay", "v", "i1", "k1");
  expect(reconcileConfirmedInstallmentOps(s, [{ id: "i1", user_id: "u", pay_request_id: "k1" }, { id: "i2", user_id: "u", pay_request_id: null }])).toBe(1);
  expect(s.getItem("atlas:pending-installment-pay:v1:u:i1")).toBeNull();
  expect(s.getItem("atlas:pending-installment-pay:v1:u:i2")).not.toBeNull();
  expect(s.getItem("atlas:pending-installment-pay:v1:v:i1")).not.toBeNull();
});

const { reconcilePendingPlanCreation } = await import("@/lib/financeiro/pending-installment");
const planInput = { account_id: "acc", description: "Notebook", category: "Eletrônicos", total_amount: 1200, installment_count: 12, first_due_date: "2026-12-20" };
const planRow = { id: "plan", user_id: "u", client_request_id: "k-plan", ...planInput, status: "ativo" };
const planKey = "atlas:pending-installment-plan:v1:u:new";

test("recuperação da criação: resposta perdida é confirmada pela mesma chave e removida sem reenviar", async () => {
  const s = mem(); seed(s, "installment-plan", "u", "new", "k-plan");
  s.setItem(planKey, JSON.stringify({ version: 1, userId: "u", requestId: "k-plan", payload: planInput }));
  const calls = [];
  const result = await reconcilePendingPlanCreation(s, "u", async (...args) => { calls.push(args); return planRow; });
  expect(result).toEqual({ status: "recovered", plan: planRow });
  expect(calls).toEqual([["k-plan", "u"]]);
  expect(s.getItem(planKey)).toBeNull();
});

test("recuperação após reabertura: sem registro confirmado preserva dados e reutiliza a mesma chave", async () => {
  const s = mem(); let ids = 0;
  const first = preparePendingOp(s, "installment-plan", "u", "new", planInput, () => `k-${++ids}`);
  expect((await reconcilePendingPlanCreation(s, "u", async () => null)).status).toBe("pending");
  // Nova inicialização do fluxo: mesmo armazenamento persistente, nenhuma nova chave.
  const retry = preparePendingOp(s, "installment-plan", "u", "new", planInput, () => `k-${++ids}`);
  expect(retry.requestId).toBe(first.requestId);
  expect(ids).toBe(1);
  expect(JSON.parse(s.getItem(planKey)).payload).toEqual(planInput);
});

test("recuperação: mesma chave com qualquer dado divergente é conflito e preserva tudo", async () => {
  for (const patch of [{ account_id: "outra" }, { description: "Outro" }, { category: null }, { total_amount: 1201 }, { installment_count: 6 }, { first_due_date: "2026-12-21" }, { client_request_id: "outra" }, { user_id: "v" }]) {
    const s = mem();
    s.setItem(planKey, JSON.stringify({ version: 1, userId: "u", requestId: "k-plan", payload: planInput }));
    const result = await reconcilePendingPlanCreation(s, "u", async () => ({ ...planRow, ...patch }));
    expect(result.status).toBe("conflict");
    expect(JSON.parse(s.getItem(planKey)).payload).toEqual(planInput);
  }
});

test("recuperação: falha de comunicação preserva a tentativa para nova verificação", async () => {
  const s = mem();
  s.setItem(planKey, JSON.stringify({ version: 1, userId: "u", requestId: "k-plan", payload: planInput }));
  await expect(reconcilePendingPlanCreation(s, "u", async () => { throw new TypeError("fetch failed"); })).rejects.toThrow("fetch failed");
  expect(JSON.parse(s.getItem(planKey)).requestId).toBe("k-plan");
});

test("recuperação: sessões e usuários ficam isolados, sem consultar pendência alheia", async () => {
  const s = mem();
  s.setItem(planKey, JSON.stringify({ version: 1, userId: "u", requestId: "k-plan", payload: planInput }));
  s.setItem("atlas:pending-installment-plan:v1:v:new", JSON.stringify({ version: 1, userId: "v", requestId: "k-plan", payload: planInput }));
  const calls = [];
  await reconcilePendingPlanCreation(s, "v", async (...args) => { calls.push(args); return { ...planRow, user_id: "v" }; });
  expect(calls).toEqual([["k-plan", "v"]]);
  expect(s.getItem("atlas:pending-installment-plan:v1:v:new")).toBeNull();
  expect(s.getItem(planKey)).not.toBeNull();
});
