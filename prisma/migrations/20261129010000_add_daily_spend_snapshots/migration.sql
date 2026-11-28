CREATE TABLE IF NOT EXISTS "daily_spend_snapshots" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "date_str" TEXT NOT NULL,
  "total_spend_usd" DECIMAL(14,2) NOT NULL,
  "total_spend_bdt" DECIMAL(14,2) NOT NULL,
  "total_reach" INTEGER NOT NULL DEFAULT 0,
  "total_impressions" INTEGER NOT NULL DEFAULT 0,
  "total_clicks" INTEGER NOT NULL DEFAULT 0,
  "campaigns" JSONB NOT NULL,
  "email_sent_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "daily_spend_snapshots_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'daily_spend_snapshots_user_id_fkey'
  ) THEN
    ALTER TABLE "daily_spend_snapshots"
      ADD CONSTRAINT "daily_spend_snapshots_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS "daily_spend_snapshots_user_id_date_str_key"
  ON "daily_spend_snapshots"("user_id", "date_str");

CREATE INDEX IF NOT EXISTS "daily_spend_snapshots_date_str_idx"
  ON "daily_spend_snapshots"("date_str");
