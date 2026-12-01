# Investigate a stuck refund

1. Filter **Support Queue** by **Delayed** or **Failed**. Open the case and record the return ID, store, deadline, and most recent timeline event.
2. For a case awaiting receipt, inspect `courier_events` for the return and integration. Waiting means approval or pickup is missing. Verify the prerequisite with the courier before requesting an authentic callback. For `manual_attention`, compare the integration's store and case status with the provider's shipment record. Preserve the original event for investigation.
3. For a received case, check `outbox.published_at`. If it is empty, inspect the relay logs and its SQS access. The relay resumes pending rows after recovery.
4. Search worker logs for the return ID. Check `provider_refunds` for the same store and return. If present, confirm its amount and provider reference. Reuse the existing job identity even if the provider outcome was ambiguous.
5. If the message reached the DLQ, resolve the underlying failure, then replay the original message. Locally run `npm run queue:init -- --replay`. It forwards up to ten messages and deletes each DLQ message after the send. Use a dedicated demo queue. In AWS use the SQS DLQ redrive to its source queue with an operator role authorized for that action.
6. Verify that the return shows **Completed** and the audit timeline has one `refund_completed` event. If the database was down on the last attempt, the dashboard may still show pending until redrive. The queue alarm still signals the dead letter.

For a local failure drill, run the app with `SKIP_WORKER=true npm run dev` and run `DEMO_FAIL_PROVIDER=true npm run worker` separately. Complete a fresh case through receipt, wait for three failed receives, and watch the DLQ. Restart the worker without that variable and follow the replay steps. `npm test` runs the failure and replay automatically with the local emulator.
