# Storage, SQLite import and guidance

`PostgresStorage` implements Pi Durable storage in PostgreSQL. Each session has its own `session_id` partition for conversations, entries, tasks, submissions and document revisions. The daemon uses the same database for the catalog and worker-free reads. SQLite is an import source.

## Choose the PostgreSQL destination

**Managed local storage** is the default. Run `rph serve --data-dir .rph` for a zero-DBA setup. The daemon looks for configured PostgreSQL binaries (`pgBinDir` or `RPH_PG_BIN`), then a system installation of PostgreSQL 16 or newer. If needed, it downloads and verifies a portable PostgreSQL 17 distribution. Set `RPH_PG_CACHE_DIR` to choose the binary cache.

The daemon initializes `<dataDir>/pg/data` and manages the database process. On POSIX it uses a private socket directory at `<dataDir>/pg/run` when the socket path fits. Otherwise it picks a loopback port. Let one daemon manage a local data directory and connect additional clients to its URL.

**External storage** uses the first configured value among `createRphDaemon({ dataDir, databaseUrl })`, `RPH_DATABASE_URL` and `DATABASE_URL`. The CLI reads the environment variables. Check the destination before importing, especially when your shell already defines `DATABASE_URL`.

### Check vector support

The portable installer can add a SHA-256-verified `pgvector >= 0.8` companion for PostgreSQL 17. It checks the download against a pinned digest before extracting the library and extension files. For a system or external installation, make the extension available on the database server.

At startup, `probePgVector(sql)` checks the available and installed versions. If the extension is available but inactive, it attempts `CREATE EXTENSION IF NOT EXISTS vector` inside a transaction or savepoint. The probe is non-fatal. A missing extension or insufficient privileges leave ordinary sessions usable.

Inspect `storage.pgvector` in `GET /api/v2/health`. `available` tells you whether the server knows the extension, `enabled` whether this database can use it, and `halfvecSupported` whether the installed version and type support half-precision vectors. Look at `reason` when the probe fails.

## Import a legacy directory

The import is one-way. Stop the old writer before the final import so later SQLite changes are not missed. Keep any journal or WAL files with the database. Pass the **directory** containing the legacy catalog or session tree to `rph migrate`.

```sh
rph migrate ./existing-data --json
```

The command uses that directory for local PostgreSQL storage unless an external database is configured. It opens the SQLite sources read-only. All imported state, checkpoint conversions and completion receipts go to PostgreSQL. The daemon also runs discovery at startup. For an explicit report on a running daemon use `catalog.migrateLegacy({})`.

1. The importer reads `index.sqlite` when present, follows its database paths and looks for `session.sqlite` and `rph.sqlite` in supported legacy directories. It also checks catalog entries registered by the host.
2. When several sessions share one file, the importer follows conversation ownership and document bindings to separate their records. Each partition imports in a PostgreSQL transaction.
3. The reader sizes entry and revision bodies before fetching them. Pages target at most 250 rows and 4 MiB of text. A single oversized row travels alone. Legacy Pi generation checkpoints are converted from version 4 to version 3 in the destination. Interrupted tasks of retired kinds are marked aborted.
4. Successful imports record source receipts in `rph_pg_migration_import`. Rerunning with the same paths and destination skips completed sources and retries incomplete ones.

Read `discovered`, `indexed`, `imported`, `skipped` and `errors` in the JSON report. An unopened catalog entry can be indexed without a conversation to import. Exit code `1` indicates an error. For `index_unreadable`, `seat_unreadable` or `metadata_unreadable`, check the reported path and access permissions, correct the problem and rerun the command. Keep the original files while you verify the imported sessions.

Once the report is clear, start `rph serve --data-dir ./existing-data` with the same database configuration. Open an older session and check its earliest entries, recent replies and pending decisions. See the [terminal guide](cli-and-tui.md) for reconnecting to a session.

## Guidance overrides

The package ships domain-neutral guidance. Keep local instructions in a higher layer so replacing the package leaves your edits intact. The resolver applies four built-in layers in order.

| Layer | Location |
| --- | --- |
| `shipped` | The package's `guidance/` directory. `RPH_GUIDANCE_DIR` can select another shipped tree. |
| `global` | `<dataDir>/guidance/` by default. |
| `workspace` | An optional directory selected by the host for a project. |
| `session` | An optional host directory for this session. PostgreSQL sessions have no implicit per-session directory. |

The host returns directories from `hostGuidance.roots({ sessionId, scope })`. The optional `roots` map adds named directories after the four built-in layers, in declaration order. The last matching layer wins. Use distinct names for these extra roots.

Markdown overrides replace a whole file. YAML mappings merge by key, and a null value removes an inherited key. For example, a global `.prompts/compaction.md` replaces the shipped compaction template, while a workspace `agents/editor/config.yml` can override selected keys from `.agents/editor/config.yml` in the global layer. The package's `.tools/` files supply tool descriptions. Changing a description does not grant a seat permission to invoke the tool.
