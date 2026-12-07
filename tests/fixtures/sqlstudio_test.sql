/*
  SQL Studio synthetic test fixture. Idempotent: drops and recreates every fixture object.
  Must run in the context of a database named sqlstudio_test or sqlstudio_test_*.
  All data is synthetic. Run via scripts/db/setup.ts or:  sqlcmd -d sqlstudio_test -b -i sqlstudio_test.sql
*/
IF DB_NAME() NOT LIKE 'sqlstudio[_]test%' THROW 50000, 'Refusing: not a sqlstudio_test database', 1;
GO
-- Defense in depth: if the first batch did not abort the session, skip everything that follows.
IF DB_NAME() NOT LIKE 'sqlstudio[_]test%' SET NOEXEC ON;
GO
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET NUMERIC_ROUNDABORT OFF;
GO
-- ===== Cleanup of previous fixture objects =====
IF DATABASE_PRINCIPAL_ID('sqlstudio_limited') IS NOT NULL DROP USER sqlstudio_limited;
GO
DECLARE @sql nvarchar(max) = N'';
SELECT @sql += N'DROP SYNONYM ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N';' + CHAR(10) FROM sys.synonyms;
SELECT @sql += N'DROP ' + CASE type WHEN 'P' THEN N'PROCEDURE' WHEN 'V' THEN N'VIEW' ELSE N'FUNCTION' END
  + N' ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N';' + CHAR(10)
  FROM sys.objects WHERE type IN ('P','V','FN','IF','TF') AND is_ms_shipped = 0;
SELECT @sql += N'ALTER TABLE ' + QUOTENAME(SCHEMA_NAME(t.schema_id)) + N'.' + QUOTENAME(t.name)
  + N' DROP CONSTRAINT ' + QUOTENAME(f.name) + N';' + CHAR(10)
  FROM sys.foreign_keys f JOIN sys.tables t ON t.object_id = f.parent_object_id;
SELECT @sql += N'DROP TABLE ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N';' + CHAR(10)
  FROM sys.tables WHERE is_ms_shipped = 0;
SELECT @sql += N'DROP SCHEMA ' + QUOTENAME(name) + N';' + CHAR(10)
  FROM sys.schemas WHERE name IN (N'sales', N'hr', N'weird schema', N'audit');
