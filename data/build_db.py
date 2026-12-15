"""Download the UCI "Online Retail" dataset (CC BY 4.0) and convert it to SQLite.

Run once:  uv run --no-project --with openpyxl python data/build_db.py
Source:    Chen, D. (2015). Online Retail. UCI Machine Learning Repository. https://doi.org/10.24432/C5BW33
"""
from __future__ import annotations

import hashlib
import io
import sqlite3
import sys
import urllib.request
import zipfile
from pathlib import Path

URL = "https://archive.ics.uci.edu/static/public/352/online+retail.zip"
SHA256 = "f5385cbb54bbebf7196389109c6b0621faab0c304e3702548165e71c84aede8b"
OUT = Path(__file__).resolve().parent / "retail.db"


def main() -> None:
    import openpyxl  # build-time only dependency

    if OUT.exists():
        print(f"{OUT} already exists")
        return
    print("downloading", URL)
    blob = urllib.request.urlopen(URL, timeout=120).read()
    digest = hashlib.sha256(blob).hexdigest()
    if digest != SHA256:
        sys.exit(f"checksum mismatch: {digest}")
    xlsx = zipfile.ZipFile(io.BytesIO(blob)).read("Online Retail.xlsx")
    ws = openpyxl.load_workbook(io.BytesIO(xlsx), read_only=True).active
    rows = ws.iter_rows(values_only=True)
    next(rows)  # header
    tmp = OUT.with_suffix(".tmp")
    tmp.unlink(missing_ok=True)
    con = sqlite3.connect(tmp)
    con.execute("""CREATE TABLE transactions (
        InvoiceNo TEXT, StockCode TEXT, Description TEXT, Quantity INTEGER,
        InvoiceDate TEXT, UnitPrice REAL, CustomerID INTEGER, Country TEXT)""")
    batch = []
    for r in rows:
        inv, code, desc, qty, dt, price, cust, country = r
        batch.append((str(inv), str(code), desc, qty, dt.isoformat(sep=" ") if dt else None, price,
                      int(cust) if cust is not None else None, country))
    con.executemany("INSERT INTO transactions VALUES (?,?,?,?,?,?,?,?)", batch)
    con.commit()
    con.close()
    tmp.rename(OUT)
    print(f"wrote {len(batch)} rows to {OUT}")


if __name__ == "__main__":
    main()
