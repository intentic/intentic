import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import { defaultGit } from "@intentic/base/git";
import { nodeStream } from "@intentic/base/web-stream";
import { extract } from "tar-stream";
import { openConversationsDb } from "../store/conversations-db.js";
import { applyBundle, bundleItems, dropSpool, spoolBundle } from "./bundle-arrival.js";
import { BUNDLE_LIMIT, bundleOf, fill, makeRoots, removeRoots, type Volumes } from "./portability.testing.js";

// What a repository's own git dir says about signing in, through a bundle exported without secrets: real repositories,
// invented tokens (every one reads `leak-…`), the bundle unpacked entry by entry.

afterEach(removeRoots);

const AUTHOR = ["-c", "user.email=test@example.com", "-c", "user.name=test"];
const SHA = "1".repeat(40);

const OWN_TEXT = 'fetch("https://$USER:$PASSWORD@example.com");\n';

const CREDENTIALS = `
# url = https://me:leak-comment@old.example.com/app.git
[http]
	proxy = leak-proxy-user:leak-proxy@proxy.example.com:8080
	extraHeader = Authorization: Basic leak-header
[http "https://me:leak-section@api.example.com/"]
	extraHeader = "X-Key: leak-scoped"
	sslVerify = false
[credential]
	helper = "!f() { echo password=leak-helper; }; f"
[credential "https://git.example.com"]
	username = leak-user
[url "https://x-access-token:leak-instead@github.com"]
	insteadOf = https://github.com
[github]
	token = leak-named
[alias]
	up = "!git push https://me:leak-alias@github.com/acme/app.git \\"$1\\" # up"
`;

// A repository as the daemon lays one out, its git dir on the history volume, holding a token everywhere git puts one.
const repoWithTokens = async (): Promise<Volumes & { readonly gitDir: string }> => {
    const source = await makeRoots();
    const gitDir = join(source.history, "gits/app");
    const work = join(source.work, "app");
    await mkdir(join(source.history, "gits"), { recursive: true });
    await defaultGit(source.work, ["init", "-q", "-b", "main", `--separate-git-dir=${gitDir}`, work]);
    await writeFile(join(work, "a.txt"), "a\n");
    await defaultGit(work, ["add", "."]);
    await defaultGit(work, [...AUTHOR, "commit", "-q", "-m", "first"]);
    // A branch by the name of the file that is rewritten.
    await defaultGit(work, ["branch", "config"]);
    await defaultGit(work, ["remote", "add", "origin", "https://deploy:leak-remote@git.example.com/acme/app.git"]);
    await defaultGit(work, ["remote", "set-url", "--add", "--push", "origin", "https://leak-push@push.example.com/acme/app.git"]);
    await defaultGit(work, ["remote", "add", "ssh", "git@github.com:acme/app.git"]);
    await defaultGit(work, ["config", "extensions.worktreeConfig", "true"]);
    await defaultGit(work, ["worktree", "add", "-q", "-b", "side", join(source.history, "worktrees/x/side")]);
    await defaultGit(source.work, ["init", "-q", "--bare", join(gitDir, "modules/libs/one")]);
    const address = "https://me:leak-tree@github.com/acme/app.git";
    await appendFile(join(gitDir, "config"), CREDENTIALS);
    for (const path of ["config.worktree", "worktrees/side/config.worktree", "modules/libs/one/config"]) {
        await appendFile(join(gitDir, path), `[remote "extra"]\n\turl = ${address}\n`);
    }
    await writeFile(join(gitDir, "config.lock"), "[http]\n\textraHeader = leak-lock\n");
    // `git pull <address>` records its arguments as they were typed; FETCH_HEAD keeps an address's query.
    await appendFile(join(gitDir, "logs/HEAD"), `${SHA} ${SHA} t <t@example.com> 1700000000 +0000\tpull ${address} main: Fast-forward\n`);
    await writeFile(join(gitDir, "FETCH_HEAD"), `${SHA}\t\tbranch 'main' of https://git.example.com/acme/app?private_token=leak-query\n`);
    await fill(gitDir, { "branches/old": `${address}#main\n`, "MERGE_MSG": `Merge branch 'main' of ${address}\n`, "credentials": `${address}\n` });
    // Text of the owner's, not git's: a remembered conflict, a hook.
    await fill(gitDir, { [`rr-cache/${SHA}/preimage`]: OWN_TEXT, "hooks/pre-push": OWN_TEXT });
    return { ...source, gitDir };
};

const entriesOf = async (bundle: ReadableStream<Uint8Array>): Promise<Map<string, Buffer>> => {
    const entries = new Map<string, Buffer>();
    for await (const entry of Readable.fromWeb(nodeStream(bundle)).pipe(createGunzip()).pipe(extract())) {
        const chunks: Buffer[] = [];
        for await (const chunk of entry) {
            chunks.push(chunk as Buffer);
        }
        entries.set(entry.header.name, Buffer.concat(chunks));
    }
    return entries;
};

