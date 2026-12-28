-- What is wrong with the platform now, and when its operator's sandbox last read it.
CREATE TABLE "operator_problem" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "openedAt" TIMESTAMP(3) NOT NULL,
    "standsFrom" TIMESTAMP(3) NOT NULL,
    "foundAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "mailedAt" TIMESTAMP(3),

    CONSTRAINT "operator_problem_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "operator_problem_source_idx" ON "operator_problem"("source");

CREATE TABLE "operator_feed_read" (
    "id" TEXT NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "operator_feed_read_pkey" PRIMARY KEY ("id")
);
