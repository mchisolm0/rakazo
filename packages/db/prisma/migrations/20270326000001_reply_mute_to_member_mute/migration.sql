-- A bot set to notify only when it needs someone becomes a chat its members muted: a mute keeps
-- its replies quiet and still lets questions, takeovers and failures through.
INSERT INTO "thread_reads" ("threadId", "userId", "spaceId", "lastReadSeq", "muted")
  SELECT t."id", m."userId", t."spaceId", t."nextMessageSeq" - 1, true
  FROM "bots" b
  JOIN "threads" t ON t."botId" = b."id"
  JOIN "space_members" m ON m."spaceId" = t."spaceId"
  WHERE b."notifyOnFinish" AND NOT b."notifyOnReply"
ON CONFLICT ("threadId", "userId") DO UPDATE SET "muted" = COALESCE("thread_reads"."muted", true);
