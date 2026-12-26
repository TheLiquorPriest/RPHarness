# Third-Party Notices

This repository includes dependency declarations, minimal patch files under `patches/`, and compiled/bundled distribution assets under `dist/` that incorporate or depend on the following third-party open-source software.

## Pi Ecosystem (`@earendil-works/*`)

RPHarness is built on Pi (`@earendil-works/*`, MIT License, Copyright (c) Mario Zechner / Earendil Works).

Minimal upstreamable patch files under `patches/@earendil-works%2F*.patch` modify installed files of the corresponding `@earendil-works/*@1.10.0` packages and preserve their MIT License and upstream copyright notices:

| Package | Version | License | Notes |
|---|---|---|---|
| `@earendil-works/chord` | 1.10.0 | MIT | Typed RPC, delta watches, IPC transport |
| `@earendil-works/pi-ai` | 1.10.0 | MIT | Patched via `patches/@earendil-works%2Fpi-ai@1.10.0.patch` |
| `@earendil-works/pi-codemode` | 1.10.0 | MIT | Patched via `patches/@earendil-works%2Fpi-codemode@1.10.0.patch`; bundles QuickJS WASM |
| `@earendil-works/pi-durable` | 1.10.0 | MIT | Patched via `patches/@earendil-works%2Fpi-durable@1.10.0.patch` |
| `@earendil-works/pi-images` | 0.1.1 | MIT | WASM image fitting; bundles Photon (`photon_rs_bg.wasm`) |
| `@earendil-works/pi-mcp` | 1.10.0 | MIT | Patched via `patches/@earendil-works%2Fpi-mcp@1.10.0.patch` |
| `@earendil-works/pi-schema` | 1.10.0 | MIT | Runtime JSON schema validation |
| `@earendil-works/pi-telemetry` | 1.10.0 | MIT | Structured spans and metrics |

## Direct Runtime Packages & Bundled WASM/Assets

| Package / Asset | Version | License | Notes |
|---|---|---|---|
| `pi-multiplex` | 1.0.0 | MIT | Copyright (c) 2026 TheLiquorPriest — multiplexed multi-seat rooms, membranes, CoW lineage, barriers, CAS artifacts |
| `postgres` (`porsager/postgres`) | 4.3.0 | Unlicense | Pure-ESM PostgreSQL wire client |
| `preact` | 11.0.1 | MIT | UI component runtime bundled into `dist/rph-app.js` |
| `ws` | 8.23.0 | MIT | WebSocket server/client runtime |
| `esbuild` | 0.28.2 | MIT | Browser/worker build tool |
| QuickJS (`quickjs.wasm`) | bundled via `@earendil-works/pi-codemode` | MIT | Copyright (c) Fabrice Bellard & Charlie Gordon — sandboxed JS runtime in `dist/workers/quickjs.wasm` |
| Photon (`photon_rs_bg.wasm`) | bundled via `@earendil-works/pi-images` | Apache-2.0 | WASM image processing runtime in `dist/workers/photon_rs_bg.wasm` |
| `re2-wasm` | 1.0.2 | Apache-2.0 | Copyright 2021 Google LLC — linear-time RE2 WASM wrapper in `dist/workers/re2.wasm` and `dist/ui/re2.wasm` |
| Google RE2 | bundled via `re2-wasm` | BSD-3-Clause | The RE2 Authors — linear-time regular expression engine compiled into `re2.wasm` |
| `pgvector` (`assets/pgvector/`, `dist/pgvector/`) | 0.8.7 | PostgreSQL License | `pgvector/pgvector` — bundled PostgreSQL 17 extension binaries and SQL scripts for `darwin-arm64`, `linux-arm64`, and `linux-x64` (`assets/pgvector/LICENSE`, `dist/pgvector/LICENSE`) |

## Optional Downloaded Local Database Binaries (Zero-DBA Mode)

When no external `DATABASE_URL` or system PostgreSQL 16+ binary is configured, RPHarness may download SHA-256-verified prebuilt PostgreSQL binaries into the user's local cache directory at runtime (never committed into this repository) and install the bundled `pgvector 0.8.7` extension artifacts from `assets/pgvector/` / `dist/pgvector/`:

| Binary Component | Version | License | Source |
|---|---|---|---|
| PostgreSQL (`theseus-rs/postgresql-binaries`) | 17.12.0 | PostgreSQL License | `theseus-rs/postgresql-binaries` |
| `pgvector` extension (bundled offline + optional fallback) | 0.8.7 | PostgreSQL License | `pgvector/pgvector` |

## Development Dependencies

`typescript` (Apache-2.0) and `bun-types` (MIT) are used strictly for static typechecking and compilation and are not bundled into runtime outputs.
