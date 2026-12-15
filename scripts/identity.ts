// Read-only check of the proposed version, channel, names and newest changelog entry (§5.8).
import { metadata } from "../src/contract/identity";

const [, , version, type] = Bun.argv;
if (type !== "alpha" && type !== "beta" && type !== "rc" && type !== "stable") throw new Error("type");
console.log(metadata(import.meta.dir + "/..", version, type));
