---
name: bodycast-browser-qa
description: Use when verifying a BodyCast UI change in a real browser on localhost. Covers the 360, 390, 768, and 1280 px pass, screenshots, and the checks that count as acceptance.
metadata:
  short-description: Browser acceptance checks for BodyCast UI changes
---

# BodyCast browser QA

Use this skill to accept any visual or interaction change. TypeScript and unit tests are not UI acceptance.

## Environment rules

- Run the app only in the local Docker container (`bodycast-local-app`) on `http://localhost:3000`.
- Use only isolated local `*_test` databases. Never point QA at production PostgreSQL.
- Sign in only with a test account created for this local database, or with credentials the owner supplied for it in chat. Do not guess credentials and do not reuse a production password.

## Viewport pass

Check each changed screen at 360, 390, 768, and 1280 px:

1. Layout: no horizontal scroll, no clipped controls, sensible wrapping.
2. Touch targets: at least 44 px on touch widths.
3. Labels and localization: Ukrainian copy shows with no truncated key text.
4. Contrast and focus: visible focus ring, readable secondary text.
5. Loading, error, and empty states each render.
6. Reduced motion respected for any animation.

## Screenshots

Save to `.docker-local/screenshots/<change-name>/<screen>-<width>.png` inside the worktree. Use `deviceScaleFactor: 2` for screenshots a person will review, and report the path of every file in the final report.

## Reporting

For each screen, state the viewports checked, what was observed, and any issue with its screenshot path. If a page cannot be reached (for example a sign-in wall), say so and stop that check. Do not mark it passed.
