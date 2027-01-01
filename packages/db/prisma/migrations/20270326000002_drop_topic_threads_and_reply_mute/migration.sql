-- deferred
ALTER TABLE "threads"
  DROP COLUMN "parentMessageId",
  DROP COLUMN "item",
  DROP COLUMN "settledAt",
  DROP COLUMN "settledBy";
ALTER TABLE "bots" DROP COLUMN "notifyOnReply";
