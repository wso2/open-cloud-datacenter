# 0001. Record architecture decisions as ADRs

- Status: Accepted
- Date: 2026-12-19
- Issue: #394

## Context

[`docs/decisions.md`](../decisions.md) lists settled decisions, one paragraph
each. It works as a summary, but a paragraph has no room for the constraints
behind a decision, the options weighed, or what the decision costs. Those are
what people need when they question a decision months later, often while
fixing something that the decision explains.

## Decision

New architecture decisions are recorded as short Markdown files in
`docs/adr/`, numbered in order, using the template in
[`README.md`](README.md). `decisions.md` keeps its existing entries (1–13) and
points here for new ones.

## Consequences

- Each decision has one place for its reasoning and rejected alternatives.
- A changed decision gets a new ADR that supersedes the old one, so the
  history stays readable.
- Writing one is a small, deliberate step in the PR that makes the change.
- There are now two places to look for decisions until the older entries are
  moved, if they ever are.

## Alternatives considered

- **Keep adding entries to `decisions.md`.** Cheapest, but it keeps the
  one-paragraph limit, and one growing file is harder to review and link.
- **Move entries 1–13 into ADRs now.** Doable later; rewriting them without
  their original context would add little, so they stay as written.
