/**
 * Tentativa local pendente de criar parcelamento ou pagar parcela. Guarda só a
 * chave e os dados originais; enquanto existir, reenviamos exatamente o mesmo
 * pedido com a mesma chave (o banco devolve o original, sem duplicar).
 */
import type { PendingStorage } from "./pending-contribution";
import type { InstallmentPlanInput } from "./api";
import type { FinInstallmentPlan } from "./types";

export interface PendingOp<T> { version: 1; userId: string; requestId: string; payload: T }

const keyOf = (kind: string, userId: string, scope: string) => `atlas:pending-${kind}:v1:${userId}:${scope}`;

function same(a: unknown, b: unknown) { return JSON.stringify(a) === JSON.stringify(b); }

export function readPendingOp<T>(storage: PendingStorage, kind: string, userId: string, scope: string): PendingOp<T> | null {
  const raw = storage.getItem(keyOf(kind, userId, scope));
  if (raw === null) return null;
  const p = JSON.parse(raw) as Partial<PendingOp<T>>;
  if (p.version !== 1 || p.userId !== userId || typeof p.requestId !== "string" || !p.requestId) {
    throw new Error("Há uma operação pendente que precisa ser verificada. Nada novo foi enviado.");
  }
  return p as PendingOp<T>;
}

/** Reusa a chave se o pedido for idêntico; bloqueia outro pedido enquanto houver pendência. */
export function preparePendingOp<T>(storage: PendingStorage, kind: string, userId: string, scope: string, payload: T,
  newId: () => string): PendingOp<T> {
  const old = readPendingOp<T>(storage, kind, userId, scope);
  if (old) {
    if (!same(old.payload, payload)) throw new Error("Há uma tentativa anterior ainda sem confirmação. Repita a mesma tentativa ou verifique-a antes de mudar os dados.");
    return old;
  }
  const p: PendingOp<T> = { version: 1, userId, requestId: newId(), payload };
  storage.setItem(keyOf(kind, userId, scope), JSON.stringify(p)); // fail closed
  return p;
}

export function clearPendingOp(storage: PendingStorage, kind: string, p: PendingOp<unknown>, scope: string): void {
  const cur = readPendingOp(storage, kind, p.userId, scope);
  if (cur?.requestId === p.requestId) storage.removeItem(keyOf(kind, p.userId, scope));
}

/** Erros definitivos do banco (nada foi gravado) liberam a chave; falhas de rede a preservam. */
export function isDefinitiveDbError(e: unknown): boolean {
  const code = typeof e === "object" && e !== null ? (e as { code?: string }).code : undefined;
  return !!code && (code === "22023" || code === "P0002" || code === "PT410" || code === "PT422" || code === "28000");
}

/**
 * Após ler as parcelas do banco, remove somente a pendência local cuja chave é
 * exatamente a registrada na parcela (pay_request_id / refund_request_id).
 * Estado "paga"/"estornada" sozinho nunca libera; nada é reenviado.
 */
export function reconcileConfirmedInstallmentOps(storage: PendingStorage,
  rows: ReadonlyArray<{ id: string; user_id: string; pay_request_id?: string | null; refund_request_id?: string | null }>): number {
  let removed = 0;
  const check = (kind: string, userId: string, scope: string, dbKey: string | null | undefined) => {
    if (!dbKey) return;
    let cur: PendingOp<unknown> | null = null;
    try { cur = readPendingOp(storage, kind, userId, scope); } catch { return; } // pendência inválida: deixar para o usuário
    if (cur && cur.requestId === dbKey) { storage.removeItem(keyOf(kind, userId, scope)); removed++; }
  };
  for (const r of rows) {
    check("installment-pay", r.user_id, r.id, r.pay_request_id);
    check("installment-refund", r.user_id, r.id, r.refund_request_id);
  }
  return removed;
}

export type PendingPlanRecovery =
  | { status: "none" }
  | { status: "pending"; requestId: string }
  | { status: "recovered"; plan: FinInstallmentPlan }
  | { status: "conflict"; requestId: string };

function samePlanPayload(p: InstallmentPlanInput, row: FinInstallmentPlan): boolean {
  return row.account_id === p.account_id && row.description === p.description &&
    (row.category ?? null) === (p.category ?? null) && Number(row.total_amount) === p.total_amount &&
    row.installment_count === p.installment_count && row.first_due_date === p.first_due_date;
}

/**
 * Recupera uma criação inconclusiva sem reenviá-la. Só uma linha autenticada
 * com o mesmo usuário, a mesma chave e exatamente os mesmos dados resolve a
 * pendência; ausência, falha de leitura ou conflito nunca geram outra série.
 */
export async function reconcilePendingPlanCreation(
  storage: PendingStorage,
  userId: string,
  lookup: (requestId: string, expectedUserId: string) => Promise<FinInstallmentPlan | null>,
): Promise<PendingPlanRecovery> {
  const pending = readPendingOp<InstallmentPlanInput>(storage, "installment-plan", userId, "new");
  if (!pending) return { status: "none" };
  const found = await lookup(pending.requestId, userId);
  if (!found) return { status: "pending", requestId: pending.requestId };
  if (found.user_id !== userId || found.client_request_id !== pending.requestId || !samePlanPayload(pending.payload, found)) {
    return { status: "conflict", requestId: pending.requestId };
  }
  clearPendingOp(storage, "installment-plan", pending, "new");
  return { status: "recovered", plan: found };
}
