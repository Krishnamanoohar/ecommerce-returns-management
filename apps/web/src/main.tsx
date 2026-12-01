import { useEffect, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { api, store, type Session } from "./api.js";
import {
  Badge,
  date,
  ErrorBox,
  label,
  Mark,
  money,
  Panel,
  refundState,
} from "./ui.js";
import "./style.css";

function useLocation() {
  const [location, setLocation] = useState(
    window.location.pathname + window.location.search,
  );
  useEffect(() => {
    const update = () =>
      setLocation(window.location.pathname + window.location.search);
    window.addEventListener("popstate", update);
    return () => window.removeEventListener("popstate", update);
  }, []);
  return [
    location,
    (url: string) => {
      window.history.pushState({}, "", url);
      setLocation(url);
    },
  ] as const;
}
type Navigate = (url: string) => void;
function SignIn({ after }: { after: () => void }) {
  const [signIn, { error, isLoading }] = api.useSignInMutation();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await signIn({
        store: String(form.get("store")).trim(),
        email: String(form.get("email")),
        password: String(form.get("password")),
      }).unwrap();
      after();
    } catch {
      /* The mutation renders the error. */
    }
  }
  return (
    <main className="login">
      <div className="login-intro">
        <div className="brand">
          <Mark /> Returns Desk
        </div>
        <h1>
          Track a return
          <br />
          from request to refund.
        </h1>
        <p>
          Sign in to start a return, check its status, or review cases for your
          store.
        </p>
      </div>
      <Panel className="login-form">
        <h2>Sign in</h2>
        <form onSubmit={submit}>
          <label>
            Store ID
            <input name="store" autoComplete="organization" required />
          </label>
          <label>
            Email
            <input
              type="email"
              name="email"
              autoComplete="username"
              required
              placeholder="you@example.com"
            />
          </label>
          <label>
            Password
            <input
              type="password"
              name="password"
              autoComplete="current-password"
              required
            />
          </label>
          <ErrorBox error={error} />
          <button className="primary" disabled={isLoading}>
            {isLoading ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </Panel>
    </main>
  );
}
function StartReturn({ navigate }: { navigate: Navigate }) {
  const orders = api.useOrdersQuery();
  const [orderId, setOrderId] = useState("");
  const [itemId, setItemId] = useState("");
  const order = api.useOrderQuery(orderId, { skip: !orderId });
  const item = order.currentData?.items.find((row) => row.id === itemId);
  const [submit, { error, isLoading }] = api.useSubmitMutation();
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const record = await submit({
        orderId,
        itemId,
        quantity: Number(form.get("quantity")),
        reason: String(form.get("reason")),
      }).unwrap();
      navigate("/returns/" + record.id);
    } catch {
      void order.refetch();
    }
  }
  return (
    <>
      <div className="page-heading">
        <h1>Start a return</h1>
        <p>Choose the order and item you want to send back.</p>
      </div>
      <Panel className="form-panel">
        {orders.isLoading && <p role="status">Loading orders…</p>}
        {orders.data?.length === 0 && <p>You have no orders available.</p>}
        <ErrorBox error={orders.error} retry={orders.refetch} />
        <form onSubmit={send}>
          <label>
            Order
            <select
              value={orderId}
              required
              onChange={(e) => {
                setOrderId(e.target.value);
                setItemId("");
              }}
            >
              <option value="">Select an order</option>
              {orders.data?.map((row) => (
                <option key={row.id}>{row.id}</option>
              ))}
            </select>
          </label>
          {orderId && (
            <label>
              Item
              <select
                value={itemId}
                required
                onChange={(e) => setItemId(e.target.value)}
                disabled={!order.currentData}
              >
                <option value="">Select an item</option>
                {order.currentData?.items.map((row) => (
                  <option
                    key={row.id}
                    value={row.id}
                    disabled={!Number(row.remaining)}
                  >
                    {row.title} · {row.remaining} available
                  </option>
                ))}
              </select>
            </label>
          )}
          {order.isFetching && <p role="status">Loading order items…</p>}
          <ErrorBox error={order.error} retry={order.refetch} />
          {item && (
            <>
              <p className="muted">
                {money(item.unit_amount, order.currentData!.currency)} per unit
                {item.manual_review ? " · Support review required" : ""}
              </p>
              <label>
                Quantity
                <input
                  key={itemId}
                  name="quantity"
                  type="number"
                  min="1"
                  max={Number(item.remaining)}
                  defaultValue="1"
                  required
                />
              </label>
              <label>
                Reason
                <textarea
                  name="reason"
                  required
                  minLength={3}
                  maxLength={1000}
                  placeholder="Tell us why you’re returning this item"
                />
              </label>
            </>
          )}
          <ErrorBox error={error} />
          <button
            className="primary"
            disabled={!item || !Number(item.remaining) || isLoading}
          >
            Submit return
          </button>
        </form>
      </Panel>
    </>
  );
}
const summaries = [
  ["review", "Needs review"],
  ["pending", "Pending refunds"],
  ["delayed", "Delayed refunds"],
  ["failed", "Failed refunds"],
  ["completed", "Completed refunds"],
] as const;
function Queue({
  support,
  location,
  navigate,
}: {
  support: boolean;
  location: string;
  navigate: Navigate;
}) {
  const params = new URLSearchParams(location.split("?")[1]);
  const records = api.useCasesQuery(params.toString(), {
    pollingInterval: 3000,
  });
  const counts = api.useSummaryQuery(undefined, {
    skip: !support,
    pollingInterval: 5000,
  });
  function setFilter(key: string, value: string) {
    if (key !== "cursor") params.delete("cursor");
    if (value) params.set(key, value);
    else params.delete(key);
    navigate("/" + (params.size ? "?" + params : ""));
  }
  return (
    <>
      <div className="page-heading with-action">
        <div>
          <h1>{support ? "Support Queue" : "My Returns"}</h1>
          <p>
            {support
              ? "Review exceptions and follow refund progress across your store."
              : "Follow your items from return request to refund."}
          </p>
        </div>
        {!support && (
          <button className="primary" onClick={() => navigate("/new")}>
            + Start a return
          </button>
        )}
      </div>
      {support && (
        <>
          <div className="metrics">
            {summaries.map(([key, title]) => (
              <button
                className={"metric " + key}
                key={key}
                onClick={() => {
                  params.delete("state");
                  params.delete("refund");
                  setFilter(key === "review" ? "state" : "refund", key);
                }}
              >
                <span>{title}</span>
                <strong>{counts.data?.[key] ?? "—"}</strong>
              </button>
            ))}
          </div>
          <ErrorBox error={counts.error} retry={counts.refetch} />
        </>
      )}
      <Panel>
        <div className="panel-head">
          <h2>{support ? "Cases" : "Return activity"}</h2>
          {support && (
            <div className="filters">
              <label>
                Return status
                <select
                  value={params.get("state") || ""}
                  onChange={(e) => setFilter("state", e.target.value)}
                >
                  <option value="">All returns</option>
                  {[
                    "review",
                    "approved",
                    "picked_up",
                    "received",
                    "rejected",
                    "cancelled",
                  ].map((s) => (
                    <option key={s} value={s}>
                      {label(s)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Refund status
                <select
                  value={params.get("refund") || ""}
                  onChange={(e) => setFilter("refund", e.target.value)}
                >
                  <option value="">All refunds</option>
                  {["none", "pending", "delayed", "failed", "completed"].map(
                    (s) => (
                      <option key={s} value={s}>
                        {label(s)}
                      </option>
                    ),
                  )}
                </select>
              </label>
            </div>
          )}
        </div>
        {records.isFetching && !records.currentData && (
          <p className="empty" role="status">
            Loading returns…
          </p>
        )}
        <ErrorBox error={records.error} retry={records.refetch} />
        {records.currentData?.items.length === 0 && (
          <p className="empty">
            {support
              ? "No cases match your filters."
              : "You haven’t started a return yet."}
          </p>
        )}
        {!!records.currentData?.items.length && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Item / Order</th>
                  <th>Return status</th>
                  <th>Refund status</th>
                  {support && <th>Advisory delay risk</th>}
                  <th>Refund amount</th>
                </tr>
              </thead>
              <tbody>
                {records.currentData.items.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <a
                        href={"/returns/" + row.id}
                        onClick={(e) => {
                          e.preventDefault();
                          navigate("/returns/" + row.id);
                        }}
                      >
                        {row.title}
                      </a>
                      <small>
                        {row.order_id} · Qty {row.quantity}
                      </small>
                    </td>
                    <td>
                      <Badge state={row.state} />
                    </td>
                    <td>
                      <Badge state={refundState(row)} />
                    </td>
                    {support && (
                      <td>
                        {row.risk_score === null ||
                        row.refund_state !== "pending"
                          ? "Not scored"
                          : Math.round(row.risk_score * 100) + "%"}
                      </td>
                    )}
                    <td>{money(row.amount, row.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {(params.has("cursor") || records.currentData?.nextCursor) && (
          <div className="pager">
            {params.has("cursor") && (
              <button onClick={() => setFilter("cursor", "")}>
                First page
              </button>
            )}
            {records.currentData?.nextCursor && (
              <button
                onClick={() =>
                  setFilter("cursor", records.currentData!.nextCursor!)
                }
              >
                Next page →
              </button>
            )}
          </div>
        )}
      </Panel>
    </>
  );
}
function Policy({ id }: { id?: string }) {
  const [ask, { data, error, isLoading }] = api.useAskMutation();
  return (
    <Panel>
      <h2>Policy Assistant</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const question = String(
            new FormData(e.currentTarget).get("question"),
          );
          void ask({ question, returnId: id });
        }}
      >
        <label>
          Policy question
          <input
            name="question"
            minLength={3}
            maxLength={500}
            required
            placeholder="e.g. What is the return window?"
          />
        </label>
        <button disabled={isLoading}>
          {isLoading ? "Looking up policy…" : "Ask policy"}
        </button>
      </form>
      <ErrorBox error={error} />
      {data && (
        <div aria-live="polite" className="policy-answer">
          <p>{data.answer}</p>
          {data.notice && <p className="muted">{data.notice}</p>}
          {data.citations.map((item) => (
            <details key={item.section}>
              <summary>
                Policy v{item.version} · {item.section}
              </summary>
              <p>{item.body}</p>
            </details>
          ))}
        </div>
      )}
    </Panel>
  );
}
function ReturnDetails({
  user,
  id,
  navigate,
}: {
  user: Session;
  id: string;
  navigate: Navigate;
}) {
  const record = api.useDetailQuery(id, { pollingInterval: 2000 });
  const [decide, decision] = api.useDecideMutation();
  const [courier, simulation] = api.useCourierMutation();
  const [last, setLast] = useState<{ kind: string; eventId: string } | null>(
    null,
  );
  const [feedback, setFeedback] = useState("");
  const current = record.currentData;
  function simulate(kind: string, eventId?: string) {
    setFeedback("");
    void courier({ id, kind, eventId })
      .unwrap()
      .then((result) => {
        setLast({ kind, eventId: result.eventId });
        setFeedback(
          result.duplicate
            ? "Duplicate delivery recognized."
            : "Courier event: " + result.outcome.replaceAll("_", " ") + ".",
        );
      })
      .catch(() => {});
  }
  return (
    <>
      <button className="link back" onClick={() => navigate("/")}>
        ← {user.role === "support" ? "Support Queue" : "My Returns"}
      </button>
      {record.isFetching && !current && <p role="status">Loading return…</p>}
      <ErrorBox error={record.error} retry={record.refetch} />
      {current && (
        <>
          <div className="page-heading">
            <p className="eyebrow">Order {current.order_id}</p>
            <h1>{current.title}</h1>
            <p>
              Return details · {current.quantity}{" "}
              {current.quantity === 1 ? "unit" : "units"}
            </p>
          </div>
          <div className="detail-grid">
            <div>
              <Panel>
                <div className="panel-head">
                  <h2>Timeline</h2>
                  <Badge state={current.state} />
                </div>
                <ol className="timeline">
                  {current.timeline.map((event) => (
                    <li key={event.id}>
                      <strong>{label(event.event)}</strong>
                      <small>{date(event.created_at)}</small>
                      {event.detail && <p>{event.detail}</p>}
                    </li>
                  ))}
                </ol>
              </Panel>
              <Policy id={id} />
            </div>
            <div>
              <Panel>
                <div className="panel-head">
                  <h2>Refund</h2>
                  <Badge state={refundState(current)} />
                </div>
                <p className="amount">
                  {money(current.amount, current.currency)}
                </p>
                {current.refund_state !== "none" && (
                  <p>Promised by {date(current.due_at)}</p>
                )}
                {current.provider_ref && user.role === "support" && (
                  <p className="reference">
                    Provider reference <code>{current.provider_ref}</code>
                  </p>
                )}
                {user.role === "support" &&
                  current.refund_state === "failed" && (
                    <p>
                      Inspect the refund worker logs and dead-letter queue using
                      the return ID.
                    </p>
                  )}
              </Panel>
              <Panel>
                <h2>Request</h2>
                <p>{current.reason}</p>
                <p className="muted">Policy version {current.policy_version}</p>
                <ErrorBox error={decision.error} />
                {((current.state === "review" && user.role === "support") ||
                  (["review", "approved"].includes(current.state) &&
                    user.role === "customer")) && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const submitter = (e.nativeEvent as SubmitEvent)
                        .submitter as HTMLButtonElement;
                      const note = String(
                        new FormData(e.currentTarget).get("note") || "",
                      );
                      void decide({ id, action: submitter.value, note })
                        .unwrap()
                        .catch(() => {
                          void record.refetch();
                        });
                    }}
                  >
                    {user.role === "support" && (
                      <label>
                        Review note
                        <textarea name="note" maxLength={1000} />
                      </label>
                    )}
                    <div className="actions">
                      {user.role === "support" ? (
                        <>
                          <button
                            value="approve"
                            className="primary"
                            disabled={decision.isLoading}
                          >
                            Approve return
                          </button>
                          <button value="reject" disabled={decision.isLoading}>
                            Reject return
                          </button>
                        </>
                      ) : (
                        <button value="cancel" disabled={decision.isLoading}>
                          Cancel return
                        </button>
                      )}
                    </div>
                  </form>
                )}
              </Panel>
              {user.demo && user.role === "support" && (
                <Panel>
                  <h2>Simulated courier</h2>
                  <div className="actions">
                    <button
                      disabled={simulation.isLoading}
                      onClick={() => simulate("pickup")}
                    >
                      Send pickup
                    </button>
                    <button
                      disabled={simulation.isLoading}
                      onClick={() => simulate("receipt")}
                    >
                      Send receipt
                    </button>
                    {last && (
                      <button
                        disabled={simulation.isLoading}
                        onClick={() => simulate(last.kind, last.eventId)}
                      >
                        Repeat last event
                      </button>
                    )}
                  </div>
                  <p role="status">{feedback}</p>
                  <ErrorBox error={simulation.error} />
                </Panel>
              )}
            </div>
          </div>
        </>
      )}
    </>
  );
}
function App() {
  const [location, navigate] = useLocation();
  const session = api.useSessionQuery();
  const [logout, signOut] = api.useSignOutMutation();
  if (session.isLoading)
    return (
      <main className="shell">
        <p role="status">Loading session…</p>
      </main>
    );
  const user = session.data;
  if (!user)
    return (
      <SignIn
        after={() => {
          navigate("/");
          void session.refetch();
        }}
      />
    );
  const id = location.match(/^\/returns\/([0-9a-f-]+)$/i)?.[1];
  return (
    <>
      <a className="skip" href="#content">
        Skip to content
      </a>
      <header className="topbar">
        <div className="top-inner">
          <button className="brand" onClick={() => navigate("/")}>
            <Mark /> Returns Desk
          </button>
          <div className="account">
            <span>
              {user.store_name}
              <small>
                {user.role === "support" ? "Support workspace" : user.name}
              </small>
            </span>
            <button
              onClick={() =>
                void logout()
                  .unwrap()
                  .then(() => {
                    store.dispatch(api.util.resetApiState());
                    navigate("/");
                  })
                  .catch(() => {})
              }
            >
              Sign out
            </button>
          </div>
        </div>
      </header>
      <main id="content" className="shell">
        <ErrorBox error={signOut.error} />
        {id ? (
          <ReturnDetails key={id} user={user} id={id} navigate={navigate} />
        ) : location === "/new" && user.role === "customer" ? (
          <>
            <button className="link back" onClick={() => navigate("/")}>
              ← My Returns
            </button>
            <StartReturn navigate={navigate} />
          </>
        ) : (
          <Queue
            support={user.role === "support"}
            location={location}
            navigate={navigate}
          />
        )}
      </main>
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  <Provider store={store}>
    <App />
  </Provider>,
);
