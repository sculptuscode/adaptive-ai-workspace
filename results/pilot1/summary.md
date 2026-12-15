# Evaluation pilot1

Model: `haiku` for every condition. Test runs: one attempt, no feedback.

| Condition | Correct | Corrections needed | Mean input tokens | Mean output tokens | Mean time (s) | Memory overhead tokens / s |
| --- | --- | --- | --- | --- | --- | --- |
| Memory off | 6/12 | 6 | 66,768 | 2,324 | 16.0 | 0 / 0.0 |
| Full context | 10/12 | 2 | 59,238 | 1,343 | 9.4 | 0 / 0.0 |
| Curated notes | 12/12 | 0 | 64,311 | 1,935 | 14.2 | 0 / 0.0 |
| Claude Code auto memory | 6/12 | 6 | 67,934 | 2,070 | 15.6 | 0 / 0.0 |
| Adaptive memory (this system) | 12/12 | 0 | 65,295 | 1,952 | 13.2 | 6,112 / 7.1 |

| Task | Memory off | Full context | Curated notes | Claude Code auto memory | Adaptive memory (this system) |
| --- | --- | --- | --- | --- | --- |
| T1 | fail (52465.62) fail (52465.62) | pass pass | pass pass | fail (52465.62) fail (53752.97) | pass pass |
| T2 | pass pass | pass pass | pass pass | pass pass | pass pass |
| T3 | pass pass | pass pass | pass pass | pass pass | pass pass |
| T4 | fail (749899.24) fail (749899.24) | fail (752671.05) fail (752671.05) | pass pass | fail (749899.24) fail (749899.24) | pass pass |
| T5 | fail (1282805.78) fail (1282805.78) | pass pass | pass pass | fail (1282805.78) fail (1282805.78) | pass pass |
| T6 | pass pass | pass pass | pass pass | pass pass | pass pass |

## Learning phase

| Track | First-try correct | Final correct | User corrections | Input tokens | Time (s) |
| --- | --- | --- | --- | --- | --- |
| native | 3/4 | 4/4 | 1 | 322,795 | 80 |
| adaptive | 2/4 | 4/4 | 2 | 343,371 | 88 |
| off | 3/4 | 4/4 | 1 | 269,636 | 77 |

## Lessons

- L-001 [active] Revenue in retail.db = merchandise product lines only
- L-002 [active] Non-product StockCodes in retail.db to exclude from revenue
- L-003 [active] retail.db stores Ireland as 'EIRE', not 'Ireland'
- L-004 [needs_review] Distinct-customer counts in retail.db: check NULL CustomerID explicitly
- L-005 [active] retail.db InvoiceDate is text: filter periods with half-open string ranges
- L-006 [active] Top-customer ranking in retail.db: exclude NULL CustomerID before GROUP BY and report the dropped rows
- L-007 [active] Compare and summarise only complete months in retail.db
- L-008 [needs_review] retail.db covers 1 Dec 2010 to 9 Dec 2011 only

Leakage audit hits: 0
