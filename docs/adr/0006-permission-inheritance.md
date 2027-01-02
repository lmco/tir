---
status: accepted
date: 2026-12-22
decision-makers: Mark Rivera
---

# Boundaries and companies opt in to roles from the company above

## Context and Problem Statement

A member holds a role on a company or on a boundary, and the two are separate.
A role on a boundary comes only from a membership on that boundary, a role on
a company only from a membership on that company, and neither implies the
other. Companies nest, every boundary belongs to one company, and both kinds
of member use the same four roles: Owner, Co-owner, Editor and Reviewer.
Giving one person access to a whole company means adding them to every
boundary and every child company by hand, and again each time a boundary is
created. Removing them means finding every one of those memberships. How does
a role held on a company reach the boundaries and companies below it, who
decides that it does, and what does it become when it arrives?

## Decision Drivers

- An upgrade must not give any user access they did not have before it.
- Removing a member from a company has to end the roles they inherited from
  it, on every boundary, without a second step.
- Each boundary and company decides for itself whether to take the roles of
  the company directly above it, as that company has them, the ones that
  company inherits included. No role may be inherited by a boundary or
  company that has not chosen to take roles from above.
- A boundary or company has one Owner. Opting in must not be able to cost it
  that Owner or its existence.
- Some companies want the opposite of a live link: a role written once on
  everything below, by someone who may already add members there, with each
  boundary free to diverge afterwards.
- Company roles will also be granted by LDAP group membership, which ADR
  0008 covers, so whatever carries a company role downward has to follow
  a role that is given and taken away without anyone editing the company's
  members.

## Considered Options

- Company roles always apply to everything below, with no option.
- An option on the company that pushes its roles down to its boundaries.
- An option on each boundary and company that takes roles from the company
  above, with a separate one-time copy.
- The one-time copy only.
- The option only, with no one-time copy.

## Decision Outcome

Chosen option: "An option on each boundary and company that takes roles from
the company above, with a separate one-time copy", because each
boundary and company decides whether to take the roles of the company
directly above it, no one gains access until someone turns the option on,
and an inherited role ends with the membership it came from.

There are two mechanisms. Inherit is a live link. Propagate is a one-time
copy.

### Inherit

A boundary has an option to inherit roles from its company. A company has the
same option toward its parent company. The option is off for every boundary
and company that exists at the upgrade and for every one created after it. It
is turned on and off by an Owner or Co-owner of the boundary or company that
carries it, or by an Admin where an Admin can edit that boundary or company
today. The Admin role is TIR-wide and is not a role on a boundary or company.
Each change of the option is written to the audit record (ADR 0005). The
option has no effect on a company with no parent.

A user's effective role on a boundary is the strongest of their own role on
the boundary and the roles that reach them from the companies the boundary
inherits from. Those are its company when the boundary has the option on,
then that company's parent when the company has the option on, and so on
upward, ending at the first link that has the option off. A role reaches the
boundary as it is held on the company, except Owner, which arrives as
Co-owner. A user's effective role on a company is defined the same way,
starting from the company. A company role held by an Admin is not inherited
by anything below, and Propagate does not copy it (ADR 0009).

A boundary or company has one Owner. Only the Owner gives that role to
someone else, or an Admin changes it, and only the Owner or an Admin deletes
the boundary or company. An inherited role is never Owner, so no one takes
the Owner role or deletes through inheritance. In everything else an
inherited role is the same as one held directly, managing members included.

Inheritance is live. An inherited role exists while the membership it comes
from and every option on the way to it are in place, and no longer. Adding a
member to a company, removing one, changing their role or changing an option
shows on everything below from the next request, with no other step. The
effective role counts wherever TIR decides what a user may see or do on a
boundary or company, and who is told about it. An inherited member receives
a boundary's alerts as a member added directly does. How TIR arrives at the
effective role is decided in ADR 0007.

Inheritance only adds. A member's own role on the boundary that is weaker
than the inherited role stays as it is and has no effect while the stronger
role is inherited. Nothing on a boundary refuses one person the role they
inherit. The way to keep a company member out of a boundary is to turn the
option off. That ends every inherited role. A membership that an inherited
Co-owner added while the option was on is an ordinary one, and it stays until
someone removes it.

An inherited role is changed only at the company it comes from. It cannot be
edited or removed on the boundary or company that inherits it.

### Propagate

From a member of a company, Propagate writes that member's role as ordinary
memberships onto the company's boundaries, its child companies and their
boundaries, all the way down.

- It writes only where the person running it can manage members: Owner or
  Co-owner of that boundary or company, inherited or not, or an Admin.
  Every other target is skipped and is not an error.
- It never lowers a role. A target where the member already holds an equal
  or stronger role of their own is skipped. A role they only inherit there
  does not count.
- It never writes Owner. A company Owner is written as Co-owner, so no
  boundary or company below changes its Owner.
