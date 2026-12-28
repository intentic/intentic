import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { exec } from "@intentic/base/git";
import type { Capability, CliConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { setListenerStatus } from "../status/listener-status.js";
import type { ExtensionHost } from "../extension-inventory/installed-extensions.js";
import { createTerminalRunner, directExec } from "../../terminal/terminal-run.js";
import { makeWorkspaceDir, readWorkspaceFile, removeWorkspacePath, writeWorkspaceFile } from "../../workspace/files/workspace-files.js";
import type { CapabilitiesStore } from "../capabilities-store.js";
import type { CapabilityCtx } from "../capability.js";
import { echoConfig } from "../summary.js";
import { cliEnvOf, type CliEnvOptions, gatewayHeld, shellEnvOf } from "../cli-env.js";
import { AGENT_COMMIT_EMAIL, AGENT_COMMIT_NAME } from "../../git-identity.js";
import { GATEWAY_PLACEHOLDER } from "../broker/broker-routes.js";
import type { CredentialDelivery } from "../broker/broker-policy.js";
import { brokerSessionsFrom } from "../broker/broker-session.js";
import { contributedSkill, contributionRegistry } from "../contributions.js";
import { restoreConnectorHooks } from "../cli/connector-hooks.js";
import {
    type GitAccessDeps,
    gitAccessWired,
    gitHostOf,
    restoreGitAccess,
    setupGitAccess,
    teardownGitAccess,
    tokenFingerprint,
} from "../cli/git-access.js";
import { stripNpmAuth, upsertNpmAuth } from "../cli/npm-access.js";
import { fileSshKeyStore, type SshKeyStore } from "../ssh-key-store.js";
import { linkSshHosts } from "../ssh-hosts.js";
import { cliHandler, refreshCliSkills } from "./cli.handler.js";

// Real first-party connectors/discord extensions: every provider's fields/env/skill/fragment come from here.
const EXTENSIONS_DIR = join(repoRoot(import.meta.url), "_extensions");

// The status tests simulate a standard image, and an install of the whatsapp extension. Keep the real manifests, skills
// and fragments, and supply the built files whose presence is checked: the CLI handler never loads them.
const BUILT = new Map([
    ["connectors", ["server.js"]],
    ["discord", ["server.js"]],
    ["whatsapp", ["gateway.js", "bin/whatsapp"]],
]);
const packagedExtensions = mkdtempSync(join(tmpdir(), "cli-cap-extensions-"));
beforeAll(() => {
    for (const { name } of readdirSync(EXTENSIONS_DIR, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
        const source = join(EXTENSIONS_DIR, name);
        const dir = join(packagedExtensions, name);
        const built = BUILT.get(name);
        mkdirSync(dir);
        for (const entry of readdirSync(source).filter((path) => built === undefined || path !== "dist")) {
            symlinkSync(join(source, entry), join(dir, entry));
        }
        for (const file of built ?? []) {
            mkdirSync(dirname(join(dir, "dist", file)), { recursive: true });
            writeFileSync(join(dir, "dist", file), "export {};");
        }
    }
});
afterAll(() => rmSync(packagedExtensions, { recursive: true, force: true }));

// Ctx exposing only what cliHandler touches, over a fresh temp workspace; HOME is a temp dir too, so the git-access
// hook never touches the real home.
// The daemon's key store, in its own temp dir: it is the auth root's, which a container recreate keeps.
const keyStore = (): SshKeyStore => fileSshKeyStore(join(mkdtempSync(join(tmpdir(), "cli-cap-auth-")), "ssh-keys"));

const tempCtx = (capabilities: Capability[] = []): { ctx: CapabilityCtx; root: string } => {
    const root = mkdtempSync(join(tmpdir(), "cli-cap-"));
    process.env["HOME"] = mkdtempSync(join(tmpdir(), "cli-cap-home-"));
    const ctx = {
        workspace: { root },
        files: { write: writeWorkspaceFile, read: readWorkspaceFile, remove: removeWorkspacePath, mkdir: makeWorkspaceDir },
        capabilities: { list: async () => capabilities },
        extensionsDir: packagedExtensions,
        historyRoot: mkdtempSync(join(tmpdir(), "cap-history-")),
        terminalRun: createTerminalRunner(),
        sshKeys: keyStore(),
    } as unknown as CapabilityCtx;
    return { ctx, root };
};

const hostFor = (capabilities: Capability[]): ExtensionHost =>
    ({
        workspace: { root: WORKSPACE_ROOT },
        files: { read: readWorkspaceFile },
        capabilities: { list: async () => capabilities },
        config: { extensionsDir: EXTENSIONS_DIR, historyRoot: mkdtempSync(join(tmpdir(), "cap-history-")) },
    }) as unknown as ExtensionHost;

const discord: Capability = { id: "discord", kind: "cli", config: { provider: "discord", botToken: "tok-123" } };

const gatewaySessions = brokerSessionsFrom(async () => Buffer.alloc(32, 1));
// How the turn builds a card's variables: through the credential gateway, unless the owner set the card to raw delivery.
const delivered = (delivery: CredentialDelivery): CliEnvOptions => ({
    gateway: { sessions: gatewaySessions, origin: "http://127.0.0.1:8790", conversationId: "c1" },
    delivery: async () => delivery,
});
const raw = delivered("raw");
const skillPath = (root: string, id: string): string => join(root, ".agents", "skills", id, "SKILL.md");

const drain = async (gen: AsyncGenerator<unknown>): Promise<void> => {
    for await (const _ of gen) {
    }
};

test("apply writes the connector's SKILL.md, and discord reads active: its voice needs no rebuild", async () => {
    const { ctx, root } = tempCtx();
    expect(await cliHandler.status(ctx, "discord", discord.config)).toEqual({ state: "inactive" });

    await drain(cliHandler.apply(ctx, "discord", discord.config));

    const skill = await readWorkspaceFile(skillPath(root, "discord"));
    expect(skill).toContain("name: discord");
    expect(skill).toContain("$DISCORD_BOT_TOKEN");
    expect(skill).toContain("https://discord.com/oauth2/authorize?client_id=<APP_ID>&scope=bot&permissions=309240908864");
    expect(skill).toContain("discord-voice");
    expect(skill).not.toContain("FROM ghcr.io");
    // Voice transcribes through the daemon's own speech engine, which every image carries: a gateway's status changes
    // nothing about whether the capability is usable.
    expect(await cliHandler.status(ctx, "discord", discord.config)).toEqual({ state: "active" });
    setListenerStatus("discord", { connections: [] }, Date.now());
    expect(await cliHandler.status(ctx, "discord", discord.config)).toEqual({ state: "active" });
});

test("a card connected before a release has its skill brought up to it; one the owner wrote, a current one and one never written are left", async () => {
    const slack: Capability = { id: "slack-team", kind: "cli", config: { provider: "slack", botToken: "xoxb-1" } };
    const telegram: Capability = { id: "telegram", kind: "cli", config: { provider: "telegram", botToken: "tok-9" } };
    const github: Capability = { id: "github", kind: "cli", config: { provider: "github", token: "tok-7" } };
    const { ctx, root } = tempCtx([discord, slack, telegram, github]);
    for (const card of [discord, slack, telegram]) {
        await drain(cliHandler.apply(ctx, card.id, card.config));
    }
    const current = await readWorkspaceFile(skillPath(root, "slack-team"));
    // What an older build wrote for the card, and an owner's own text where the card's would be.
    const older = current?.replace(/## Opening a file[\s\S]*?(?=## Writing)/u, "");
    expect(older).not.toBe(current);
    await writeWorkspaceFile(skillPath(root, "slack-team"), older ?? "");
    await writeWorkspaceFile(skillPath(root, "telegram"), "---\nname: telegram\ndescription: Mine.\n---\n\nMy own words.\n");

    expect(await refreshCliSkills(ctx)).toEqual(["slack-team"]);
    expect(await readWorkspaceFile(skillPath(root, "slack-team"))).toBe(current);
    expect(await readWorkspaceFile(skillPath(root, "telegram"))).toContain("My own words.");
    expect(existsSync(skillPath(root, "github"))).toBe(false);
    expect(await refreshCliSkills(ctx)).toEqual([]);
});

test("the Slack skill's way to open a file goes through the card's own gateway addresses", async () => {
    const { ctx, root } = tempCtx();
    await drain(cliHandler.apply(ctx, "slack-team", { provider: "slack", botToken: "xoxb-1" }));
    const skill = await readWorkspaceFile(skillPath(root, "slack-team"));
    expect(skill).toContain('"$SLACK_API_URL_SLACK_TEAM/files.info?file=$id"');
    expect(skill).toContain('"$SLACK_FILES_URL_SLACK_TEAM${url#https://files.slack.com}"');
});

const whatsapp: Capability = { id: "whatsapp", kind: "cli", config: { provider: "whatsapp", phoneNumber: "+49 151 12345678" } };
const ready = { capabilityId: "whatsapp", provider: "whatsapp", gateway: "ready" as const };

// The WhatsApp card declares that its status is its listener's report and where its code is typed (`status` in its
// manifest); nothing in the handler names WhatsApp.
test("whatsapp pends until a phone links: silence, waiting, the live code, a refusal: then active", async () => {
    const { ctx } = tempCtx();
    await drain(cliHandler.apply(ctx, "whatsapp", whatsapp.config));
    const status = () => cliHandler.status(ctx, "whatsapp", whatsapp.config);
    const reports = (listener: Parameters<typeof setListenerStatus>[1]) => setListenerStatus("whatsapp", listener, Date.now());
    // Covers both a fresh add and a gateway that has since stopped; neither means a paired phone.
    expect(await status()).toMatchObject({ state: "pending", settling: true });
    reports({ connections: [], pairing: { whatsapp: { state: "waiting" } } });
    expect(await status()).toMatchObject({ state: "pending", settling: true });
    reports({ connections: [], pairing: { whatsapp: { state: "code", code: "ABCDEFGH" } } });
    expect(await status()).toMatchObject({ state: "pending", code: "ABCDEFGH", settling: true });
    // WhatsApp's own refusal reaches the owner verbatim; the retry behind it stays silent.
    reports({ connections: [], pairing: { whatsapp: { state: "failed", detail: "Not a WhatsApp account" } } });
    expect(await status()).toEqual({ state: "pending", detail: "WhatsApp number refused it: Not a WhatsApp account" });
    // Paired: another number still waiting changes nothing.
    reports({ connections: [ready], pairing: { other: { state: "waiting" } } });
    expect(await status()).toEqual({ state: "active" });
});
test("a provider without image needs (github) goes straight to active", async () => {
    const github: Capability = { id: "github", kind: "cli", config: { provider: "github", token: "gh", git: "off" } };
    const { ctx } = tempCtx();
    await drain(cliHandler.apply(ctx, "github", github.config));
    expect(await cliHandler.status(ctx, "github", github.config)).toEqual({ state: "active" });
});

test("cliEnvOf hands a brokered card's shell gateway addresses and a placeholder, never the credential", async () => {
    const github: Capability = { id: "github", kind: "cli", config: { provider: "github", token: "ghp-real-value" } };
    const env = await cliEnvOf(hostFor([github, discord]), delivered("gateway"));
    expect(JSON.stringify(env)).not.toContain("ghp-real-value");
    expect(JSON.stringify(env)).not.toContain("tok-123");
    expect(env["GITHUB_TOKEN_GITHUB"]).toBe(GATEWAY_PLACEHOLDER);
    expect(env["DISCORD_BOT_TOKEN_DISCORD"]).toBe(GATEWAY_PLACEHOLDER);
    for (const name of [
        "GITHUB_API_URL_GITHUB",
        "GITHUB_UPLOADS_URL_GITHUB",
        "GITHUB_RAW_URL_GITHUB",
        "GITHUB_GIT_URL_GITHUB",
        "DISCORD_API_URL_DISCORD",
    ]) {
        expect(env[name]).toMatch(/^http:\/\/127\.0\.0\.1:8790\/[\w-]+\.[\w-]+$/);
    }
    expect(gatewayHeld(env, "github")).toBe(true);
    // Git reaches github.com through the gateway, in every remote spelling, once the filters have kept the card.
    const shell = shellEnvOf(env);
    expect(shell["GIT_CONFIG_COUNT"]).toBe("3");
    expect([shell["GIT_CONFIG_VALUE_0"], shell["GIT_CONFIG_VALUE_1"], shell["GIT_CONFIG_VALUE_2"]].toSorted()).toEqual([
        "git@github.com:",
        "https://github.com/",
        "ssh://git@github.com/",
    ]);
    expect(shell["GIT_CONFIG_KEY_0"]).toBe(`url.${env["GITHUB_GIT_URL_GITHUB"] ?? ""}/.insteadOf`);
});

// The identity an agent's commits sign with (turn-env.ts) rides git's environment-borne config after the rewrites, so it
// outranks a repository's own config and the global one, and needs no rewrite to be there at all.
test("shellEnvOf folds the turn's commit identity in after the git rewrites, which a filtered card loses", async () => {
    const github: Capability = { id: "github", kind: "cli", config: { provider: "github", token: "t" } };
    const signs = { [AGENT_COMMIT_NAME]: "Ada", [AGENT_COMMIT_EMAIL]: "ada@example.com" };
    const env = await cliEnvOf(hostFor([github]), delivered("gateway"));
    expect(shellEnvOf({ ...env, ...signs })).toMatchObject({
        GIT_CONFIG_COUNT: "5",
        GIT_CONFIG_KEY_3: "user.name",
        GIT_CONFIG_VALUE_3: "Ada",
        GIT_CONFIG_KEY_4: "user.email",
        GIT_CONFIG_VALUE_4: "ada@example.com",
    });
    const filtered = Object.fromEntries(Object.entries(env).filter(([key]) => !key.endsWith("_GITHUB")));
    expect(shellEnvOf({ ...filtered, ...signs })).toMatchObject({ GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_1: "ada@example.com" });
});
test("cliEnvOf expands each connector's env template per instance, and keeps a credential its backend holds out of the shell", async () => {
    const mcp: Capability = { id: "x", kind: "mcp", config: { url: "https://a/mcp" } };
    const postgres = (id: string, user: string, password: string): Capability => ({
        id,
        kind: "cli",
        config: { provider: "postgres", host: `${id}.example.com`, port: "5432", user, password, database: "metrics" },
    });
    const awkward = "p#ss@word: &$100%!";
    // The postgres URL percent-encodes via ${field:uri}; every other template expands a value verbatim.
    expect(await cliEnvOf(hostFor([postgres("analytics", "app", "pw1"), mcp, postgres("billing", "u+tag#1", awkward)]), raw)).toEqual({
        POSTGRES_URL_ANALYTICS: "postgresql://app:pw1@analytics.example.com:5432/metrics",
        POSTGRES_URL_BILLING: `postgresql://${encodeURIComponent("u+tag#1")}:${encodeURIComponent(awkward)}@billing.example.com:5432/metrics`,
    });
    const imap: Capability = {
        id: "imap",
        kind: "cli",
        config: { provider: "imap", host: "imap.example.com", port: "993", username: "u+tag#1 &$100%!@e.com", password: awkward },
    };
    // The IMAP card's password stays with its extension's backend (2026-11-26): only the settings that name the account
    // reach the shell.
    const imapEnv = await cliEnvOf(hostFor([imap]), raw);
    expect(imapEnv).toMatchObject({ IMAP_HOST_IMAP: "imap.example.com", IMAP_USERNAME_IMAP: "u+tag#1 &$100%!@e.com" });
    expect(Object.values(imapEnv)).not.toContain(awkward);
});
test("echoConfig never leaks a secret, and withholds everything but the discriminator when the connector cannot be resolved", async () => {
    const gitlab: Capability = { id: "gitlab", kind: "cli", config: { provider: "gitlab", token: "gl-secret-value", url: "https://gitlab.com" } };
    expect(echoConfig(gitlab, await contributionRegistry(hostFor([])))).toEqual({ provider: "gitlab", url: "https://gitlab.com", hasSecret: true });
    // Which fields are secret is the connector's data: without it the daemon does not know.
    expect(echoConfig(gitlab, new Map())).toEqual({ provider: "gitlab", hasSecret: false });
});
// Account-key REST calls are the injectable seam; keygen and git-config run for real against a temp HOME, through
// directExec rather than the terminal runner, since tmux's env is the real HOME, not this one.

const gitHome = (): string => {
    const home = mkdtempSync(join(tmpdir(), "git-cap-home-"));
    process.env["HOME"] = home;
    return home;
};
// The connected account: which keys were registered on it, over whatever a case has it answer.
const account = (over: Partial<GitAccessDeps> = {}): { deps: GitAccessDeps; uploads: string[] } => {
    const uploads: string[] = [];
    const deps = { uploadKey: async (_host: unknown, key: string) => void uploads.push(key), deleteKey: async () => {}, keyAuthenticates: async () => false, ...over };
    return { deps, uploads };
};
// An account whose token may not register a key.
const refusing = (over: Partial<GitAccessDeps> = {}): GitAccessDeps =>
    account({ uploadKey: async () => { throw new Error("SSH key upload failed (403): insufficient_scope"); }, ...over }).deps;
// A container recreate: a fresh HOME over the same /history volume.
const recreated = async (history: string): Promise<string> => {
    const home = gitHome();
    await linkSshHosts(history);
    return home;
};
const historyDir = (): string => mkdtempSync(join(tmpdir(), "git-cap-history-"));
const githubOn = gitHostOf({ provider: "github", token: "gh-tok", git: "on" });
const hostKey = (home: string, host: string): string => join(home, ".ssh", "intentic-hosts", `${host}.key`);
const hostPub = (home: string, host: string): string => join(home, ".ssh", "intentic-hosts", `${host}.pub`);
const hostConf = (home: string, host: string): string => join(home, ".ssh", "intentic-hosts", `${host}.conf`);
const httpsRewrite = async (host: string): Promise<string[]> => {
    const { stdout } = await exec("git", ["config", "--global", "--get-all", `url.https://${host}/.insteadOf`]).catch(() => ({ stdout: "" }));
    return stdout.split("\n").filter((line) => line.trim() !== "");
};

test("git setup: keeps the key in the store, writes the alias + its public half + https creds, registers it; teardown takes all of it back", async () => {
    const home = gitHome();
    const keys = keyStore();
    let deleted = 0;
    const { deps, uploads } = account({ deleteKey: async () => void (deleted += 1) });

    expect(await setupGitAccess(githubOn, directExec, keys, deps)).toBeUndefined();

    // The private half is the store's alone: 0600 there, and no key file beside the alias the agent's shell reads.
    expect(statSync(keys.pathOf("github.com")).mode & 0o777).toBe(0o600);
    expect(existsSync(hostKey(home, "github.com"))).toBe(false);
    const conf = readFileSync(hostConf(home, "github.com"), "utf8");
    expect(conf).toContain("Host github.com");
    expect(conf).toContain(`IdentityFile "${hostPub(home, "github.com")}"`);
    expect(readFileSync(join(home, ".git-credentials"), "utf8")).toContain("https://x-access-token:gh-tok@github.com");
    expect(uploads).toEqual([readFileSync(hostPub(home, "github.com"), "utf8").trim()]);
    expect(await httpsRewrite("github.com")).toEqual([]);

    await teardownGitAccess(githubOn, directExec, keys, deps);

    expect(deleted).toBe(1);
    expect(await keys.has("github.com")).toBe(false);
    expect(existsSync(hostPub(home, "github.com"))).toBe(false);
    expect(readFileSync(join(home, ".git-credentials"), "utf8")).not.toContain("github.com");
});
// A public file left from another key named a key the agent does not hold: ssh, told IdentitiesOnly, asked the agent for
// it and was refused, while the store's key sat registered on the account (2026-10-07). The store's key is the truth.
const otherPublicLine = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "git-cap-other-key-"));
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "intentic-sandbox", "-f", join(dir, "k")]);
    return readFileSync(join(dir, "k.pub"), "utf8").trim();
};
const heldPublicLine = (keys: SshKeyStore, alias: string): string =>
    execFileSync("ssh-keygen", ["-y", "-f", keys.pathOf(alias)], { encoding: "utf8" })
        .trim()
        .split(" ")
        .slice(0, 2)
        .join(" ");

