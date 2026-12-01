"""Train on synthetic point-in-time examples, evaluate, and optionally score open refunds."""
from argparse import ArgumentParser
import json
import os
from pathlib import Path
import pickle

import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

FEATURES = ["hours_in_stage", "courier_avg_hours", "prior_courier_samples"]
OUTPUT = Path(__file__).parent / "output"


def generate(size=1200, seed=471):
    rng = np.random.default_rng(seed)
    frame = pd.DataFrame({
        "scored_at": pd.date_range("2024-01-01", periods=size, freq="12h", tz="UTC"),
        "hours_in_stage": rng.uniform(1, 132, size),
        "courier_avg_hours": rng.lognormal(3.6, .55, size),
        "prior_courier_samples": rng.integers(0, 20, size),
    })
    frame.loc[frame.prior_courier_samples == 0, "courier_avg_hours"] = 48
    frame["promised_at"] = frame.scored_at + pd.to_timedelta(168 - frame.hours_in_stage, unit="h")
    remaining = rng.lognormal(3.3 + frame.courier_avg_hours / 130, .65, size)
    frame["completed_at"] = frame.scored_at + pd.to_timedelta(remaining, unit="h")
    frame["missed_deadline"] = (frame.completed_at > frame.promised_at).astype(int)
    return frame


def train():
    OUTPUT.mkdir(exist_ok=True)
    frame = generate()
    frame.to_csv(OUTPUT / "synthetic-refunds.csv", index=False)
    holdout = frame.iloc[int(len(frame) * .8):].copy()
    start = holdout.scored_at.iloc[0]
    # Evaluation starts after the outcomes used for training were observable.
    training = frame[(frame.scored_at < start) & (frame.completed_at < start)]
    model = make_pipeline(StandardScaler(), LogisticRegression(random_state=471))
    model.fit(training[FEATURES], training.missed_deadline)
    rules = holdout.hours_in_stage + np.where(holdout.courier_avg_hours > 72, 24, 0)
    probabilities = model.predict_proba(holdout[FEATURES])[:, 1]

    def precision(scores):
        selected = holdout.assign(score=scores).nlargest(10, "score")
        return float(selected.missed_deadline.mean())

    report = {
        "dataset": "synthetic", "generated_rows": len(frame), "training_rows": len(training),
        "holdout_rows": len(holdout), "holdout_positive_rows": int(holdout.missed_deadline.sum()),
        "holdout_start_utc": start.isoformat(), "alerts": 10,
        "rules_precision_at_10": precision(rules), "logistic_precision_at_10": precision(probabilities),
    }
    with (OUTPUT / "model.pkl").open("wb") as file:
        pickle.dump(model, file)
    (OUTPUT / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))


SCORE_SQL = """
WITH receipts AS (
  SELECT store_id,return_id,
    min(created_at) FILTER (WHERE event='received') AS received_at,
    min(created_at) FILTER (WHERE event='picked_up') AS picked_up_at
  FROM audit WHERE event IN ('received','picked_up') AND created_at<=now()
  GROUP BY store_id,return_id
)
SELECT r.store_id,r.id,
  extract(epoch FROM (now()-current_receipt.received_at))/3600 AS hours_in_stage,
  coalesce(avg(extract(epoch FROM (history.received_at-history.picked_up_at))/3600),48) AS courier_avg_hours,
  count(history.picked_up_at) AS prior_courier_samples
FROM returns r
JOIN receipts current_receipt ON (current_receipt.store_id,current_receipt.return_id)=(r.store_id,r.id)
LEFT JOIN receipts history ON history.store_id=r.store_id AND history.return_id<>r.id
  AND history.received_at>=now()-interval '30 days'
WHERE r.refund_state='pending' AND r.due_at>now() AND current_receipt.received_at IS NOT NULL
GROUP BY r.store_id,r.id,current_receipt.received_at
"""


def score():
    import psycopg
    from psycopg.rows import dict_row

    # Load only artifacts produced by this pipeline in the local output directory.
    with (OUTPUT / "model.pkl").open("rb") as file:
        model = pickle.load(file)
    with psycopg.connect(os.environ["WORKER_DATABASE_URL"], row_factory=dict_row) as conn:
        rows = conn.execute(SCORE_SQL).fetchall()
        if not rows:
            print("No open refunds awaiting scoring.")
            return
        frame = pd.DataFrame(rows)
        scores = model.predict_proba(frame[FEATURES].astype(float))[:, 1]
        with conn.cursor() as cursor:
            cursor.executemany(
                "UPDATE returns SET risk_score=%s, scored_at=now() WHERE store_id=%s AND id=%s AND refund_state='pending'",
                [(float(value), row["store_id"], row["id"]) for row, value in zip(rows, scores, strict=True)],
            )
        print(f"Scored {len(rows)} synthetic-demo refund(s).")


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["train", "score"])
    args = parser.parse_args()
    {"train": train, "score": score}[args.action]()
