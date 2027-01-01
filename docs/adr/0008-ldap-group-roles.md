---
status: accepted
date: 2027-01-01
decision-makers: Mark Rivera
---

# LDAP groups grant company and boundary roles while the directory confirms them

## Context and Problem Statement

A member holds a role on a company or a boundary because someone in TIR gave
it to them, one person at a time. Organizations that already manage access
through directory groups repeat that work by hand, and repeat it again when a
person moves or leaves. An LDAP provider can map a group today, but only to
the Admin or User role of the account. On a provider that has such mappings,
a person in none of the mapped groups is refused at sign-in (ADR 0001). Each
sign-in already records on the Identity the groups the directory reports for
that person, and ADR 0001 kept them so that roles on companies and boundaries
could build on them later. ADR 0006 lets a company role reach the boundaries
and companies below it and leaves to this ADR when a change in a group takes
a role away. Which roles can a group give, when does a person gain and lose
them, how long can a role outlast its group, and what happens to the roles
people were given by hand?

## Decision Drivers

- Access that is already managed in the directory should not have to be
  repeated by hand in TIR.
- Leaving a group has to end the role it gave, without anyone in TIR acting.
- A role must not outlast its group by more than a known time, however the
  person reaches TIR: a new sign-in, a session that is still open or an API
  token, which can be valid for a year.
- A role given by hand must not be changed or removed by a mapping or by
  what the directory reports.
- The upgrade alone, before an Admin maps a group to a company or boundary,
  must not change what anyone can reach or who can sign in.
- A boundary or company has one Owner (ADR 0006). A mapping, or a mistake in
  one, must not be able to change or remove that Owner.
- A mapping applies to everyone in a group. The roles a wrong one gives
  have to end when it is corrected.
- A directory that cannot be reached must not stop the people whose roles
  were given by hand, and a sign-in has to stay cheap (ADR 0007).
- It should be possible to say why a person holds a role.

## Considered Options

- Roles follow the groups reported at sign-in only.
- Roles follow the groups reported at sign-in, and the groups are read again
  when that answer is older than a limit.
- Roles follow the groups reported at sign-in and lapse after a limit until
  the person signs in again.
- Roles follow the groups reported at sign-in, and an API token never uses
  them.
- Roles are given at sign-in and never taken away.
- The directory is asked on each request.
- Groups map to company roles only, and inheritance carries them to
  boundaries.

## Decision Outcome

Chosen option: "Roles follow the groups reported at sign-in, and the groups
are read again when that answer is older than a limit", because leaving a
group ends the role with no one in TIR acting, no session or API token keeps
a role longer than the limit, and the directory is not asked on every
request.

This round covers LDAP providers only. OIDC and OAuth providers keep the
mappings they have.

### Mappings

An Admin maps a group of an LDAP provider to a role on one company or one
boundary. The role is Co-owner, Editor or Reviewer. A mapping never gives
Owner. Only an Admin manages mappings, and each mapping added, changed or
removed is written to the audit record (ADR 0005).

The mappings to the Admin and User role stay and work as ADR 0001 describes.
A mapping to a company or boundary admits no one and refuses no one. The
mappings a provider has at the upgrade give the same answer after it. Where
ADR 0001 speaks of a provider with group mappings, it means these mappings to
Admin and User.

A group matches when the directory lists it on the person's entry, in the
provider's group attribute. A group inside a mapped group counts only where
the directory lists the outer group on the person as well.

### At sign-in

At each sign-in through an LDAP provider, the groups the directory reports
are compared with that provider's mappings. The person is given each mapped
role they do not yet have from it, and loses each role a mapping gave them
whose group is no longer reported. Both take effect from the first request
after the sign-in, and both are written to the audit record with the mapping
that caused them. Where several of a person's groups map to the same company
or boundary, the strongest role applies.

A sign-in that is refused or fails changes nothing.

A group-granted role belongs to the Identity that signed in. A sign-in
through another of the person's Identities leaves it as it is. It ends at
once when that Identity is removed, and when an Admin's reset clears the
Identity's link to its directory entry (ADR 0003). A later sign-in through
that Identity gives only what the directory then reports.

### Between sign-ins

A group-granted role is used only on an answer from the directory that is
younger than a limit. The limit is one hour unless an Admin changes it in
TIR, and a change is written to the audit record. It has a floor and a
ceiling, so that it cannot be set to ask the directory on each request or to
leave a role unchecked until the next sign-in, the two options set aside
below. Their values are set with lmco/tir#245. A sign-in is such an answer.
When the last answer for an Identity is older than the limit, TIR reads that
person's groups from the directory again, through the provider and without
the person, before any role a group gave them is used. It then gives and
takes away roles as a sign-in does, and writes them to the audit record the
same way. This holds for a session and for an API token alike.

