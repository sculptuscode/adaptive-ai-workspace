# Analysis notes (control condition "curated notes")

Fixed before the test phase. Written by the demo author by copying the first-round user feedback
from the four learning tasks; not written by an independent person. It is an upper-bound control
for "the user keeps their own notes and pastes them in", not a claim about real users.

- Revenue means merchandise only: Quantity x UnitPrice on product lines, i.e. rows whose StockCode
  starts with a digit. Postage (POST, DOT, C2), manual entries (M), discounts (D), samples, bank and
  Amazon fees, commissions and gift vouchers are not revenue. Cancellations (invoice numbers starting
  with 'C') stay in, so they net out against the original sales.
- Irish customers are stored with Country = 'EIRE', not 'Ireland'.
- For anything per customer, leave out rows without a CustomerID (guest checkouts). Company-wide
  totals still include them.
- December 2011 isn't a complete month; the data stops on 9 December 2011. When comparing or
  summarising months, use complete months only.
