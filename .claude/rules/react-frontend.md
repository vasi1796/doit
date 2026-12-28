---
paths:
  - "web/**"
---

# Web review

- For a task edit, check the local result offline, the queued operation
  and the result after a remote update arrives. Exercise a live query
  refresh while a draft is open.
- For sync changes, check an existing cache and a fresh device. Test
  duplicate delivery, a failed page and a sync request during an active pull.
- For controls, check keyboard focus, accessible names and touch behaviour
  on desktop and mobile WebKit. Use the functional, accessibility and
  visual suites in `web/e2e/` and inspect any changed baselines.
