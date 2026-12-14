import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { createSecretGate, outgoingSecrets } from "./backup-secret-gate.js";
import { sendBackup } from "./backup-send.js";

// The secret check over real git: what a push would send is every commit the remote has not got and nobody let go, each
// read on its own. Tokens are assembled at run time so this file holds none a repository's own scanner would flag.

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();

const made: string[] = [];
afterEach(async () => {
    await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const temp = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-secrets-"));
    made.push(dir);
    return dir;
};

const commit = async (dir: string, files: Readonly<Record<string, string | null>>, message = "work"): Promise<string> => {
    for (const [path, body] of Object.entries(files)) {
        if (body === null) {
            await rm(join(dir, path));
        } else {
            await mkdir(dirname(join(dir, path)), { recursive: true });
            await writeFile(join(dir, path), body);
        }
    }
    await sh(dir, "add", "-A");
    await sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message);
    return sh(dir, "rev-parse", "HEAD");
};

// A clone of a bare origin holding one published commit.
const published = async (): Promise<{ dir: string; base: string }> => {
    const dir = await temp();
    await sh(dir, "init", "-q", "-b", "main");
    const base = await commit(dir, { "README.md": "# app\n" });
    const origin = await temp();
    await exec("git", ["clone", "-q", "--bare", dir, origin]);
    await sh(dir, "remote", "add", "origin", origin);
    await sh(dir, "fetch", "-q", "origin");
    await sh(dir, "branch", "-q", "--set-upstream-to=origin/main", "main");
    return { dir, base };
};

const githubToken = (seed: string): string => ["gh", "p_", seed.repeat(6).slice(0, 36)].join("");
const ONE = githubToken("Qm7Rt2Wx9Kp4");
const TWO = githubToken("Zb3Hn8Lc5Vd1");

test("a token a commit sends is found with its file, line and commit, and none of its value", async () => {
    const { dir, base } = await published();
    const head = await commit(dir, { "src/client.ts": `// client\nexport const token = "${ONE}";\n` });

    const { findings, truncated } = await outgoingSecrets(dir, { from: base, to: head });

    expect(truncated).toBe(false);
    expect(findings).toEqual([{ path: "src/client.ts", line: 2, rule: "GitHub token", commit: head.slice(0, 7) }]);
    expect(JSON.stringify(findings)).not.toContain(ONE.slice(4, 16));
});

test("a token taken out again before the push is still found in the commit that brought it", async () => {
    const { dir, base } = await published();
    const brought = await commit(dir, { "config.json": `{ "token": "${ONE}" }\n` });
    const head = await commit(dir, { "config.json": `{ "token": "" }\n` });

    expect((await outgoingSecrets(dir, { from: base, to: head })).findings).toEqual([{ path: "config.json", line: 1, rule: "GitHub token", commit: brought.slice(0, 7) }]);
});

test("what a person let go stays let go, and a later commit is read again", async () => {
    const { dir, base } = await published();
    const allowed = await commit(dir, { "src/a.ts": `export const a = "${ONE}";\n` });

    expect((await outgoingSecrets(dir, { from: base, to: allowed, allowedThrough: allowed })).findings).toEqual([]);

    const head = await commit(dir, { "src/b.ts": `export const b = "${TWO}";\n` });
    expect((await outgoingSecrets(dir, { from: base, to: head, allowedThrough: allowed })).findings.map((finding) => finding.path)).toEqual(["src/b.ts"]);
    // An allowance for a commit history no longer holds lets nothing through.
    expect((await outgoingSecrets(dir, { from: base, to: head, allowedThrough: "0123456789abcdef0123456789abcdef01234567" })).findings).toHaveLength(2);
});

test("an unpublished branch is read from where the remote's branches end, or whole with none", async () => {
    const { dir } = await published();
    await sh(dir, "checkout", "-q", "-b", "feature");
    const head = await commit(dir, { "src/a.ts": `export const a = "${ONE}";\n` });
    expect((await outgoingSecrets(dir, { to: head })).findings.map((finding) => finding.commit)).toEqual([head.slice(0, 7)]);

    const fresh = await temp();
    await sh(fresh, "init", "-q", "-b", "main");
    const first = await commit(fresh, { "src/a.ts": `export const a = "${ONE}";\n` });
    const second = await commit(fresh, { "src/b.ts": `export const b = "${TWO}";\n` });
    expect((await outgoingSecrets(fresh, { to: second })).findings.map((finding) => finding.commit)).toEqual([first.slice(0, 7), second.slice(0, 7)]);
});

test("lockfiles and files past the size limit are not read, and reading stops at the byte cap", async () => {
    const { dir, base } = await published();
    const filler = "const filler = 1;\n".repeat(200);
    const head = await commit(dir, {
        "pnpm-lock.yaml": `token: ${ONE}\n`,
        "dist/huge.js": `${filler}export const t = "${ONE}";\n`,
        "src/small.ts": `export const t = "${TWO}";\n`,
    });

    expect((await outgoingSecrets(dir, { from: base, to: head })).findings.map((finding) => finding.path)).toEqual(["dist/huge.js", "src/small.ts"]);
    expect((await outgoingSecrets(dir, { from: base, to: head }, { maxFileBytes: 1024 })).findings.map((finding) => finding.path)).toEqual(["src/small.ts"]);
    const capped = await outgoingSecrets(dir, { from: base, to: head }, { maxBytes: 512 });
    expect(capped.truncated).toBe(true);
});

test("the gate holds a push that would send a secret, and the push run never starts", async () => {
    const { dir, base } = await published();
    const head = await commit(dir, { ".env": `API_TOKEN=${TWO}\nPORT=3000\n`, "src/client.ts": `export const token = "${ONE}";\n` });
    const started: string[] = [];
    const deps = {
        pushRuns: {
            start: async (repo: string): Promise<void> => {
                started.push(repo);
            },
        },
        gates: () => [createSecretGate()],
        allowedThrough: (): string | undefined => undefined,
        destination: "branch" as const,
    };

    const outcome = await sendBackup(deps, { repo: "app", dir, branch: "main", publish: false, from: base, to: head });

    expect(outcome).toEqual({
        status: "held",
        problem: {
            kind: "secret",
            reason: "the secret check found 2 places that look like a password, token or key, in 2 files",
            findings: [
                { path: ".env", line: 1, rule: "GitHub token", commit: head.slice(0, 7) },
                { path: "src/client.ts", line: 1, rule: "GitHub token", commit: head.slice(0, 7) },
            ],
            paths: [".env", "src/client.ts"],
        },
    });
    expect(started).toEqual([]);

    const allowed = await sendBackup({ ...deps, allowedThrough: () => head }, { repo: "app", dir, branch: "main", publish: false, from: base, to: head });
    expect(allowed).toEqual({ status: "started" });
    expect(started).toEqual(["app"]);
});
