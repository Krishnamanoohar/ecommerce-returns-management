# Architecture decisions

## Authorization and reservation

Session tokens are random, stored as digests, and resolved against a live store membership on each request. Store RLS is forced on transactional tables. The API sets the store for the duration of a transaction and separately filters customer reads and writes by owner. The worker uses a separate role with access to job-related tables. Composite foreign keys keep orders, customers, items and policy versions aligned by store.

The API locks the order item before checking reserved quantity. Submitted, approved, picked-up, and received returns reserve quantity. Rejected or cancelled returns release it. A customer can cancel before pickup, including while approval is pending. An elapsed return window or a manual-review item triggers review. The policy version effective at submission is pinned on the return. Each requested unit uses its persisted original paid unit amount in integer minor units. The sample orders have no separate shipping charges or order-level discounts.

## Courier and refund processing

The webhook authenticates the integration ID and raw payload with HMAC. Each integration belongs to one store. Accepted transitions lock and update the return and append audit events in the same transaction. Pending approvals and reordered receipts are stored as waiting courier events and reconciled when approval or pickup arrives. Superseded events stay recorded as late. Unknown or terminal cases are retained for manual attention. A payload that reuses an event ID for different data conflicts.

Receipt sets the seven-day refund deadline and commits the outbox row atomically. The relay holds an outbox row lock during SQS publication and marks it published after the send. A crash between those operations can create a duplicate message. The provider simulator accepts each composite key of store and return ID once in a separate committed database write. The worker uses that same key on every attempt, then records success and a unique success audit event atomically. Queue acknowledgement follows the database write.

Redis caches the summary for each store for five seconds. PostgreSQL remains authoritative. The support queue paginates on creation timestamp and return ID with microsecond precision, and the detail and list update via polling.

## Policy and advisory scoring

Without an OpenAI key, the policy endpoint returns matching excerpts explicitly labelled as offline retrieval. With a key, the same store and version filters apply to full-text and vector ranking before generation. Citations must resolve to retrieved section IDs. The optional generation receives only the supplied question, authorized passage text, and a case state and event-type summary. It has no action tools. Policy document originals can be kept in S3 and authorized sections loaded into PostgreSQL.

The delay model scores only open refunds that have yet to miss their deadline. The production-shaped features use elapsed receipt time and prior completed courier segments in the same store. Training data and provider behavior are synthetic. The score does not change any return or refund decision.
