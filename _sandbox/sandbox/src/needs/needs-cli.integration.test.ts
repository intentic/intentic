import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import { packageRoot } from "@intentic/constants/node";
import { BUILT_IN_WATCH_KINDS } from "@intentic/sandbox-contract/schemas/automations";
import { CapabilityConnectableSchema, type NeedRaise, type NeedRaised, NeedRaiseSchema, NeedsListSchema, NeedSchema } from "@intentic/sandbox-contract/schemas/needs";
import {
    type CredentialGate,
    CredentialGatesSchema,
    SecretGeneratedSchema,
    SecretGenerateSchema,
    type SecretHostGuard,
    SecretImportSchema,
    SecretHostGuardsSchema,
    SecretGroupSetSchema,
    SecretHostGuardSetResultSchema,
    SecretHostGuardSetSchema,
} from "@intentic/sandbox-contract/schemas/secrets";
import { StackGrantRequestSchema } from "@intentic/sandbox-contract/schemas/stack-grants";
import { DropSendOutcomeSchema, DropSendSchema } from "@intentic/sandbox-contract/schemas/account-routes";
import { AccountSendOutcomeSchema, AccountSendSchema } from "@intentic/sandbox-contract/schemas/issues";
import { S2sContactSchema, S2sContactsListSchema, S2sFollowSchema, S2sFollowSetSchema, S2sFollowsSchema, S2sMessageSendOutcomeSchema, S2sMessageSendSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { sandboxRequestFor } from "@intentic/sandbox-contract";
import { effectiveGuardrails } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import { type Guardrails, GuardrailsSchema, GuardrailsViewSchema } from "@intentic/sandbox-contract/schemas/guardrails";

// The asking commands against the contract itself: each request a CLI sends must be the route the contract declares
// (method, path) with a body its input schema takes, and each answer shaped by the output schema must print and exit as
// promised. On 2026-09-21 a field rename on the daemon's side left `capabilities list` printing "No capability cards are
// available." and `capabilities request` refusing every ask, for days, with every suite passing: this is what reads for it.

const BIN = join(packageRoot(import.meta.url), "bin");

interface Seen {
    readonly method: string;
    readonly path: string;
    readonly headers: IncomingMessage["headers"];
    readonly body: unknown;
}

interface Daemon {
    readonly port: number;
    readonly seen: Seen[];
    answer: (seen: Seen) => { readonly status: number; readonly body: unknown };
    readonly close: () => Promise<void>;
}

const daemon = async (): Promise<Daemon> => {
    const seen: Seen[] = [];
    const state: { answer: Daemon["answer"] } = { answer: () => ({ status: 500, body: { message: "unanswered" } }) };
    const server: Server = createServer((request, response) => {
        let raw = "";
        request.on("data", (chunk: Buffer) => {
            raw += chunk.toString();
        });
        request.on("end", () => {
            // Only what a command sent: anything else on this machine may probe a fresh port (a sandbox's own port
            // scanner asks every listener `GET /`), and a probe recorded here reads as a request the command made.
            if (request.headers["x-intentic-agent"] === undefined) {
                response.writeHead(404);
                response.end();
                return;
            }
            const entry: Seen = {
                method: request.method ?? "",
                path: request.url ?? "",
                headers: request.headers,
                body: raw === "" ? undefined : JSON.parse(raw),
            };
            seen.push(entry);
            const { status, body } = state.answer(entry);
            response.writeHead(status, { "content-type": "application/json" });
            response.end(JSON.stringify(body));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return {
        port,
        seen,
        get answer() {
            return state.answer;
        },
        set answer(next) {
            state.answer = next;
        },
        close: () => new Promise((resolve) => server.close(() => resolve())),
    };
};

const TOKEN_DIR = mkdtempSync(join(tmpdir(), "needs-cli-"));
const TOKEN = join(TOKEN_DIR, "agent.token");
writeFileSync(TOKEN, "agent-token-for-the-suite\n");
// Where a command records its hold for tmux-run's soft clock: the suite's own, never the queue of a pane it runs in.
const QUEUE = join(TOKEN_DIR, "queue");

// `stdin`, when given, is piped into the command and closed: what `… | secrets import NAME --stdin` reads.
const run = (
    port: number,
    command: string,
    args: readonly string[],
    { stdin, env = {} }: { readonly stdin?: string; readonly env?: Readonly<Record<string, string | undefined>> } = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> =>
    new Promise((resolve) => {
        const child = spawn(process.execPath.endsWith("bun") ? "node" : process.execPath, [join(BIN, command), ...args], {
            env: {
                ...process.env,
                SANDBOX_PORT: String(port),
                INTENTIC_AGENT_TOKEN_PATH: TOKEN,
                INTENTIC_TURN_OWNER: "conv-cli",
                INTENTIC_QUEUE_CAPTURE_DIR: QUEUE,
                // No Nix store, so `environment propose` files its steps as it would on a sandbox without one, whatever
                // the machine running this has at /nix.
                INTENTIC_NIX_ROOT: join(QUEUE, "no-nix"),
                ...env,
            },
        });
        if (stdin !== undefined) {
            child.stdin.end(stdin);
        }
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => {
            stdout += chunk.toString();
        });
        child.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString();
        });
        child.on("close", (code) => resolve({ code, stdout, stderr }));
    });

const OPEN_NEED = NeedSchema.parse({
    id: "need-a1b2c",
    conversationId: "conv-cli",
    subject: { kind: "secret", name: "OPENAI_API_KEY" },
    title: "The OPENAI_API_KEY secret",
    status: "open",
    createdAt: 1,
    updatedAt: 1,
});

// The route a procedure is declared at, as the contract resolves it for this input.
const declared = (procedure: readonly [string, string], input: unknown): string => {
    const route = sandboxRequestFor(procedure, input);
    return `${route?.method} ${route?.path}`;
};

const raised = (answer: NeedRaised) => (seen: Seen) =>
    `${seen.method} ${seen.path}` === declared(["needs", "ask"], seen.body)
        ? { status: 200, body: answer }
        : { status: 404, body: { message: `nothing at ${seen.path}` } };

// Answers one route with this body, and says so for anything else a command asked.
const at = (procedure: readonly [string, string], body: unknown, input?: unknown): Daemon["answer"] => (seen) =>
    `${seen.method} ${seen.path}` === declared(procedure, input ?? seen.body) ? { status: 200, body } : { status: 404, body: { message: `nothing at ${seen.method} ${seen.path}` } };
const OPEN = { state: "open", message: "Asked.", need: OPEN_NEED } as const;

describe("the asking commands speak the needs contract", () => {
    let server: Daemon;
    const asks = () => server.seen.map((seen) => NeedRaiseSchema.parse(seen.body).ask);
    beforeAll(async () => {
        server = await daemon();
    });
    afterAll(async () => {
        await server.close();
    });
    beforeEach(() => {
        server.seen.length = 0;
    });

    it("capabilities request sends the capability ask the route declares, and exits 0 when it is met", async () => {
        server.answer = raised({ state: "met", message: 'GitHub is connected as "github" and this turn has it: use it.' });
        const result = await run(server.port, "capabilities", [
            "request",
            "website",
            "--target",
            "github.com",
            "--set",
            "purpose=submit the resource form",
            "--why",
            "the list requires its web form",
            "--wait",
            "5",
        ]);
        expect(result).toMatchObject({ code: 0, stdout: 'GitHub is connected as "github" and this turn has it: use it.\n' });
        const [request] = server.seen;
        expect(NeedRaiseSchema.parse(request?.body)).toEqual({
            ask: { kind: "capability", entry: "website", target: "github.com", set: { purpose: "submit the resource form" } },
            why: "the list requires its web form",
            wait: 5,
        });
        expect(request?.headers["x-intentic-agent"]).toBe("agent-token-for-the-suite");
        expect(request?.headers["x-intentic-conversation"]).toBe("conv-cli");
    });

    it("a raise records its hold as a finished queue wait, so tmux-run's soft clock leaves the person's answer out", async () => {
        rmSync(QUEUE, { recursive: true, force: true });
        server.answer = raised({ state: "met", message: "Connected." });
        expect((await run(server.port, "capabilities", ["request", "github", "--wait", "5"])).code).toBe(0);
        const records = readdirSync(QUEUE).filter((name) => name.startsWith("wait."));
        expect(records).toHaveLength(1);
        const [times = "", note] = readFileSync(join(QUEUE, records[0] ?? ""), "utf8").split("\n");
        const [start = 0, end = 0, pid = 0] = times.split(" ").map(Number);
        expect(records[0]).toBe(`wait.${pid}`);
        expect(end).toBeGreaterThanOrEqual(start);
        expect(end).toBeGreaterThan(0);
        expect(note).toBe("waiting for a person to answer capabilities");
    });

    // 2026-12-22: `secrets: Input validation failed` was all an agent was told of a --where past its length.
    it("a field the daemon refused is named with why, whichever command sent it", async () => {
        const issues = [
            { code: "too_big", path: ["ask", "where"], message: "Too big: expected string to have <=200 characters" },
            { code: "custom", path: [], message: "Nothing to ask" },
        ];
        server.answer = () => ({ status: 400, body: { code: "BAD_REQUEST", message: "Input validation failed", data: { issues } } });
        const said = "Input validation failed (ask.where: Too big: expected string to have <=200 characters; Nothing to ask)\n";
        expect(await run(server.port, "secrets", ["ask", "OPENAI_API_KEY", "--where", "x"])).toMatchObject({ code: 2, stdout: `secrets: ${said}` });
        const agents = await run(server.port, "agents", ["ls"]);
        expect(`${agents.stdout}${agents.stderr}`).toContain(said);
    });

    it("capabilities list prints the entries and the workspace's suggestions as the route answers them", async () => {
        const body = CapabilityConnectableSchema.parse({
            entries: [
                { entry: "github", name: "GitHub", description: "Issues, PRs and git.", connected: true },
                { entry: "gitlab", name: "GitLab", description: "Issues and pipelines.", connected: false },
            ],
            suggested: [{ entry: "gitlab", claim: "This repository's pipeline runs on GitLab.", evidence: ".gitlab-ci.yml" }],
        });
        server.answer = (seen) => (`${seen.method} ${seen.path}` === "GET /capabilities/connectable" ? { status: 200, body } : { status: 404, body: {} });
        const { code, stdout } = await run(server.port, "capabilities", ["list"]);
        expect(code).toBe(0);
        expect(stdout).toContain("[connected] github — GitHub");
        expect(stdout).toContain("\ngitlab — GitLab");
        expect(stdout).toContain("(from .gitlab-ci.yml)");
    });

    it.each<[string, string[], NeedRaise["ask"]]>([
        ["capabilities", ["request", "komodo", "--reconnect"], { kind: "capability", entry: "komodo", reconnect: true }],
        [
            "secrets",
            ["ask", "STRIPE_KEY", "--where", "the billing job", "--link", "https://dashboard.stripe.com/apikeys", "--hint", "starts with sk_", "--multiline", "--group", " billing ", "--host", "https://API.stripe.com/v1", "--host", "files.stripe.com", "--host", "api.stripe.com"],
            { kind: "secret", name: "STRIPE_KEY", where: "the billing job", link: "https://dashboard.stripe.com/apikeys", hint: "starts with sk_", multiline: true, group: "billing", hosts: ["api.stripe.com", "files.stripe.com"] },
        ],
        ["secrets", ["request", "reddit-work"], { kind: "release", subject: "reddit-work" }],
        ["grants", ["request", "folder", "refs/other"], { kind: "grant", subject: "folder", what: "refs/other" }],
        ["projects", ["claim", "git@github.com:acme/app.git"], { kind: "claim", project: "git@github.com:acme/app.git" }],
        ["agents", ["redirect", "ops"], { kind: "redirect", target: "ops" }],
        ["agents", ["redirect", "--project", "github.com/acme/app"], { kind: "redirect", project: "github.com/acme/app" }],
    ])("%s %j raises the ask it names, and exits 3 while it is open", async (command, args, ask) => {
        server.answer = raised(OPEN);
        expect((await run(server.port, command, [...args, "--why", "the owner asked"])).code).toBe(3);
        expect(server.seen.map((seen) => NeedRaiseSchema.parse(seen.body))).toEqual([{ ask, why: "the owner asked" }]);
    });

    it("environment propose sends the draft's steps", async () => {
        server.answer = raised(OPEN);
        const draft = join(mkdtempSync(join(tmpdir(), "needs-cli-draft-")), "ffmpeg.Dockerfile");
        writeFileSync(draft, "RUN apt-get install -y ffmpeg\n");
        await run(server.port, "environment", ["propose", "ffmpeg", "--file", draft]);
        expect(asks()).toEqual([{ kind: "environment", tool: "ffmpeg", steps: "RUN apt-get install -y ffmpeg\n" }]);
    });

    // An opt-in feature pack by name: its fragment is the proposal, read from the packs this package ships, and an
    // image that already bakes it (its stamp holds the pack's content hash) answers at once without asking anyone.
    it("environment propose --pack proposes the pack's own fragment, and answers met when the image bakes it", async () => {
        const packs = join(packageRoot(import.meta.url), "image-packs");
        const stamps = mkdtempSync(join(tmpdir(), "needs-cli-stamps-"));
        const office = readFileSync(join(packs, "office.Dockerfile"), "utf8").trim();
        const env = { INTENTIC_PACKS_DIR: packs, INTENTIC_PACK_STAMPS_DIR: stamps };
        server.answer = raised(OPEN);
        expect((await run(server.port, "environment", ["propose", "office", "--pack"], { env })).code).toBe(3);
        expect(asks()).toEqual([{ kind: "environment", tool: "office", steps: `${office}\n` }]);
        writeFileSync(join(stamps, "office"), createHash("sha256").update(office).digest("hex"));
        expect((await run(server.port, "environment", ["propose", "office", "--pack"], { env })).code).toBe(0);
        expect(server.seen).toHaveLength(1);
    });

    // A command pointed at another workspace without a daemon token of its own asks no daemon at all: on 2026-12-09 a
    // suite's `environment propose` went to the live one on its defaults and the owner's guardrails approved what it
    // filed. The port alone names nothing (every shell here carries SANDBOX_PORT), so even a reachable one hears nothing.
    it("environment propose pointed at another workspace without its own token refuses to ask this sandbox's daemon", async () => {
        const root = mkdtempSync(join(tmpdir(), "needs-cli-stray-"));
        const draft = join(root, "stray.Dockerfile");
        writeFileSync(draft, "RUN true\n");
        const result = await run(server.port, "environment", ["propose", "stray", "--file", draft, "--overlay"], {
            env: { INTENTIC_AGENT_TOKEN_PATH: undefined, INTENTIC_ENVIRONMENT_ROOT: root },
        });
        expect(result).toMatchObject({ code: 2, stdout: expect.stringContaining("refusing to ask this sandbox's daemon") });
        expect(server.seen).toEqual([]);
    });

    // An app by name: apt runs in the shell's own container first (stubbed here, recording what it was asked), then one
    // ask whose steps the daemon writes, answered at once rather than held, since the app already works.
    describe("environment install and remove", () => {
        const bin = mkdtempSync(join(tmpdir(), "needs-cli-apt-"));
        const aptLog = join(bin, "apt.log");
        // Each stub a file of its own: an override written under the default's name would be overwritten by it.
        let stubs = 0;
        const stub = (name: string, script: string): string => {
            stubs += 1;
            const path = join(bin, `${name}-${stubs}`);
            writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
            return path;
        };
        const two = (value: number): string => String(value).padStart(2, "0");
        // dpkg's own log line, stamped in local time as dpkg writes it.
        const dpkgLine = (action: string, name: string): string => {
            const when = new Date();
            return `${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())} ${two(when.getHours())}:${two(when.getMinutes())}:${two(when.getSeconds())} ${action} ${name}:amd64 <none> 1.0\n`;
        };
        const aptCalls = (): string[] => (readdirSync(bin).includes("apt.log") ? readFileSync(aptLog, "utf8").trim().split("\n") : []);
        const environment = (args: readonly string[], over: Record<string, string> = {}) =>
            run(server.port, "environment", args, {
                env: {
                    INTENTIC_APT_GET: stub("apt-get", `echo "$*" >> ${aptLog}`),
                    INTENTIC_DPKG_QUERY: stub("dpkg-query", "exit 1"),
                    INTENTIC_DPKG_LOG: join(bin, "no-dpkg.log"),
                    INTENTIC_ENVIRONMENT_ROOT: mkdtempSync(join(tmpdir(), "needs-cli-root-")),
                    ...over,
                },
            });
        beforeEach(() => {
            rmSync(aptLog, { force: true });
        });

        it("install puts the package in the container, then asks for the app with no wait, and says it works now", async () => {
            server.answer = raised(OPEN);
            const result = await environment(["install", "gimp"]);
            expect(aptCalls()).toEqual(["-q update", "-q install -y --no-install-recommends gimp"]);
            expect(NeedRaiseSchema.parse(server.seen[0]?.body)).toEqual({ ask: { kind: "environment", tool: "gimp", app: "apt" }, wait: 0 });
            expect(result).toMatchObject({ code: 3, stdout: expect.stringContaining("gimp is installed and works in this container now") });
        });

        it("install declares nothing when apt fails, nothing for a Flathub ref, and nothing for what the image already has", async () => {
            const failed = await environment(["install", "nosuch"], { INTENTIC_APT_GET: stub("apt-get", 'echo "E: Unable to locate package nosuch" >&2; exit 100') });
            expect(failed).toMatchObject({ code: 2, stdout: expect.stringContaining("E: Unable to locate package nosuch") });
            expect((await environment(["install", "org.gnome.Calculator"])).code).toBe(2);
            expect((await environment(["install", "git"], { INTENTIC_DPKG_QUERY: stub("dpkg-query", "printf installed") })).code).toBe(0);
            expect(server.seen).toEqual([]);
            expect(aptCalls()).toEqual([]);
        });

        it("remove uninstalls what was installed since the container started and asks for its steps out; never what the image is", async () => {
            const log = join(bin, "dpkg.log");
            writeFileSync(log, dpkgLine("install", "gimp"));
            const installed = { INTENTIC_DPKG_QUERY: stub("dpkg-query", "printf installed"), INTENTIC_DPKG_LOG: log };
            server.answer = raised({ state: "met", message: "gimp's proposal is withdrawn." });
            expect((await environment(["remove", "gimp"], installed)).code).toBe(0);
            expect(aptCalls()).toEqual(["-q remove -y gimp"]);
            expect(asks()).toEqual([{ kind: "environment", tool: "gimp", app: "apt", remove: true }]);
            expect((await environment(["remove", "git"], installed)).code).toBe(1);
            expect(aptCalls()).toHaveLength(1);
            expect(server.seen).toHaveLength(1);
        });
    });

    // A rule the owner stated, named the way the workspace names its file wherever the shell stands: the shared tree, or a
    // conversation's own checkout under the worktrees root.
    it("instructions propose asks for the rule in the workspace's AGENTS.md, a repository's by its folder, from either tree", async () => {
        const env = { WORKSPACE_ROOT, INTENTIC_WORKTREES_ROOT: join(HISTORY_ROOT, "worktrees") };
        server.answer = raised(OPEN);
        const propose = (...args: string[]) => run(server.port, "instructions", ["propose", ...args], { env });
        await propose("--text", "  - Don't overdo tests.  ");
        await propose("--file", join(WORKSPACE_ROOT, "game"), "--text", "Beat Bevy.");
        await propose("--file", join(HISTORY_ROOT, "worktrees", "conv-cli", "game", "AGENTS.md"), "--text", "Port it.");
        expect(asks()).toEqual([
            { kind: "instruction", file: "AGENTS.md", text: "- Don't overdo tests." },
            { kind: "instruction", file: "game", text: "Beat Bevy." },
            { kind: "instruction", file: "game/AGENTS.md", text: "Port it." },
        ]);
        expect((await propose("--file", "/etc/AGENTS.md", "--text", "x")).code).toBe(2);
        expect(server.seen).toHaveLength(3);
    });

    it("secrets generate asks the route the contract declares and prints the reference, never a value", async () => {
        const body = { key: "SESSION_SECRET", bytes: 48, format: "alnum" as const, group: "auth" };
        server.answer = at(["secrets", "generate"], SecretGeneratedSchema.parse({ key: "SESSION_SECRET", length: 65, stored: "sandbox" }));
        const result = await run(server.port, "secrets", ["generate", "SESSION_SECRET", "--bytes", "48", "--format", "alnum", "--group", "auth"]);
        expect(result).toMatchObject({ code: 0, stdout: expect.stringContaining("{{secret:SESSION_SECRET}}") });
        expect(SecretGenerateSchema.parse(server.seen[0]?.body)).toEqual(body);
    });

    // A value only the pipe ever carries: found anywhere else, it leaked.
    const MOVED = "s3cret-moved-from-komodo";

    it("secrets import reads the value from stdin, sends it to the route the contract declares, and never prints it", async () => {
        const importing = (args: readonly string[], stdin: string) => run(server.port, "secrets", ["import", "KOMODO_DB_PASSWORD", ...args], { stdin });
        server.answer = at(["secrets", "importValue"], SecretGeneratedSchema.parse({ key: "KOMODO_DB_PASSWORD", length: MOVED.length, stored: "sandbox" }));
        const stored = await importing(["--stdin"], `${MOVED}\n`);
        // The one trailing newline a pipe ends with is not part of the value.
        expect(SecretImportSchema.parse(server.seen[0]?.body)).toEqual({ key: "KOMODO_DB_PASSWORD", value: MOVED });
        server.answer = () => ({ status: 409, body: { message: "is already stored" } });
        const held = await importing(["--stdin"], MOVED);
        const unflagged = await importing([], MOVED);
        const empty = await importing(["--stdin"], "\n");
        expect([stored, held, unflagged, empty].map(({ code }) => code)).toEqual([0, 1, 2, 2]);
        expect(server.seen).toHaveLength(2);
        expect(JSON.stringify([stored, held, unflagged, empty])).not.toContain(MOVED);
    });

    it("secrets group files a secret under a group, or with none sends it back", async () => {
        server.answer = at(["secrets", "group"], { ok: true });
        await run(server.port, "secrets", ["group", "STRIPE_KEY", "Shop", "billing"]);
        await run(server.port, "secrets", ["group", "STRIPE_KEY"]);
        expect(server.seen.map((seen) => SecretGroupSetSchema.parse(seen.body))).toEqual([{ key: "STRIPE_KEY", group: "Shop billing" }, { key: "STRIPE_KEY" }]);
    });

    it("secrets grant-stack asks the route the contract declares for the stack, the computer and the names", async () => {
        server.answer = at(["stackGrants", "request"], { state: "open", message: "Asked the owner." } satisfies NeedRaised);
        expect((await run(server.port, "secrets", ["grant-stack", "shop", "web", "rog", "DB_URL", "API_TOKEN", "--why", "the release reads DB_URL"])).code).toBe(3);
        expect(StackGrantRequestSchema.parse(server.seen[0]?.body)).toEqual({ repo: "shop", stack: "web", device: "rog", secrets: ["DB_URL", "API_TOKEN"], why: "the release reads DB_URL" });
        expect((await run(server.port, "secrets", ["grant-stack", "shop", "web", "rog"])).code).toBe(2);
        expect(server.seen).toHaveLength(1);
    });

    // The owner's guardrails these suites read unless one sets its own: `secrets.newHost` asks, so a use off a guard's list
    // asks a person, as every guard did before the guardrails.
    const ASKS: Partial<Guardrails> = { useCases: { "secrets.newHost": "ask" } };
    // A daemon holding these guards, approver gates and guardrails: the reads answer them, a PUT answers the setting it was
    // sent, with `approvedBy` when given.
    const hostsDaemon =
        (
            guards: readonly SecretHostGuard[],
            gates: readonly CredentialGate[] = [],
            guardrails: Partial<Guardrails> = ASKS,
        ): Daemon["answer"] =>
        (seen) => {
            if (`${seen.method} ${seen.path}` === declared(["secrets", "hosts"], undefined)) {
                return { status: 200, body: SecretHostGuardsSchema.parse({ guards }) };
            }
            if (`${seen.method} ${seen.path}` === declared(["guardrails", "get"], undefined)) {
                const document = GuardrailsSchema.parse(guardrails);
                return {
                    status: 200,
                    body: GuardrailsViewSchema.parse({ guardrails: document, unreadable: false, effective: effectiveGuardrails(document) }),
                };
            }
            if (`${seen.method} ${seen.path}` === declared(["secrets", "gates"], undefined)) {
                return { status: 200, body: CredentialGatesSchema.parse({ gates }) };
            }
            if (`${seen.method} ${seen.path}` === declared(["secrets", "setHosts"], seen.body)) {
                const { guard, hosts } = SecretHostGuardSetSchema.parse(seen.body);
                return { status: 200, body: SecretHostGuardSetResultSchema.parse({ guard, hosts }) };
            }
            return { status: 404, body: { message: `nothing at ${seen.method} ${seen.path}` } };
        };
    const GITHUB: SecretHostGuard = { subject: "GITHUB_TOKEN", kind: "secret", guard: true, hosts: ["api.github.com"], source: "owner" };
    const CONNECTOR: SecretHostGuard = {
        subject: "github",
        kind: "capability",
        guard: true,
        hosts: ["api.github.com", "github.com"],
        source: "connector",
    };
    const STRIPE_OFF: SecretHostGuard = { subject: "STRIPE_KEY", kind: "secret", guard: false, hosts: ["api.stripe.com"], source: "owner" };
    const DATABASE: CredentialGate = { subject: "DATABASE_URL", kind: "secret", approvers: ["bob@corp.com"], scope: "use" };

    it("secrets gates and secrets hosts say who releases a secret and where it goes unasked", async () => {
        server.answer = hostsDaemon([GITHUB, CONNECTOR, STRIPE_OFF], [DATABASE]);
        const gates = (await run(server.port, "secrets", ["gates"])).stdout;
        expect(gates).toMatch(/^DATABASE_URL .*bob@corp\.com must release it.*host guard off/m);
        expect(gates).toMatch(/^GITHUB_TOKEN .*host guard on: goes unasked only to api\.github\.com,/m);
        expect(gates).toMatch(/^STRIPE_KEY .*host guard off/m);
        const vaulted = await run(server.port, "secrets", ["hosts", "github/token"]);
        expect(vaulted.stdout).toMatch(/^github \(connected account\) — host guard on.*api\.github\.com, github\.com/);
    });

    it("secrets hosts add, remove, off and on send the whole guard as it should stand, a pasted URL read as its host", async () => {
        const change = async (guards: readonly SecretHostGuard[], ...args: string[]): Promise<unknown[]> => {
            server.answer = hostsDaemon(guards);
            await run(server.port, "secrets", ["hosts", ...args]);
            const sent = server.seen.at(-1);
            return [sent?.path, SecretHostGuardSetSchema.parse(sent?.body)];
        };
        const conversationId = "conv-cli";
        expect(await change([], "STRIPE_KEY", "add", "https://API.Stripe.com/v1/charges", "files.stripe.com")).toEqual([
            "/secrets/hosts/STRIPE_KEY",
            { subject: "STRIPE_KEY", guard: true, hosts: ["api.stripe.com", "files.stripe.com"], conversationId },
        ]);
        expect((await change([GITHUB], "GITHUB_TOKEN", "add", "uploads.github.com"))[1]).toMatchObject({ hosts: ["api.github.com", "uploads.github.com"] });
        // Down to none leaves the guard on, where every use asks.
        expect((await change([GITHUB], "GITHUB_TOKEN", "remove", "api.github.com"))[1]).toMatchObject({ guard: true, hosts: [] });
        // A connector's, through a vault name: its hosts are kept for when it is turned back on.
        const connector = { subject: "github", kind: "capability", hosts: CONNECTOR.hosts, conversationId };
        expect(await change([CONNECTOR], "github/token", "off")).toEqual(["/secrets/hosts/github", { ...connector, guard: false }]);
        expect((await change([{ ...CONNECTOR, guard: false, source: "owner" }], "github", "on"))[1]).toMatchObject({ subject: "github", hosts: CONNECTOR.hosts, guard: true });
    });

    it("secrets hosts remove refuses a host the guard does not hold, without asking the daemon to change anything", async () => {
        server.answer = hostsDaemon([GITHUB]);
        expect((await run(server.port, "secrets", ["hosts", "GITHUB_TOKEN", "remove", "evil.example"])).code).toBe(2);
        expect(server.seen.map((seen) => seen.method)).toEqual(["GET", "GET"]);
    });

    // Under Comfort the owner's guardrails let a guarded secret go anywhere unasked: the guard stays on, kept for a turn
    // that takes in outside content, and loosening it would change nothing the agent can use, so no card goes up for it.
    it("under Comfort a guarded secret reads as going anywhere unasked, and turning its guard off asks nobody", async () => {
        const listed = async (guardrails: Partial<Guardrails>, ...args: string[]) => {
            server.answer = hostsDaemon([GITHUB], [], guardrails);
            return (await run(server.port, "secrets", ["hosts", "GITHUB_TOKEN", ...args])).stdout;
        };
        expect(await listed({})).toContain("the owner's guardrails let it go anywhere unasked");
        expect(await listed({}, "off")).toContain("GITHUB_TOKEN already goes anywhere unasked");
        expect(server.seen.some((seen) => seen.method === "PUT")).toBe(false);
        // An item for the one secret beats the use case.
        expect(await listed({ items: { "secrets.newHost:GITHUB_TOKEN": "queue" } })).toContain("anywhere else is queued for the owner");
    });

    it("needs lists this conversation's needs, cancel withdraws one, and done closes one with what the agent saw", async () => {
        const id = { id: "need-a1b2c" };
        server.answer = at(["needs", "mine"], NeedsListSchema.parse({ needs: [OPEN_NEED] }), {});
        expect(await run(server.port, "needs", [])).toMatchObject({ code: 0, stdout: "need-a1b2c  open      The OPENAI_API_KEY secret\n" });
        server.answer = at(["needs", "withdraw"], { ...OPEN_NEED, status: "cancelled" }, id);
        expect((await run(server.port, "needs", ["cancel", id.id])).code).toBe(0);
        server.answer = at(["needs", "done"], { ...OPEN_NEED, status: "met", byAgent: true }, id);
        expect((await run(server.port, "needs", ["done", id.id])).code).toBe(2);
        expect((await run(server.port, "needs", ["done", id.id, "--how", "the purge answered 200"])).code).toBe(0);
        expect(server.seen.at(-1)?.body).toEqual({ how: "the purge answered 200" });
        expect(server.seen).toHaveLength(3);
    });

    // Every failure is said on stdout, where an agent's tool reads it, and never as a refusal a person gave.
    it("a refusal exits 1; a typo, an unreachable or failing daemon and an unreadable answer exit 2", async () => {
        const request = (...args: string[]) => run(server.port, "capabilities", ["request", "github", ...args]);
        expect(await request("--targte", "github.com")).toEqual({ code: 2, stdout: "capabilities: unknown option --targte\n", stderr: "" });
        expect(server.seen).toEqual([]);
        server.answer = raised({ state: "refused", code: "unknown_capability", message: "No entry." });
        expect(await request()).toEqual({ code: 1, stdout: "No entry.\n", stderr: "" });
        server.answer = () => ({ status: 503, body: { message: "daemon restarting" } });
        expect(await request()).toEqual({ code: 2, stdout: "capabilities: daemon restarting\n", stderr: "" });
        server.answer = () => ({ status: 200, body: { state: "unknown", message: "bad verdict" } });
        expect(await request()).toMatchObject({ code: 2, stdout: expect.stringContaining("unreadable answer") });
        const stopped = await daemon();
        await stopped.close();
        expect(await run(stopped.port, "capabilities", ["request", "github"])).toMatchObject({ code: 2, stdout: expect.stringContaining("ECONNREFUSED"), stderr: "" });
    });

});

// The catalogue as a sandbox serves it, its watch kinds the connectors extension's (2026-11-26): what `--watch` is checked
// against before anything is asked, and what a listing names a source by.
const CATALOG = { sources: [], templates: [], watchKinds: BUILT_IN_WATCH_KINDS };
const withKinds =
    (inner: Daemon["answer"]): Daemon["answer"] =>
    (seen) =>
        `${seen.method} ${seen.path}` === declared(["automations", "catalog"], undefined) ? { status: 200, body: CATALOG } : inner(seen);

describe("the automations command speaks the automations and needs contracts", () => {
    let server: Daemon;
    // What the command asked beyond reading the catalogue.
    const asked = () => server.seen.filter((seen) => seen.method !== "GET");
    beforeAll(async () => {
        server = await daemon();
    });
    afterAll(async () => {
        await server.close();
    });
    beforeEach(() => {
        server.seen.length = 0;
    });

    it("propose sends one automation ask: the source, a schedule off the hour, this conversation as its target", async () => {
        server.answer = withKinds(
            raised({ state: "open", message: "Asked a person: Run an automation unattended: Bun 1.4.3 is published.", need: OPEN_NEED }),
        );
        const result = await run(server.port, "automations", [
            "propose",
            "bun-1-4-3",
            "--watch",
            "npm",
            "--with",
            "package=bun",
            "--with",
            "range=>=1.4.3",
            "--until",
            "first-fire",
            "--note",
            "Bun 1.4.3 is published",
            "--prompt",
            "Carry out the bun check migration plan.",
            "--why",
            "bun check ships in 1.4.3",
        ]);
        expect(result.code).toBe(3);
        const body = NeedRaiseSchema.parse(asked()[0]?.body);
        expect(body.why).toBe("bun check ships in 1.4.3");
        const ask = body.ask;
        if (ask.kind !== "automation") {
            throw new Error(`expected an automation ask, got ${ask.kind}`);
        }
        expect(ask.automation).toMatchObject({
            id: "bun-1-4-3",
            enabled: true,
            source: { kind: "npm", package: "bun", range: ">=1.4.3" },
            until: "first-fire",
            target: { kind: "conversation", conversationId: "here" },
            note: "Bun 1.4.3 is published",
            prompt: "Carry out the bun check migration plan.",
        });
        // Every 6 hours by default, on a minute of its own rather than :00.
        expect(ask.automation.trigger).toMatchObject({ kind: "schedule" });
        expect(ask.automation.trigger.kind === "schedule" ? ask.automation.trigger.cron : "").toMatch(/^\d{1,2} \*\/6 \* \* \*$/);
        expect(ask.automation.models).toBeUndefined();
    });

    it("a kind's parameters are its declared fields, a switch named alone, and a new agent names its rung or its models", async () => {
        server.answer = withKinds(raised(OPEN));
        const releases = ["propose", "x", "--watch", "github-release", "--with", "repo=oven-sh/bun", "--prompt", "p"];
        await run(server.port, "automations", [...releases, "--with", "prereleases", "--target", "new", "--model", "claude/claude-sonnet-4-6:low"]);
        await run(server.port, "automations", [...releases, "--target", "new", "--rung", "high"]);
        await run(server.port, "automations", [...releases, "--target", "notify"]);
        const source = { kind: "github-release", repo: "oven-sh/bun" };
        expect(asked().map((seen) => NeedRaiseSchema.parse(seen.body).ask)).toMatchObject([
            { automation: { source: { ...source, prereleases: true }, target: { kind: "agent" }, models: [{ provider: "claude", model: "claude-sonnet-4-6", effort: "low" }] } },
            { automation: { source, target: { kind: "agent" }, setup: "high" } },
            { automation: { source, target: { kind: "notify" } } },
        ]);
        expect((await run(server.port, "automations", [...releases, "--target", "new", "--rung", "high", "--model", "claude/claude-sonnet-4-6"])).code).toBe(2);
        expect(asked()).toHaveLength(3);
    });

    it("a kind's fields are held before anything is asked", async () => {
        server.answer = withKinds(raised(OPEN));
        const propose = async (...source: string[]) => (await run(server.port, "automations", ["propose", "x", ...source, "--prompt", "p"])).stdout;
        expect(await propose("--watch", "github-release", "--with", "repo=bun")).toContain("Repository must look like owner/name");
        expect(await propose("--watch", "npm", "--with", "version=1")).toContain("a npm watch has no version");
        expect(await propose("--watch", "npm")).toContain("a npm watch needs --with package=<package>");
        expect(await propose("--watch", "pypi", "--with", "package=x")).toContain("no extension here checks pypi watches");
        expect(asked()).toEqual([]);
    });

    it("propose --on asks for a listener that starts a new agent, its senders wearing the role it names", async () => {
        server.answer = raised({ state: "open", message: "Asked.", need: OPEN_NEED });
        const result = await run(server.port, "automations", [
            "propose",
            "gmail-from-boss",
            "--on",
            "google",
            "--event",
            "mail",
            "--max-delay",
            "2h",
            "--from",
            "boss@example.com",
            "--from",
            "deputy@example.com",
            "--as",
            "mail-reader",
            "--rung",
            "high",
            "--prompt",
            "Act on the mail.",
            "--why",
            "react to the boss's mail",
        ]);
        expect(result.code).toBe(3);
        const ask = NeedRaiseSchema.parse(server.seen[0]?.body).ask;
        if (ask.kind !== "automation") {
            throw new Error(`expected an automation ask, got ${ask.kind}`);
        }
        expect(ask.automation).toEqual({
            id: "gmail-from-boss",
            enabled: true,
            trigger: { kind: "listener", provider: "google", eventType: "mail", maxDelayMinutes: 120 },
            target: { kind: "agent" },
            setup: "high",
            actsAs: "mail-reader",
            senders: { rules: [{ ids: ["boss@example.com", "deputy@example.com"], actsAs: "mail-reader" }], others: "ignore" },
            prompt: "Act on the mail.",
        });
    });

    it("sources lists each listener from the catalogue the contract declares, with the flags that narrow it", async () => {
        server.answer = (seen) =>
            `${seen.method} ${seen.path}` === declared(["automations", "catalog"], undefined)
                ? {
                      status: 200,
                      body: {
                          sources: [
                              {
                                  provider: "google",
                                  label: "Google Workspace",
                                  events: [{ value: "mail", label: "New mail", catchesUp: true }, { value: "event", label: "Starting soon" }],
                                  channel: { label: "Gmail label", placeholder: "every inbox" },
                                  sender: { label: "Sender address", placeholder: "name@example.com" },
                                  mentionLabel: "Only mail addressed to you",
                                  requires: ["google"],
                                  enabled: true,
                              },
                          ],
                          templates: [],
                      },
                  }
                : { status: 404, body: { message: `nothing at ${seen.path}` } };
        const result = await run(server.port, "automations", ["sources"]);
        expect(result.code).toBe(0);
        expect(result.stdout).toContain("google — Google Workspace");
        expect(result.stdout).toContain("--event mail");
        expect(result.stdout).toContain("--max-delay mail can wait");
    });

    it("check runs one source through the route the contract declares and exits by whether it passes", async () => {
        server.answer = withKinds((seen) =>
            `${seen.method} ${seen.path}` === declared(["automations", "check"], seen.body)
                ? { status: 200, body: { pass: false, saw: "no published version of bun satisfies >=1.4.3 yet (latest is 1.4.2)" } }
                : { status: 404, body: { message: `nothing at ${seen.path}` } },
        );
        const result = await run(server.port, "automations", ["check", "--watch", "npm", "--with", "package=bun", "--with", "range=>=1.4.3"]);
        expect(result).toMatchObject({ code: 1, stdout: "does not pass: no published version of bun satisfies >=1.4.3 yet (latest is 1.4.2)\n" });
        expect(asked()[0]?.body).toEqual({ source: { kind: "npm", package: "bun", range: ">=1.4.3" } });
    });

    it("the listing says what each automation checks, in its kind's own words, where it goes and what it saw last", async () => {
        server.answer = withKinds((seen) =>
            seen.method === "GET" && seen.path === "/automations"
                ? {
                      status: 200,
                      body: {
                          automations: [
                              {
                                  id: "bun-1-4-3",
                                  enabled: true,
                                  trigger: { kind: "schedule", cron: "17 */6 * * *" },
                                  source: { kind: "npm", package: "bun", range: ">=1.4.3" },
                                  until: "first-fire",
                                  target: { kind: "conversation", conversationId: "rapid-ridge" },
                                  note: "Bun 1.4.3 is published",
                                  prompt: "Carry on.",
                                  runs: [],
                                  watch: { armedAt: Date.now() - 3_600_000, checkedAt: Date.now() - 60_000, waiting: "no published version yet" },
                              },
                          ],
                      },
                  }
                : { status: 404, body: {} },
        );
        const result = await run(server.port, "automations", []);
        expect(result.code).toBe(0);
        expect(result.stdout).toContain("bun-1-4-3 [on] cron 17 */6 * * *");
        expect(result.stdout).toContain("checks npm bun@>=1.4.3 → continues rapid-ridge");
        expect(result.stdout).toContain("checked 1m ago · waiting: no published version yet");
    });
});

// One verb family toward every other sandbox (2026-12-19, bin/contacts): each verb sends the body its route takes, and
// every older name (messages send, sandboxes send, projects report, agents delegate|redirect|links) runs it unchanged.
describe("the contacts command speaks the s2s, drop, report and delegate routes, and the older names run it", () => {
    let server: Daemon;
    const OPS = S2sContactSchema.parse({
        id: "c-ops",
        address: "ops.acme.example",
        name: "Ops",
        host: "ops.acme.example",
        domains: [],
        fingerprint: `isk2:${"a".repeat(52)}`,
        scope: { kind: "sandbox" },
        state: "accepted",
        grants: {},
        theirGrants: { task: { approve: false, turnsPerHour: 20, control: true } },
        about: { description: "Operations", projects: ["acme/infra", "status"] },
        holdsWake: false,
        notices: [],
        origin: "paired",
        createdAt: 1,
        updatedAt: 1,
    });
    // The chat the commands here run in follows Ops.
    const MOON = S2sFollowSchema.parse({ id: "f-1", contact: "c-ops", chat: "conv-cli", ask: "Keep the changelog.", by: { kind: "conversation", id: "conv-cli" }, createdAt: 1 });
    // An envelope's id is a UUIDv7, as the daemon mints it.
    const MESSAGE_ID = "0190a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6b";
    // The routes these verbs reach, each answered as the daemon would; anything else is a 404 the test would see.
    const answers = (seen: Seen): { status: number; body: unknown } => {
        const route = `${seen.method} ${seen.path}`;
        if (route === "GET /s2s/contacts") {
            return { status: 200, body: S2sContactsListSchema.parse({ contacts: [OPS, { ...OPS, id: "c-ada", name: "ada-ops", scope: { kind: "person", person: "ada@acme.test" } }] }) };
        }
        if (route === "GET /s2s/follows") {
            return { status: 200, body: S2sFollowsSchema.parse({ follows: [MOON] }) };
        }
        if (route === "POST /s2s/follows") {
            return { status: 200, body: S2sFollowSchema.parse(MOON) };
        }
        if (route === `DELETE /s2s/follows/${MOON.id}`) {
            return { status: 200, body: { ok: true } };
        }
        if (route === "POST /s2s/messages") {
            return { status: 200, body: S2sMessageSendOutcomeSchema.parse({ state: "queued", id: MESSAGE_ID, thread: "t-1", first: { state: "sent" } }) };
        }
        if (route === "POST /account/drops") {
            return { status: 200, body: DropSendOutcomeSchema.parse({ state: "asked", reason: "they have not allowed it yet", needId: "need-1" }) };
        }
        if (route === "POST /account/outbox") {
            return { status: 200, body: AccountSendOutcomeSchema.parse({ state: "delivered", to: "billing", id: "iss-1" }) };
        }
        if (route === "POST /children/delegate") {
            return { status: 200, body: { ok: true, id: "linked-1", note: "Handed to Ops." } };
        }
        return raised({ state: "open", message: "Asked.", need: OPEN_NEED })(seen);
    };
    const routes = (): string[] => server.seen.map((seen) => `${seen.method} ${seen.path}`);

    beforeAll(async () => {
        server = await daemon();
        server.answer = answers;
    });
    afterAll(async () => {
        await server.close();
    });
    beforeEach(() => {
        server.seen.length = 0;
    });

    it("send goes to a contact named by its name as a message, and to a sandbox that is none as the person", async () => {
        const sent = await run(server.port, "contacts", ["send", "ops", "--text", "The build passes.", "--subject", "CI"]);
        expect(sent.code).toBe(0);
        expect(sent.stdout).toContain(`Delivered as ${MESSAGE_ID} in thread t-1`);
        expect(S2sMessageSendSchema.parse(server.seen[1]?.body)).toEqual({ to: "c-ops", text: "The build passes.", subject: "CI", files: [] });
        server.seen.length = 0;
        const asked = await run(server.port, "contacts", ["send", "billing", "--text", "Here is the log."]);
        expect(asked.code).toBe(3);
        expect(routes()).toEqual(["GET /s2s/contacts", "POST /account/drops"]);
        expect(DropSendSchema.parse(server.seen[1]?.body)).toEqual({ sandbox: "billing", files: [], note: "Here is the log." });
    });

    it("send names a chat over there after the contact, as --wake once did, to a contact and as the person, and nothing is sent without words or files", async () => {
        await run(server.port, "contacts", ["send", "ops/conv-there", "--text", "Look now."]);
        expect(S2sMessageSendSchema.parse(server.seen.at(-1)?.body)).toEqual({ to: "c-ops", files: [], text: "Look now.", chat: "conv-there" });
        await run(server.port, "contacts", ["send", "ada-ops", "--text", "Look now.", "--wake", "conv-there", "--thread", "t-1"]);
        expect(S2sMessageSendSchema.parse(server.seen.at(-1)?.body)).toEqual({ to: "c-ada", files: [], text: "Look now.", chat: "conv-there", thread: "t-1" });
        await run(server.port, "contacts", ["send", "billing/conv-there", "--text", "Look now."]);
        expect(DropSendSchema.parse(server.seen.at(-1)?.body)).toEqual({ sandbox: "billing", files: [], note: "Look now.", wake: "conv-there" });
        server.seen.length = 0;
        expect((await run(server.port, "contacts", ["send", "ops", "--text", " "])).code).toBe(2);
        expect((await run(server.port, "contacts", ["send", "nobody", "--text", "x", "--thread", "t-1"])).code).toBe(2);
        expect(routes()).toEqual(["GET /s2s/contacts"]);
    });

    it("task hands the work to the delegate route, --as-me as the person, and agents delegate --to is that", async () => {
        const handed = await run(server.port, "contacts", ["task", "ops", "--description", "p99", "--", "-check the p99 on checkout"]);
        expect(handed).toMatchObject({ code: 0, stdout: "linked-1\n", stderr: "Handed to Ops.\n" });
        await run(server.port, "contacts", ["task", "ops", "--as-me", "Check the build."]);
        await run(server.port, "agents", ["delegate", "--to", "ops", "--description", "build", "Check the build."]);
        expect(server.seen.map((seen) => seen.body)).toEqual([
            { to: "ops", task: "-check the p99 on checkout", description: "p99" },
            { to: "ops", task: "Check the build.", via: "person" },
            { to: "ops", task: "Check the build.", via: "person", description: "build" },
        ]);
        expect(routes().every((route) => route === "POST /children/delegate")).toBe(true);
    });

    it("report sends the problem to the outbox, and projects report runs it", async () => {
        const reported = await run(server.port, "contacts", ["report", "github.com/acme/billing", "--title", "Invoices answer 500", "--detail", "since 09:00"]);
        expect(reported).toMatchObject({ code: 0, stdout: "Delivered to billing, filed there as issue iss-1.\n" });
        await run(server.port, "projects", ["report", "github.com/acme/billing", "--title", "Invoices answer 500"]);
        expect(server.seen.map((seen) => AccountSendSchema.parse(seen.body))).toEqual([
            { project: "github.com/acme/billing", report: { kind: "detection", message: "Invoices answer 500", description: "since 09:00" } },
            { project: "github.com/acme/billing", report: { kind: "detection", message: "Invoices answer 500" } },
        ]);
    });

    it("forward and add raise the person's card: a message sent on, a request to an address, an own sandbox paired", async () => {
        expect((await run(server.port, "contacts", ["forward", "ops", "--why", "it is about ops"])).code).toBe(3);
        await run(server.port, "contacts", ["add", "billing.acme.example", "--note", "From ops."]);
        await run(server.port, "contacts", ["add", "billing"]);
        // Each a raise the daemon takes; compared as sent, before the schema fills in a contact's default grants.
        const bodies = server.seen.map((seen) => seen.body);
        bodies.forEach((body) => NeedRaiseSchema.parse(body));
        expect(bodies).toEqual([
            { ask: { kind: "redirect", target: "ops" }, why: "it is about ops" },
            { ask: { kind: "contact", action: "add", address: "billing.acme.example", note: "From ops." } },
            { ask: { kind: "contact-pair", sandbox: "billing" } },
        ]);
    });

    it("lists each contact with what it may do here and what it lets this sandbox do there; agents links runs it", async () => {
        const listed = await run(server.port, "agents", ["links"]);
        expect(listed.code).toBe(0);
        expect(listed.stdout).toContain("c-ops  Ops  ops.acme.example  accepted  the sandbox");
        expect(listed.stdout).toContain("    about: Operations — acme/infra, status\n");
        expect(listed.stdout).toContain("lets this sandbox there: message (into the chats it answers), task");
        expect(listed.stdout).toContain("followed by the chat conv-cli: Keep the changelog.");
        expect(routes()).toEqual(["GET /s2s/contacts", "GET /s2s/follows"]);
    });

    it("follow has this chat hear a contact or one thread, and unfollow ends that one", async () => {
        const followed = await run(server.port, "contacts", ["follow", "ops", "--do", "Keep the changelog."]);
        expect(followed).toMatchObject({ code: 0, stdout: expect.stringContaining("This chat hears every message of Ops from now on") });
        expect(S2sFollowSetSchema.parse(server.seen.at(-1)?.body)).toEqual({ contact: "c-ops", ask: "Keep the changelog." });
        await run(server.port, "contacts", ["follow", "ops", "--thread", "t-1"]);
        expect(S2sFollowSetSchema.parse(server.seen.at(-1)?.body)).toEqual({ contact: "c-ops", thread: "t-1" });
        expect(await run(server.port, "contacts", ["unfollow", "ops", "--thread", "t-1"])).toMatchObject({ code: 0, stdout: "This chat does not follow thread t-1.\n" });
        expect(await run(server.port, "contacts", ["unfollow", "ops"])).toMatchObject({ code: 0, stdout: expect.stringContaining("Ended.") });
        expect(routes().at(-1)).toBe("DELETE /s2s/follows/f-1");
    });
});
