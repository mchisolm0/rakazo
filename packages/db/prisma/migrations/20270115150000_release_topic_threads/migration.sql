-- This fork's topic threads are owned by a message, which the next ownership checks don't allow.
-- Each waits as its bot's helper thread until side chats exist (20270326000000).
ALTER TABLE "threads" DROP CONSTRAINT "threads_owner_chk";
UPDATE "threads" t SET "helperBotId" = chat."botId"
  FROM "messages" m JOIN "threads" chat ON chat."id" = m."threadId"
  WHERE m."id" = t."parentMessageId";
ALTER TABLE "threads" ADD CONSTRAINT "threads_owner_chk" CHECK (
  num_nonnulls("botId", "groupId", "externalConversationId", "helperBotId") = 1
) NOT VALID;