// The alias was confirmed for the file's key, not the held one, so restore registers the held key rather than trusting
// the alias: trusting it left ssh offering a key the account had never seen, on every boot (2026-10-07).
// The alias was confirmed for the file's key, not the held one, so restore registers the held key rather than trusting
// the alias: trusting it left ssh offering a key the account had never seen, on every boot (2026-10-07).
test("git restore repairs a public file that names another key and registers the held key", async () => {
    const history = historyDir();
    await recreated(history);
    const keys = keyStore();
    const { deps, uploads } = account();
    await setupGitAccess(githubOn, directExec, keys, deps);
    const home = await recreated(history);
    writeFileSync(hostPub(home, "github.com"), `${otherPublicLine()}\n`);

    expect(await restoreGitAccess(githubOn, directExec, keys, deps)).toBeUndefined();

    const held = heldPublicLine(keys, "github.com");
    expect(readFileSync(hostPub(home, "github.com"), "utf8")).toStartWith(held);
    expect(uploads.map((line) => line.split(" ").slice(0, 2).join(" "))).toEqual([held, held]);
    expect(readFileSync(hostConf(home, "github.com"), "utf8")).toContain("Host github.com");
});
test("git setup reroutes ssh over https + warns when ssh-key registration is refused, and a restore keeps it so without asking again", async () => {
    const history = historyDir();
    const home = await recreated(history);
    const keys = keyStore();
    let asked = 0;
    const deps = refusing({
        uploadKey: async () => {
            asked += 1;
            throw new Error("SSH key upload failed (404): Not Found");
        },
    });
    const warning = await setupGitAccess(githubOn, directExec, keys, deps);
    expect(warning).toContain(readFileSync(hostPub(home, "github.com"), "utf8").trim());
    expect(existsSync(hostConf(home, "github.com"))).toBe(false);
    const overHttps = ["git@github.com:", "ssh://git@github.com/"];
    expect(await httpsRewrite("github.com")).toEqual(overHttps);

    await recreated(history);
    await restoreGitAccess(githubOn, directExec, keys, deps);
    // No alias beside the persisted key means the upload was refused; restore doesn't retry it (a re-add would).
    expect(asked).toBe(1);
    expect(await httpsRewrite("github.com")).toEqual(overHttps);
    expect(await gitAccessWired(githubOn, keys)).toBe(true);
});
test("git setup wires native ssh anyway when the refused key is already on the account (added by hand)", async () => {
    const home = gitHome();
    const probed: string[] = [];
    const keys = keyStore();
    expect(await setupGitAccess(githubOn, directExec, keys, refusing({ keyAuthenticates: async (_host, keyPath) => probed.push(keyPath) > 0 }))).toBeUndefined();
    // The daemon's own probe reads the store's file; it is no turn's.
    expect(probed).toEqual([keys.pathOf("github.com")]);
    // Writing the alias here is what lets the hand-added key survive a rebuild.
    expect(readFileSync(hostConf(home, "github.com"), "utf8")).toContain("Host github.com");
    expect(await httpsRewrite("github.com")).toEqual([]);
});
// A self-hosted gitlab on plain http (http://192.168.0.168) got an https:// credential line: git's store matches on the
// scheme, so every pull and push from the owner's terminal asked for a username (2026-10-26).
test("git setup (gitlab over http): the credential line and ssh rewrite keep the instance's http scheme", async () => {
    const home = gitHome();
    writeFileSync(join(home, ".git-credentials"), "https://oauth2:stale@192.168.0.168\n");
    const host = gitHostOf({ provider: "gitlab", token: "gl-tok", url: "http://192.168.0.168", git: "on" });

    await setupGitAccess(host, directExec, keyStore(), refusing());

    expect(readFileSync(join(home, ".git-credentials"), "utf8")).toBe("http://oauth2:gl-tok@192.168.0.168\n");
    const { stdout } = await exec("git", ["config", "--global", "--get-all", "url.http://192.168.0.168/.insteadOf"]);
    expect(stdout.trim().split("\n")).toEqual(["git@192.168.0.168:", "ssh://git@192.168.0.168/"]);
    expect(await httpsRewrite("192.168.0.168")).toEqual([]);
    // What git itself answers for an http remote on that host: the token, no prompt.
    const filled = execFileSync("git", ["credential", "fill"], {
        input: "protocol=http\nhost=192.168.0.168\npath=group/repo.git\n\n",
        encoding: "utf8",
        env: { ...process.env, HOME: home, GIT_TERMINAL_PROMPT: "0" },
    });
    expect(filled).toContain("username=oauth2");
    expect(filled).toContain("password=gl-tok");
    expect(await gitAccessWired(host, keyStore())).toBe(true);
});

