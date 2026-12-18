# Reconciliation rules

Use integer paise with checked arithmetic. Preserve the original fields and the source record position. Normalize timestamps and interpret all business dates in IST. Every decision records its evidence. A monetary difference is actual minus expected in the detailed record.

1. Match payment attempts by gateway and payment ID. Compare captured attempts to store order, gateway, amount and currency. Failed attempts never count as receipts. Check delivered COD through the courier path. Replacement orders with zero due need no capture.
2. A verified captured event can fill a gap in a gateway export. Offline analysis of the supplied replay fixture marks that provenance explicitly. Keep export and event evidence separate so conflicting evidence can be investigated.
3. Match gateway allocations to the corresponding payment, processed refund or deductible dispute. A batch contains several allocations. Its cash value is the sum of signed allocation amounts less the reported fee and tax. Compare fees to the payment export where available.
4. Match credits by parsed transfer reference. The same reference can identify a combined deposit when the full expected total matches its single credit. Multiple credits with the same reference require review. Use the documented two-day gateway expectation and ten-day courier expectation. For cash exceptions, use the bank coverage cutoff rather than the machine clock.
5. Compare COD order total, courier cash collected, remitted amount and bank credit. Track undelivered orders outside the delivered COD receivable population.
6. Compare processed refunds to their original capture, their order and their debit allocation. Preserve failed refund attempts for review. Open and lost chargebacks expect a deduction when inside the settlement coverage period. Won disputes have no expected deduction.

Exception amounts describe the individual issue and can overlap across stages. Summing them does not yield the cash shortfall. Receivables and settlement cash are different stages and are reported separately.