- A preview shows what a run would do, and nothing is written before the
  user confirms. A result shows what it did.
- The run is written to the audit record.

Propagate is a bulk form of adding a member by hand, and it gives the person
running it no right they lack. Run by an Admin it reaches the whole
tree. Run by a company Owner it reaches the boundaries and companies below
that have opted in to that company's roles, and any others where that person
is Owner or Co-owner, and skips the rest.

A membership it writes is the same as one added by hand. A boundary created
later is not covered, and removing the member from the company does not
remove what was written.

### Consequences

- Good, because the upgrade gives no one access they did not have. Every
  option starts off.
- Good, because removing a member from a company ends what they inherited on
  the next request, on every boundary, with no second step.
- Good, because a boundary created under a company needs one option turned on
  and no members added.
- Good, because a company role granted through an LDAP group is inherited
  like any other and ends when that company role does. When a change in the
  group removes the role is left to ADR 0008.
- Good, because opting in cannot cost a boundary or company its Owner or its
  existence. No inherited role is Owner, and only an Owner or an Admin
  changes the Owner or deletes.
- Bad, because every place that decides access or picks what to list from a
  member's role has to honour the effective role, and one that is missed
  answers as if the option were off.
- Bad, because a boundary with the option on cannot keep out one member of
  the company above, or hold them to a weaker role.
- Bad, because an inherited Co-owner can add members, themselves included,
  and those memberships stay after the option is turned off until someone
  removes them.
- Bad, because Propagate run by a company Owner skips every boundary and
  company that has not opted in and that they do not own or co-own. An
  Admin reaches those.
- Bad, because a Co-owner loses two things TIR allows today, giving the Owner
  role and deleting, whether or not inheritance is in use.
- Bad, because a member of a company receives the alerts of every boundary
  that inherits from that company, whether or not they work on it. Turning
  alerts off for one boundary is lmco/tir#271.
- Bad, because who can reach a boundary can no longer be read from the
  boundary alone. It depends on the option at each link above it and on the
  members of each company those links lead to.
- Bad, because taking a company's roles means taking the ones it inherits
  as well. A company that turns its option on widens every boundary and
  company below that already inherits from it, and the people who run those
  take no part in that later choice.
- Bad, because Propagate has no undo. A membership it writes is an ordinary
  one, so reversing a run is done by hand, target by target, from the run's
  result or its audit entry.
- Neutral, because Inherit and Propagate can both be used on one boundary. A
  propagated role stays after the option is turned off.

### Confirmation

The acceptance criteria of lmco/tir#221 confirm this decision, through
lmco/tir#222 for a boundary, lmco/tir#224 for a company and lmco/tir#223 for
Propagate.

## Pros and Cons of the Options

### Company roles always apply to everything below

- Good, because there is nothing to configure and no option to explain.
- Bad, because every existing deployment widens on upgrade. Each company
  member gains a role on each boundary below without anyone choosing it.
- Bad, because a boundary has no way to stay closed to the company above.

### An option on the company that pushes its roles down

- Good, because one switch covers every boundary of the company, those
  created later included.
- Bad, because an Owner or Co-owner of a company can open boundaries they
  have no role on by turning it on.
- Bad, because one boundary cannot stay out without a second, opposite
  option on the boundary.

### An option on each boundary and company, with a one-time copy

- Good, because the people who run the boundary or company decide, one link
  at a time.
- Good, because a change at the company shows on everything that inherits
  from it, with nothing to repeat lower down.
- Good, because a company that wants explicit roles that diverge has the
  copy.
- Bad, because each boundary and child company has to be opted in.

### The one-time copy only

- Good, because it adds no new rule to the permission check.
- Bad, because a boundary created later is not covered.
- Bad, because removing a member from the company leaves every copy in
  place.

### The option only, with no one-time copy

- Good, because there is one mechanism to build and explain.
- Bad, because a company that wants to hand out roles once and let each
  boundary diverge still adds each member by hand.

## More Information

Implemented under lmco/tir#221, and merges before lmco/tir#222 starts. TIR
today lets a Co-owner give the Owner role and delete. Closing that is
lmco/tir#264 and lmco/tir#263, and both land before lmco/tir#222. How the
effective role is worked out, and whether any of it is stored, is decided in
ADR 0007, which also merges before lmco/tir#222 starts. ADR 0008 covers
company and boundary roles granted by LDAP groups. The
company rollup (lmco/tir#232) counts a boundary for a viewer by the effective
role defined here. Letting a member stop a boundary's alerts is lmco/tir#271.
A way to refuse one person on an inheriting boundary is not part of this
decision. No screen in TIR moves a boundary or company under another company,
though the edit endpoints accept a new parent. lmco/tir#275 has them refuse
that before lmco/tir#222 is built. What the option does on a move is decided
when a move is offered (lmco/tir#274).
