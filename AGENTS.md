<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

- Interpret temporal input with the shared browser-safe temporal parser; keep ambiguous text until the user chooses a category to prevent silent misclassification.
- Objective progress uses persisted steps or manual progress when no steps exist; synchronize step-driven status in the data API only when the previous status matches automatic progress, preserving explicit choices.
- Financial suggestions reuse GoalDialog and the authenticated createGoal/updateObjective APIs with the Finance goal query key; retain a newly created goal for link retries to avoid duplicate creation.
- The Atlas Composer routes money through `detectFinance` with a confirmation card that writes only via the existing Finance APIs; transfers, withdrawals and investments are explained and never recorded until the data model supports them, so reports never count them as income/expense.
- Collection readers use the shared exhaustive range reader with existing filters and a unique final sort key; keep arrays complete so cached lists and calculations never silently inherit the Data API row cap.
- Finance balances come from `computeBalanceBreakdown` (active, archived, unassigned buckets; consolidated = their sum), always passing `fin_transfers` so transfers move money between buckets/accounts without counting as income/expense; show the active-account balance as available money so archived accounts and account-less transactions are never mixed in silently.
- App goal contributions use `add_fin_goal_contribution` with strict user/request/payload replay, a goal row lock and a transactional result snapshot; browser pending operations persist per user/goal without expiry and use Web Locks, so retries cannot silently become new operations.
- Use the Lovable Cloud custom SQL migration flow as the sole source for future schema deltas, preserving the legacy baseline and applied Drizzle history; see docs/goal-contribution-migrations.md to avoid duplicate application and distinguish catalog evidence from fresh-environment verification.
- Account transfers are written only through the `create_fin_transfer` RPC (row-locked accounts, strict request-key replay, no direct table writes, no edit/delete yet); account FKs are RESTRICT so history survives, and account deletion must remove the user's transfers first.
- Finance Summary and Accounts reuse TransferDialog; ambiguous transfer attempts can only be cleared after explicit confirmation and a matching authenticated server read, because a missing row cannot rule out an in-flight commit.

- Installment writes use transactional create/pay/update/cancel/refund/delete RPCs through `installment-actions.ts`; open items never enter balances. Refunds create an immutable compensating transaction linked to the original, and `flows.ts` subtracts them from expenses, never income. Delete only when no active payments remain; keep refunded transaction pairs after plan deletion. Plans with refunded items cannot be edited, preventing redistribution of settled history.
- Installment forecasts use separate upcoming and overdue buckets; commitments and commitmentsCount include both exactly once, while next lists only dates from today onward, so every consumer uses the correct time scope.
- Pending installment pay/refund attempts are reconciled inside `listInstallments`: a local entry is removed only when its requestId exactly equals the row's `pay_request_id`/`refund_request_id`, never by status, so unconfirmed or mismatched attempts survive.
- Pending installment-plan creation is reconciled during `listInstallmentPlans` and manual verification through the same helper: look up by user/request ID without writing, compare the full original payload, clear only an exact match, and preserve absent, unreadable or conflicting attempts.