// An agent's own `git commit` failed "Author identity unknown" and it then committed under a made-up name: a sandbox
// with no identity takes the agent's, and one the owner set is never written over. Never the connected account's: this
// config is every process's fallback, a member's terminal included (git/attribution/commit-attribution.ts).
test("git setup gives a sandbox with no git identity the agent's own, and keeps one the owner set", async () => {
    gitHome();
    const host = gitHostOf({ provider: "github", token: "ghp_x" });
    let asked = 0;
    const { deps } = account({
        accountIdentity: async () => {
            asked += 1;
            return { name: "Ada Lovelace", email: "42+ada@users.noreply.github.com" };
        },
    });
    const identity = async (key: string): Promise<string> => (await exec("git", ["config", "--global", "--get", key])).stdout.trim();
    const keys = keyStore();
    await setupGitAccess(host, directExec, keys, deps);
    expect([await identity("user.name"), await identity("user.email")]).toEqual(["intentic", "agent@intentic.dev"]);
    expect(asked).toBe(0);

    gitHome();
    await exec("git", ["config", "--global", "user.name", "Owner"]);
    await exec("git", ["config", "--global", "user.email", "owner@example.com"]);
    await setupGitAccess(host, directExec, keys, deps);
    expect([await identity("user.name"), await identity("user.email")]).toEqual(["Owner", "owner@example.com"]);
});