EXEC sys.sp_executesql @sql;
GO
-- ===== Schemas =====
CREATE SCHEMA sales;
GO
CREATE SCHEMA hr;
GO
CREATE SCHEMA [weird schema];
GO
CREATE SCHEMA audit;
GO
-- ===== Core tables =====
CREATE TABLE sales.Customers (
  CustomerId int IDENTITY(1,1) NOT NULL CONSTRAINT PK_Customers PRIMARY KEY CLUSTERED,
  Email nvarchar(200) NOT NULL CONSTRAINT UQ_Customers_Email UNIQUE,
  FirstName nvarchar(100) NOT NULL,
  LastName nvarchar(100) NULL,
  Country char(2) NOT NULL CONSTRAINT DF_Customers_Country DEFAULT ('US'),
  CreditLimit decimal(12,2) NOT NULL CONSTRAINT DF_Customers_Credit DEFAULT (1000) CONSTRAINT CK_Customers_Credit CHECK (CreditLimit >= 0),
  CreatedAt datetime2(3) NOT NULL CONSTRAINT DF_Customers_CreatedAt DEFAULT (SYSUTCDATETIME()),
  IsActive bit NOT NULL CONSTRAINT DF_Customers_IsActive DEFAULT (1),
  FullName AS (FirstName + N' ' + ISNULL(LastName, N'')) -- non-persisted computed
);
CREATE NONCLUSTERED INDEX IX_Customers_LastName ON sales.Customers (LastName) INCLUDE (FirstName, Email);
CREATE NONCLUSTERED INDEX IX_Customers_Inactive ON sales.Customers (CreatedAt) WHERE IsActive = 0;
GO
CREATE TABLE dbo.Products (
  ProductId int IDENTITY(100,5) NOT NULL CONSTRAINT PK_Products PRIMARY KEY NONCLUSTERED,
  Sku varchar(30) NOT NULL CONSTRAINT UQ_Products_Sku UNIQUE,
  Name nvarchar(200) NOT NULL,
  Description nvarchar(max) NULL,
  UnitPrice decimal(10,2) NOT NULL CONSTRAINT CK_Products_Price CHECK (UnitPrice >= 0),
  Discontinued bit NOT NULL CONSTRAINT DF_Products_Disc DEFAULT (0),
  RowVer rowversion NOT NULL
);
CREATE CLUSTERED INDEX CIX_Products_Name ON dbo.Products (Name);
GO
CREATE TABLE sales.Orders (
  OrderId int IDENTITY(1,1) NOT NULL CONSTRAINT PK_Orders PRIMARY KEY,
  CustomerId int NOT NULL CONSTRAINT FK_Orders_Customers REFERENCES sales.Customers (CustomerId),
  OrderDate date NOT NULL CONSTRAINT DF_Orders_Date DEFAULT (CONVERT(date, '2024-01-01')),
  Status varchar(20) NOT NULL CONSTRAINT DF_Orders_Status DEFAULT ('Open')
    CONSTRAINT CK_Orders_Status CHECK (Status IN ('Open','Shipped','Cancelled')),
  ShippedAt datetimeoffset(7) NULL,
  Notes nvarchar(500) NULL
);
CREATE NONCLUSTERED INDEX IX_Orders_Customer ON sales.Orders (CustomerId, OrderDate DESC);
CREATE NONCLUSTERED INDEX IX_Orders_Open ON sales.Orders (OrderDate) INCLUDE (CustomerId) WHERE Status = 'Open';
GO
CREATE TABLE sales.OrderLines (
  OrderId int NOT NULL CONSTRAINT FK_OrderLines_Orders REFERENCES sales.Orders (OrderId) ON DELETE CASCADE,
  LineNumber smallint NOT NULL,
  ProductId int NOT NULL CONSTRAINT FK_OrderLines_Products REFERENCES dbo.Products (ProductId),
  Quantity int NOT NULL CONSTRAINT CK_OrderLines_Qty CHECK (Quantity > 0),
  UnitPrice decimal(10,2) NOT NULL,
  LineTotal AS (Quantity * UnitPrice) PERSISTED,
  CONSTRAINT PK_OrderLines PRIMARY KEY CLUSTERED (OrderId, LineNumber)
);
CREATE NONCLUSTERED INDEX IX_OrderLines_Product ON sales.OrderLines (ProductId);
GO
-- multi-column FK
CREATE TABLE sales.OrderLineNotes (
  NoteId int IDENTITY(1,1) NOT NULL CONSTRAINT PK_OrderLineNotes PRIMARY KEY,
  OrderId int NOT NULL,
  LineNumber smallint NOT NULL,
  Note nvarchar(400) NULL,
  CONSTRAINT FK_OrderLineNotes_OrderLines FOREIGN KEY (OrderId, LineNumber) REFERENCES sales.OrderLines (OrderId, LineNumber)
);
GO
CREATE TABLE hr.Employees (
  EmployeeId int IDENTITY(1,1) NOT NULL CONSTRAINT PK_Employees PRIMARY KEY,
  ManagerId int NULL CONSTRAINT FK_Employees_Manager REFERENCES hr.Employees (EmployeeId),
  FirstName nvarchar(100) NOT NULL,
  LastName nvarchar(100) NOT NULL,
  Salary money NULL,
  HiredOn date NOT NULL,
  FullName AS (LastName + N', ' + FirstName) PERSISTED
);
GO
CREATE TABLE audit.ChangeLog (
  ChangeId bigint IDENTITY(1,1) NOT NULL CONSTRAINT PK_ChangeLog PRIMARY KEY,
  TableName sysname NOT NULL,
  Operation varchar(10) NOT NULL,
  KeyValue nvarchar(100) NULL,
  ChangedAt datetime2(3) NOT NULL CONSTRAINT DF_ChangeLog_At DEFAULT (SYSUTCDATETIME())
);
GO
-- ===== Unusual names =====
CREATE TABLE dbo.[Order Details] (
  [Order ID] int NOT NULL,
  [Line No] int NOT NULL,
  [Unit Price] decimal(10,2) NULL,
  CONSTRAINT [PK Order Details] PRIMARY KEY ([Order ID], [Line No])
);
CREATE TABLE dbo.[weird]]name] (
  [id]]col] int NOT NULL PRIMARY KEY,
  [value] nvarchar(50) NULL
);
CREATE TABLE [weird schema].[select] (
  [from] int NOT NULL PRIMARY KEY,
  [where] nvarchar(50) NULL,
  [order] int NULL
);
CREATE TABLE dbo.[dotted.table.name] (
  [col.with.dot] int NOT NULL PRIMARY KEY,
  [other col] nvarchar(50) NULL
);
CREATE TABLE dbo.[Ünïcødé Tåble] (
  [Ïd] int NOT NULL PRIMARY KEY,
  [Nämé] nvarchar(100) NULL
);
GO
-- ===== Type precision table =====
CREATE TABLE dbo.TypeSamples (
  Id int NOT NULL PRIMARY KEY,
  Label varchar(60) NOT NULL,
  c_varchar varchar(200) NULL,
  c_nvarchar nvarchar(200) NULL,
  c_char char(10) NULL,
  c_nchar nchar(10) NULL,
  c_varchar_max varchar(max) NULL,
  c_nvarchar_max nvarchar(max) NULL,
  c_int int NULL,
  c_bigint bigint NULL,
  c_smallint smallint NULL,
  c_tinyint tinyint NULL,
  c_bit bit NULL,
  c_decimal decimal(38,10) NULL,
  c_numeric numeric(18,4) NULL,
  c_money money NULL,
  c_smallmoney smallmoney NULL,
  c_float float NULL,
  c_real real NULL,
  c_date date NULL,
  c_time time(7) NULL,
  c_datetime datetime NULL,
  c_datetime2 datetime2(7) NULL,
  c_datetimeoffset datetimeoffset(7) NULL,
  c_smalldatetime smalldatetime NULL,
  c_uniqueidentifier uniqueidentifier NULL,
  c_binary binary(8) NULL,
  c_varbinary varbinary(100) NULL,
  c_varbinary_max varbinary(max) NULL,
  c_xml xml NULL,
  c_json nvarchar(max) NULL,
  c_sql_variant sql_variant NULL,
  RowVer rowversion NOT NULL
);
GO
-- ===== Triggers =====
CREATE TRIGGER sales.trg_Customers_Audit ON sales.Customers AFTER INSERT, UPDATE
AS
BEGIN
  SET NOCOUNT ON;
  INSERT INTO audit.ChangeLog (TableName, Operation, KeyValue)
  SELECT N'sales.Customers',
         CASE WHEN EXISTS (SELECT 1 FROM deleted d WHERE d.CustomerId = i.CustomerId) THEN 'UPDATE' ELSE 'INSERT' END,
         CONVERT(nvarchar(100), i.CustomerId)
  FROM inserted i;
