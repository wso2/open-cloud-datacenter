# Architecture decision records

One file per significant decision: what we decided, why, what else we
considered, and what it costs. When someone later asks "why is it like this?",
the answer is here.

Decisions made before this folder existed are in
[`../decisions.md`](../decisions.md) (entries 1–13). They stay there; new
decisions go here.

## When to write one

Write an ADR when a choice:

- is hard or expensive to reverse (a data model, a protocol, a dependency);
- rejects an option someone will reasonably propose again;
- works around a behaviour of Harvester, Rancher, KubeOVN or another
  component, so the workaround doesn't look like a mistake later; or
- changes what deployments must provide.

Skip it for choices that the code or a commit message already explains well.

## How

1. Copy the template below to `NNNN-short-title.md`, using the next free number.
2. Keep it short: a reviewer should read it in five minutes.
3. Open it in the same PR as the change it explains, or just before.
4. Add it to the index below.

ADRs are not rewritten when things change. To change a decision, write a new
ADR, set the old one's status to `Superseded by NNNN`, and link both ways.

## Template

```markdown
# NNNN. Title in sentence case

- Status: Proposed | Accepted | Superseded by NNNN
- Date: YYYY-MM-DD
- Issue: #NNN

## Context

What forces the decision: the problem, the constraints, the facts that matter.

## Decision

What we do, stated plainly.

## Consequences

What gets easier, what gets harder, what we now have to remember.

## Alternatives considered

Each option we rejected, and why.
```

## Index

| ADR | Decision | Status |
|---|---|---|
| [0001](0001-record-architecture-decisions.md) | Record architecture decisions as ADRs | Accepted |
| [0002](0002-let-cdi-read-vm-images.md) | Let CDI read the images dc-api clones VM disks from | Accepted |
| [0003](0003-dc-api-owns-the-vm-image-catalog.md) | dc-api owns the VM image catalog; only platform admins change it | Accepted |
