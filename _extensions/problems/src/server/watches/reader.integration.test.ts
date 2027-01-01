import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type FakeExtension, fakeExtensionApi, type FakeManifest, projectedOutsideSubset } from "@intentic/extension-api/testing";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import manifestFile from "../../../intentic-extension.json";
import { type Finding, SnapshotSchema } from "../../wire.js";
import { activateServer } from "../server.js";
import { PRODUCTION_FIX } from "./brief.js";

/* The checks and feeds through the backend as the daemon's extension host runs it, against a fake daemon that judges every call by this manifest's
   reach, reading real services over HTTP and checks from real repositories. */

// SAFETY: the manifest as this extension ships it; JSON reads its lists' literals as strings.
const manifest = manifestFile as FakeManifest;
const KEY = `feed-key`;
const SINCE = `2026-12-28T09:00:00.000Z`;

const NO_ATTENTION = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
const agent = (id: string, status: AgentSummary["status"]): AgentSummary => ({ id, status, provider: `claude`, harness: `native`, attention: { ...NO_ATTENTION }, updatedAt: 1 });

interface World {
    readonly fake: FakeExtension;
    readonly agents: AgentSummary[];
    // What the services answer now.
    readonly service: { overall: string; problems: object[]; feedStatus: number };
    readonly declare: (text: string) => void;
}

const undo: (() => void | Promise<void>)[] = [];
afterEach(async () => {
    for (const each of undo.splice(0).toReversed()) {
        await each();
    }
});

const ready = async (options: { readonly feed?: boolean; readonly checks?: (origin: string) => object } = {}): Promise<World> => {
    const service: World[`service`] = { overall: `operational`, problems: [], feedStatus: 200 };
    const server = Bun.serve({
        port: 0,
        fetch: (request) => {
            if (new URL(request.url).pathname === `/status`) {
                return Response.json({ overall: service.overall });
            }
            return request.headers.get(`authorization`) === `Bearer ${KEY}` ? Response.json({ problems: service.problems }, { status: service.feedStatus }) : new Response(``, { status: 401 });
        },
    });
    undo.push(() => server.stop(true));
    const origin = `http://127.0.0.1:${server.port}`;

    const root = mkdtempSync(join(tmpdir(), `problems-`));
    undo.push(() => rmSync(root, { recursive: true, force: true }));
    const repo = join(root, `infra`);
    const git = (...args: string[]) => execFileSync(`git`, [`-c`, `user.name=t`, `-c`, `user.email=t@example.com`, `-c`, `commit.gpgsign=false`, ...args], { cwd: repo });
    mkdirSync(repo);
    git(`init`, `-q`);
    const declare = (text: string): void => {
        const file = join(repo, `.intentic/operations.json`);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text);
        git(`add`, `.`);
        git(`commit`, `-qm`, `checks`);
    };
    declare(JSON.stringify(options.checks?.(origin) ?? { checks: [] }));

    const agents: AgentSummary[] = [];
    const fake = await fakeExtensionApi({
        manifest,
        workspaceRoot: root,
        daemon: async (request) => {
            switch (`${request.method} ${new URL(request.url).pathname}`) {
                case `GET /capabilities`:
                    return Response.json({ capabilities: options.feed === true ? [{ id: `platform`, kind: `cli`, status: { state: `active` }, config: { provider: `problem-feed`, url: `${origin}/problems` }, secrets: [`key`] }] : [], recommendations: [] });
                case `GET /capabilities/platform/connection`:
                    return Response.json({ id: `platform`, kind: `cli`, config: { provider: `problem-feed`, url: `${origin}/problems`, key: KEY } });
                case `GET /workspace/repos`:
                    return Response.json({ repos: [`infra`] });
                case `GET /agents`:
                    return Response.json({ agents, rev: agents.length });
                default:
                    return undefined;
            }
        },
    });
    undo.push(() => fake.dispose());
    await fake.activate({ activateServer });
    undo.push(() => fake.deactivate());
    return { fake, agents, service, declare };
};

const refreshed = async ({ fake }: World) => SnapshotSchema.parse(await (await fake.route(`/refresh`, { method: `POST` })).json());
const press = ({ fake }: World, problem: Finding, verb: string, options?: Parameters<FakeExtension[`route`]>[2]) => fake.route(`/findings/${problem.id}/${verb}`, { method: `POST`, body: `{}` }, options);
const CAPACITY = { id: `capacity`, severity: `danger`, title: `Out of machines`, detail: `50 of 50 are in use.`, since: SINCE };
const NEAR = { id: `near`, severity: `warning`, title: `Nearly out of machines`, detail: ``, since: SINCE };