END;
GO
-- ===== Views =====
CREATE VIEW dbo.vw_CustomerOrders AS
SELECT c.CustomerId, c.FullName, o.OrderId, o.OrderDate, o.Status,
       ISNULL(SUM(l.LineTotal), 0) AS OrderTotal
FROM sales.Customers c
JOIN sales.Orders o ON o.CustomerId = c.CustomerId
LEFT JOIN sales.OrderLines l ON l.OrderId = o.OrderId
GROUP BY c.CustomerId, c.FullName, o.OrderId, o.OrderDate, o.Status;
GO
CREATE VIEW sales.vw_Summary AS
SELECT c.Country, COUNT(DISTINCT c.CustomerId) AS Customers, COUNT(o.OrderId) AS Orders
FROM sales.Customers c LEFT JOIN sales.Orders o ON o.CustomerId = c.CustomerId
GROUP BY c.Country;
GO
CREATE SYNONYM dbo.syn_Customers FOR sales.Customers;
GO
-- ===== Functions =====
CREATE FUNCTION dbo.fn_OrderTotal (@OrderId int) RETURNS decimal(18,2)
AS BEGIN
  RETURN (SELECT ISNULL(SUM(LineTotal), 0) FROM sales.OrderLines WHERE OrderId = @OrderId);
