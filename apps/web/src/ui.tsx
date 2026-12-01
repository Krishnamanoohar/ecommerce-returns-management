import type { ReactNode } from "react";
import type { Case } from "./api.js";

export const states: Record<string, string> = {
  review: "Needs review",
  approved: "Approved",
  picked_up: "Picked up",
  received: "Received",
  rejected: "Rejected",
  cancelled: "Cancelled",
  none: "Awaiting receipt",
  pending: "Pending",
  delayed: "Delayed",
  failed: "Failed",
  completed: "Completed",
  return_submitted: "Return submitted",
  review_required: "Manual review required",
  refund_pending: "Refund queued",
  refund_completed: "Refund completed",
  refund_failed: "Refund failed",
};
export const label = (state: string) => states[state] || state;
export const date = (value: string) =>
  new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
export function money(amount: string | number, currency: string) {
  const format = new Intl.NumberFormat(undefined, {
    style: "currency",
    currency,
  });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 0;
  const multiplier = 10n ** BigInt(digits);
  const minor = BigInt(amount);
  const fraction = (minor % multiplier).toString().padStart(digits, "0");
  const localized = new Intl.NumberFormat(undefined, {
    useGrouping: false,
    minimumIntegerDigits: Math.max(1, digits),
  }).format(BigInt(fraction));
  return format
    .formatToParts(minor / multiplier)
    .map((part) => (part.type === "fraction" ? localized : part.value))
    .join("");
}
export const refundState = (record: Case) =>
  record.refund_state === "pending" && Date.parse(record.due_at) < Date.now()
    ? "delayed"
    : record.refund_state;
export function Badge({ state }: { state: string }) {
  return (
    <span className={"badge " + state}>
      <span aria-hidden="true" />
      {label(state)}
    </span>
  );
}
export function ErrorBox({
  error,
  retry,
}: {
  error: unknown;
  retry?: () => void;
}) {
  const payload = error as
    | { data?: { error?: string }; status?: number }
    | undefined;
  if (!error) return null;
  return (
    <div className="error" role="alert">
      {payload?.data?.error || "The request could not be completed."}{" "}
      {retry && (
        <button className="link" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}
export function Panel({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return <section className={"panel " + className}>{children}</section>;
}
export function Mark() {
  return (
    <span className="mark" aria-hidden="true">
      ↶
    </span>
  );
}
