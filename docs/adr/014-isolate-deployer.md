# ADR-014 — Isolate the deployment worker

## Status

Proposed

## Context

The public webhook currently has Docker access and a writable checkout.
Operators need the existing signed GitHub webhook and optional deployments
described in ADR-013.

## Decision

Keep the public endpoint in a non-root receiver. Give a private worker sole
access to Docker and the checkout. A connection to a dedicated Unix socket
requests one fixed deployment of main. The worker reads no request data.
Separate the networks and restrict service credentials.

## Alternatives considered

Keeping one process is simpler but exposes Docker to a compromised receiver.
Polling Git removes the webhook but changes deployment timing and operator feedback.

## Consequences

A compromised receiver can still request rebuilds. The worker and trusted main
branch remain privileged. This adds one container and a socket volume, with no
changes to other repositories.

## Implementation notes

Recreate the stack once on the host to apply the split. Keep data volumes.
If the worker fails, use manual deployment with the webhook disabled.