END;
GO
CREATE FUNCTION dbo.fn_CustomerOrders (@CustomerId int) RETURNS TABLE
AS RETURN (SELECT OrderId, OrderDate, Status FROM sales.Orders WHERE CustomerId = @CustomerId);
GO
CREATE FUNCTION dbo.fn_TopProducts (@n int) RETURNS @t TABLE (ProductId int, Name nvarchar(200), Qty bigint)
AS BEGIN
  INSERT INTO @t
  SELECT TOP (@n) p.ProductId, p.Name, SUM(CONVERT(bigint, l.Quantity))
  FROM dbo.Products p JOIN sales.OrderLines l ON l.ProductId = p.ProductId
  GROUP BY p.ProductId, p.Name ORDER BY SUM(CONVERT(bigint, l.Quantity)) DESC, p.ProductId;
  RETURN;
END;
GO
-- ===== Stored procedures =====
CREATE PROCEDURE dbo.usp_WithParams
  @CustomerId int,
  @Country char(2) = 'US',
  @Limit int = 10,
  @Total int OUTPUT,
  @Label nvarchar(50) = N'default' OUTPUT
AS
BEGIN
  SET NOCOUNT ON;
  SELECT TOP (@Limit) OrderId, OrderDate, Status FROM sales.Orders WHERE CustomerId = @CustomerId ORDER BY OrderId;
  SELECT @Total = COUNT(*) FROM sales.Orders WHERE CustomerId = @CustomerId;
  SET @Label = CONCAT(@Label, N':', @Country);
  RETURN 7;
END;
GO
CREATE PROCEDURE dbo.usp_MultiResult
AS
BEGIN
  SET NOCOUNT ON;
  SELECT CustomerId, FullName FROM sales.Customers ORDER BY CustomerId;
  SELECT TOP (0) OrderId, OrderDate, Status, ShippedAt FROM sales.Orders;
  SELECT CAST(1 AS int) AS A, CAST('two' AS varchar(10)) AS B, CAST(3.5 AS decimal(5,2)) AS C;
END;
GO
CREATE PROCEDURE dbo.usp_Messages
AS
BEGIN
  PRINT 'print: starting';
  RAISERROR('info severity 0: step 1', 0, 1) WITH NOWAIT;
  WAITFOR DELAY '00:00:00.200';
  RAISERROR('info severity 10: step 2', 10, 1) WITH NOWAIT;
  PRINT 'print: done';
  SELECT 'finished' AS result;
END;
GO
CREATE PROCEDURE dbo.usp_ErrorAfterResult
AS
BEGIN
  SET NOCOUNT ON;
  SELECT 1 AS before_error;
  RAISERROR('fixture error severity 16', 16, 1);
END;
GO
CREATE PROCEDURE dbo.usp_Slow @seconds int = 10
AS
BEGIN
  SET NOCOUNT ON;
  DECLARE @d char(8) = CONVERT(char(8), DATEADD(SECOND, @seconds, 0), 108);
  WAITFOR DELAY @d;
  SELECT @seconds AS waited_seconds;
END;
GO
CREATE PROCEDURE dbo.usp_DuplicateColumns
AS
BEGIN
  SET NOCOUNT ON;
  SELECT 1 AS id, 2 AS id, 'x' AS [name], 'y' AS [name];
END;
GO
CREATE PROCEDURE dbo.usp_Encrypted WITH ENCRYPTION
AS
BEGIN
  SET NOCOUNT ON;
  SELECT 'secret definition' AS note;
END;
GO
-- ===== Seed data =====
SET IDENTITY_INSERT sales.Customers ON;
INSERT INTO sales.Customers (CustomerId, Email, FirstName, LastName, Country, CreditLimit, IsActive) VALUES
 (1, N'alice@example.test', N'Alice', N'Anderson', 'US', 5000, 1),
 (2, N'bob@example.test', N'Bob', NULL, 'GB', 250.50, 1),
 (3, N'zoë@example.test', N'Zoë', N'Müller', 'DE', 0, 0),
 (4, N'李雷@example.test', N'李雷', N'王', 'CN', 100, 1),
 (5, N'carol@example.test', N'Carol', N'O''Brien', 'IE', 1000, 1);
