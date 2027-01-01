-- A problem's title in two pieces, for the Inbox's list: what it is about, and what is wrong with it.
ALTER TABLE "operator_problem" ADD COLUMN "subject" TEXT,
ADD COLUMN "state" TEXT;
