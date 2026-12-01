# Refund delay risk

The label is 1 if completion occurs after the promised deadline. The model uses elapsed time since receipt, the mean duration of prior completed courier segments from the same store over 30 days, and the number of those segments. An empty history defaults to 48 hours and zero segments. Deadline and completion timestamps establish the label. Completion is excluded from the features, and training rows must have a known outcome before the holdout starts.

The rules baseline ranks by elapsed hours and adds 24 hours when recent courier segments average more than 72 hours. Logistic regression standardizes the three features and ranks by predicted probability. The earliest 80% of generated scores are candidates for training. The remaining 20% form a chronological holdout.

| Synthetic run with seed 471 | Result |
| --- | ---: |
| Generated examples | 1,200 |
| Training examples with observable outcomes | 955 |
| Holdout examples | 240 |
| Missed deadlines in the holdout | 23 |
| Rules precision among the top 10 alerts | 80% |
| Logistic regression precision among the top 10 alerts | 60% |

The rules baseline performed better on this synthetic holdout. The queue displays the logistic probability as a demonstration of the scoring pipeline. These results do not measure live performance. See the repository README for training and scoring commands.
