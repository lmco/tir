---
status: accepted
date: 2027-01-02
decision-makers: Mark Rivera
---

# A member becomes an Admin only by confirming the loss of their roles

## Context and Problem Statement

An account is an Admin or a User. An Admin administers TIR as a whole, and a
User works on boundaries and companies through the roles they hold there:
Owner, Co-owner, Editor or Reviewer. An Admin is not meant to hold such a
role. That has been the design from the start. ADR 0006 relies on it when it
says the Admin role is not a role on a boundary or company, and ADR 0008 has
a group mapping give an Admin nothing.

The design does not say what happens at the moment a member becomes an
Admin. That happens in two ways: an Admin changes the member's role on the
user edit page, or a group mapping on their provider grants Admin at sign-in
(ADR 0001). Either way the account keeps every role it had today, and an
Admin can come to hold a role by other paths as well (lmco/tir#265). ADR
0001 has such a member promoted at the next login and leaves open what
becomes of their memberships: remove them, or keep them and block boundary
data while the account is an Admin. A mapping applies to everyone in a
group, so the answer also decides what one wrong mapping can do. What
happens to a member's roles when the account becomes an Admin, who has to
agree to it, and what becomes of the roles Admins hold already?

## Decision Drivers

- An Admin and a member are different jobs. An account should not be both.
- A boundary or company has one Owner (ADR 0006). Making its Owner an Admin
  must not leave it with none.
- A group mapping is set once and applies to everyone in the group. One wrong
  mapping must not be able to remove the roles of a whole group with no
  person agreeing to it.
- The provider is the authority for roles that come from its claims, as
  ADR 0001 records. TIR should not quietly keep a role the provider no
  longer grants, or quietly ignore one it does.
- A person the provider says is an Admin, and who has not become one, is in
  an in-between state that someone has to be able to see.

## Considered Options

- Keep the roles and ignore them while the account is an Admin.
- Remove the roles whenever an account becomes an Admin, without asking.
- Remove the roles only when a person confirms it, and refuse the promotion
  while the member is an Owner.

## Decision Outcome

Chosen option: "Remove the roles only when a person confirms it, and refuse
the promotion while the member is an Owner", because a member who becomes an
Admin leaves every member list in the same step, no role is removed without
someone having seen the list of what goes, and no boundary or company loses
its Owner.

A member becomes an Admin only by losing every boundary and company role in
the same step. Roles given by hand are removed. Roles that LDAP groups gave
end, as ADR 0008 has it. A member who is the Owner of a boundary or company
cannot become an Admin until the Owner role there has been given to someone
else, by the Owner or by an Admin. An account with no roles becomes an Admin
as it does today.

The roles are removed by the confirmation and not by the mapping or by what
the directory reports. ADR 0008's rule that neither of those changes a role
given by hand holds: until a person confirms, nothing is removed.

### Promotion by an Admin

When an Admin changes a member's role to Admin on the user edit page, TIR
shows the roles the member will lose and asks the Admin to confirm before
anything is saved. The change is refused while the member is an Owner, and
the message names what they own.

### Promotion by a group mapping

When a sign-in maps a member to Admin, the member is asked to accept or
decline before the sign-in completes. The prompt lists the roles that will be
removed. Accepting removes them and makes the account an Admin in one step. A
member who is an Owner is not offered the choice. They are told what they
own. Where the setting below signs them in as a User, they can hand the Owner
role over themselves. Where it does not, the message tells them to ask an
Admin to reassign it.

A setting decides what happens when the member declines or is an Owner. By
default they are not signed in. With the other choice they are signed in as
a User with the roles they have, each such sign-in is marked in the audit
record, and the Admins are alerted. What the setting is called and where it
is set is left to lmco/tir#273.

The prompt returns at each sign-in for as long as the mapping grants Admin
and the account is still a User. Correcting the mapping ends it. The prompt,
the Owner refusal and the setting apply only to a sign-in that ADR 0001's
role rules would otherwise make an Admin. While the account's Identities
grant different roles, ADR 0001 has the login change no role, and none of the
three applies.

### An Admin who already holds roles

An Admin can hold roles from before this decision, the Owner role of a
company they created among them. At sign-in such an Admin is shown the roles
they hold. Roles other than Owner are removed when they continue. For each
boundary or company they own they are asked to choose a new Owner, and they
stay its Owner until they do. This returns at each sign-in until the Admin
holds no role. An Admin who does not choose a new Owner is signed in all the
same. While an Admin still holds an Owner role it reaches nothing below it.
This is an exception to ADR 0006: a role held by an Admin is not inherited,
and Propagate does not copy it.

### No new role for an Admin

Nothing gives an Admin a new role. An Admin cannot be added as a member,
cannot add themselves, and cannot create a company or a boundary, since
creating one makes the creator its Owner.

### Record

A promotion that removes roles is written to the audit record of ADR 0005,
with the roles removed, and the Admins are alerted. So is the removal of an
existing Admin's roles at sign-in. Roles removed this way are not kept
anywhere else, so an Admin who is later made a User does not get them back.
They are given roles from LDAP groups the next time their groups are read
(ADR 0008).

### Consequences

- Good, because a member who becomes an Admin no longer appears in a member
  list, receives a boundary's alerts as a member or counts as an inherited
  member under ADR 0006.
- Good, because a wrong group mapping removes nothing by itself. Each person
  it reaches sees what they would lose and can decline.
- Good, because no boundary or company is left without an Owner.
- Good, because a promotion that removed roles can be put back by hand from
  its audit entry.
- Bad, because a provider can say a person is an Admin while TIR keeps them a
  User, for as long as they decline or own something.
- Bad, because with the default setting a wrong mapping locks out every
  member of the group who declines or owns something, until an Admin corrects
  it.
- Bad, because with the other setting a person who was told they are an Admin
  keeps reading boundary data as a member. The audit record marks the
  sign-in, not what they read, since it has no events for reading boundary
  data.
- Bad, because correcting a wrong mapping does not bring back the roles of
  the people who had already accepted. Roles given by hand return only by
  hand.
- Bad, because a deployment's first company can no longer be created by an
  Admin. A User has to create it.
- Bad, because making an Owner an Admin takes two steps. The Owner role has
  to be handed over first.
- Bad, because an Admin from before this decision keeps their roles until
  they next sign in, and keeps any Owner role until they hand it over. Until
  then an Admin can still appear in a member list. For that Admin the rule
  that an Admin is never a member, which ADR 0002 relies on, does not hold
  until they hand the Owner role over. Working out an inherited role has to
  leave out a company role held by an Admin for as long as one exists.

### Confirmation

The acceptance criteria of lmco/tir#273 confirm the sign-in paths and those
of lmco/tir#265 the others, once they cover each of these:

- Adding an Admin as a member is refused, an Admin creating a company is
  refused, and each promotion path ends with an Admin who holds no role or
  with no change.
- An Admin who holds roles signs in, loses the roles other than Owner and is
  asked for a new Owner of what they own.
- No promotion path leaves a boundary or company with no Owner.
- Each value of the setting, on a declined sign-in and on an Owner's
  sign-in.

## Pros and Cons of the Options

### Keep the roles and ignore them while the account is an Admin

- Good, because nothing is lost and a demotion restores the member as they
  were.
- Bad, because every Admin who was a member stays in member lists for good,
  and every place that reads a membership has to remember to leave them out.
- Bad, because under ADR 0006 each such membership on a company would have
  to be left out of inheritance for good as well.

### Remove the roles without asking

- Good, because it is one rule with no prompt and no setting.
- Bad, because one wrong mapping removes the roles of a whole group at their
  next sign-in.
- Bad, because an Owner's boundary or company is left with no Owner.

### Remove the roles only when a person confirms it

- Good, because every removal has been seen by a person first.
- Good, because the Owner rule of ADR 0006 holds through a promotion.
- Bad, because it adds a prompt to sign-in and a setting to explain.
- Bad, because the account's role can differ from what the provider grants.

## More Information

This answers the item ADR 0001 left open on what happens to a member's
boundary memberships when a re-sync promotes them to Admin, and it changes
ADR 0001's statement that such a member is promoted at the next login: they
are promoted when they accept. ADR 0001 and ADR 0002, which repeats both
points for a merged account, are edited with this ADR to say so, and ADR 0006
to name the exception for a role held by an Admin. The other open item in ADR
0001, on identities that map to different roles, is not touched. That an
Admin holds no role is the design this ADR starts from. What it decides is
how that is kept. The code gaps are lmco/tir#265, for the add-member
endpoints, company creation and the user edit page, and lmco/tir#273, for
sign-in.
