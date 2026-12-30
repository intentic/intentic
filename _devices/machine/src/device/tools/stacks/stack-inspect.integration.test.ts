import { spawnSync } from "node:child_process";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StackConfigSchema } from "@intentic/sandbox-contract/schemas/device-stacks";
import { runProcess } from "../../../sync/exec.js";
import { dockerAnswered, fakeDocker, grantWith } from "../../device-testing.js";
import { dockerArchive } from "./stack-archive.js";
import { DIRECTORY_SCRIPT, parseDirectory } from "./stack-files.js";
import { stackInspect } from "./stack-inspect.js";
import { READ_TIMEOUT_MS } from "./stacks.js";

test("config reads only labelled compose files, never .env values through a label or link, and cuts by bytes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stack-config-"));
    const compose = join(dir, "compose.yaml");
    const override = join(dir, "override.yaml");
    const extra = join(dir, "extra.yaml");
    const link = join(dir, "linked.yaml");
    const env = join(dir, ".env");
    const otherEnv = join(dir, "other.env");
    const alias = join(dir, "alias.yaml");
    const exact = "ä".repeat(128 * 1024);
    writeFileSync(compose, exact);
    writeFileSync(override, `${exact}x`);
    writeFileSync(extra, "not labelled");
    writeFileSync(env, "# skip\nFOO=secret-value\nexport BAR='another secret\nSECRET=hidden'\n");
    symlinkSync(env, link);
    writeFileSync(otherEnv, "BAR=secret-value");
    linkSync(otherEnv, alias);
    const configFiles = [compose, override, env, link, alias, join(dir, "missing.yaml")].join(",");
    const { docker } = fakeDocker({
        ls: dockerAnswered(JSON.stringify([{ Name: "shop", ConfigFiles: extra }])),
        ps: dockerAnswered(JSON.stringify({ project: "shop", container: "shop-web-1", service: "web", workingDir: dir, configFiles })),
    });
    const text = await stackInspect({ name: "shop", view: "config" }, { ...grantWith(), shell: "on" }, "https://sandbox.example.dev", docker);
    expect(text).not.toContain("secret");
    expect(text).not.toContain("hidden");
    expect(StackConfigSchema.parse(JSON.parse(text))).toEqual({
        files: [
            { path: compose, text: exact, truncated: false },
            { path: override, text: exact, truncated: true },
        ],
        env: [{ path: env, names: ["FOO", "BAR"] }],
    });
});

test("the directory script runs in a POSIX shell and lists a single level, including dot files and dangling links", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stack $HOME; echo hello-"));
    mkdirSync(join(dir, "z"));
    writeFileSync(join(dir, "z", "child"), "nested");
    writeFileSync(join(dir, ".hidden\nfile"), "text");
    symlinkSync("../target", join(dir, "link"));
    const result = await runProcess("sh", ["-c", DIRECTORY_SCRIPT, "sh", dir], { timeoutMs: READ_TIMEOUT_MS });
    expect(result.status).toBe(0);
    const files = parseDirectory(dir, result.stdout);
    expect(files?.entries.map((entry) => entry.name)).toEqual(["z", ".hidden\nfile", "link"]);
    expect(files?.entries[1]).toMatchObject({ kind: "file", size: 4 });
    expect(files?.entries[2]).toMatchObject({ kind: "link", target: "../target" });
});

test("a directory its user may enter but not list fails the script, so the engine's archive is asked and it is not called empty", () => {
    // Not in tmpdir(): a run's own is closed to other users, and root, who may list any directory, runs this as one.
    const dir = mkdtempSync("/tmp/search-only-");
    try {
        writeFileSync(join(dir, "a"), "text");
        chmodSync(dir, 0o111);
        const user = process.getuid?.() === 0 ? { uid: 65534, gid: 65534 } : {};
        const run = (script: string) => spawnSync("sh", ["-c", script, "sh", dir], { ...user, encoding: "utf8" });
        expect(run('cd "$1"').status).toBe(0);
        expect(run(DIRECTORY_SCRIPT)).toMatchObject({ status: 1, stdout: "" });
    } finally {
        chmodSync(dir, 0o700);
        rmSync(dir, { recursive: true });
    }
});

test("a copy without docker on the PATH says docker is missing, not that it took too long", async () => {
    const path = process.env["PATH"];
    process.env["PATH"] = mkdtempSync(join(tmpdir(), "no-docker-"));
    try {
        await expect(dockerArchive(["cp", "abc:/data", "-"], READ_TIMEOUT_MS, new AbortController().signal, () => undefined)).rejects.toThrow("Docker is not installed on this device");
    } finally {
        process.env["PATH"] = path;
    }
});