// ---- the boot restore (a container recreate: new HOME, same /history volume) ----

const gitlabOn: CliConfig = { provider: "gitlab", url: "https://gitlab.com", token: "gl-tok", git: "on" };

test("status: a git-access connector pends while the container holds no git credentials", async () => {
    const { ctx, root } = tempCtx();
    await writeWorkspaceFile(skillPath(root, "gitlab"), "---\nname: gitlab\n---\n");

    // Only the skill file is written here, mimicking a recreate that kept /work but wiped HOME.
    expect(await cliHandler.status(ctx, "gitlab", gitlabOn)).toEqual({ state: "pending", detail: "git access needs a re-add" });

    await setupGitAccess(gitHostOf(gitlabOn), directExec, ctx.sshKeys, account().deps);

    expect(await cliHandler.status(ctx, "gitlab", gitlabOn)).toEqual({ state: "active" });
});

test("git restore: a recreated container gets its credentials back without registering another account key", async () => {
    const history = historyDir();
    await recreated(history);
    const keys = keyStore();
    const { deps, uploads } = account();
    const host = gitHostOf(gitlabOn);
    await setupGitAccess(host, directExec, keys, deps);
    expect(uploads).toHaveLength(1);

    const home = await recreated(history);
    expect(await gitAccessWired(host, keys)).toBe(false);

    expect(await restoreGitAccess(host, directExec, keys, deps)).toBeUndefined();

    // No re-upload on restore: repeating it would pile up dead keys on the account.
    expect(uploads).toHaveLength(1);
    expect(readFileSync(join(home, ".git-credentials"), "utf8")).toContain("https://oauth2:gl-tok@gitlab.com");
    expect(readFileSync(join(home, ".ssh", "config"), "utf8")).toContain("Include intentic-hosts/*.conf");
    expect(readFileSync(hostConf(home, "gitlab.com"), "utf8")).toContain("Host gitlab.com");
    expect(await httpsRewrite("gitlab.com")).toEqual([]);
    expect(await gitAccessWired(host, keys)).toBe(true);
});
test("git access whose ssh alias was taken out from under it pends instead of reading active", async () => {
    const { ctx, root } = tempCtx();
    await writeWorkspaceFile(skillPath(root, "gitlab"), "---\nname: gitlab\n---\n");
    await linkSshHosts(historyDir());
    await setupGitAccess(gitHostOf(gitlabOn), directExec, ctx.sshKeys, account().deps);
    expect(await cliHandler.status(ctx, "gitlab", gitlabOn)).toEqual({ state: "active" });
    // Repointing the managed dir strands the alias/key; the https credential in HOME survives but is unreachable.
    await linkSshHosts(historyDir());
    expect(await cliHandler.status(ctx, "gitlab", gitlabOn)).toMatchObject({ state: "pending" });
});
test("restoreConnectorHooks walks the manifest: hooked connectors only, one failure never stops the rest", async () => {
    const history = historyDir();
    await recreated(history);
    // Setup then recreate: restore then takes the persisted-key path, which must never call the account API.
    const keys = keyStore();
    await setupGitAccess(gitHostOf(gitlabOn), directExec, keys, account().deps);
    const home = await recreated(history);
    const warnings: string[] = [];
    const capabilities = {
        list: async (): Promise<Capability[]> => [
            discord,
            { id: "github", kind: "cli", config: { provider: "github", token: "gh", git: "off" } },
            { id: "broken", kind: "cli", config: { provider: "gitlab", url: "not-a-url", token: "x", git: "on" } },
            { id: "gitlab", kind: "cli", config: gitlabOn },
        ],
    } as unknown as CapabilitiesStore;

    await restoreConnectorHooks(capabilities, keys, { warn: (message) => void warnings.push(message) });

    const credentials = readFileSync(join(home, ".git-credentials"), "utf8");
    expect(credentials).toContain("@gitlab.com");
    // discord has no git hook; github's git access is off: neither writes a credential.
    expect(credentials).not.toContain("@github.com");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("connector broken:");
});

