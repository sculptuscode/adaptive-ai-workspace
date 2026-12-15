retail.db - SQLite database, one table: transactions

Source: UCI Machine Learning Repository, "Online Retail" (Chen, 2015), CC BY 4.0.
https://doi.org/10.24432/C5BW33

From the dataset documentation:
This is a transnational data set which contains all the transactions occurring between
01/12/2010 and 09/12/2011 for a UK-based and registered non-store online retail.
The company mainly sells unique all-occasion gifts. Many customers of the company are wholesalers.

Columns (as documented by the source):
  InvoiceNo   Invoice number. A 6-digit integral number uniquely assigned to each transaction.
              If this code starts with letter 'c', it indicates a cancellation.
  StockCode   Product (item) code. A 5-digit integral number uniquely assigned to each distinct product.
  Description Product (item) name.
  Quantity    The quantities of each product (item) per transaction.
  InvoiceDate Invoice date and time (stored as text, 'YYYY-MM-DD HH:MM:SS').
  UnitPrice   Unit price. Product price per unit in sterling (GBP).
  CustomerID  Customer number. A 5-digit integral number uniquely assigned to each customer.
  Country     The name of the country where each customer resides.