test(`a check declared at HEAD fails into a problem the view, the tools and an agent get, and closes by itself`, async () => {
    const it = await ready({ checks: (origin) => ({ checks: [{ name: `Status page`, url: `${origin}/status`, for: `0s`, hint: `Runs on z440.`, expect: [{ at: `overall`, is: `operational` }] }] }) });
    expect(await refreshed(it)).toMatchObject({ findings: [], watches: [{ name: `Status page`, repo: `infra`, state: `ok` }] });
    it.service.overall = `major_outage`;
    const { findings, watches } = await refreshed(it);
    expect(findings).toMatchObject([{ connection: `Status page`, source: `check`, severity: `critical`, untrusted: { detail: `overall is "major_outage", not "operational"` }, hidden: false, actions: [`fix`, `hide`] }]);
    expect(watches[0]?.state).toBe(`problem`);
    expect(String(await it.fake.callTool(`findings`, {}))).toContain(`[critical] check Status page: "Status page"`);
    const brief = String(await it.fake.callTool(`finding_brief`, { id: findings[0]!.id }));
    expect(brief).toContain(`Runs on z440.`);
    expect(brief).toContain(`CHANGE NOTHING THAT RUNS IN PRODUCTION`);
    it.service.overall = `operational`;
    expect((await refreshed(it)).findings).toEqual([]);
    expect(projectedOutsideSubset(await it.fake.tools())).toEqual([]);
});

test(`a feed's problem that can wait is listed as routine, under the rest, and one of a severity nobody knows as trouble`, async () => {
    const it = await ready({ feed: true });
    it.service.problems = [{ ...NEAR, id: `left`, severity: `info`, title: `Leftovers on one machine` }, { ...NEAR, severity: `dire` }];
    expect((await refreshed(it)).findings.map(({ title, severity }) => [title, severity])).toEqual([
        [`Nearly out of machines`, `warning`],
        [`Leftovers on one machine`, `info`],
    ]);
});

test(`a feed's problem is listed by what it named it, where it named it at all`, async () => {
    const it = await ready({ feed: true });
    it.service.problems = [
        { ...CAPACITY, subject: `Machines`, state: `50 of 50 in use` },
        { ...NEAR, id: `blank`, subject: ` `, state: `nearly full` },
        { ...NEAR, subject: `a name `.repeat(20) },
    ];
    expect((await refreshed(it)).findings.map(({ short }) => short)).toEqual([{ subject: `Machines`, detail: `50 of 50 in use` }, undefined, { subject: `a name `.repeat(20).slice(0, 40) }]);
});

test(`a feed is read with its key, only its urgent problems may start an agent, and one an agent is on may not again`, async () => {
    const it = await ready({ feed: true });
    it.service.problems = [CAPACITY, NEAR];
    const { findings } = await refreshed(it);
    expect(findings.map(({ title, connection, since }) => [title, connection, since])).toEqual([
        [`Out of machines`, `platform`, Date.parse(SINCE)],
        [`Nearly out of machines`, `platform`, Date.parse(SINCE)],
    ]);
    await waitFor(() => expect(it.fake.owedChanges).toContain(PRODUCTION_FIX), SETTLES);
    const id = findings[0]!.id;
    // Something that runs is down: its agent does not wait for the night.
    expect(await it.fake.owed(PRODUCTION_FIX)).toMatchObject([{ id, urgent: true }]);
    expect(await it.fake.openOwed(PRODUCTION_FIX, id)).toMatchObject({ id, title: `Out of machines`, outside: `platform` });
    it.agents.push(agent(id, `running`));
    expect(await it.fake.owed(PRODUCTION_FIX)).toEqual([]);
    expect(String(await it.fake.callTool(`findings`, { owed: true }))).not.toContain(`Out of machines`);
});

test(`a feed that answers an error keeps its problems, and says so in the watched list`, async () => {
    const it = await ready({ feed: true });
    it.service.problems = [CAPACITY];
    await refreshed(it);
    it.service.feedStatus = 500;
    expect(await refreshed(it)).toMatchObject({ findings: [{ title: `Out of machines` }], watches: [{ name: `platform`, kind: `feed`, state: `failing` }] });
});

