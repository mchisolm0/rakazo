-- A topic thread becomes a side chat under the same message, for the member who opened it.
UPDATE "threads"
  SET "sideChatOfMessageId" = "parentMessageId", "memberUserId" = "userId", "helperBotId" = NULL
  WHERE "parentMessageId" IS NOT NULL;
