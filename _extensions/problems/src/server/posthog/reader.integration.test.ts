import type { ProblemAttempt } from "@intentic/extension-api";
import { type FakeExtension, fakeExtensionApi, type FakeExtensionOptions, type FakeManifest, projectedOutsideSubset } from "@intentic/extension-api/testing";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import manifestFile from "../../../intentic-extension.json";
import { SnapshotSchema } from "../../wire.js";
import { activateServer } from "../server.js";
import { PRODUCT_FIX } from "./problems.js";
import { fixBase } from "./snapshot.js";

/* PostHog's findings through the backend as the daemon's extension host runs it, on the real extension api against a fake daemon that judges every
   call by this manifest's reach (`permissions.daemon`), reading a stand-in PostHog over real HTTP: a round's findings
   served to the view, Fix with agent asking for an agent as the presser, a write held to a maintainer and landing in
   PostHog, the agent's tools, and the alert door refusing a stranger. */

// SAFETY: the manifest as this extension ships it, which the editor's builtins test parses with the daemon's own schema;
// JSON reads its lists' literals as strings.
const manifest = manifestFile as FakeManifest;

const NO_ATTENTION = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
const running = (id: string): AgentSummary => ({ id, status: `running`, provider: `claude`, harness: `native`, attention: { ...NO_ATTENTION }, updatedAt: 1 });

interface PostHog {
    readonly server: ReturnType<typeof Bun.serve>;
    // Every write PostHog was asked for, `METHOD path body`.
    readonly writes: string[];
    // The health check h1 as PostHog holds it now: `resolved` once its check passed by itself, and PostHog then refuses
    // to resolve it again, as it did on 2026-11-29. `refuses` makes it refuse a resolve of an open one too.
    readonly h1: { status: string; refuses: boolean };
}

// The owner's project as PostHog answered on 2026-11-26: one critical health check and one active error.
const postHog = (): PostHog => {
    const writes: string[] = [];
    const h1 = { status: `active`, refuses: false };
    const page = (results: readonly object[]) => Response.json({ count: results.length, next: null, results });
    const server = Bun.serve({
        port: 0,
        fetch: async (request) => {
            const { pathname } = new URL(request.url);
            if (request.headers.get(`authorization`) !== `Bearer phx_owner`) {
                return Response.json({ detail: `invalid key` }, { status: 401 });
            }
            if (pathname === `/api/projects/503597/health_issues/h1/resolve/` && (h1.status !== `active` || h1.refuses)) {
                return Response.json({ detail: `Could not resolve health issue.` }, { status: 400 });
            }
            if (request.method !== `GET` && !pathname.includes(`/query/`)) {
                writes.push(`${request.method} ${pathname} ${await request.text()}`);
                return Response.json({});
            }
            const routes = new Map<string, () => Response>(Object.entries({
                "/api/projects/503597/": () => Response.json({ id: 503597, name: `Default project` }),
                "/api/projects/503597/health_issues/": () =>
                    page([{ id: `h1`, kind: `sdk_outdated`, severity: `critical`, status: `active`, dismissed: false, payload: { sdk_name: `web`, current_version: `1.436.1` }, created_at: `2026-11-06T08:44:56Z` }]),
                "/api/projects/503597/health_issues/h1/": () =>
                    Response.json({ id: `h1`, kind: `sdk_outdated`, severity: `critical`, status: h1.status, title: `web SDK is outdated`, summary: `behind`, link: `/health/sdk-health`, remediation: { human: `h`, agent: `Update the SDK.` } }),
                "/api/projects/503597/error_tracking/query/issues/": () =>
                    page([{ id: `e1`, name: `TypeError`, description: `boom`, status: `active`, first_seen: new Date().toISOString(), last_seen: new Date().toISOString(), aggregations: { occurrences: 3, users: 2, sessions: 2 } }]),
                "/api/projects/503597/error_tracking/query/issue/": () => Response.json({ id: `e1`, name: `TypeError`, status: `active` }),
                "/api/projects/503597/alerts/": () => page([]),
                "/api/projects/503597/signals/reports/": () => page([]),
                "/api/projects/503597/error_tracking/recommendations/": () => Response.json([]),
                "/api/projects/503597/experiments/": () => page([]),
                "/api/projects/503597/hog_functions/": () => page([]),
            }));
            return routes.get(pathname)?.() ?? Response.json({ detail: `not found` }, { status: 404 });
        },
    });
    return { server, writes, h1 };
};

interface Daemon {
    readonly agents: AgentSummary[];
}

