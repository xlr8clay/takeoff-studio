-- Bid secretary: key bid items sent out for quotes, the vendors invited on each, and job addenda.
-- Quotes themselves stay in vendor_quotes / vendor_quote_lines (the company price book).
-- quote line ids are not foreign keys: writeQuoteLines replaces lines (same ids) on every quote save.
CREATE TABLE "rfq_items" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"project_id" varchar(64) NOT NULL,
	"line_key" varchar(64),
	"cost_code" varchar(30),
	"description" varchar(300) NOT NULL,
	"trade_tag" varchar(100),
	"scope_key" varchar(100),
	"qty" numeric(18, 4),
	"unit" varchar(20),
	"book_unit_price" numeric(18, 4),
	"basis" text,
	"scope" text,
	"due_at" timestamp(3),
	"carried_line_id" varchar(64),
	"carried_at" timestamp(3),
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp(3) DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) DEFAULT now() NOT NULL,
	"deleted_at" timestamp(3),
	"deleted_by" varchar(64),
	CONSTRAINT "fk_rfq_items_project" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX "ix_rfq_items_project" ON "rfq_items" USING btree ("project_id");
--> statement-breakpoint
CREATE TABLE "rfq_invites" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"project_id" varchar(64) NOT NULL,
	"rfq_item_id" varchar(64) NOT NULL,
	"vendor_id" varchar(64) NOT NULL,
	"sent_at" timestamp(3),
	"opened_at" timestamp(3),
	"intent" varchar(10) DEFAULT 'unknown' NOT NULL,
	"bounced" boolean DEFAULT false NOT NULL,
	"reminders" integer DEFAULT 0 NOT NULL,
	"last_reminder_at" timestamp(3),
	"addendum_ack" integer DEFAULT 0 NOT NULL,
	"vendor_quote_id" varchar(64),
	"quote_line_id" varchar(64),
	"note" text,
	"created_at" timestamp(3) DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) DEFAULT now() NOT NULL,
	"deleted_at" timestamp(3),
	"deleted_by" varchar(64),
	CONSTRAINT "fk_rfq_inv_project" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE cascade,
	CONSTRAINT "fk_rfq_inv_item" FOREIGN KEY ("rfq_item_id") REFERENCES "rfq_items"("id") ON DELETE cascade,
	CONSTRAINT "fk_rfq_inv_vendor" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id"),
	CONSTRAINT "fk_rfq_inv_quote" FOREIGN KEY ("vendor_quote_id") REFERENCES "vendor_quotes"("id") ON DELETE set null,
	CONSTRAINT "ck_rfq_inv_intent" CHECK (intent in ('unknown', 'bidding', 'declined'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ux_rfq_inv_item_vendor" ON "rfq_invites" USING btree ("rfq_item_id","vendor_id");
--> statement-breakpoint
CREATE INDEX "ix_rfq_inv_project" ON "rfq_invites" USING btree ("project_id");
--> statement-breakpoint
CREATE INDEX "ix_rfq_inv_vendor" ON "rfq_invites" USING btree ("vendor_id");
--> statement-breakpoint
CREATE TABLE "project_addenda" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"project_id" varchar(64) NOT NULL,
	"number" integer NOT NULL,
	"issued_on" date,
	"summary" text,
	"created_at" timestamp(3) DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) DEFAULT now() NOT NULL,
	"deleted_at" timestamp(3),
	"deleted_by" varchar(64),
	CONSTRAINT "fk_addenda_project" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ux_addenda_project_number" ON "project_addenda" USING btree ("project_id","number");
--> statement-breakpoint
-- Bid secretary tracker: one row per key item. An invite with no sent_at is on the list but not yet sent.
CREATE VIEW v_rfq_status AS
SELECT i.project_id, i.id AS rfq_item_id, i.description AS item, i.cost_code, i.trade_tag, i.qty, i.unit,
       i.book_unit_price, i.due_at, i.sort_order, i.carried_line_id,
       COUNT(r.sent_at) AS invited,
       COUNT(r.opened_at) AS opened,
       SUM(CASE WHEN r.intent = 'bidding' THEN 1 ELSE 0 END) AS intend,
       SUM(CASE WHEN r.intent = 'declined' THEN 1 ELSE 0 END) AS declined,
       SUM(CASE WHEN r.bounced THEN 1 ELSE 0 END) AS bounced,
       COUNT(r.vendor_quote_id) AS quotes,
       SUM(CASE WHEN r.intent = 'bidding' AND r.addendum_ack >= COALESCE(a.latest, 0) THEN 1 ELSE 0 END) AS addendum_acked,
       COALESCE(a.latest, 0) AS latest_addendum
FROM rfq_items i
LEFT JOIN rfq_invites r ON r.rfq_item_id = i.id AND r.deleted_at IS NULL
LEFT JOIN (SELECT project_id, MAX(number) AS latest FROM project_addenda WHERE deleted_at IS NULL GROUP BY project_id) a
       ON a.project_id = i.project_id
WHERE i.deleted_at IS NULL
GROUP BY i.id, a.latest;
--> statement-breakpoint
-- Quote leveling: each invited vendor's priced line on a key item, low first.
CREATE VIEW v_rfq_leveling AS
SELECT i.project_id, i.id AS rfq_item_id, i.description AS item, i.qty, i.unit, i.book_unit_price,
       v.id AS vendor_id, v.name AS vendor, q.id AS vendor_quote_id, q.quote_no, q.quote_date, q.expires_on,
       q.notes AS terms, l.id AS quote_line_id, l.description AS line_description, l.unit_price,
       ROUND(l.unit_price * i.qty, 2) AS extended,
       CASE WHEN i.book_unit_price IS NULL THEN NULL ELSE ROUND((l.unit_price - i.book_unit_price) * i.qty, 2) END AS vs_book,
       COALESCE(i.carried_line_id = l.id, false) AS carried,
       RANK() OVER (PARTITION BY i.id ORDER BY l.unit_price) AS rank_low,
       COUNT(*) OVER (PARTITION BY i.id) AS n_quotes
FROM rfq_items i
JOIN rfq_invites r ON r.rfq_item_id = i.id AND r.deleted_at IS NULL
JOIN vendors v ON v.id = r.vendor_id
JOIN vendor_quotes q ON q.id = r.vendor_quote_id AND q.deleted_at IS NULL
JOIN vendor_quote_lines l ON l.id = r.quote_line_id
WHERE i.deleted_at IS NULL AND l.unit_price IS NOT NULL;