Sending an alert is a use of the role. Before an alert goes to a member
whose role comes from a group and whose answer is older than the limit,
that person's groups are read again.

When the directory no longer has the person, or has them disabled, the roles
that Identity was given by groups end. When the directory cannot be reached,
they are not used until it answers, and they are not taken away. While an
Admin has the provider disabled they are not used, from that moment, and
they are not taken away. A role given by hand is used throughout.

Only roles on companies and boundaries are read again. Whether the account
is an Admin or a User, and whether it may sign in, is still decided at
sign-in alone.

### Roles given by hand

A role given by hand is never changed or removed by what the directory
reports. A person can hold a role by hand and a role from a group on the
same company or boundary. The stronger of the two applies, and when one
ends the other remains.

A group-granted role is changed in the directory or at its mapping, and it
ends when its Identity is removed or reset. A role that a boundary or company
inherits from it is still changed only at the company it comes from (ADR
0006), and there the change is made in the directory or at the mapping. It is
shown in the member list with the group it comes from, and it cannot be
edited or removed there. In everything else it is the same as a role given by
hand: it is inherited under ADR 0006, it can be the source of a Propagate
run, it lets a Co-owner manage members, and it receives alerts.

A mapping gives nothing to an account that is an Admin. The Admin role is
TIR-wide and is not a role on a company or boundary (ADR 0006). When an
account becomes an Admin, the roles groups gave it end. When it becomes a
User again, it is given roles the next time its groups are read. Keeping an
Admin from holding a membership by any other path is lmco/tir#265, and a
member whom a mapping makes an Admin is lmco/tir#273.

When two accounts are merged, an Identity that moves takes the roles its
groups gave it to the account it joins. They count there beside that
account's roles given by hand, and the stronger applies. Which of the two
accounts' roles given by hand is kept is the subject of ADR 0002.

### When a mapping changes

Removing a mapping ends every role it gave, at once and for everyone.
Changing its role changes them at once. Changing its group, or the company
or boundary it names, ends them at once as removing it does, and the
changed mapping gives nothing until each person's groups are next read.
Deleting the provider, the company
or the boundary removes the mappings that name it and ends their roles the
same way. A new mapping gives nothing until each person's groups are next
read.

### Consequences

- Good, because one mapping replaces adding each person of a group by hand,
  and with ADR 0006 one mapping to a company reaches every boundary that
  inherits from it.
- Good, because a person who leaves a group loses the role within the limit,
  with no one in TIR acting, whether they sign in again, keep a session open
  or use an API token.
- Good, because a person who is disabled or removed in the directory can use
  no group-granted role past the limit, without ever signing in again.
- Good, because no mapping and no answer from the directory touches a role
  given by hand, and the upgrade changes no one's access and no one's
  sign-in. Nothing is given until an Admin adds a mapping to a company or
  boundary.
- Good, because no mapping can change or remove an Owner. No mapping gives
  Owner, and the Owner role is always held by hand.
- Good, because removing a wrong mapping ends the roles it gave at once and
  leaves every other role in place.
- Good, because resetting an Identity that was bound to the wrong person
  ends the roles that person's groups gave the account, and no API token
  the reset keeps can use them.
- Good, because the audit record names the mapping behind each role given
  and taken away.
- Bad, because a person who has left a group can keep the role for as long
  as the limit, an hour unless an Admin changes it.
- Bad, because TIR now needs the directory between sign-ins. While it
  cannot be reached, people whose roles come from groups cannot work past
  the limit, and their API tokens fail with them. Admins and roles given by
  hand are not affected.
- Bad, because the provider's bind account is used between sign-ins, so it
  has to stay able to find a person and read their groups at any time.
- Bad, because a person added to a group has no role until their groups are
  next read, and does not appear in the member list before that.
- Bad, because the member list can show a person on an answer older than the
  limit until their groups are next read. The role is not used in that time,
  for access or for alerts.
- Bad, because sending an alert reads the directory once for each
  group-granted member whose answer is older than the limit. While the
  directory cannot be reached, or the provider is disabled, those members
  are not alerted, and the alert does not reach them later.
- Bad, because the account's Admin or User role, and its right to sign in,
  are not read again. An API token of a person removed from every group
  that admits them keeps working with that account's own role until it
  expires or is removed in TIR. Closing that is lmco/tir#352.
- Bad, because the Owner of a boundary or company cannot remove or lower a
  member a group put there. That takes an Admin at the mapping, a change in
  the directory, or the removal or reset of the person's Identity.
