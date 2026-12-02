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

- node v18+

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

TIR keeps an audit record in the `AuditLogs` table and copies every audit event to stdout as a JSON line with `"service":"audit"`. When file or syslog logging is enabled the lines are also written to `tir-audit-<date>.log` in the log folder and to the syslog target. The log levels on the logging page do not apply to audit lines. Both settings are read once when TIR starts, from the environment of the running server, and cannot be changed from inside the application.

- `AUDIT_FAILURE_POLICY` decides what happens when an audit entry cannot be written. Under `strict` a change or a login is refused until the fault is repaired or TIR is restarted under `available`. Under `available` a change is still refused, but a login whose only entry is its own proceeds and the lost entry is written to the audit log stream at error level. Application start and a refused login are never refused for a lost entry. TIR writes the loss to the audit log stream and carries on under both values.
- `TRUSTED_PROXY_DEPTH` decides which address an audit entry records. At `0` it is the address of the connecting socket and `X-Forwarded-For` is ignored, so behind a reverse proxy every entry records the proxy. At `N` it is the entry `N` from the right of that header. Set it to the number of proxies in front of TIR that you control. Use a value above `0` only when those proxies are the only route to TIR. TIR does not check the connecting socket against the header, so a client that reaches TIR directly can then set the recorded address.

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
npm run build;
node .output/server/index.mjs
```

## Nuxt Modules included:

- [eslint](https://nuxt.com/modules/eslint)
- [pinia](https://nuxt.com/modules/pinia)
- [tailwindcss](https://nuxt.com/modules/tailwindcss)
- [devtools](https://nuxt.com/modules/devtools)
