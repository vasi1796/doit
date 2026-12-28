---
paths:
  - "api/**"
---

# API review

- For task updates, compare the REST and sync handlers. Check omitted,
  cleared and malformed fields before dispatching a command.
- Exercise ownership checks with another user's ID, including references
  such as a target list. Keep validation and authorisation ahead of writes.
- Trace an event from the aggregate through the outbox and projection.
  Check rollback on failure and replay after duplicate delivery.
- For integration tests, follow the disposable database setup in AGENTS.md.
  The suites truncate shared tables and must run serially.
