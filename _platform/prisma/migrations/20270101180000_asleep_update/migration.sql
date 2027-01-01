ALTER TABLE "hosted_machine" ADD COLUMN "asleepUpdateAt" TIMESTAMP(3);
ALTER TABLE "hosted_machine" ADD COLUMN "asleepUpdateOpen" BOOLEAN NOT NULL DEFAULT false;