SET IDENTITY_INSERT sales.Customers OFF;
INSERT INTO dbo.Products (Sku, Name, Description, UnitPrice, Discontinued) VALUES
 ('SKU-001', N'Widget', N'A basic widget', 9.99, 0),
 ('SKU-002', N'Gadget', NULL, 19.50, 0),
 ('SKU-003', N'Doohickey "Deluxe"', N'Has quotes, commas', 129.00, 1),
 ('SKU-004', N'Thingamajig', N'Line1' + CHAR(13) + CHAR(10) + N'Line2', 0.01, 0);
INSERT INTO sales.Orders (CustomerId, OrderDate, Status, ShippedAt, Notes) VALUES
 (1, '2024-01-15', 'Shipped', '2024-01-17T10:30:00.1234567+05:30', N'First order'),
 (1, '2024-02-01', 'Open', NULL, NULL),
 (2, '2024-02-10', 'Open', NULL, N'=HYPERLINK("http://example.test")'),
 (4, '2024-03-05', 'Cancelled', NULL, N'取消'),
 (5, '2024-03-06', 'Open', NULL, NULL);
INSERT INTO sales.OrderLines (OrderId, LineNumber, ProductId, Quantity, UnitPrice) VALUES
 (1, 1, 100, 2, 9.99), (1, 2, 105, 1, 19.50), (2, 1, 110, 1, 129.00),
 (3, 1, 100, 10, 9.99), (4, 1, 115, 3, 0.01), (5, 1, 105, 4, 19.50);
INSERT INTO sales.OrderLineNotes (OrderId, LineNumber, Note) VALUES (1, 1, N'gift wrap'), (1, 2, NULL);
SET IDENTITY_INSERT hr.Employees ON;
INSERT INTO hr.Employees (EmployeeId, ManagerId, FirstName, LastName, Salary, HiredOn) VALUES
 (1, NULL, N'Grace', N'Hopper', 250000.00, '2010-01-01'),
 (2, 1, N'Alan', N'Turing', 180000.00, '2015-06-01'),
 (3, 1, N'Ada', N'Lovelace', NULL, '2018-09-15'),
 (4, 2, N'Linus', N'Torvalds', 120000.00, '2020-02-29');
SET IDENTITY_INSERT hr.Employees OFF;
INSERT INTO dbo.[Order Details] VALUES (1, 1, 10.00), (1, 2, NULL);
INSERT INTO dbo.[weird]]name] VALUES (1, N'a'), (2, NULL);
INSERT INTO [weird schema].[select] VALUES (1, N'x', 10), (2, NULL, NULL);
INSERT INTO dbo.[dotted.table.name] VALUES (1, N'dot'), (2, NULL);
INSERT INTO dbo.[Ünïcødé Tåble] VALUES (1, N'Ünïcødé'), (2, N'日本語'), (3, NULL);
-- Reset the audit log so seed inserts don't count as "changes" (trigger fired above).
DELETE FROM audit.ChangeLog;
GO
-- TypeSamples: row 1 = extreme/typical values, row 2 = all NULLs, row 3 = nasty strings
INSERT INTO dbo.TypeSamples (Id, Label, c_varchar, c_nvarchar, c_char, c_nchar, c_varchar_max, c_nvarchar_max,
  c_int, c_bigint, c_smallint, c_tinyint, c_bit, c_decimal, c_numeric, c_money, c_smallmoney, c_float, c_real,
  c_date, c_time, c_datetime, c_datetime2, c_datetimeoffset, c_smalldatetime, c_uniqueidentifier,
  c_binary, c_varbinary, c_varbinary_max, c_xml, c_json, c_sql_variant)
