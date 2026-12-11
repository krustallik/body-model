-- Whether a calorie-counting device was worn during a manually added stepper workout (NULL = not asked).
ALTER TABLE "Workout" ADD COLUMN "manualDeviceWorn" BOOLEAN;

-- Manual step length in centimetres, used to estimate walking distance from steps.
ALTER TABLE "Profile" ADD COLUMN "stepLengthCm" DECIMAL(5,1);
