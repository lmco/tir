---
status: accepted
date: 2026-12-22
decision-makers: Mark Rivera
---

# Inherited roles are worked out when they are read, not stored

## Context and Problem Statement

ADR 0006 lets a boundary or company take roles from the company above it and
defines a user's effective role there. It requires that an inherited role
exists only while the membership it comes from and every option on the way
are in place, and it leaves open how TIR arrives at that role. Today a role
exists only as a row in one of two member tables, one row for each user on
each boundary or company. The permission check returns the role id from that
row, and 31 route files under `server/api` read the member tables themselves,
to decide access, to list what a user can see or to pick who is told about a
boundary. Should an inherited role be a stored row that TIR keeps in step
with its source, or should it be worked out from the memberships and options
each time it is read?

## Decision Drivers

- An inherited role must not outlast the membership or the option it comes
  from (ADR 0006).
- When a code path is missed, now or in a later change, the result should be
  less access and not more.
- A member's own role on a boundary has to survive the option being turned
  on and off, and a boundary keeps its one Owner.
- Lists, the dashboard and the company rollup (lmco/tir#232) need the
  boundaries a user can reach in one query, not one lookup for each boundary.
- Company roles will change at sign-in when they come from LDAP groups,
  which ADR 0008 is to cover, and a sign-in has to stay cheap.
- It should be possible to say who could reach a boundary on a given day.
- The amount of existing code that has to change.

## Considered Options

- Work the effective role out on read, in one place, from the memberships
  and the options.
- Store inherited roles as rows in the member tables, marked with their
  source, written and removed when a membership or an option changes.
- Store inherited roles in a table of their own, maintained on the same
  changes.

## Decision Outcome

Chosen option: "Work the effective role out on read, in one place, from the
memberships and the options", because a role that is never stored cannot
outlast its source, a read of the member tables that is missed answers as if
the option were off, and a sign-in that changes a company role writes
nothing below that company.

The member tables keep holding only roles given directly, by hand or by
the Propagate action of ADR 0006. An inherited role is never written to them
or anywhere else. Each boundary and company gains the option from ADR 0006
and nothing more.

One place works the effective role out, and it answers three questions.

- The role of one user on one boundary or company, for the permission check
  on a request.
- The roles of one user on many boundaries or companies at once, for the
  routes that list what a user can reach, the rollup among them.
- The users who hold a role on one boundary or company, with the company
  each inherited role comes from, for the member list and for who receives a
  boundary's alerts.

The permission check returns the effective role in the fields that carry
the role today, so a route that compares those fields follows it. ADR 0006
keeps changing the Owner and deleting for the Owner or an Admin. The routes
for those accept a Co-owner today, and lmco/tir#263 and lmco/tir#264 change
that first. Once they accept only the Owner or an Admin, an inherited role,
which is never Owner, cannot pass them. Every other read of the member
tables that decides access, picks what to list or picks who is told goes
through it. A route that changes the memberships themselves, adding, editing
or removing a member and applying the Owner rules, keeps reading the tables.

### Consequences

- Good, because there is no stored copy to fall out of step, so removing a
  member from a company or turning an option off cannot leave an inherited
  role behind.
- Good, because a read of the member tables that is missed fails toward
  less access. It answers as it does today.
- Good, because adding, changing or removing a company member stays one
  write, at sign-in included.
- Good, because the schema change is one option on each boundary and
  company, and the member tables keep one row for each user.
- Good, because a route that takes the role from the permission check
  follows the effective role with no change of its own.
- Bad, because that holds for changing the Owner and deleting only after
  lmco/tir#263 and lmco/tir#264. Until then an inherited Co-owner would pass
  those routes, so this cannot be built before them.
- Bad, because the 31 route files that read the member tables have to be
  reviewed one by one and most of them moved to that one place.
- Bad, because later code that reads the member tables directly misses
  inherited roles, and nothing in the design itself prevents that.
- Bad, because each request about a boundary reads the chain above it, and a
  list reads the chains above everything it lists.
- Bad, because an inherited role is written nowhere, so nothing records a
  user gaining or losing one. Who could reach a boundary on a given day
  cannot be read from a record of the role.

### Confirmation

The acceptance criteria of lmco/tir#222 and lmco/tir#224 confirm this
decision, among them that a chain of three companies resolves in one request
without a query for each level and boundary.

## Pros and Cons of the Options

### Work the effective role out on read

- Good, because liveness needs no code. There is nothing to remove when a
  source goes away.
- Good, because a read of the member tables that is missed hides access and
  does not grant it.
- Good, because sign-in and member changes write what they write today.
- Bad, because every read that decides access has to be moved, and stays a
  rule that later code has to follow.
- Bad, because reads cost more, most of all the lists.
- Bad, because nothing records an inherited role being gained or lost.

### Store inherited roles as rows in the member tables

- Good, because inherited members are in the tables that the 31 route files
  and the list queries already read.
- Good, because reads cost what they cost today, and the rollup joins one
  table.
- Good, because each inherited role given or taken away can be an audit
  entry on the boundary.
- Bad, because every write that changes a source has to rewrite rows below
  it: adding, changing or removing a company member, each option change over
  everything under that link, deleting or merging a user, and each sign-in
  that changes a role from an LDAP group.
- Bad, because a write path that is missed leaves access in place after its
  source is gone.
- Bad, because a user can hold their own role and an inherited one on the
  same boundary, so the one row for each user becomes several with a source
  on each, and every existing read has to pick the strongest.
- Bad, because the Owner rules and the member list have to tell the rows
  apart, so those reads change after all.

### Store inherited roles in a table of their own

- Good, because the member tables and the rules on them stay as they are.
- Good, because lists and the rollup can join a table, and each change to it
  can be an audit entry.
- Bad, because it carries the same writes on every change to a source, and
  the same access left behind when one is missed.
- Bad, because the 31 route files still have to be moved, to read both
  tables.

## More Information

Follows ADR 0006 and merges before lmco/tir#222 starts. The names and
signatures, the query and the list of routes are in lmco/tir#222 and
lmco/tir#224.
