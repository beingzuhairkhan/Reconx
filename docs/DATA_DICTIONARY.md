# Source data dictionary

The challenge describes orders in November 2026 IST. The settlement, remittance and bank window reaches December 9. Dispute records extend beyond that date. Blank values are distinct from zero. Source headers below are literal and match the supplied files.

| File | Rows | Columns | Identity and units |
| --- | ---: | --- | --- |
| store_orders.csv | 5000 | order_id, created_at, customer_email, subtotal, discount, shipping, total, payment_method, gateway, financial_status, fulfillment_status, delivery_status, delivered_at, tags | Order ID. Money in INR rupees. ISO timestamps with offset. |
| razorpay_payments.csv | 2506 | id, order_receipt, amount, currency, status, method, fee, tax, created_at | Gateway plus payment ID. Money in paise. Unix seconds, November UTC export. |
| cashfree_payments.csv | 1041 | cf_payment_id, order_id, payment_amount, payment_currency, payment_status, payment_group, payment_time, service_charge, service_tax | Gateway plus payment ID. Money in rupees. Local timestamp DD-MM-YYYY HH:MM:SS IST. |
| razorpay_settlements.csv | 2409 | settlement_id, type, entity_id, amount, fee, tax, settled_on, utr | Gateway plus batch ID. Allocation keyed by type and entity within batch. Money in paise, ISO date. |
| cashfree_settlements.csv | 994 | settlement_id, transfer_type, reference_id, amount, service_charge, service_tax, settlement_date, utr_no | Gateway plus batch ID. Allocation keyed by type and entity within batch. Money in rupees, DD/MM/YYYY. |
| bank_statement.csv | 227 | date, narration, credit, debit, balance | No transaction ID. Derive a fingerprint from all original fields. Debit and credit are separate, nominally one is blank. Money in rupees, DD-Mon-YYYY. |
| refunds.csv | 48 | refund_id, gateway, order_id, payment_id, amount, status, created_at | Gateway plus refund ID. INR rupees. ISO timestamp with offset. |
| chargebacks.csv | 6 | dispute_id, gateway, payment_id, amount, reason, status, opened_at | Gateway plus dispute ID. INR rupees. ISO date. Evidence status is absent. |
| cod_remittances.csv | 1413 | courier, awb, order_id, cod_collected, remitted_amount, remittance_ref, remittance_date | Courier plus AWB. Remittance reference is a batch key. INR rupees, ISO date. |
| webhook_events.jsonl | 3619 | gateway, event, payment_id, order_id, amount, at, refund_id (refund events only) | Unsigned challenge replay source. Amount is INR rupees. Emitter assigns external ID and wraps each record in a signed envelope. |

IDs are strings, including numeric Cashfree IDs and AWBs with leading zeros. Only payment exports explicitly carry currency. Other files are INR under the challenge contract. Bank gateway references appear as the second segment of NEFT narrations. Courier transfers use the second segment of IMPS narrations. Transfers for ordinary business activity coexist with reconciliation entries.

No exact CSV row duplicates were observed. Settlement IDs, UTRs and courier remittance references repeat by design. Payment, refund, dispute and AWB identifiers are individually unique within their respective supplied feeds. There are 24 Razorpay payment events outside the exported file and 15 exported captures with absent order IDs. Sixteen exported captures have no payment allocation across both gateways. These are source observations before applying any timing or event-evidence rules.

Four gateway NEFT rows encode negative net settlements in the credit column. The signed value is used when matching the batch. The original credit cell is retained.
