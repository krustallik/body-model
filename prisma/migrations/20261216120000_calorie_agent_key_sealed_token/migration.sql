-- An encrypted copy of each new agent key, so its owner can copy the key again. Keys made before this migration have
-- no copy (NULL): they keep working and are copied only as a prompt with a placeholder.
ALTER TABLE "CalorieAgentKey" ADD COLUMN "sealedToken" TEXT;
