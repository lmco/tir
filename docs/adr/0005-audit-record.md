---
status: accepted
date: 2026-11-30
decision-makers: Mark Rivera
---

# Audit entries are table rows written with the change they record

## Context and Problem Statement

ADR 0001, ADR 0002 and ADR 0003 each rely on an audit entry. Every attach and
removal of an Identity writes one that names who made it and on which account,
a merge is audit-logged, and the placeholder reset lists the edits made to an
account since it was bound. TIR has nothing that can serve as that entry. Its
one logger carries security events, operational errors and debug output in the
same stream. A line is written after the change it describes has been saved
and outside any transaction, whether a line is kept depends on the level set
for each log output, and the application never reads the stream back. What is
an audit entry in TIR, where does it live, and what happens when one cannot be
written?

## Decision Drivers

- The reset in ADR 0003 has to read back the entries about an account from a
  point in time, and the recovery it leaves to the audit log needs the entries
  an account made.
- Apart from a session starting or ending, an audited change must not exist
  without its entry, and an entry must not exist without its change.
- An entry has to read correctly after the account it names is deleted or its
  email changes.
- A migration may have to write entries, as the Phase 1 migration might for
  the accounts it leaves with no Identity (ADR 0003), and a migration cannot
  call server code.
- Deployments differ on whether TIR should stop or keep running when an entry
  cannot be written, and a code change for each deployment is not workable.
- Admins are among the people whose actions are recorded, so what governs the
  record should not be theirs to change from inside the application.
- A caller who cannot sign in must not be able to grow the record at will.

## Considered Options

- Keep the general logger, with a reserved service name for audit lines.
- An audit table written with each change, copied to a separate log stream,
  with the failure behaviour set by the deployment.
- The same table, with the failure behaviour fixed in code.
- The same table, with the actor carried implicitly for the length of a
  request.
- The same table, with refused logins stored in it from the start.

## Decision Outcome

Chosen option: "An audit table written with each change, copied to a separate
log stream, with the failure behaviour set by the deployment", because it
saves a change and its entry in one transaction, lets the application read the
entries back, and lets a deployment choose its own answer to a failed write
without a code change.

One table is the audit record, and a row in it is what ADR 0001, ADR 0002 and
ADR 0003 mean by an audit entry. It is read by target account and time, and by
actor and time. An entry about something that belongs to an account, such as
an Identity, is found by that account, and an entry that concerns two
accounts, as a merge does, is found by either. Who made a change and which
account it was made on are recorded separately, also when they are the same
person. Each is stored as an id with the label it had at the time and with no
foreign key, so an entry outlives the accounts it names. Times are written by
the server as text in UTC, so they sort and compare as text on SQLite and on
Postgres. A migration that cannot call the helper inserts its own rows, and
they read as system events.

A change, in this ADR, is a write that has an event in the catalog, other than
a session starting or ending. An entry that records a change is written on the
transaction that writes the change, and commits or rolls back with it. Under
the lockout guard that is the change's own transaction and not the one that
holds the lock. When it records a change, the helper that writes entries opens
no connection of its own.

The actor is the session user and is never taken from the request body or
query. A successful login has no session yet, so its actor is the User the
login resolved, and a refused login has no actor. A system event passes a
system marker in place of a user, and that includes a change a login applies
on its own, such as a role change from a provider's group mappings.

Events are declared in code, in one catalog. An event's name says what was
attempted, and its outcome carries the result. Each event declares for each
outcome whether it is stored in the table. Nothing in the application turns an
event off.

Every event the helper writes is also written to a log stream that is separate
from the general logger, and an event that is not stored is written only
there. That stream always reaches standard output and is not subject to the
level settings of the general logger. A refused login is not stored for now,
because a caller who cannot sign in can produce one at will.

The record is append-only as far as the application goes. Nothing in TIR
updates or deletes an entry. The database does not enforce this.

What happens when an entry cannot be written is a deployment setting, read
once at start and not changeable from inside the application. It has two
values, and `strict` is the default.

- `strict` refuses an action when its entry cannot be written, a successful
  login included.
- `available` still refuses a change when its entry cannot be written. It lets
  a login proceed only when the login's own entry is the only one it has to
  write, and writes that lost entry to the log stream. A login that also
  applies a change with an entry of its own, such as creating an account,
  binding a placeholder or changing a role through group mappings, is refused
  with that change. What a login stores without an entry, such as the claims
  ADR 0001 refreshes on an Identity, does not count.

A refused login, a session ending and application start are never refused, and
are written on a best-effort basis under both values. None of them is a
change.

The source address in an entry is the address of the socket peer unless the
deployment sets a trusted proxy depth. An entry and a log line never hold a
password, a password hash, a client secret, a bind password or a session id.
An external key that the reset in ADR 0003 has to name is stored.

### Consequences

- Good, because a change and its entry commit or roll back together.
- Good, because the reset in ADR 0003 can list the edits made since a bind
  with one query on the table.
- Good, because an Admin cannot lower a level or flip a switch to stop events
  from being recorded.
- Bad, because every route that records a change has to run that change in a
  transaction, and several, the user edit among them, do not today.
- Bad, because a session is outside that guarantee. Under `available` one can
  start with its entry only in the log stream, and under both values a logout
  ends one whether or not its entry is written.
- Bad, because under `strict` a fault in the audit write stops every login, an
  Admin's included, until the fault is repaired at the database or TIR is
  restarted under `available`.
- Bad, because under `available` a login that creates an account, binds a
  placeholder or changes a role is still refused while the fault lasts.
- Bad, because a refused login has no durable copy inside TIR. It is kept only
  by whatever collects the log stream.
- Bad, because append-only holds only against the application. Someone with
  access to the database can change or remove an entry.
- Bad, because nothing removes entries, so the table grows for as long as TIR
  runs.
- Bad, because a deployment behind a proxy records the proxy's address until
  the trusted depth is set.
- Neutral, because audit lines appear on standard output whatever level the
  general logger's console output is set to.

### Confirmation

The acceptance criteria of lmco/tir#61 confirm this decision.

## Pros and Cons of the Options

### Keep the general logger with a reserved service name

- Good, because it needs no schema and no new code path.
- Bad, because a line is written after the change and outside its
  transaction, so the two can come apart.
- Bad, because the application cannot query it, so the reset in ADR 0003 has
  nothing to read.
- Bad, because whether a line is kept depends on log level settings.

### An audit table written with each change, with a deployment failure setting

- Good, because the entry shares the change's commit.
- Good, because the entries are queryable by account and time.
- Good, because one build serves a deployment that must stop on a failed
  write and one that must not shut every account out while the fault lasts.
- Bad, because routes without a transaction need one before they can be
  converted.

### The same table with the failure behaviour fixed in code

- Good, because there is one behaviour to test and document.
- Bad, because a deployment that needs the other behaviour would have to
  carry a code change.

### The same table with the actor carried implicitly

- Good, because call sites pass nothing.
- Bad, because work that runs outside the request, such as an import job,
  loses the actor without any error.

### The same table with refused logins stored from the start

- Good, because every event is in one place.
- Bad, because a caller who cannot sign in can then add rows as fast as it can
  send requests, and under `strict` a full database stops every audited
  action.

## More Information

Supports ADR 0001 (multi-identity login), ADR 0002 (user-merge) and ADR 0003
(placeholder identities), and merges before the first Phase 1 pull request.
Implemented in lmco/tir#61. The names of the deployment settings, the column
list and the helper's signature are in that issue. Converting the remaining
events, storing refused logins once something bounds them, retention with
database enforcement of append-only, and forwarding entries off the host are
separate issues.
