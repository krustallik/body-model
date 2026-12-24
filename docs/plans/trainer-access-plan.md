# Trainer access: a trainer follows the training and nutrition of their trainees

Status: approved by the owner on 2026-12-24 (code plus consent). Stages 1–5 are in scope. Production steps are not.

## Goal

A person can turn on a trainer mode and get an extra menu, "Підопічні". There they follow the training and the food of
people who agreed to it. For a trainee nothing changes except a place in the profile to connect or disconnect a trainer.

Not in scope: a trainer editing anything, assigning programs, comments, chat, notifications.

## Rules

- Trainer mode is a switch in the profile. It opens nobody's data by itself. While it is off, the trainer area is closed
  and existing connections stay stored.
- Connection: the trainer creates a one-time code that works for 7 days. The trainee enters it in the profile, sees who
  the trainer is and what opens, and agrees. A code is used once; an unused code can be cancelled.
- Either side can disconnect. Access stops with the next request.
- A trainee has at most one trainer. The database enforces it.
- The trainer only reads. Visible: completed training sessions (exercises, sets, weight, repetitions, RIR, set comments),
  stepper workouts (time, steps), food entries, calories and macros, and the nutrition goal.
- Not visible: body weight, sleep, heart rate, forecast, model state, calendar notes, and any load or energy figure
  derived from body weight.
- A module the trainee switched off (training or nutrition) is closed for the trainer too.
- A day without food data is "no data", never zero. When the phone is the source of a day, only its totals exist.

## Approaches considered

1. **Separate read-only area with its own routes (chosen).** Every request checks the connection first, then reads a
   narrow set of columns. The trainee pages and routes stay untouched.
2. Let the trainer open the trainee's own pages. Less UI, but those pages edit and delete, and about 76 files resolve
   "the caller's own profile". One mistake would let a trainer change another person's data.
3. The owner links people in the database by hand. Fewer screens, but every new person needs a production change and
   there is no recorded consent.

## Data

One additive migration, `20261224180000_trainer_access`:

- `Profile.trainerMode` boolean, default false.
- `TrainerInvite`: trainer profile, SHA-256 of the code, created, expires, used, cancelled. The code itself is shown once.
- `TrainerLink`: trainer profile, trainee profile (unique), consent version, connected at. The row exists only while the
  connection is active; disconnecting deletes it.

Both tables have text ids, so no sequence is added. The release fingerprint script lists the new tables and the new column.

## Code

- `src/modules/trainer/`: contract and consent text, codes, repository, service (mode, invites, connect, disconnect) and
  `trainer-view.service.ts` (the list, training, food). `TrainerService.trainee()` is the only way to a trainee's profile id.
- `src/modules/training/training-share.*`: completed sessions and stepper workouts of a date range, narrow columns only.
- `src/modules/nutrition-source/`: phone and diary totals per day of a range, by the existing selection rule.
- Routes: `/api/v1/profile/trainer` (mode, my trainer, connect, disconnect), `/api/v1/profile/trainer/preview`,
  `/api/v1/trainer/invites`, `/api/v1/trainer/invites/[id]`, `/api/v1/trainer/trainees`,
  `/api/v1/trainer/trainees/[linkId]`, `.../training`, `.../nutrition`. A connection that is not the caller's answers 404.
- Pages: `/trainer`, `/trainer/[linkId]`; a "Тренер" tab in the profile.

## Stages

1. Schema, access rules, tests that a stranger or a disconnected trainer sees nothing.
2. Profile: trainer mode, code, consent, disconnect.
3. "Підопічні": list and training.
4. Nutrition.
5. Check with two test accounts at 390 and 1280 px.
6. Production, each step on a separate order: backup, migrations (`20261224100000` is still pending and goes first),
   deploy.