// ---- npm (the ~/.npmrc auth line the npm CLI reads) ----

const npm: Capability = {
    id: "npm",
    kind: "cli",
    config: { provider: "npm", token: "npm-tok-1", totpSecret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ" },
};

test("npm auth rewrite is an upsert that keeps the rest of ~/.npmrc", () => {
    const gatewayLine = `//127.0.0.1:8790/:_authToken=${GATEWAY_PLACEHOLDER}`;
    expect(upsertNpmAuth("", "t1")).toBe(`//registry.npmjs.org/:_authToken=t1\n${gatewayLine}\n`);
    const mixed = "save-exact=true\n//registry.npmjs.org/:_authToken=old\nregistry=https://registry.npmjs.org/\n";
    expect(upsertNpmAuth(mixed, "rotated")).toBe(
        `save-exact=true\nregistry=https://registry.npmjs.org/\n//registry.npmjs.org/:_authToken=rotated\n${gatewayLine}\n`,
    );
    expect(stripNpmAuth(upsertNpmAuth(mixed, "rotated"))).toBe("save-exact=true\nregistry=https://registry.npmjs.org/\n");
    expect(stripNpmAuth("//registry.npmjs.org/:_authToken=only\n")).toBe("");
});

test("npm: apply writes the auth line + templated skill; a wiped HOME pends until the boot restore rewrites it", async () => {
    const { ctx, root } = tempCtx();
    const home = process.env["HOME"] ?? "";

    await drain(cliHandler.apply(ctx, "npm", npm.config));

    const skill = await readWorkspaceFile(skillPath(root, "npm"));
    expect(skill).toContain("name: npm");
    expect(skill).toContain("$(otp npm)");
    expect(skill).toContain("$NPM_TOKEN_NPM");
    expect(readFileSync(join(home, ".npmrc"), "utf8")).toBe(
        `//registry.npmjs.org/:_authToken=npm-tok-1\n//127.0.0.1:8790/:_authToken=${GATEWAY_PLACEHOLDER}\n`,
    );
    expect(statSync(join(home, ".npmrc")).mode & 0o777).toBe(0o600);
    expect(await cliHandler.status(ctx, "npm", npm.config)).toEqual({ state: "active" });

    // HOME wipe survives at the connection but not the credential; status must say so until boot restore heals it.
    process.env["HOME"] = mkdtempSync(join(tmpdir(), "npm-cap-home-"));
    expect(await cliHandler.status(ctx, "npm", npm.config)).toEqual({ state: "pending", detail: "npm auth needs a re-add" });
    await restoreConnectorHooks({ list: async () => [npm] } as unknown as CapabilitiesStore, ctx.sshKeys, { warn: () => {} });
    expect(await cliHandler.status(ctx, "npm", npm.config)).toEqual({ state: "active" });

    await cliHandler.remove!(ctx, "npm", npm.config);
    expect(readFileSync(join(process.env["HOME"] ?? "", ".npmrc"), "utf8")).toBe("");
    expect(await cliHandler.status(ctx, "npm", npm.config)).toEqual({ state: "inactive" });
});

test("a skill template's ${field} pass substitutes answers but never a secret", async () => {
    const dir = mkdtempSync(join(tmpdir(), "skill-sub-"));
    mkdirSync(join(dir, "skills", "x"), { recursive: true });
    writeFileSync(
        join(dir, "skills", "x", "SKILL.md"),
        "---\nname: x\ndescription: for ${label}\n---\ntoken=[${token}] label=[${label}] id=[${id}]\n",
    );
    const contribution = {
        spec: {
            id: "x",
            kind: "cli",
            catalog: { name: "X", description: "d", category: "code" },
            fields: [
                { key: "token", label: "Token", secret: true },
                { key: "label", label: "Label" },
            ],
            env: {},
            skill: "skills/x/SKILL.md",
        },
        extension: { dir },
    } as unknown as Parameters<typeof contributedSkill>[0];

    const skill = await contributedSkill(contribution, "mine", "", { token: "super-secret", label: "our staging box" });

    expect(skill).toContain("label=[our staging box]");
    expect(skill).toContain("id=[mine]");
    expect(skill).toContain("token=[]");
    expect(skill).not.toContain("super-secret");
    // Frontmatter substitutes too: it's the line the agent routes on.
    expect(skill).toContain("description: for our staging box");
    expect(skill).toContain("name: mine");
});

test("npm: the totp seed reaches neither the echo nor the agent env", async () => {
    const connectors = await contributionRegistry(hostFor([]));
    // hasSecret speaks for the token; the totp seed has no such flag and is withheld too.
    expect(echoConfig(npm, connectors)).toEqual({ provider: "npm", hasSecret: true });
    expect(await cliEnvOf(hostFor([npm]), raw)).toEqual({ NPM_TOKEN_NPM: "npm-tok-1", NPM_REGISTRY_URL_NPM: "https://registry.npmjs.org" });
    const brokered = await cliEnvOf(hostFor([npm]), delivered("gateway"));
    expect(brokered["NPM_TOKEN_NPM"]).toBe(GATEWAY_PLACEHOLDER);
    expect(JSON.stringify(brokered)).not.toContain("npm-tok-1");
});

// Three investigations into a failing GitHub push found nothing in the logs. Each credential change is a line naming the
// token by a short hash, the key by its fingerprint, the remote routing by its schemes, and never the secret itself.
test("git access logs the token, the key, the upload and the boot restore's token check, never a credential", async () => {
    const history = historyDir();
    await recreated(history);
    const keys = keyStore();
    const lines: { fields: Record<string, unknown>; message: string; level: string }[] = [];
    const { deps } = account({ log: (fields, message, level = "info") => void lines.push({ fields, message, level }) });
    await setupGitAccess(gitHostOf({ provider: "github", token: "gh-tok-one", git: "on" }), directExec, keys, deps);
    const fingerprint = execFileSync("ssh-keygen", ["-lf", hostPub(process.env["HOME"]!, "github.com")], { encoding: "utf8" }).split(" ")[1];
    expect(lines).toHaveLength(3);
    expect(lines[0]?.fields["token"]).toBe(tokenFingerprint("gh-tok-one"));
    expect(lines[1]?.fields).toMatchObject({ key: fingerprint, how: "generated" });

    // A rotated token is checked with the account by the boot restore.
    lines.length = 0;
    await recreated(history);
    const rotated = gitHostOf({ provider: "github", token: "gh-tok-two", git: "on" });
    await restoreGitAccess(rotated, directExec, keys, { ...deps, tokenStatus: async () => ({ status: 401 }) });
    expect(lines.at(-1)).toMatchObject({ level: "warn", fields: { path: "ssh alias restored", status: 401, token: tokenFingerprint("gh-tok-two") } });
    expect(JSON.stringify(lines)).not.toMatch(/gh-tok-(?:one|two)/);
});
