# End-to-end tests

Playwright smoke tests that run against a live TIR instance. They never start the
server themselves and never assume anything beyond a freshly seeded database.

Both seeded accounts are used, because Admin and User permissions are mutually exclusive
in TIR (separation of duties): `admin@tir.local` administers, `user@tir.local` is the one
who can be a boundary member. The fixtures `adminPage` and `userPage` sign in as each, in
separate browser contexts. Both accounts carry the instance's `INIT_PASSWORD`.

TIR keeps one session per account, so a login in one worker would end the session another
worker is using. The suite therefore runs on a single worker, one test at a time.

| Variable        | Default                 | Meaning                         |
| --------------- | ----------------------- | ------------------------------- |
| `BASE_URL`      | `http://localhost:3000` | Instance under test             |
| `INIT_PASSWORD` | from `.env`             | Password of the seeded accounts |

The config loads the repository `.env` when present, so a local run against the dev server
needs nothing set. A variable already in the environment wins over the file.

```bash
npx playwright install --with-deps chromium   # once per machine
npm run dev                                   # in another shell, or point BASE_URL elsewhere
npm run test:e2e
npx playwright show-report tests/e2e/playwright-report
```

Every run writes an HTML report to `tests/e2e/playwright-report` with a screenshot of each
test's final state. Failed tests also get an error context under `tests/e2e/test-results`.
Traces are off and the login helper clears the password field right after submitting, so a
failed login never records the password in the report, which CI publishes as an artifact.
Tests must create whatever data they need: a review slot keeps its database between
redeploys, so nothing may depend on another test's leftovers.

## Tests that need a boundary

A boundary needs an RMF version and a STIG library. TIR imports the 800-53 controls and the
DISA CCI list at first start, which gives it the RMF versions. That takes several minutes on
a new instance, so `ensureBoundaryPrerequisites` in `boundaryData.ts` waits until RMF
version 5 is offered. A boundary created while a control revision is still importing gets no
control records, so a test that reads them checks that they exist first, as the compare
check does.

The same helper gives the instance a STIG library when it has none from these tests yet. It
zips the benchmarks in `fixtures/stig-library`, uploads them as `tir-e2e-fixture-library-<hash>.zip`
and labels the library `TEST FIXTURE - not for real use`. The library stays on the instance
for the next run. Its benchmarks are dated 2000-01-01, so it sorts last when a boundary is
created and is never the default next to a real library.

A test that creates a company or boundary gives it a fixed name, removes the one an earlier
run left and then leaves its own in place. The data of the last run stays on the instance to
look at, and a rerun starts clean. The boundaries use the fixture library, so they have to be
deleted before that library can be.
