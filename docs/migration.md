# Forward Migration (`1.2.2 -> 2.1.1`) & Layered Guidance

## 1. Zero-Loss `1.2.2 -> 2.1.1` SQLite Carry-Forward (`src/daemon/migrate/`)

`RPH 1.2.2` stored every conversation inside `rph.sqlite` using Pi Durable's native SQLite schema. Before opening any legacy `rph.sqlite` seat for writes, `prepareLegacySeat` executes automatically:

1. **Atomic Safety Snapshot:** Executes `VACUUM INTO '<stem>.pre-2.1.sqlite'` and records the backup in `<dataDir>/rph-2.1-migration.json`. Any unreadable/corrupt backup halts mutation immediately.
2. **`< 10 ms` Pre-Open Task Sanitizer (`v4 -> v3`):** Rewrites non-terminal `pi.generation` rows with `version = 4` (from `1.2.2`'s retired `beforeTurn` patch) to upstream `version = 3` (`status = 'pending'`, `phase = 'prepare'`), settles non-terminal legacy custom tasks (`rph.said`, `rph.helper`, `rph.end`, `rph.job`, `rph.work`, `rph.kept`) while preserving pending deliveries, and clears stale `pi.live.generation.gate` markers.
3. **Out-of-Process Discovery:** `discoverAndIndexLegacy` (also exposed via `rph migrate <dir>`) scans legacy `rph.sqlite` seats out of process and indexes `rph.key`, standing, job, and chat records into `index.sqlite` without deleting legacy files on catalog removal.

## 2. Layered `guidance/` Resolution (`src/guidance/`)

Files resolve across four ordered layers (later layers override earlier layers; `config.yml` merges keywise while markdown overrides whole-file):

1. `shipped` (`guidance/` inside the package, overridable via `RPH_GUIDANCE_DIR`)
2. `user` (`<dataDir>/guidance/`)
3. `character` (optional character layer)
4. `chat` (`<sessionDir>/guidance/`)

Every tool description (`.tools/<name>.md`) and model-facing prompt/notice (`.prompts/<name>.md`) loads through the resolver; `test/guidance/texts.test.ts` enforces zero hardcoded model English in TypeScript.
