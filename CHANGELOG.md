# Changelog

## 2026-12-24

Personal calibration moves to `personalization-calibration-v2`. It uses every day with complete inputs, including days after an unknown interval, carries weight corrections forward so a wrong starting weight is not explained by a calorie offset, and accepts a fit only when rolling two-week forecasts of held-out days beat the uncalibrated parameters. A rejected fit now returns to the offset the episode started with instead of the last accepted one. Episode initialization still uses v1.

## 2026-12-10

Stage 5 injects the historical energy mass resolver through src/lib/model-episode-composition.ts, preserving the as-of model fallback in composed application flows and removing the model episodes to Training import cycle.