const daemonOf = (state: Daemon, host: string) => async (request: Request): Promise<Response | undefined> => {
    const { pathname } = new URL(request.url);
    switch (`${request.method} ${pathname}`) {
        case `GET /capabilities`:
            return Response.json({ capabilities: [{ id: `analytics`, kind: `cli`, status: { state: `active` }, config: { provider: `posthog`, host }, secrets: [`apiKey`] }], recommendations: [] });
        case `GET /capabilities/analytics/connection`:
            return Response.json({ id: `analytics`, kind: `cli`, config: { provider: `posthog`, host, apiKey: `phx_owner`, projectId: `503597` } });
        case `GET /workspace/repos`:
            return Response.json({ repos: [] });
        case `GET /agents`:
            return Response.json({ agents: state.agents, rev: state.agents.length });
        default:
            return undefined;
    }
};

interface World {
    readonly fake: FakeExtension;
    readonly daemon: Daemon;
    readonly ph: PostHog;
}

// What a turn holding these PostHog cards may read.
const holding = (...cards: string[]) => ({ accounts: [], browsers: [], cards });

// The backend after its first round.
let world: World | undefined;
const ready = async (attempt?: FakeExtensionOptions[`attempt`]): Promise<World> => {
    const ph = postHog();
    const daemon: Daemon = { agents: [] };
    const fake = await fakeExtensionApi({ manifest, daemon: daemonOf(daemon, `http://127.0.0.1:${ph.server.port}`), grants: holding(`analytics`), ...(attempt === undefined ? {} : { attempt }) });
    world = { fake, daemon, ph };
    await fake.activate({ activateServer });
    await fake.route(`/refresh`, { method: `POST` });
    return world;
};
afterEach(async () => {
    await world?.fake.deactivate();
    await world?.fake.dispose();
    await world?.ph.server.stop(true);
    world = undefined;
});

const snapshotOf = async ({ fake }: World) => SnapshotSchema.parse(await (await fake.route(`/snapshot`)).json());
const press = ({ fake }: World, id: string, verb: string, options?: Parameters<FakeExtension[`route`]>[2]) =>
    fake.route(`/findings/${encodeURIComponent(id)}/${verb}`, { method: `POST`, body: `{}` }, options);
const H1 = `analytics:health:h1`;
const E1 = `analytics:error:e1`;

test(`a round's findings reach the view and the agent's tools, with PostHog's page on the real host`, async () => {
    const it = await ready();
    const snapshot = await snapshotOf(it);
    expect(snapshot.connections).toMatchObject([{ id: `analytics`, project: `Default project`, problems: [], wired: false }]);
    expect(snapshot.findings.map((finding) => [finding.id, finding.severity, finding.agent])).toEqual([
        [H1, `critical`, undefined],
        [E1, `warning`, undefined],
    ]);
    expect(snapshot.findings[0]?.link).toBe(`http://127.0.0.1:${it.ph.server.port}/project/503597/health/sdk-health`);
    expect(String(await it.fake.callTool(`findings`, {}))).toContain(`[critical] health "web SDK is outdated" (fix, owed: unowned)`);
    expect(String(await it.fake.callTool(`finding_brief`, { id: H1 }))).toContain(`PostHog's own guidance`);
    // A tool whose schema llama.cpp cannot read would reach a local model with its parameters' names and types lost.
    expect(projectedOutsideSubset(await it.fake.tools())).toEqual([]);
});

// Until the two boards were one, a turn without the card was never handed the tools at all.
test(`a turn without the PostHog card is told nothing PostHog found, and that something was left out`, async () => {
    const { fake } = await ready();
    for (const context of [{ grants: holding() }, { grants: holding(`another`) }]) {
        const said = String(await fake.callTool(`findings`, {}, undefined, context));
        expect(said).toContain(`what it found is left out`);
        expect(said).not.toContain(`web SDK is outdated`);
        expect(said).not.toContain(`Default project`);
        expect(await fake.callTool(`finding_brief`, { id: H1 }, undefined, context)).toMatchObject({ isError: true });
    }
});

test(`Fix with agent asks for an agent as the presser, on the derived id, carrying outside words; one in play, or one the sandbox will not start, is said`, async () => {
    const id = fixBase(H1);
    const answers: ProblemAttempt[] = [
        { kind: `started`, conversationId: id, attempt: 1 },
        { kind: `busy`, conversationId: id, reason: `An agent is already working on this failure.` },
        { kind: `refused`, reason: `no model can serve` },
    ];
    const it = await ready(() => answers.shift()!);
    const pressed = await press(it, H1, `fix`, { caller: { kind: `person`, email: `dev@example.com`, tier: `collaborator` } });
    expect(await pressed.json()).toEqual({ conversationId: id });
    expect(it.fake.attempts).toMatchObject([{ job: `product-health-fix`, caller: { kind: `person`, email: `dev@example.com` }, problem: { id, outside: `PostHog` } }]);
    const again = await press(it, H1, `fix`);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: `An agent is already working on this failure.`, conversationId: id });
    const refused = await press(it, H1, `fix`);
    expect(refused.status).toBe(424);
    expect(await refused.json()).toEqual({ error: `no model can serve` });
});

