# Contributing to TIR

Thanks for your interest in TIR. This page covers how to pick up work, what a pull request should look like and what happens after you open one. Setup instructions are in the [README](README.md).

## Picking up an issue

- **Claim it with a comment.** Write "I would like to work on this" on the issue. A maintainer assigns it to you, usually within a working day. GitHub only lets maintainers assign, so the comment is the request.
- **An assigned issue is taken.** If it has an assignee, ask in the issue before starting. Do not open a PR for an issue assigned to someone else.
- **Wait for triage.** Issues labeled `needs-triage` or `needs-discussion` are not ready for work. Join the discussion in the issue instead.
- **Start small.** Issues labeled `good first issue` are a good first pick. Take one issue at a time until your first PR has merged.
- **Claims expire.** If an assigned issue has no PR or update after 14 days, a maintainer may ask and then release it. If you stop working on something, say so in the issue. Nobody minds.
- **No issue yet?** Open one before writing code, so the behavior is agreed first. Typos and small documentation fixes do not need an issue.

## Pull requests

- **One issue per PR.** We squash-merge, so a PR becomes one commit and one changelog line. A PR that fixes several unrelated issues cannot be reviewed, reverted or released one fix at a time, and will be sent back to be split. Several issues with the same root cause can share a PR.
- **A fix and a feature are separate PRs.** So is a refactor that is not needed by the change.
- **Branch from `main`** in your fork, named by type: `fix/...`, `feat/...`, `docs/...`.
- **Title in Conventional Commits form**, for example `fix(import): accept XCCDF results with a single rule`. A check enforces this. The title becomes the commit message and, for `feat`, `fix`, `perf` and `revert`, the changelog entry. See [Scopes](#scopes) for the part in brackets.
- **Fill in the PR template.** Under Related, link the issue with the repository-qualified form, `Closes lmco/tir#123`, so it closes on merge.
- **Say what you ran.** The Testing section lists what you ran and the result. `npm test` runs the unit tests. `npm run test:e2e` runs the browser tests against a running server, as [tests/e2e/README.md](tests/e2e/README.md) describes.
- **Touch only what the change needs.** Run `npx eslint` and `npx prettier --write` on the files you changed, not on the whole repository.
- **You answer for what you submit.** Tools that write code are fine, but you need to be able to explain every line in review.

### Scopes

The scope is the area of the product the change belongs to. Release notes print it in front of every entry, so use a scope from this list and spell it the same way every time.

- Scopes are singular: `override`, not `overrides`.
- Pick the area a user or operator would name, not the mechanism. A fix to override locks that ships a migration is `fix(override)`.
- One scope per PR. Leave the scope out when a change spans several areas and none dominates.
- If you are unsure, leave the scope out. A maintainer sets it at merge.
- A new scope is fine when nothing here fits. Add its row to this list in the same PR that first uses it.

Product areas:

| Scope          | Covers                                                                                  |
| -------------- | --------------------------------------------------------------------------------------- |
| `access`       | Who may do what: company and boundary membership, roles, permission checks on endpoints |
| `auth`         | Signing in: local, LDAP and OIDC providers, sessions, lockout, API tokens               |
| `user`         | User accounts and their administration                                                  |
| `boundary`     | Companies and boundaries: create, edit, summary and boundary views                      |
| `system`       | Systems inside a boundary                                                               |
| `assessment`   | STIG assessments, findings and their status                                             |
| `override`     | Severity and status overrides and their locks                                           |
| `stig-library` | Library upload, revisions, labels, deletion, moving a boundary to another library       |
| `stig-viewer`  | The STIG view page                                                                      |
| `sctm`         | Controls, CCI data, evaluations and the SCTM view                                       |
| `nessus`       | Vulnerability scans and the vulnerability view                                          |
| `import`       | Bringing data in: CKL, CKLB, XCCDF, Nessus, SCTM and boundary files                     |
| `export`       | Sending data out: CKLv3, the Excel exports and boundary files                           |
| `audit`        | The audit record                                                                        |
| `api`          | Rules shared by every endpoint: validation, error shape, routing                        |
| `ui`           | Shared components, layout and theme with no single feature area                         |

Platform:

| Scope       | Covers                                                                                                                        |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `db`        | Models, the connection, startup plugins, seeders, indexes                                                                     |
| `migration` | A change that is only about a file in `db/migrations`. A migration that ships with a feature or fix takes that change's scope |
| `setup`     | `.env`, runtime config, the Docker image, install steps                                                                       |
| `logging`   | The application log: console, file and syslog outputs, their levels, and the Logs page                                        |
| `deps`      | Dependency and lockfile changes                                                                                               |

Project, mostly maintainer work:

| Scope     | Covers                                                       |
| --------- | ------------------------------------------------------------ |
| `adr`     | Decision records in `docs/adr`                               |
| `review`  | The AI review workflow and its instructions                  |
| `deploy`  | The review-app pipeline                                      |
| `e2e`     | The Playwright suite                                         |
| `lint`    | ESLint and Prettier configuration and the rules they enforce |
| `release` | semantic-release and changelog configuration                 |
| `github`  | Issue forms, the PR template, repository settings files      |

## What happens next

1. CodeRabbit, an automated reviewer, usually comments within a few minutes. Its comments are advice, and its approval does not mean the PR is ready to merge.
2. A maintainer reviews the PR. The PR gets its own test environment once a maintainer adds the `deploy` label, and a maintainer approves each deploy after that. For a first contribution a maintainer also has to approve the workflow runs.
3. Push follow-up commits rather than force-pushing, so the reviewer can see what changed. Everything is squashed at merge.
4. A maintainer merges once the PR is approved and the checks pass.

## License

TIR is licensed under Apache 2.0 (see [LICENSE.md](LICENSE.md)). By opening a pull request you agree that your contribution is provided under the same license.
