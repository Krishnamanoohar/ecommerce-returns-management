# Build e-commerce-returns-management

Act as a senior full-stack engineer and implement `ecommerce-returns-management` in the current repository. Start by reading `README.md`, any `AGENTS.md` files, and the existing code. The README defines the product scope. This prompt defines how to implement and verify it. If the repository is empty apart from documentation, initialize it. Preserve existing work and use the repository's conventions where they fit the stack below.

Build the application in working phases. After each phase, run the appropriate checks and fix failures before moving on. Continue through all phases with the available environment. Make routine implementation decisions yourself and record the ones a maintainer needs to understand. Return a working repository and evidence from the checks you ran.

## Product

Build a multi-store platform for e-commerce returns and simulated refunds. Customers can return an individual item or a partial quantity from an order and track it through pickup, receipt, and refund. Support agents can review exceptions, see delayed or failed refunds, and inspect what happened in a case. Use synthetic orders and simulated courier and refund providers throughout the demo.

The main demo starts with a customer returning one item from a two-item order. A support agent approves an exception, the courier sends receipt updates, and a worker requests the simulated refund. Deliver a courier callback twice and, in a separate failure test, stop the worker after the provider accepts the refund but before local success is recorded. On retry, the customer and support timelines must show a single successful refund.

## Stack and repository layout

| Path | Technology and responsibility |
| --- | --- |
| `apps/web/` | React and TypeScript for the customer portal and support dashboard. Use Redux Toolkit and RTK Query for state and API data. |
| `apps/api/` | Node.js, TypeScript, Express, REST, and OpenAPI for business rules, authentication, webhooks, and the Policy Assistant. |
| `apps/worker/` | Node.js and TypeScript for the PostgreSQL outbox relay and Amazon SQS refund consumer. Use Redis to cache dashboard summary counts. |
| `db/migrations/` | SQL migrations for PostgreSQL, row-level security, indexes, and the pgvector extension. Include repeatable demo seeding. |
| `ml/refund-delay/` | Python, pandas, and scikit-learn for data generation, feature preparation, training, batch scoring, and evaluation. |
| `infra/` | Docker Compose for local dependencies and deployment configuration for AWS ECS, RDS, S3, SQS, and CloudWatch. |
| `docs/` | Architecture decisions, the demo script, a retry runbook, and the pilot measurement plan. |

Use npm workspaces for the JavaScript packages if there is no package manager already in place. Use Jest for backend tests, Playwright for the main browser flow, and GitHub Actions for CI. Add supporting libraries only when they serve a specific feature. Keep the API modular and run the worker separately.

## Phase 1 — Build the customer and support workflow

- Seed two stores, a customer and support user for each store, versioned return policies, and orders with several items and quantities. Provide a local sign-in flow with protected sessions. Scope customer endpoints to their own orders and support endpoints to their store.
- Implement order lookup, return submission, eligibility checks, exception review, and return details. Track the return and refund as separate states so support can distinguish item receipt from refund success. The backend decides which transitions are valid and appends an audit event for each accepted change.
- Store money as integer minor units with currency. Compute eligibility and refund amounts from persisted order data. Lock the relevant order item in a transaction when reserving its returnable quantity. A concurrent request for the last eligible unit should receive a clear conflict. Handle rejected or cancelled quantities according to the documented rules.
- Keep store membership and ownership in database-backed authorization. Use PostgreSQL row-level security for store-scoped data and test it with the actual non-owner application role. Derive store context from verified membership or a trusted integration record. Keep database relationships consistent across stores.
- Build `My Returns`, `Return Details`, and `Support Queue` screens with an original, accessible design. Use URL-backed filters and stable cursor pagination for the queue. Provide loading, empty, validation, conflict, and retry states. Refresh the detail view and explain the outcome when another agent updates a case first.

## Phase 2 — Make refunds reliable