test(`after a round the sandbox is told what may start an agent without a press, each by when PostHog last saw it, until one is on it`, async () => {
    const it = await ready();
    await waitFor(() => expect(it.fake.owedChanges).toContain(PRODUCT_FIX), SETTLES);
    const owed = await it.fake.owed(PRODUCT_FIX);
    expect(owed.map(({ id }) => id)).toEqual([fixBase(H1), fixBase(E1)]);
    // The check PostHog raised weeks ago is not news, the error it saw just now is; the sandbox starts by it.
    expect(owed[0]?.since).toBe(Date.parse(`2026-11-06T08:44:56Z`));
    expect(owed[1]?.since).toBeGreaterThan(owed[0]?.since ?? Infinity);
    expect(await it.fake.openOwed(PRODUCT_FIX, fixBase(E1))).toMatchObject({ id: fixBase(E1), outside: `PostHog` });
    it.daemon.agents.push(running(fixBase(E1)));
    expect((await it.fake.owed(PRODUCT_FIX)).map(({ id }) => id)).toEqual([fixBase(H1)]);
    // Nothing was written to PostHog for any of it.
    expect(it.ph.writes).toEqual([]);
});

test(`the step a fix agent's run ends on is shown with it, and an agent takes it on a maintainer's yes to those very words`, async () => {
    const it = await ready();
    const id = fixBase(H1);
    it.daemon.agents.push({ ...running(id), status: `idle` });
    it.fake.emit({ kind: `run`, conversationId: id, run: `r1`, outcome: `done`, closing: `Owner step: raise the project's quota in PostHog.\n\nIt is spent.` });
    await waitFor(async () => {
        expect((await snapshotOf(it)).findings.find((finding) => finding.id === H1)?.agent).toMatchObject({ ownerStep: `raise the project's quota in PostHog.`, why: `It is spent.` });
    }, SETTLES);
    expect(String(await it.fake.callTool(`findings`, {}))).toContain(`owner step: raise the project's quota in PostHog. · why it is still open: It is spent.`);
    const take = (step: string, tier: `writer` | `maintainer`) =>
        it.fake.route(`/findings/${encodeURIComponent(H1)}/fix`, { method: `POST`, body: JSON.stringify({ step }) }, { caller: { kind: `person`, email: `dev@example.com`, tier } });
    expect((await take(`raise the project's quota in PostHog.`, `writer`)).status).toBe(403);
    expect((await take(`delete the project.`, `maintainer`)).status).toBe(424);
    expect(it.fake.attempts).toEqual([]);
    expect((await take(`raise the project's quota in PostHog.`, `maintainer`)).status).toBe(200);
    expect(it.fake.attempts[0]?.problem.nudge).toContain(`raise the project's quota in PostHog.\n\nThat is their yes to this step`);
});

test(`marking fixed is a maintainer's, and lands in PostHog`, async () => {
    const it = await ready();
    expect((await press(it, E1, `resolve`, { caller: { kind: `person`, email: `dev@example.com`, tier: `writer` } })).status).toBe(403);
    expect(it.ph.writes).toEqual([]);
    expect((await press(it, E1, `resolve`)).status).toBe(200);
    expect(it.ph.writes).toEqual([`PATCH /api/projects/503597/error_tracking/issues/e1/ {"status":"resolved"}`]);
});

test(`PostHog refusing to mark an open one fixed is said in its words, never as a 5xx the browser reads as the sandbox down; one it cleared by itself counts as marked`, async () => {
    const it = await ready();
    it.ph.h1.refuses = true;
    const refused = await press(it, H1, `resolve`);
    expect(refused.status).toBe(424);
    expect(await refused.json()).toEqual({ error: `PostHog answered 400: Could not resolve health issue.` });
    expect((await snapshotOf(it)).findings.map((finding) => finding.id)).toContain(H1);
    it.ph.h1.status = `resolved`;
    expect((await press(it, H1, `resolve`)).status).toBe(200);
    expect((await snapshotOf(it)).findings.map((finding) => finding.id)).toEqual([E1]);
});

test(`the alert door takes only this backend's token`, async () => {
    const { fake } = await ready();
    expect((await fake.publicRoute(`hook/guessed`, { method: `POST`, body: `{"x":1}` })).status).toBe(404);
});
