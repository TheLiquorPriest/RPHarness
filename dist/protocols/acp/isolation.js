// CONTRACT §§6.3, 11.5. Pi has no CLI profile manager. The official
// executable alone owns its login data. Only its permission files are merged.
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, readlink, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { arr, compile, str } from "@earendil-works/pi-schema";
import { object } from "../rpc.js";
const rules = compile(arr(str()));
const deny = ["read_file(*)", "write_file(*)", "command(*)"];
function code(error) {
    return error.code;
}
async function directory(path) {
    try {
        await mkdir(path, { mode: 0o700 });
    }
    catch (error) {
        if (code(error) !== "EEXIST")
            throw error;
    }
    const stat = await lstat(path);
    if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid()))
        throw new Error("acp_invalid_directory");
    if ((stat.mode & 0o777) !== 0o700)
        await chmod(path, 0o700);
}
async function alias(path, target) {
    try {
        await symlink(target, path, "dir");
    }
    catch (error) {
        if (code(error) !== "EEXIST")
            throw error;
        if (await readlink(path) !== target)
            throw new Error("acp_profile_conflict");
    }
}
async function settings(dir) {
    const path = join(dir, "settings.json");
    let current = {};
    try {
        const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            const info = await file.stat();
            if (!info.isFile() || info.nlink !== 1)
                throw new Error("acp_invalid_settings");
            try {
                current = JSON.parse(await file.readFile("utf8"));
            }
            catch {
                throw new Error("acp_invalid_settings");
            }
        }
        finally {
            await file.close();
        }
    }
    catch (error) {
        if (code(error) !== "ENOENT")
            throw error;
    }
    if (!object(current))
        throw new Error("acp_invalid_settings");
    const permissions = current.permissions === undefined ? {} : current.permissions;
    if (!object(permissions))
        throw new Error("acp_invalid_settings");
    const prior = permissions.deny === undefined ? [] : permissions.deny;
    if (!rules.check(prior))
        throw new Error("acp_invalid_settings");
    if (deny.every(item => prior.includes(item)))
        return;
    const next = { ...current, permissions: { ...permissions, deny: [...new Set([...prior, ...deny])] } };
    const temp = path + "." + randomUUID();
    try {
        await writeFile(temp, JSON.stringify(next, null, 2) + "\n", { flag: "wx", mode: 0o600 });
        await rename(temp, path);
    }
    finally {
        await rm(temp, { force: true });
    }
}
export async function ensureAcpIsolatedDirs(rootDir, connectionId) {
    if (!rootDir || !/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(connectionId))
        throw new Error("acp_invalid_profile");
    const root = resolve(rootDir);
    await mkdir(root, { recursive: true, mode: 0o700 });
    const profiles = join(root, "acp");
    const baseDir = join(profiles, connectionId);
    const appDataDir = join(baseDir, "app-data"), geminiDir = join(baseDir, "gemini");
    for (const path of [profiles, baseDir, appDataDir, geminiDir])
        await directory(path);
    await alias(join(baseDir, ".gemini"), "gemini");
    await alias(join(geminiDir, "antigravity-cli"), "../app-data");
    // login and usage resolve the CLI settings through HOME, while the ACP
    // command receives both paths explicitly. Enforce the same rules on each.
    await Promise.all([settings(geminiDir), settings(appDataDir)]);
    return { baseDir, appDataDir, geminiDir };
}
export function buildAcpIsolatedEnv(dirs, overrides) {
    const env = {};
    for (const key of ["PATH", "LANG", "TMPDIR"]) {
        const value = process.env[key];
        if (value !== undefined)
            env[key] = value;
    }
    // The CLI's system keychain entry is shared even across distinct homes.
    return { ...env, ...overrides, HOME: dirs.baseDir, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "true" };
}
//# sourceMappingURL=isolation.js.map