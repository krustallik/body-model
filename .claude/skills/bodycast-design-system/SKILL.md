---
name: bodycast-design-system
description: Use when changing BodyCast product UI, layout, components, data presentation, or the Body Map. Points to the canonical design system skill and adds only project-local routing.
metadata:
  short-description: Project entry point to the canonical BodyCast design system
---

# BodyCast design system (project entry point)

This file does not restate design rules. The authoritative rules live in the canonical skill:

- `.agents/skills/bodycast-design-system/SKILL.md`

Read that file before any UI change and follow it exactly. If it conflicts with anything written here, the canonical skill wins.

## Project routing

- Visual tokens: `src/app/globals.css`.
- Reuse shared components (`AppNav`, `HelpTip`, existing inputs, buttons, and dialogs) before creating primitives.
- Generic design skills may supplement hierarchy, accessibility, and performance. They never override the canonical BodyCast design system.
- For visual acceptance, verify in a real browser at 360, 390, 768, and 1280 px with the `bodycast-browser-qa` skill (`.claude/skills/bodycast-browser-qa/SKILL.md`). TypeScript or unit tests alone are not UI acceptance.
- State CURRENT, APPROVED, PROPOSED, or UNKNOWN before changing any design contract.
