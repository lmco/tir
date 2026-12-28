# TIR 

## Description

TIR is a web application to dynamically manage compliance data for a system.

Tir is a Armenian god of wisdom and the namesake of the TIR (Test Ingest Respository). TIR will help manage a system's STIG/SRG/SCTM content from a myriad of test tool formats.

## Features

- Group system compliance data
- Store STIG results files and their hsitory for a system .
- Store Quarterly DISA STIG libraries.
- Streamline Quarterly STIG Update Process
- Import automated test tool results
- Export compliance data

## Dev Setup

### Prerequisites:

- node v24

### Clone repo

```bash
git clone <cloneurl>
cd tir
```

### Install dependencies:

```bash
npm install
```

#### `.env` for TIR server

```ini
SECRET_KEY= # Required: Secret key used password hashing
INIT_PASSWORD= # Required: Initial Password for initial TIR admin Account
PORT= # Optional: Dev Web Server Port Defaults to 3000
DB_DEBUG= # Optional: Set to true to log SQL statements and migration events
```

#### `.env` for SQLite config

```ini
SQLITE=true
```

#### `.env` for Postgres config

```ini
DATABASE_HOST= # Required: Postgres Database IP/FQDN
DATABASE_PORT= # Optional: Defaults to 5432
DATABASE_USER= # Required: Postgres User
DATABASE_PASSWORD= # Required: Postgres User Password
DATABASE_NAME= # Required: Database Name for TIR
```

#### `.env` for the audit record

```ini
AUDIT_FAILURE_POLICY= # Optional: strict (default) or available
TRUSTED_PROXY_DEPTH= # Optional: Number of trusted reverse proxies in front of TIR. Defaults to 0
```

Both are optional and read once when TIR starts. `.env.example` describes each value and where audit events are written.

> **Note:** If passwords (`INIT_PASSWORD`, `DATABASE_PASSWORD`) or keys contain special characters like `$` or `#`, enclose the value in single quotes (e.g., `INIT_PASSWORD='my$ecurePassword'`). This prevents Docker Compose and most environment loaders from misinterpreting `$` as a variable substitution. The Nuxt dev server still evaluates `$` within quotes, so avoid `$` and `${` followed by a letter or `_` in these values.

#### Initialize Database

```bash
npm run dbinit
```

## Start local server

### Start development server

```bash
npm run dev
```

### Start production build server (HTTP)

```bash
npm run build
npm start
```

`npm start` runs `node --import ./db/runtimeEnv.js .output/server/index.mjs`.
Nitro reads its `NUXT_*` settings while the server module loads, before any
plugin runs, so `db/runtimeEnv.js` loads `.env` from the working directory
when there is one, with variables already in the environment taking
precedence, and copies `SQLITE` (or `USE_SQLITE`), `DATABASE_*` and
`SECRET_KEY` into those names first. A `NUXT_*` variable set directly is
left alone and applies to the server only: the database CLI (`npm run
dbinit`) reads the unprefixed names, so keep `SQLITE` and `DATABASE_*` set
to the values you want both to use. The Docker image starts the same way.

## Load reference data

Both libraries are shared by every boundary on the instance and are loaded
from the **Libraries** page.

### STIG Library

Import a quarterly DISA STIG Library compilation (`.zip`). The upload creates
an import job that runs in the background and reports progress on the page;
only one library import runs at a time.

### CCI Matrix

Import the DISA CCI list (`U_CCI_List.xml`) from an Admin account. The file
is validated against the CCI schema and imported inside a transaction. On SQLite the import
commits once part-way through, so a failure can leave a list marked
incomplete; importing the file again resumes it instead of being refused as
an older list. One import runs at a time: a second upload started while one
is in progress is refused. The response ends as soon as the import completes
or is rejected, and the temporary upload is removed either way.

## API notes

`POST /api/users/create` accepts an optional `TimezoneName`. Without one the
new user gets `Etc/UTC` or `UTC` when either is seeded, otherwise the first
seeded time zone. An unknown name answers 400 and creates nothing.

## Nuxt Modules included:

- [eslint](https://nuxt.com/modules/eslint)
- [pinia](https://nuxt.com/modules/pinia)
- [tailwindcss](https://nuxt.com/modules/tailwindcss)
- [devtools](https://nuxt.com/modules/devtools)
