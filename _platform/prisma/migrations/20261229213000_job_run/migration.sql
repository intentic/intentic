-- When a scheduled job last ran, kept across restarts of the api.
CREATE TABLE "job_run" (
    "job" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "job_run_pkey" PRIMARY KEY ("job")
);
