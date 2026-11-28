---
trigger: model_decision
description: Proactive UI self-audit rule for Antigravity Bot frontend edits
---

# Proactive UI Self-Audit Rule

Whenever you modify any file under `web/src/**`:

1. **Run Fast Contracts & Build**:
   - Execute `npm test` (including `web/test/ui-guardrails.test.tsx`) to verify CSS token coverage, icon sanitization/fallback, state isolation, and component contracts.
   - Execute `npm run build` so `web/dist` and `server/dist` compile cleanly.

2. **Run Headless Chrome Visual & Computed-Style Audit**:
   - Execute `npm run audit:ui` (which checks WCAG contrast >= 4.5:1, collapsed sidebar overflow/overlap, bot-switch style bleed, icon rendering, and console errors across all Antigravity themes and desktop/mobile viewports).
   - Fix any reported audit failures before finishing.

3. **Visually Inspect Screenshots**:
   - Inspect the generated screenshots in `.ui-audit/*.png` (especially `desktop-expanded-onyx.png`, `desktop-collapsed-onyx.png`, `desktop-modal-onyx.png`, `desktop-settings-onyx.png`, and `mobile-chat-onyx.png`) using `read_file` to verify visual polish before reporting completion to the user.
