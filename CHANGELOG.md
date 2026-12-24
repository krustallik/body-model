# Changelog

## 2026-12-24

A person can now have a trainer. The trainer switches on "I am a trainer" in the profile, gives a one-time code, and after the trainee agrees sees that person's workouts and nutrition on the new Trainees pages, read-only. Either side can disconnect at any time. The change needs the additive migration `20261224180000_trainer_access`.

Personal calibration moves to `personalization-calibration-v2`. It uses every day with complete inputs, including days after an unknown interval, carries weight corrections forward so a wrong starting weight is not explained by a calorie offset, and accepts a fit only when rolling two-week forecasts of held-out days beat the uncalibrated parameters. A rejected fit now returns to the offset the episode started with instead of the last accepted one. Episode initialization still uses v1.

The weight forecast moves to `experimental-forecast-v3`. It starts from a smoothed morning weight, compares a morning reading with the end of the previous day, estimates food in the gut, keeps the same resting burn in the history and in the forecast, and uses the person's own energy per workout minute. The interval now includes reading, start and burn errors. The forecast page accepts calories by periods and for weekends and shows the plan next to the actual intake.

A phone sync that repeats stored data no longer marks the saved model as stale, and the scheduled recalculation runs at local midnight and local noon.

## 2026-12-10

Stage 5 injects the historical energy mass resolver through src/lib/model-episode-composition.ts, preserving the as-of model fallback in composed application flows and removing the model episodes to Training import cycle.