test(`a check that fails again shows the step it was left with, and an agent takes it on a maintainer's yes to those very words`, async () => {
    const it = await ready({ checks: (origin) => ({ checks: [{ name: `Status page`, url: `${origin}/status`, for: `0s`, expect: [{ at: `overall`, is: `operational` }] }] }) });
    it.service.overall = `major_outage`;
    const [first] = (await refreshed(it)).findings;
    it.agents.push(agent(first!.id, `idle`));
    it.fake.emit({ kind: `run`, conversationId: first!.id, run: `r`, outcome: `done`, closing: `Owner step: Press Run on publish.\n\nCause: the minutes are spent.` });
    await waitFor(async () => expect((await refreshed(it)).findings[0]?.agent).toMatchObject({ ownerStep: `Press Run on publish.`, why: `The minutes are spent.` }), SETTLES);
    it.service.overall = `operational`;
    expect((await refreshed(it)).findings).toEqual([]);
    it.service.overall = `major_outage`;
    const [again] = (await refreshed(it)).findings;
    expect(again?.id).not.toBe(first!.id);
    expect(again).toMatchObject({ before: { conversationId: first!.id, step: `Press Run on publish.`, why: `The minutes are spent.` } });
    expect(String(await it.fake.callTool(`finding_brief`, { id: again!.id }))).toContain(`(the last time it went wrong, over by `);
    const take = (step: string, tier: `collaborator` | `maintainer`) =>
        it.fake.route(`/findings/${again!.id}/fix`, { method: `POST`, body: JSON.stringify({ step }) }, { caller: { kind: `person`, email: `dev@example.com`, tier } });
    expect((await take(`Press Run on publish.`, `collaborator`)).status).toBe(403);
    expect((await take(`Delete the site.`, `maintainer`)).status).toBe(424);
    expect(it.fake.attempts).toEqual([]);
    expect((await take(`Press Run on publish.`, `maintainer`)).status).toBe(200);
    const brief = it.fake.attempts[0]?.problem.brief ?? ``;
    expect(brief).toContain(`Press Run on publish.\n\nThat is their yes to this step`);
    expect(brief).toContain(`BEYOND THAT STEP, CHANGE NOTHING THAT RUNS IN PRODUCTION`);
});

test(`investigating starts as the presser, and the step its agent ends on is shown until a later turn drops it`, async () => {
    const it = await ready({ feed: true });
    it.service.problems = [CAPACITY];
    const [problem] = (await refreshed(it)).findings;
    const pressed = await press(it, problem!, `fix`, { caller: { kind: `person`, email: `dev@example.com`, tier: `collaborator` } });
    expect(await pressed.json()).toEqual({ conversationId: problem!.id });
    expect(it.fake.attempts).toMatchObject([{ job: PRODUCTION_FIX, caller: { email: `dev@example.com` }, problem: { id: problem!.id } }]);
    it.agents.push(agent(problem!.id, `idle`));
    const settled = (closing: string) => it.fake.emit({ kind: `run`, conversationId: problem!.id, run: `r`, outcome: `done`, closing });
    const step = async () => SnapshotSchema.parse(await (await it.fake.route(`/snapshot`)).json()).findings[0]?.agent?.ownerStep;
    settled(`**Owner step:** raise the machine limit.\n\nIt is full.`);
    await waitFor(async () => expect(await step()).toBe(`raise the machine limit.`), SETTLES);
    settled(`It is fixed.`);
    await waitFor(async () => expect(await step()).toBeUndefined(), SETTLES);
});

test(`a hidden problem starts nothing and is a maintainer's to hide; one that closed cannot be pressed`, async () => {
    const it = await ready({ feed: true });
    it.service.problems = [CAPACITY];
    const [problem] = (await refreshed(it)).findings;
    expect((await press(it, problem!, `hide`, { caller: { kind: `person`, email: `dev@example.com`, tier: `collaborator` } })).status).toBe(403);
    expect((await press(it, problem!, `hide`)).status).toBe(200);
    expect((await refreshed(it)).findings[0]?.hidden).toBe(true);
    expect(await it.fake.owed(PRODUCTION_FIX)).toEqual([]);
    expect((await press(it, problem!, `show`)).status).toBe(200);
    expect(await it.fake.owed(PRODUCTION_FIX)).toHaveLength(1);
    it.service.problems = [];
    await refreshed(it);
    expect((await press(it, problem!, `fix`)).status).toBe(404);
});

test(`a checks file that cannot be used is a problem of its own, until a commit mends it`, async () => {
    const it = await ready();
    expect(await refreshed(it)).toEqual({ connections: [], findings: [], watches: [] });
    const said = async (text: string) => {
        it.declare(text);
        it.fake.emit({ kind: `refs`, repos: [`infra`] });
        await waitFor(async () => expect((await refreshed(it)).findings.length).toBe(text.includes(`nope`) ? 1 : 0), SETTLES);
        return (await refreshed(it)).findings;
    };
    expect(await said(`{"checks":[{"name":"a","nope":1}]}`)).toMatchObject([{ connection: `infra`, severity: `warning`, title: `.intentic/operations.json cannot be used` }]);
    expect(await said(`{"checks":[]}`)).toEqual([]);
});

test(`no host answering at all means this sandbox is offline, not that all of them are down`, async () => {
    const it = await ready({
        checks: () => ({ checks: [`http://127.0.0.1:1/a`, `http://127.0.0.1:2/b`].map((url) => ({ name: url, url, for: `0s` })) }),
    });
    expect(await refreshed(it)).toMatchObject({ findings: [], watches: [{ state: `unread` }, { state: `unread` }] });
});