const land = async (source: Volumes): Promise<{ target: Volumes; told: Record<string, string> }> => {
    const target = await makeRoots();
    const held = await spoolBundle(bundleOf(source, false), target.history, BUNDLE_LIMIT);
    const report = await applyBundle(
        held,
        { workspaceRoot: target.work, historyRoot: target.history },
        { items: bundleItems(held.index).map((item) => item.id), includeSecrets: true },
        BUNDLE_LIMIT,
        async (snapshot) => {
            await openConversationsDb(join(target.history, "conversations.db")).adopt(snapshot);
        },
        async () => undefined,
    );
    await dropSpool(held.spool);
    expect(report.failed).toEqual([]);
    return { target, told: Object.fromEntries(report.needsAction.map((action) => [action.subject, action.detail])) };
};

test("a bundle without secrets holds no token from a git dir, and the repository's own files are left as they are", async () => {
    const source = await repoWithTokens();
    const before = await readFile(join(source.gitDir, "config"), "utf8");
    const entries = await entriesOf(bundleOf(source, false));
    expect([...entries].filter(([, bytes]) => bytes.includes("leak-")).map(([name]) => name)).toEqual([]);
    expect(entries.get("history/gits/app/refs/heads/config")?.toString()).toMatch(/^[0-9a-f]{40}\n$/);
    expect(entries.get("history/gits/app/logs/HEAD")?.toString()).toContain("\tpull https://github.com/acme/app.git main: Fast-forward\n");
    for (const path of [`rr-cache/${SHA}/preimage`, "hooks/pre-push"]) {
        expect(entries.get(`history/gits/app/${path}`)?.toString()).toBe(OWN_TEXT);
    }
    expect(entries.has("history/gits/app/worktrees/side/config.worktree")).toBe(true);
    expect(await readFile(join(source.gitDir, "config"), "utf8")).toBe(before);
});

test("a bundle with secrets carries every file of a git dir byte for byte", async () => {
    const source = await repoWithTokens();
    const entries = await entriesOf(bundleOf(source, true));
    for (const path of ["config", "config.worktree", "config.lock", "modules/libs/one/config", "logs/HEAD", "FETCH_HEAD", "credentials"]) {
        expect(entries.get(`history/gits/app/${path}`)).toEqual(await readFile(join(source.gitDir, path)));
    }
    expect(JSON.parse(entries.get("intentic-bundle.json")?.toString() ?? "").excluded.map((entry: { path: string }) => entry.path)).not.toContain("gits/app/config");
});

test("the repository that arrives works, keeps the rest of its config, and says which hosts to sign in to", async () => {
    const source = await repoWithTokens();
    // A remote reached through a rewritten address, so a fetch on the target proves the config is whole.
    const upstream = await makeRoots();
    await rm(join(source.gitDir, "config.lock"));
    await defaultGit(upstream.work, ["clone", "-q", "--bare", join(source.work, "app"), "up.git"]);
    await defaultGit(join(source.work, "app"), ["config", `url.${upstream.work}/.insteadOf`, "corp:"]);
    await defaultGit(join(source.work, "app"), ["remote", "add", "corp", "corp:up.git"]);

    const { target, told } = await land(source);
    const repo = join(target.work, "app");
    const git = async (...args: string[]): Promise<string> => (await defaultGit(repo, args)).stdout.trim();
    expect(await git("status", "--porcelain")).toBe("");
    expect(await git("log", "--format=%s")).toBe("first");
    await git("fetch", "-q", "corp");
    expect(await git("rev-parse", "corp/main")).toBe(await git("rev-parse", "main"));
    expect(await git("config", "remote.origin.url")).toBe("https://git.example.com/acme/app.git");
    expect(await git("config", "remote.origin.pushurl")).toBe("https://push.example.com/acme/app.git");
    expect(await git("config", "remote.ssh.url")).toBe("git@github.com:acme/app.git");
    // No slash gained: the base stands in for the prefix letter by letter.
    expect(await git("config", "url.https://github.com.insteadOf")).toBe("https://github.com");
    expect(await git("config", "http.proxy")).toBe("proxy.example.com:8080");
    expect(await git("config", "http.https://api.example.com/.sslVerify")).toBe("false");
    expect(await git("config", "alias.up")).toBe('!git push https://github.com/acme/app.git "$1" # up');
    for (const host of ["git.example.com", "push.example.com", "github.com", "api.example.com", "proxy.example.com:8080"]) {
        expect(told["gits/app/config"]).toContain(host);
    }
});

test("a git config without a credential reads the same on the other side, and asks for no sign-in", async () => {
    const source = await makeRoots();
    const gitDir = join(source.history, "gits/app");
    await mkdir(join(source.history, "gits"), { recursive: true });
    await defaultGit(source.work, ["init", "-q", `--separate-git-dir=${gitDir}`, join(source.work, "app")]);
    await appendFile(
        join(gitDir, "config"),
        '[Old.Sub]\n\tkey = v\n[a "Q\\"u\\\\o"]\n\tflag\n\tempty =\n\tmany = one\n\tmany = "  two ; # \\"x\\" \\\\ \\n\\tthree  "\n[user]\n\tname = Zażółć\n[include]\n\tpath = more.inc\n',
    );
    const listed = async (history: string): Promise<string> =>
        (await defaultGit(history, ["config", "--file", join(history, "gits/app/config"), "--list", "-z"])).stdout;
    const { target, told } = await land(source);
    expect(await listed(target.history)).toBe(await listed(source.history));
    expect(told["gits/app/config"]).toBeUndefined();
});
