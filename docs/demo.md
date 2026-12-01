# Demo

Start the dependencies and run migration, seeding, and queue initialization from the repository root as described in the README.

## Browser flow

1. Start `npm run dev` and open the customer portal. Sign in with store ID `cedar`, email `customer@cedar.test`, and password `demo-returns`.
2. Start a return for one Oak desk lamp from order `CD-1042`. Submit a reason and leave the Return Details page open. The case should require review.
3. In a separate browser profile, sign in as `support@cedar.test` with the same store ID and demo password. Filter the Support Queue by **Needs review**, open the case, and approve it.
4. Click **Send receipt** before pickup, then click **Repeat last event**. Verify that the receipt is waiting and the duplicate is recognized. Click **Send pickup** and watch both timelines show pickup, receipt, and one **Refund completed** event for $69.00.
5. Ask the Policy Assistant “What is the return window?” It should cite Cedar policy v2 and show the 30-day window.

`npm run demo` runs this flow in Chromium using a new synthetic order. Stop any separately running local app before the automated demo.

## Worker crash after provider acceptance

Run `npm test -- -t 'real crash|last unit'` on the local stack with no other workers. The first matching test creates a return. The next starts a separate worker process, waits for its simulated crash immediately after provider acceptance, verifies PostgreSQL still shows the refund pending, and consumes the redelivered message. It checks the same provider reference and one local success event.

To show the crash by hand, launch `SKIP_WORKER=true npm run dev` and in a separate terminal start `DEMO_CRASH_AFTER_ACCEPT=true npm run worker`. Complete a fresh return through receipt. The worker exits with code 86. Restart it with `npm run worker` and watch the pending refund complete using the original provider reference.
