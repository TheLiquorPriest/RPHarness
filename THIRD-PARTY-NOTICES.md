# Third-party notices

RPH is all-rights-reserved, with free personal non-commercial use of unmodified copies permitted (see [LICENSE](LICENSE)). It ships TypeScript source and the guidance files under `guidance/`. It builds no bundle, so no third-party package's code is carried in a file of its own.

What it depends on is installed beside it by `bun install`, each package under the licence its `package.json` names:

| Package | Version | Licence |
|---|---|---|
| @earendil-works/chord | 1.7.0 | MIT |
| @earendil-works/pi-agent-core | 1.7.0 | MIT |
| @earendil-works/pi-ai | 1.7.0 | MIT |
| @earendil-works/pi-durable | 1.7.0 | MIT |

These are the `dependencies` of `package.json`. The packages they bring along are installed with them, each under its own licence. `typescript` and `bun-types`, the `devDependencies`, only check the source and are not part of what RPH ships.
