import { commit, newRepo, published, silentLogger, tempDir } from "../../git.testing.js";
import { createSecretGate, outgoingSecrets } from "./backup-secret-gate.js";
import { sendBackup } from "./backup-send.js";

// The secret check over real git: what a push would send is every commit the remote has not got and nobody let go, each
// read on its own. Tokens are assembled at run time so this file holds none a repository's own scanner would flag.

const githubToken = (seed: string): string => ["gh", "p_", seed.repeat(3)].join("");
const ONE = githubToken("Qm7Rt2Wx9Kp4");
const TWO = githubToken("Zb3Hn8Lc5Vd1");

const paths = async (...read: Parameters<typeof outgoingSecrets>): Promise<string[]> => (await outgoingSecrets(...read)).findings.map((finding) => finding.path);

test("a token is found with its file, line and commit, and none of its value, even taken out again before the push", async () => {
    const { clone: dir } = await published();
    const brought = await commit(dir, { "src/client.ts": `// client\nexport const token = "${ONE}";\n` });
    const head = await commit(dir, { "src/client.ts": "// client\n" });
    expect(await outgoingSecrets(dir, { to: head })).toEqual({
        truncated: false,
        findings: [{ path: "src/client.ts", line: 2, rule: "GitHub token", commit: brought.slice(0, 7) }],
    });
});

test("what a person let go stays let go, a later commit is read again, and an allowance history lost lets nothing through", async () => {
    const { clone: dir } = await published();
    const allowed = await commit(dir, { "src/a.ts": `export const a = "${ONE}";\n` });
    expect(await paths(dir, { to: allowed, allowedThrough: allowed })).toEqual([]);
    const to = await commit(dir, { "src/b.ts": `export const b = "${TWO}";\n` });
    expect(await paths(dir, { to, allowedThrough: allowed })).toEqual(["src/b.ts"]);
    expect(await paths(dir, { to, allowedThrough: "0123456789abcdef0123456789abcdef01234567" })).toEqual(["src/a.ts", "src/b.ts"]);
});

test("with no remote at all, the whole history is read", async () => {
    const dir = await newRepo(await tempDir(), { "src/a.ts": `export const a = "${ONE}";\n` });
    expect(await paths(dir, { to: await commit(dir, { "src/b.ts": `export const b = "${TWO}";\n` }) })).toEqual(["src/a.ts", "src/b.ts"]);
});

test("lockfiles and files past the size limit are not read, and reading stops at the byte cap", async () => {
    const { clone: dir } = await published();
    const to = await commit(dir, {
        "pnpm-lock.yaml": `token: ${ONE}\n`,
        "dist/huge.js": `${"const filler = 1;\n".repeat(200)}export const t = "${ONE}";\n`,
        "src/small.ts": `export const t = "${TWO}";\n`,
    });
    expect(await paths(dir, { to })).toEqual(["dist/huge.js", "src/small.ts"]);
    expect(await paths(dir, { to }, { maxFileBytes: 1024 })).toEqual(["src/small.ts"]);
    expect((await outgoingSecrets(dir, { to }, { maxBytes: 512 })).truncated).toBe(true);
});

test("the gate holds a push that would send a secret, and the push run starts only once it is let go", async () => {
    const { clone: dir } = await published();
    const to = await commit(dir, { ".env": `API_TOKEN=${TWO}\nPORT=3000\n`, "src/client.ts": `export const token = "${ONE}";\n` });
    const started: string[] = [];
    const send = (allowances: ReadonlyMap<string, string>) =>
        sendBackup(
            { pushRuns: { start: async (repo) => void started.push(repo) }, gates: [createSecretGate(silentLogger)], allowances, destination: "branch" },
            { repo: "app", dir, branch: "main", publish: false, to },
        );
    expect(await send(new Map())).toMatchObject({ status: "held", problem: { kind: "secret", findings: [{ path: ".env" }, { path: "src/client.ts" }], paths: [".env", "src/client.ts"] } });
    expect(started).toEqual([]);
    expect(await send(new Map([["app", to]]))).toEqual({ status: "started" });
    expect(started).toEqual(["app"]);
});
