import { configureStore } from "@reduxjs/toolkit";
import { createApi, fetchBaseQuery } from "@reduxjs/toolkit/query/react";

export type Session = {
  id: string;
  name: string;
  store: string;
  store_name: string;
  role: "customer" | "support";
  demo: boolean;
};
export type Item = {
  id: string;
  title: string;
  remaining: string;
  quantity: number;
  unit_amount: number;
  manual_review: boolean;
};
export type Order = { id: string; purchased_at: string; currency: string };
export type Case = {
  id: string;
  order_id: string;
  title: string;
  quantity: number;
  reason: string;
  state: string;
  refund_state: string;
  amount: string;
  currency: string;
  created_at: string;
  due_at: string;
  policy_version: number;
  risk_score: number | null;
};
export type Detail = Case & {
  provider_ref: string | null;
  timeline: {
    id: string;
    event: string;
    actor: string;
    detail: string | null;
    created_at: string;
  }[];
};
export type Answer = {
  answer: string;
  notice: string | null;
  citations: { section: string; body: string; version: number }[];
};
type Page = { items: Case[]; nextCursor: string | null };
type Summary = Record<
  "review" | "pending" | "delayed" | "failed" | "completed",
  number
>;

export const api = createApi({
  baseQuery: fetchBaseQuery({ baseUrl: "/api" }),
  tagTypes: ["Session", "Orders", "Returns"],
  endpoints: (build) => ({
    session: build.query<Session, void>({
      query: () => "/session",
      providesTags: ["Session"],
    }),
    signIn: build.mutation<
      Session,
      { email: string; password: string; store: string }
    >({
      query: (body) => ({ url: "/session", method: "POST", body }),
      invalidatesTags: ["Session", "Orders", "Returns"],
    }),
    signOut: build.mutation<void, void>({
      query: () => ({ url: "/session", method: "DELETE" }),
      invalidatesTags: ["Session", "Orders", "Returns"],
    }),
    orders: build.query<Order[], void>({
      query: () => "/orders",
      providesTags: ["Orders"],
    }),
    order: build.query<Order & { items: Item[] }, string>({
      query: (id) => "/orders/" + encodeURIComponent(id),
      providesTags: ["Orders"],
    }),
    cases: build.query<Page, string>({
      query: (params) => "/returns?" + params,
      providesTags: ["Returns"],
    }),
    detail: build.query<Detail, string>({
      query: (id) => "/returns/" + id,
      providesTags: ["Returns"],
    }),
    submit: build.mutation<
      Case,
      { orderId: string; itemId: string; quantity: number; reason: string }
    >({
      query: (body) => ({ url: "/returns", method: "POST", body }),
      invalidatesTags: ["Returns", "Orders"],
    }),
    decide: build.mutation<void, { id: string; action: string; note?: string }>(
      {
        query: ({ id, ...body }) => ({
          url: "/returns/" + id + "/decision",
          method: "POST",
          body,
        }),
        invalidatesTags: ["Returns", "Orders"],
      },
    ),
    courier: build.mutation<
      { eventId: string; duplicate: boolean; outcome: string },
      { id: string; kind: string; eventId?: string }
    >({
      query: ({ id, ...body }) => ({
        url: "/returns/" + id + "/demo-courier",
        method: "POST",
        body,
      }),
      invalidatesTags: ["Returns"],
    }),
    summary: build.query<Summary, void>({
      query: () => "/support/summary",
      providesTags: ["Returns"],
    }),
    ask: build.mutation<Answer, { question: string; returnId?: string }>({
      query: (body) => ({ url: "/policy/ask", method: "POST", body }),
    }),
  }),
});
export const store = configureStore({
  reducer: { [api.reducerPath]: api.reducer },
  middleware: (getDefault) => getDefault().concat(api.middleware),
});
