-- A dated InBody report can close an unknown nutrition gap. Such a run keeps
-- recoveryRequired = false so its days stay unknown without blocking the model.
ALTER TABLE "ModelUnknownInterval" DROP CONSTRAINT "ModelUnknownInterval_recovery_required_check";