- Simulate courier pickup and receipt events through the same webhook route the app uses for integrations. Validate signatures and payloads. Deduplicate by provider event ID and retain enough information for troubleshooting. A late event must never roll back an accepted state. Document how the app reconciles an unmet prerequisite or an event that needs manual attention.
- When receipt makes a refund eligible, persist the state change, audit event, and outbox event atomically. Publish pending outbox events to SQS with a relay that can safely recover from a crash. Assume messages may be delivered more than once. Use a local SQS-compatible emulator for development and Amazon SQS in the AWS configuration.
- Give each logical refund a stable idempotency key. Persist provider simulator results by key so replay returns the original provider transaction even after a worker restart. Keep the same key when retrying an ambiguous result. Acknowledge queue messages after the resulting state is stored. Set up bounded retries, a dead-letter queue, and a documented replay procedure.
- Show pending, delayed, failed, and completed refunds in the support dashboard. Use RTK Query polling for status updates and cache invalidation after mutations. Keep Redis limited to store-scoped summary counts, with a short expiry. Use structured logs that let an operator trace a return through the API, relay, worker, and provider simulator.

## Phase 3 — Add the AI and ML features

- **Policy Assistant** · Use the OpenAI API with PostgreSQL full-text search and pgvector. Ingest sample policy documents with store, version, effective dates, and section identifiers. Scope retrieval to the authorized store and applicable policy version. Generate an answer with citations to retrieved passages and return an insufficient-evidence response when appropriate. Treat documents as data. The assistant can explain decisions and read authorized context. Approval and refund actions stay under backend business rules and authorized users.
- Build a small, reproducible evaluation dataset for citation accuracy, wrong or expired policy versions, missing evidence, and cross-store requests. Use deterministic fixtures for routine local and CI tests. Make live provider evaluation a separate opt-in check. The core app must run with no OpenAI key, with a clear message when live AI is unavailable.
- **Refund Delay Risk** · Define the label as whether a refund misses its promised deadline. Build features from data available when the score would have been produced, such as elapsed time at the current stage and recent courier delays. Compare logistic regression with a simple rules baseline on a chronological holdout. Report precision among the top 10 alerts, sample size, and the fact that the dataset is synthetic. Show a labelled risk score in the support queue with a fallback when no score exists. Keep the score advisory.

## Phase 4 — Verify, package, and document

- Provide a reproducible local flow using Docker Compose for dependencies. Add `.env.example`, migration and seed commands, and root scripts for development, verification, and the demo. Document the actual commands and test them from the repository root. Keep demo credentials and failure controls local and keep secrets out of source control.
- Add GitHub Actions for linting, type checks, database-backed tests, and the main Playwright flow. Provide deployable AWS configuration and instructions for ECS, RDS, S3, SQS with a dead-letter queue, and CloudWatch. Keep any application configuration that needs cloud credentials clearly documented. Provision AWS infrastructure only when explicitly authorized.
- Update the README status to reflect what actually works. Write a brief demo script, an operator runbook for a stuck refund, and a pilot plan. In the pilot, ask a seller or support agent to investigate a delayed refund, measure how long it takes to identify the cause and next action, and record one improvement based on feedback. Label simulated measurements.

## Acceptance checks

1. A seeded customer returns one item from a multi-item order and can follow it through a simulated refund in the browser.
2. Two concurrent requests for the last eligible unit produce one accepted return and one conflict. The refunded amount never exceeds the eligible original payment amount.
3. Duplicate and out-of-order callbacks leave one consistent timeline. A worker crash after provider acceptance and a retry produce one provider refund and one successful local refund record.
4. A repeatedly failing job reaches the dead-letter queue and can be replayed successfully after the underlying issue is resolved.
5. A user from one store cannot access another store's order, return, dashboard counts, or policy passages. Test the customer ownership boundary within a store as well.
6. The assistant cites the applicable policy, handles missing evidence, and does not surface another store's documents. The ML report compares the model with the baseline without using future information.
7. Documented local commands work, core tests pass, and the README accurately reflects the available features and any cloud or live-provider checks still pending.

Finish with the implemented features, the commands to run the app and demo, the exact checks you ran, and any remaining blockers or unverified integrations. Report simulated results and live results accurately.