- Bad, because on a provider that maps groups to Admin and User, a person in
  a group mapped to a company and in none of those is still refused. That
  group has to be mapped to User as well.
- Bad, because an answer that reports no groups, when the provider's group
  attribute is wrong for example, takes away every group-granted role of
  that Identity. They return with the next answer that reports the groups.
- Bad, because what is written by hand from a group-granted role outlasts the
  group and the mapping. A member that a group-granted Co-owner added,
  themselves included, a Propagate run they started, and the ordinary
  memberships a Propagate run copied from a group-granted member all stay
  until someone removes them.
- Bad, because who holds a role on a boundary can no longer be changed from
  TIR alone. Part of the answer is in the directory, as of the last time
  each person's groups were read.
- Neutral, because several matching groups give the strongest role on a
  company or boundary, while a person in groups mapped to Admin and to User
  is still a User, as ADR 0001 has it.

### Confirmation

lmco/tir#243 and its slices were written before this decision. They have a
role end at the next sign-in, and they are changed to match it before
lmco/tir#244 starts. The decision is confirmed by their acceptance criteria
once those cover each of these, on OpenLDAP and on Samba AD:

- A person in a mapped group has the role after signing in, and a role
  given by hand is unchanged by anything the directory reports.
- A person removed from the group cannot use the role past the limit, with
  a session that stayed open and with an API token.
- While the directory cannot be reached, a group-granted role is not used
  past the limit, is not taken away, and a role given by hand still works.
- Removing or changing a mapping, deleting or disabling its provider, and
  removing or resetting an Identity each act at once.
- The limit is refused outside its bounds, and a change of it is in the
  audit record.
- The upgrade changes no one's role and no one's sign-in.

## Pros and Cons of the Options

### Roles follow the groups reported at sign-in only

- Good, because the directory is read when it is already being asked, and at
  no other time.
- Bad, because a role is only as current as the person's last sign-in. A
  session kept open keeps it, and an API token keeps it for up to a year.
- Bad, because a person who never signs in again never loses it.

### The groups are read again when the answer is older than a limit

- Good, because a role outlasts its group by no more than the limit, for a
  session and an API token as for a sign-in.
- Good, because the limit is an Admin's to set, to the time the
  organization's own rules allow.
- Bad, because TIR needs the directory between sign-ins, and group-granted
  roles stop being used while it cannot be reached.

### Roles lapse after a limit until the person signs in again

- Good, because the same limit holds and the directory is still asked only
  at sign-in.
- Bad, because a person with a group-granted role has to sign in again every
  time the limit passes, and an API token used by an unattended job stops
  working until they do.

### An API token never uses a group-granted role

- Good, because the longest-lived credential cannot carry a role past its
  group.
- Bad, because a person whose access comes from groups cannot use the API
  without a role given by hand, which is the work the mapping was meant to
  save.
- Bad, because a session that is kept open still keeps the role.

### Roles are given at sign-in and never taken away

- Good, because nothing is ever removed by a sign-in, so a wrong directory
  answer costs no one a role.
- Bad, because leaving a group changes nothing. Every role still has to be
  removed by hand, which is the work the mapping was meant to save.

### The directory is asked on each request

- Good, because a role is never out of date.
- Bad, because every request waits on the directory, and TIR stops working
  for everyone whose role comes from a group when it cannot be reached.

### Groups map to company roles only

- Good, because there is one kind of target, and ADR 0006 already carries a
  company role downward.
- Bad, because a group for one boundary needs a company of its own, or the
  option turned on for a boundary that wanted to stay closed to its company.

## More Information

Implemented under lmco/tir#243, and merges before lmco/tir#244 starts. How
TIR records a group-granted role next to one given by hand is not decided
here. It is decided with lmco/tir#245. ADR 0007 has the member tables hold
only roles given by hand or by Propagate, so recording a group-granted role
in them would change that statement and is decided with it. The groups are
read again before a role past the limit is used. Whether a schedule also
reads them ahead of need, so that fewer requests find an old answer, is
decided there as well. NIST SP 800-53 AC-3(8) leaves the timing of a
revocation to the organization, and the limit is that timing. ASD STIG
APSC-DV-001800 asks that a changed role is enforced immediately. Removing a
mapping, a reset and the other changes made in TIR that end a role meet that.
A change made in the directory does not, and the limit only bounds how long
it can go unseen. Mappings for OIDC and OAuth groups are not part of this
decision. An API token that outlives its owner's right to sign in is
lmco/tir#352. An Admin holding a membership is lmco/tir#265, and a member
mapped to Admin at sign-in is lmco/tir#273. Sharing the directory lookup
between sign-in and Test Login is lmco/tir#57.
