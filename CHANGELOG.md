# Changelog

## 2026-12-28

The site sends a letter about a sign-in, a new password and a new key for the phone or for an AI app. The letter names the browser and the time, not the IP address. The privacy page says that the mail service receives these letters.

Changing the password can also switch off the phone and AI keys. The box is not ticked by default, and the page asks once more before it does it. Profile → Account has "Sign out on every device".

Copying an existing AI key again asks for the password. Before, anyone at an open screen could take a key that works from any device.

Sessions that have ended are deleted together with their IP addresses, every six hours, as the privacy page promises.

The browser loads scripts, styles, pictures and data only from the site itself. On the server the site runs without system rights and signs in to the database with a role that cannot change tables. The daily backup also keeps the settings of the bots on the same server.

The development tools have no known vulnerabilities: Vitest 5, Vite 7.3.8 and two replaced parts of Prisma. GitHub now warns about new ones. Vitest 5 counts coverage in another way, so its limits for branches and statements are 75% and 82%; the tests are the same.

## 2026-12-26

A person who has not entered enough data to start a model no longer causes a "model recalculation failed" letter. The program already waited and tried again at the next slot, but still wrote it down as an error twice a day. The log now notes the wait and its reason; real failures are reported as before.

The counter of attempts for processing a phone sync starts again after each success. It only grew before, so the first retry after a failure waited a minute instead of a second.

## 2026-12-25

A gap of up to a week no longer stops the model. A day without walking, because the phone has not synced or was left at home, takes the median of up to three recorded days on each side (`activity-gap-bridge-v1`); missing food was already filled this way, and older models no longer keep their former limit of two days. A day with only part of the food logged takes the whole estimate instead of blocking. Filled days are marked as estimates and are never used as an example of the person's own days. A longer gap still needs new weigh-ins, as before. A new model starts on the latest day that has data, not on a day the phone has not sent yet.

Every profile now uses version 4 of the combined state, which the Forecast and Goal pages need. New people get it with their first model, and existing profiles move at their next recalculation without losing or changing entered data. Until then the Model status page says that the forecast is on its way instead of "Forecast available".

The README, the screenshots and the architecture notes describe the program as it is now, with the calorie diary, the trainer, the Goal page and personal data. In the English interface the diary shows P, F, C and Fib instead of Ukrainian letters. The small charts on the Dashboard fill their card, so each point stands above its date.

Recalculations run one at a time over all profiles. The timer that watches for a stuck run could start the next person's recalculation while a healthy one was still working; the two slowed each other, and at noon one write passed the 5-second limit, so that run had to start again. The writes of that stage now have 15 seconds.

A release starts when the standby copy of the site is stopped. The previous release began to stop that copy to save memory, and the next one refused to start because of it. A release that follows a database change may change the app again once the migrated version is serving.

## 2026-12-24

CI no longer compares the text of source and test files with a stored copy, and no longer keeps a coverage floor per file. Those checks failed on harmless edits. The tests of behaviour and one overall coverage check stay.

The code is smaller and easier to change, with the same behaviour. Unused files, functions and 57 KB of styles are gone. The storage of workouts is split by what it keeps (catalog, sets, exercises of a session, matching with the watch, load accounting), the workout service by what a person does, and the live and edit workout pages by their parts. The two largest files went from 3,876 and 1,827 lines to 956 and 913.

The pages speak one language: units, dates, errors and workout names follow the language of the interface, numbers are rounded to what a person can use, and controls on a phone are at least 44 px high. A set typed while the connection is down is sent again by itself when it returns. Saving a program that changed in another window says so instead of overwriting it. A switched-off module explains itself instead of showing an empty page, and an unknown address shows a page in the style of the site. Means of food and steps leave out today, which is not over yet; the diary asks when calories are far below what the typed macros carry; a new InBody report is refused when intracellular water is more than the total. The Goal page starts from the person's own recent weeks, and Body Map explains why its tonnage is larger than on the workout page.

