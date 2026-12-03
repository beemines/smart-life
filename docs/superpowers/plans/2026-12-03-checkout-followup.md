# Checkout follow-up implementation plan

> Use test-driven development, separated calculator, service and browser-client contracts; verify the final staged tree and remote CI before delivery.

Spec: [到店多券与部分退款](../specs/2026-12-03-checkout-followup.md).

- [x] **Calculator.** Extend `CheckoutCalculator.Calculation` with `List<VoucherLine> voucherLines`; `VoucherLine(long id,long base,long threshold,long price,long face,long deduction,long unused)`. Implement the multi-voucher calculator and keep single-voucher adapters. Verify stable ordering, integer sums, bounds, duplicate selections and the next-voucher threshold.
- [x] **SQL/HTTP.** Repeatable migration and real checkout fixtures for multi-selection, string IDs, input limits, old quote upgrade and settled-row compatibility, refund replay/conflict, competing refunds and full reversal after partial. Reject incomplete settlement snapshots without changing the bill or voucher bindings.
- [x] **Browser.** Reuse the bill detail for voucher selection, per-voucher receipts and partial refunds. Check stale quotes and session-scoped retries; verify with [real browser screenshots](../../validation/checkout-followup.md).
- [x] **Measurements.** Compare rule reads at different shop distributions with actual MySQL and a bounded cache prototype. Document correctness failures and leave unimplemented architecture decisions unchecked.
- [x] **Delivery artifacts.** Update the project checklist, public checkout docs and résumé material, and record concrete validation evidence. Review GitHub Actions for the exact published revision separately.
