-- The free trial is retired (2026-12-21). The daily rollup stops writing its count, so the column takes 0 by default.
-- Nothing is dropped: the release before this one still writes `trial_usage` and this column while a deploy rolls
-- over. A later migration may drop both.
ALTER TABLE "admin_daily_stat" ALTER COLUMN "trialMessages" SET DEFAULT 0;
