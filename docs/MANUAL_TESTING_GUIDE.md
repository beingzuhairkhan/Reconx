# ReconX manual testing guide

Use this guide to test the app through its browser UI. The labels below match the app. Test on a development workspace with fictional data, not a live finance account.

## 1. Start the app and prepare test data

1. Follow the local setup in [README.md](../README.md): start the API, worker, and web app, and connect them to your development MongoDB and Redis.
2. Open `http://localhost:3000`.
3. Keep the nine CSV files in the repository's `data` folder available. You can load them through **Settings → CSV imports** in section 3.
4. For signed webhook examples, the optional local-only command is:

   ```sh
   npm run seed -- --with-events
   ```

   This loads the supplied CSVs, replays the signed webhook fixtures, and runs reconciliation. Run it only against an isolated local database with the webhook settings in `.env` configured; it is not a browser action. If you want to test CSV upload manually, upload the files in section 3 instead. Do not run the seed against production or shared data.

## 2. Sign in

1. On the sign-in page, enter the `ADMIN_EMAIL` and `ADMIN_PASSWORD` configured in your local `.env`.
2. Click **Sign in**.
3. Expected: the **Overview** page opens and the signed-in email and role appear in the workspace.
4. Optional negative check: submit an incorrect password. An error appears and you remain on the sign-in page.

## 3. Test CSV imports (admin)

Do this before reconciliation if you have not used the seed command.

1. In the left navigation, click **Settings**.
2. In **CSV imports**, click **Import CSV**.
3. For each file below, choose its matching **Source**, select the file from `data`, and click **Queue import**:

   | Source | File to select |
   | --- | --- |
   | Store Orders | `store_orders.csv` |
   | Razorpay Payments | `razorpay_payments.csv` |
   | Cashfree Payments | `cashfree_payments.csv` |
   | Razorpay Settlements | `razorpay_settlements.csv` |
   | Cashfree Settlements | `cashfree_settlements.csv` |
   | Bank Statement | `bank_statement.csv` |
   | COD Remittances | `cod_remittances.csv` |
   | Refunds | `refunds.csv` |
   | Chargebacks | `chargebacks.csv` |

4. Expected: each upload appears in the imports table. Wait for its status to become **Processed** and progress to reach 100%. Check the accepted/rejected row counts. Rejected rows, if any, can be downloaded using that row's **CSV** link.
5. Optional: upload an unchanged file again. Imports are deduplicated by file content, so the existing import may be returned instead of creating a second import.
6. If signed webhook fixtures are needed, use the local-only command in step 1. The browser does not generate or sign webhook deliveries.

## 4. Overview and workspace controls

1. Click **Overview**.
2. Expected with imported data: order/payment KPIs, payment and settlement activity, reconciliation health, exception distribution, gateway matching, bank payout coverage, recent runs, and webhook events are displayed. Empty panels explain when their data is not available.
3. Click the date-range control in the top bar. Enter **From** `2026-11-01` and **To** `2026-12-09`, then click **Apply dates**. Expected: the date label updates and date-sensitive records refresh. Use **Clear range** to restore the full range.
4. Click the search box (or press **Ctrl+K**), enter an order, payment, settlement, bank, or courier reference visible in your data, and submit. Expected: matching references appear; selecting one opens its transaction detail. Clear results with the **X** button.
5. Click the moon/sun button to switch themes. Expected: the appearance changes and remains selected when you navigate.
6. Click **Notifications**. Expected: queued notification jobs and their states are shown, or an empty-state message appears.
7. Check the system indicator in the top bar. It reports queue activity or that the worker is unavailable.
8. Configure a Slack Incoming Webhook URL as `SLACK_WEBHOOK_URL` in the API and worker environments, then restart both processes. In **Settings → Workspace access**, click **Test Slack**. Expected: the configured channel receives a test message with the dashboard link. Then run reconciliation. Expected: Slack receives a summary with orders checked, matched count, mismatch count, missing amount, and dashboard link. Keep the webhook URL secret and out of source control. If no URL is configured, the test button reports the configuration error and no Slack message is sent.

## 5. Run reconciliation

1. Click **Reconciliation**, then **Start reconciliation**.
2. Optionally enter cutoff date `2026-12-09` and click **Start run**.
3. Expected: a queued run appears in **Run history**. Select it if needed and wait for status **Processed**.
4. Check **Run summary** for records examined, passed checks, exceptions, expected payout, bank movements, cash missing, and duration. If using the supplied fixture data through December 9, the documented cash totals are expected payout **₹51,64,690.56**, bank movements **₹50,84,720.13**, and cash missing **₹79,970.43**. Custom data or a different cutoff will change these figures.
5. Check **Gateway matching** for capture, order-match, and exception counts.
6. Under **Matching results**, click **All checks**, **Matched**, **Exceptions**, and **Pending**. Expected: each tab shows the corresponding findings, or a no-records message when none match.
7. Click **Export CSV**. Expected: a CSV of the selected run's exceptions downloads.
8. Select an older run in **Run history**. Expected: its status and results load in the summary.