A person can now download everything stored about them as one JSON file and delete the account with all its data, both on Profile → Account; deleting asks for the password and a confirmation. Food products stay in the shared catalogue without a link to the person. The accepted consent text and its time are stored in the new `UserConsent` table (additive migration `20261224230000_user_consent`), the text is now `registration-consent-v2`, and people who registered earlier can accept it on the same page. A plain privacy notice stands next to it and on the registration page; `BODYCAST_CONTACT_EMAIL` adds an address for questions.

Next.js, Better Auth and sharp are updated to versions without known vulnerabilities. The site forbids being shown inside another page, allows only the camera, and no longer names its framework. Password guessing at one account is limited over all addresses together. A server fault while a password is changed is reported as a fault instead of a wrong code.

The Goal page answers about eight times faster (from 31 to 4 seconds on 90 days) with the same numbers, because the search reads the history once instead of once per candidate plan. The page shows how far the calculation is and can stop it; leaving the Goal or Forecast page stops the work on the server, and other pages stay responsive meanwhile. The body-fat line of both charts comes with the forecast context instead of a second download of the whole history, and the parts of a page share one profile request.

The program writes to the disk only what changed. A phone packet that repeats stored data no longer rewrites the day, its samples and its workouts, and is kept as a reference to the earlier packet instead of a second copy; the audit table no longer copies packets that were stored. A repeated recalculation leaves days, shadows, energy events and accounting operations with the same values alone. Eleven indexes that repeated a unique index are dropped by the migration `20261224220000_drop_duplicate_indexes`. The app and worker containers have a memory limit and rotated logs, a release stops the previous copy of the site and removes older BodyCast images, and the site image is about 350 MB smaller.

The program now tells its owner when something breaks. Server errors are counted in the new `OperationsSignal` table, and the site sends one letter a day per problem, also when the background worker goes silent or the last good backup is older than 36 hours. Every route that answers 500 writes the kind and place of the error to the log, never its text. `scripts/ops/daily-backup.sh` makes a daily encrypted copy of the database and checks it; `docs/operations/backups.md` describes the setup. Needs the additive migration `20261224200000_operations_signal`.

Walking distance now follows the timed steps (`distance-by-steps-v1`). Phones that report one distance for the whole day no longer put walking into work hours or outside a stepper workout by clock time alone, so a work day and a stepper day stop counting the same steps twice. Past days change after the next full recalculation; the daily total distance stays the same.

A finished workout that stopped waiting for the watch is linked when the watch data arrives later, and the program asks when the times match only roughly. The Garmin history offers to link such a workout instead of adding a second entry. Two manual stepper workouts can no longer share the same time.

A workout done before the model started no longer blocks every recalculation of that profile. After five failed attempts the recalculation waits for the next scheduled time instead of repeating every hour. A workout entered by date alone counts on that date, not on the day it was typed in.

A person can now have a trainer. The trainer switches on "I am a trainer" in the profile, gives a one-time code, and after the trainee agrees sees that person's workouts and nutrition on the new Trainees pages, read-only. Either side can disconnect at any time. The change needs the additive migration `20261224180000_trainer_access`.

Personal calibration moves to `personalization-calibration-v2`. It uses every day with complete inputs, including days after an unknown interval, carries weight corrections forward so a wrong starting weight is not explained by a calorie offset, and accepts a fit only when rolling two-week forecasts of held-out days beat the uncalibrated parameters. A rejected fit now returns to the offset the episode started with instead of the last accepted one. Episode initialization still uses v1.

The weight forecast moves to `experimental-forecast-v3`. It starts from a smoothed morning weight, compares a morning reading with the end of the previous day, estimates food in the gut, keeps the same resting burn in the history and in the forecast, and uses the person's own energy per workout minute. The interval now includes reading, start and burn errors. The forecast page accepts calories by periods and for weekends and shows the plan next to the actual intake.

A phone sync that repeats stored data no longer marks the saved model as stale, and the scheduled recalculation runs at local midnight and local noon.

## 2026-12-10

Stage 5 injects the historical energy mass resolver through src/lib/model-episode-composition.ts, preserving the as-of model fallback in composed application flows and removing the model episodes to Training import cycle.
