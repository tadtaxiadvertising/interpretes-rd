# Public recruitment landing — release readiness

Scope: anonymous home `/` and `/postular`, plus private aggregate selection metrics. This is a release checklist, not deployment authorization.

## Integrated evidence

| PR | Verified scope |
| --- | --- |
| #1711 | Public landing redesign and supplied historical figures |
| #1714 | Mobile overflow, browser navigation, reduced motion |
| #1716 | Visible labels, autofill, current stage and duplicate-submit regression |
| #1719 | Canonical URLs, robots, sitemap and public metadata |
| #1722 | Lightweight OPI/VRI visual hero, 320px browser check |
| #1723 | Private aggregate cohort metrics and authorization tests |
| #1725 | Public landing laboratory performance |

PR #1725, workflow [49312187371](https://github.com/tadtaxiadvertising/interpretes-rd/actions/runs/49312187371): 5933 unit tests passed, 15 skipped; 34 Chromium tests passed. Head 681df5f23daf208cb65ff2eeda0438e23137b52d. These are PR results, not a production smoke test.

| Metric | Home | Application |
| --- | ---: | ---: |
| TTFB (ms) | 21.1 | 5.8 |
| FCP (ms) | 84 | 68 |
| LCP (ms) | 84 | 68 |
| CLS | 0 | 0 |
| Encoded JS bytes | 168241 | 168241 |
| Encoded CSS bytes | 27906 | 27906 |
| Encoded image bytes | 834 | 834 |
| External resource entries | 0 | 0 |

These measurements were from an isolated local Chromium run, not throttled field results. Revised regression budgets: JS 256 KiB, CSS 64 KiB, images 256 KiB. Image budget intentionally reserves room for approved future local photography. No wall-clock CI timing gate; no INP or production field claim.

## Release gates

- [ ] Confirm all checks on the actual release SHA, including post-merge CI.
- [ ] Review actual screenshots at 320, 390, 768 and 1440px in both appearances, plus keyboard navigation and reduced motion. Automated Chromium checks do not replace visual review or cross-browser testing.
- [ ] Confirm supplied historical marketing figures with the business owner; do not present them as current portal totals. Verify monthly payment conditions.
- [ ] Verify rights and quality for any professional photo, optimize local WebP and rerun budgets. Existing vector hero is functional without photos.
- [ ] Verify approved test environment, candidate invitation delivery, account recovery, induction and roleplay with isolated synthetic accounts. Never use production for automated mutation tests.
- [ ] Verify authorized administrator sees real cohort aggregates and non-admin access is denied. No visitor conversion rate is available without a reliable denominator.
- [ ] Explicitly obtain release authorization; respect deployment freeze in AGENTS.md and deployment workflows.
- [ ] After an authorized deployment, perform read-only production smoke checks and verify release SHA, HTTPS, public routes, robots/sitemap, and noindex on access pages. Verify deployment status and field performance separately.
- [ ] Submit verified sitemap to search console only when production release is confirmed and authorized.

Never treat this checklist, a PR merge or local lab metrics as approval to activate production.