## 6. Transactions and matching evidence

1. Click **Transactions**. Use **Search exact reference** with a payment ID or order ID shown in your data, then click **Apply filters**.
2. Optional: click **More filters**, enter an order/payment ID or minimum/maximum amount (amounts are in paise), choose a sort order, and apply.
3. Click a transaction reference in the results.
4. Expected: the detail page shows **Matching explanation**, linked order/payment/settlement/bank/refund/chargeback/COD evidence where available, and any investigation history, webhook timeline, ledger journals, and audit history. Expand an evidence row to inspect its source fields.
5. Use **All transactions** to return to the list. On the list, **Review matching results** returns to Reconciliation.

## 7. Financial record screens

For each screen below, click its name in the left navigation. Use **Search exact reference** where shown; click **More filters** for extra filters, then **Apply filters**. Click linked references to open transaction evidence.

- **Settlements** — search a settlement or payment reference. Expected: gateway, allocation reference/type, date, gross amount, fee, GST, and net amount.
- **Bank Statements** — search a bank reference. Expected: date, debit/credit movement, amount, and channel (gateway, courier, or other).
- **Refunds** — search a refund, payment, or order reference. Expected: refund status and amount, with linked source evidence where available. This screen is a review list; it has no refund-request button.
- **Chargebacks** — search a dispute or payment reference. Expected: gateway, date, amount, dispute status, expected deduction, and evidence status.
- **COD Remittances** — search an AWB, order, or remittance reference. Expected: courier, order, remittance reference/date, collected amount, and remitted amount.

Where present, use the **Export CSV** button to download that screen's records.

## 8. Webhook Events

1. Click **Webhook Events**. This screen monitors signed deliveries; it does not send them.
2. If you loaded the local signed fixtures in step 1, use **Search exact reference** with an event ID shown in the list and click **Apply filters**.
3. Expected: event ID, gateway, order, payment, date, and processing status are shown. Click a payment link to inspect its transaction detail. With no signed deliveries, the screen shows an empty state.

## 9. Exceptions and investigation

1. Click **Exceptions**. Search by an order/payment reference, or use **More filters** to filter by severity, investigation status, gateway, stage, exception type, settlement, or amount. Click **Apply filters**. Severity is shown in the results table so high-impact findings are easy to spot.
2. Click **Investigate** on a finding. Review its explanation, expected and actual amounts, difference, severity, exposure, and source evidence link.
3. Set **Status** to **Investigating**, enter a note such as `Manual QA: checking payout evidence`, and click **Save investigation**.
4. Expected: an **Investigation updated** confirmation appears and the finding shows the new status/note when reopened. **Resolved** and **Ignored** require a note.
5. Click **Open source evidence** to go to the transaction detail. Use a development workspace because investigation changes are saved.
6. Click **Export CSV** to download the exceptions on this screen.

## 10. Ledger and audit history

1. Click **Ledger**. Expected: journal type, source, posting amount, and date are listed. Click **View lines** to inspect the journal's debit/credit accounts and amounts. Use **Export CSV** to download ledger entries.
2. Click **Audit Logs**. Expected: actions, references, actors, and dates are listed. Use the top-bar date range if you need to narrow the period.
3. Return to the investigated transaction detail. Expected: the investigation history and audit history include the saved decision.

## 11. Reports

1. Click **Reports**.
2. Download each report using its **CSV** button:
   - Reconciliation summary
   - Unmatched payments
   - Settlement discrepancies
   - Bank discrepancies
   - Refunds
   - Chargebacks
   - COD remittances
   - Ledger entries
   - All exceptions
3. Expected: each download is a CSV with a header row. The exceptions file starts with `issue_type,order_id,payment_id,amount,explanation`; the summary starts with `metric,value`. Run reconciliation first for reports based on the latest completed run.
4. **Export summary** on Overview and **Export CSV** on reconciliation/record screens are additional download entry points.

## 12. Role, mobile layout, and sign out

1. In **Settings**, check **Workspace access** to confirm the displayed email and role.
2. Optional: sign out and sign in with the configured analyst account. Expected: Settings still shows workspace access, but the admin-only **CSV imports** section is not available.
3. Narrow the browser to a phone-sized width. Open navigation using **Open navigation**, visit Overview, and confirm the page fits the viewport without horizontal scrolling.
4. Click **Sign out**. Expected: the sign-in page appears. Sign in again to confirm access is restored.

## UI coverage note

This guide covers browser-visible workflows. Refunds, chargebacks, and webhook events are review screens; refunds cannot be requested from the current UI, and webhook events must be delivered by a signed external sender or the local fixture setup. API-only operations are not browser click-through features.