VALUES
 (1, 'typical', 'plain ascii', N'Unicode: 😀 🎉 漢字 日本語 한국어 مرحبا بالعالم Ünïcødé ñ é ß', 'abc', N'äöü',
  CAST(REPLICATE(CAST('0123456789' AS varchar(max)), 10000) AS varchar(max)),
  CAST(REPLICATE(CAST(N'😀漢' AS nvarchar(max)), 20000) AS nvarchar(max)),
  2147483647, 9223372036854775807, 32767, 255, 1,
  12345678901234567890.1234567890, 99999999999999.9999, 922337203685477.5807, 214748.3647, 1.7976931348623157E+308, 3.4E+38,
  '2024-02-29', '23:59:59.9999999', '2024-02-29T23:59:59.997', '2024-02-29T23:59:59.1234567', '2024-02-29T23:59:59.1234567-08:00', '2024-02-29T23:59:00',
  '6F9619FF-8B86-D011-B42D-00C04FC964FF',
  0x0102030405060708, 0xDEADBEEF,
  CAST(REPLICATE(CAST(0xDEADBEEF AS varbinary(max)), 2500) AS varbinary(max)),
  N'<root attr="1"><child>text</child><child/></root>',
  N'{"a":1,"b":[1,2,3],"c":{"d":"e"},"s":"😀"}',
  CAST(42 AS sql_variant)),
 (2, 'minimums', 'min', N'min', 'x', N'x', 'min', N'min',
  -2147483648, -9223372036854775808, -32768, 0, 0,
  -9999999999999999999999999999.9999999999, -99999999999999.9999, -922337203685477.5808, -214748.3648, -1.7976931348623157E+308, -3.4E+38,
  '0001-01-01', '00:00:00.0000000', '1753-01-01T00:00:00', '0001-01-01T00:00:00.0000001', '0001-01-01T00:00:00.0000000+00:00', '1900-01-01T00:00:00',
  '00000000-0000-0000-0000-000000000000', 0x0000000000000000, 0x, 0x,
  N'<empty/>', N'[]', CAST(N'variant text' AS sql_variant)),
 (3, 'all nulls', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
  NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
 (4, 'nasty strings', 'tab' + CHAR(9) + 'tab', N'line1' + CHAR(13) + CHAR(10) + N'line2' + CHAR(10) + N'line3', NULL, NULL,
  'say "hello", ''world''', N'comma,separated;semi|pipe', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
  NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
 (5, 'formula =', '=1+1', N'=cmd|''/c calc''!A0', NULL, NULL, '+SUM(A1:A2)', N'-2+3', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
  NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
 (6, 'formula @', '@SUM(1)', N'@A1', NULL, NULL, N'	=tab-prefixed', N'+1', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
  NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
 (7, 'misc variants', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 0.0000000001, 0.0001, 0.0001, 0.0001, 0.1, 0.1,
  '9999-12-31', '00:00:00.0000001', '9999-12-31T23:59:59.997', '9999-12-31T23:59:59.9999999', '9999-12-31T23:59:59.9999999+00:00', '2079-06-06T23:59:00',
  NULL, NULL, NULL, NULL, NULL, NULL, CAST(CAST('2024-01-01T12:00:00.1234567' AS datetime2(7)) AS sql_variant));
GO
-- Large table: 100,000 rows, set-based
CREATE TABLE dbo.BigTable (
  Id int NOT NULL CONSTRAINT PK_BigTable PRIMARY KEY CLUSTERED,
  Category varchar(10) NOT NULL,
  Name nvarchar(60) NOT NULL,
  Amount decimal(12,2) NOT NULL,
  Score float NULL,
  IsFlag bit NOT NULL,
  CreatedAt datetime2(0) NOT NULL,
  Guid uniqueidentifier NOT NULL,
  Notes nvarchar(200) NULL
);
GO
WITH d AS (SELECT n FROM (VALUES (0),(1),(2),(3),(4),(5),(6),(7),(8),(9)) v(n)),
nums AS (
  SELECT d1.n + d2.n*10 + d3.n*100 + d4.n*1000 + d5.n*10000 + 1 AS Id
  FROM d d1, d d2, d d3, d d4, d d5
)
INSERT INTO dbo.BigTable (Id, Category, Name, Amount, Score, IsFlag, CreatedAt, Guid, Notes)
SELECT Id, 'cat' + CONVERT(varchar(2), Id % 10), N'Name ' + CONVERT(nvarchar(10), Id),
  CONVERT(decimal(12,2), (Id * 7919) % 1000000 / 100.0),
  CASE WHEN Id % 17 = 0 THEN NULL ELSE (Id % 1000) / 7.0 END,
  CONVERT(bit, Id % 2),
  DATEADD(MINUTE, Id, CONVERT(datetime2(0), '2020-01-01')),
  CONVERT(uniqueidentifier, HASHBYTES('MD5', CONVERT(varchar(10), Id))),
  CASE WHEN Id % 5 = 0 THEN NULL ELSE N'Note ' + CONVERT(nvarchar(10), Id) END
FROM nums;
CREATE NONCLUSTERED INDEX IX_BigTable_Category ON dbo.BigTable (Category) INCLUDE (Amount);
GO
-- Wide table: 60 columns, 1000 rows
DECLARE @cols nvarchar(max) = N'', @sel nvarchar(max) = N'', @i int = 1;
WHILE @i <= 60
BEGIN
  SET @cols += N', ' + QUOTENAME(CONCAT('Col', RIGHT(CONCAT('00', @i), 2), '_', CASE @i % 4 WHEN 0 THEN 'int' WHEN 1 THEN 'text' WHEN 2 THEN 'dec' ELSE 'date' END))
    + CASE @i % 4 WHEN 0 THEN N' int NULL' WHEN 1 THEN N' nvarchar(60) NULL' WHEN 2 THEN N' decimal(12,3) NULL' ELSE N' date NULL' END;
  SET @sel += N', ' + CASE @i % 4
    WHEN 0 THEN N'CASE WHEN n % ' + CONVERT(nvarchar(5), @i + 1) + N' = 0 THEN NULL ELSE n * ' + CONVERT(nvarchar(5), @i) + N' END'
    WHEN 1 THEN N'N''row '' + CONVERT(nvarchar(10), n) + N'' col ' + CONVERT(nvarchar(5), @i) + N' with some longer text'''
    WHEN 2 THEN N'CONVERT(decimal(12,3), n * ' + CONVERT(nvarchar(5), @i) + N' / 7.0)'
    ELSE N'DATEADD(DAY, n + ' + CONVERT(nvarchar(5), @i) + N', ''2000-01-01'')' END;
  SET @i += 1;
END;
DECLARE @sql nvarchar(max) =
  N'CREATE TABLE dbo.WideTable (RowId int NOT NULL CONSTRAINT PK_WideTable PRIMARY KEY' + @cols + N');'
  + N'WITH d AS (SELECT n FROM (VALUES (0),(1),(2),(3),(4),(5),(6),(7),(8),(9)) v(n)), x AS (SELECT d1.n + d2.n*10 + d3.n*100 + 1 AS n FROM d d1, d d2, d d3) '
  + N'INSERT INTO dbo.WideTable SELECT n' + @sel + N' FROM x;';
EXEC sys.sp_executesql @sql;
GO
-- ===== Limited login/user (the only permitted server-level object; test-only credential) =====
-- Default password is a documented, test-only value. scripts/db/setup.ts overrides it with
-- SQLSTUDIO_TEST_LIMITED_PASSWORD when that env var is set.
IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'sqlstudio_limited')
  CREATE LOGIN sqlstudio_limited WITH PASSWORD = N'SqlStudio_Limited_T3st!', CHECK_POLICY = OFF, DEFAULT_DATABASE = master;
GO
CREATE USER sqlstudio_limited FOR LOGIN sqlstudio_limited WITH DEFAULT_SCHEMA = sales;
GRANT SELECT ON SCHEMA::sales TO sqlstudio_limited;
DENY SELECT ON SCHEMA::hr TO sqlstudio_limited;
DENY VIEW DEFINITION ON OBJECT::dbo.usp_WithParams TO sqlstudio_limited;
GO
-- ===== Fixture marker (tests check this before destructive operations) =====
IF EXISTS (SELECT 1 FROM sys.extended_properties WHERE class = 0 AND name = N'sqlstudio_fixture')
  EXEC sys.sp_dropextendedproperty @name = N'sqlstudio_fixture';
EXEC sys.sp_addextendedproperty @name = N'sqlstudio_fixture', @value = N'true';
GO
