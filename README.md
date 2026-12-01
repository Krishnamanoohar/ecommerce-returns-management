# E-commerce Returns Management

A platform for handling e-commerce returns from request to refund. Customers can return individual items from an order and track their progress. Support teams can review requests, see where a return is stuck, and resolve pickup or refund failures from one queue.

**Project status** · The local application uses synthetic orders, a signed courier simulator, and a durable refund simulator. The optional Policy Assistant uses OpenAI when configured. AWS infrastructure and CI configuration are included. Live OpenAI checks, AWS deployment, and a seller pilot are pending.

## Run locally

Use Node.js 22 and Docker with Compose. From the repository root:

```sh
npm ci
cp .env.example .env
docker compose -f infra/compose.yaml up -d --wait
npm run migrate
npm run seed
npm run queue:init
npm run dev
```

Open http://127.0.0.1:5173. Use the local password `demo-returns` with one of these accounts.

| Store | Store ID | Customer | Support | Sample order |
| --- | --- | --- | --- | --- |
| Cedar & Co. | `cedar` | `customer@cedar.test` | `support@cedar.test` | `CD-1042` |
| Harbor Goods | `harbor` | `customer@harbor.test` | `support@harbor.test` | `HB-2051` |

Sign in as the customer and return one Oak desk lamp. Open a private browser window or another profile for the support account, approve the case, and send courier updates from its detail page. The worker completes the simulated refund and both timelines refresh. For explicit duplicate and crash scenarios, see the [demo script](docs/demo.md).

The REST description is served at `/api/openapi.yaml`. Use Ctrl+C to stop the local app. Leave its dependencies running for verification.

```sh
npx playwright install chromium
npm run verify
npm run demo
```

The verification command runs ESLint, TypeScript, the production web build, Jest against PostgreSQL and the SQS emulator, and a Chromium flow. The demo command executes the browser flow with a fresh synthetic multi-item order. Run both commands with the development app stopped so Playwright can start its own server. Use a dedicated local Compose stack when running acceptance checks.

## How it works

1. A customer selects an order item, enters a quantity and reason, and submits a return request.
2. The API checks the store's return policy and the remaining returnable quantity. Requests that need an exception go to a support agent for review.
3. After approval, the simulated courier sends pickup and receipt updates. The customer portal and support queue display the same return timeline.
4. Once the item is received, a background worker requests the simulated refund. The support queue shows delayed or failed refunds and their latest recorded status.

## Architecture

```mermaid
flowchart TD
    Web["Customer and support portal"] --> API["Returns API"]
    Courier["Simulated courier"] -->|Webhook| API
    API -->|Orders, returns, and outbox| DB[("PostgreSQL")]
    DB -->|Pending work| Relay["Outbox relay"]
    Relay --> Queue["Amazon SQS"]
    Queue --> Worker["Refund worker"]
    Worker -->|Idempotent refund request| Provider["Simulated refund provider"]
    Worker -->|Refund status and audit events| DB
```

The API commits a return state change and its outbox event in the same database transaction. The relay publishes pending events to SQS. The worker reuses a stable idempotency key for each refund request, including retries after a provider accepted the refund but before the worker recorded the result. The database keeps an auditable record of state changes and provider references.

### Technology stack

| Layer | Technology | What it does |
| --- | --- | --- |
| Web | React, TypeScript, Redux Toolkit, RTK Query | Customer timeline and support queue with server-side filters, cursor pagination, and cache invalidation. |
| API | Node.js, Express, REST, OpenAPI | Return eligibility, workflow transitions, webhook intake, and API contracts. |
| Data | PostgreSQL, SQL migrations | Orders, return quantities, refunds, audit events, and an outbox. Use transactions and row locks for competing returns, row-level security for store isolation, and indexes for the support queue. |
| Jobs and caching | Amazon SQS, Node.js workers, Redis | Queue-based refund processing with retries and a dead-letter queue. Redis caches dashboard summary counts. |
| Policy assistant | OpenAI API, PostgreSQL full-text search, pgvector | Find policy passages within the correct store and policy version, then generate answers with citations. |
| Refund delay prediction | Python, pandas, scikit-learn | Train and evaluate a model that prioritizes open returns at risk of missing their refund deadline. |
| Testing and delivery | Jest, Playwright, Docker Compose, GitHub Actions, AWS | Test workflow behavior and run services locally. Deploy the API and worker to ECS, use RDS for PostgreSQL, store policy documents in S3, and monitor with CloudWatch. |

### Reliability and data integrity

| Scenario | Expected behavior |
| --- | --- |
| Two requests try to return the last eligible unit | One succeeds. The other receives a clear conflict and the remaining quantity. |
| A courier webhook is duplicated or arrives late | Duplicate events are recorded once. A late event cannot move the return backward. |
| The worker crashes after the provider accepts a refund | Retrying with the same idempotency key resolves to the original provider transaction. |
| A refund job repeatedly fails | The message moves to a dead-letter queue for investigation and controlled retry. |
| A user or AI search attempts to read another store's data | Authorization and database policies scope results to the permitted store. |

## AI and ML

- **Policy Assistant** answers questions such as “Why does this item need manual review?” and cites the relevant passage from a versioned store policy. It asks for clarification or reports insufficient evidence when it cannot support an answer. Backend rules and authorized support actions determine eligibility and refunds. Evaluate citation accuracy and behavior with expired policies, missing evidence, and requests involving another store.
- **Refund Delay Risk** ranks open returns by the likelihood of missing their promised refund date. Compare logistic regression with a rules baseline using older records for training and later records for evaluation. Build features from what was known when each score was generated. Track precision among the top 10 alerts. Use synthetic records to exercise the pipeline and report their results separately from any future pilot data.

## Repository layout

| Directory | Responsibility |
| --- | --- |
| `apps/web/` | Customer portal and support dashboard |
| `apps/api/` | Express application, business rules, integrations, and OpenAPI contract |
| `apps/worker/` | Outbox relay and SQS refund consumer |
| `db/migrations/` | PostgreSQL schema and changes |
| `ml/refund-delay/` | Training data preparation, baseline, model, and evaluation |
| `infra/` | Local containers and AWS deployment configuration |
| `docs/` | Architecture decisions, a demo script, runbooks, and pilot findings |

## Policy and delay scoring

The no-key policy flow retrieves and cites applicable policy excerpts and shows that live generation is unavailable. To opt into OpenAI requests, set `OPENAI_API_KEY` in `.env`, run `npm run policy:ingest`, restart the API, and run `npm run policy:eval:live` against the running API. The live evaluation uses the same sample questions as the deterministic suite.

```sh
python3.11 -m venv .venv
.venv/bin/pip install -r ml/refund-delay/requirements.txt
.venv/bin/python ml/refund-delay/pipeline.py train
set -a
source .env
set +a
.venv/bin/python ml/refund-delay/pipeline.py score
```

Scoring writes advisory probabilities for pending refunds before their deadline. The queue displays **Not scored** when there is no applicable score. The model trains on synthetic data and the report measures performance on a chronological synthetic holdout. [Evaluation details](ml/refund-delay/README.md)

## Operations

- [Architecture decisions](docs/architecture.md)
- [Refund retry and dead-letter runbook](docs/refund-runbook.md)
- [Pilot measurement plan](docs/pilot.md)
- [AWS deployment](infra/aws/README.md)
