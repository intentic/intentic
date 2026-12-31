// Where the assistant could live, asked of the sandboxes themselves, and which of them is suggested.
import "@intentic/testing/dom";
import type { SandboxSummary } from "@intentic/api-contract";
import { ref } from "vue";
import { CONTACT_PERSON, contactStub, DIRECTED } from "../../testing/contactStub";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";
import { sandboxSummary } from "../../testing/sandboxSummary";

interface Holds {
    readonly members?: number;
    readonly repos?: readonly string[];
    readonly directs?: readonly string[];
}
const holds: Record<string, Holds | undefined> = {};
jest.doMock(`../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ sandboxes: ref([]) }) }));
jest.doMock(`../../client/sandbox/wake/sandboxAnswer`, () => ({ sleepOfSandbox: (row: SandboxSummary) => (row.name === `asleep` ? `asleep` : undefined) }));
const asked = jest.fn();
jest.doMock(`../../client/sandbox/scope/sandboxScopeOf`, () => ({
    sandboxScopeOf: (id: string) => {
        asked(id);
        const { members = 0, repos = [`root`], directs = [] } = holds[id] ?? {};
        const answer = async <T>(value: T): Promise<T> => {
            if (holds[id] === undefined) {
                throw new Error(`no answer`);
            }
            return value;
        };
        return {
            rpc: fakeSandboxRpc({
                members: { list: (() => answer({ members: Array.from({ length: members }, () => ({ email: `tom@acme.dev` })) })) as never },
                git: { repos: (() => answer({ repos })) as never },
                contacts: {
                    list: () => answer({ contacts: directs.map((far) => contactStub(`${far}.intentic.app`, { theirGrants: DIRECTED })) }),
                },
            }),
        };
    },
}));
const { assistantHomes, suggestedHome } = await import(`./assistantHomes`);

const up = (id: string, over: Partial<SandboxSummary> = {}): SandboxSummary =>
    sandboxSummary({ id, daemonUrl: `https://${id}.intentic.app`, lastSeenAt: `2026-12-27T00:00:00.000Z`, ...over });

beforeEach(() => {
    for (const id of Object.keys(holds)) {
        delete holds[id];
    }
    asked.mockClear();
});

it(`says what each holds, and why one is no place for it`, async () => {
    Object.assign(holds, { shop: { members: 2, repos: [`root`, `web`] }, lab: { repos: [`root`, `prices`], directs: [`shop`] }, own: {}, old: undefined });
    const homes = await assistantHomes([up(`shop`), up(`lab`), up(`own`), up(`old`), up(`off`, { name: `asleep` }), up(`theirs`, { tier: `writer` })], CONTACT_PERSON);
    expect(homes.map(({ sandbox, not, projects, directs }) => [sandbox.id, not, projects, directs])).toEqual([
        [`shop`, `shared`, [`web`], 0],
        [`lab`, undefined, [`prices`], 1],
        [`own`, undefined, [], 0],
        [`old`, `silent`, [], 0],
        [`off`, `asleep`, [], 0],
    ]);
    // one asleep is not woken for a suggestion
    expect(asked).not.toHaveBeenCalledWith(`off`);
});

describe(`the one suggested`, () => {
    const home = (id: string, over: { projects?: string[]; directs?: number; not?: `shared` } = {}) => ({
        sandbox: up(id),
        not: over.not,
        projects: over.projects ?? [],
        directs: over.directs ?? 0,
    });

    it(`is the one that does it already: the PC's own, then the one directing most`, () => {
        const homes = [home(`empty`), home(`some`, { projects: [`web`], directs: 1 }), home(`most`, { projects: [`web`], directs: 3 }), home(`pc`, { projects: [`web`] })];
        expect(suggestedHome(homes, { own: `pc`, recent: [] })).toBe(`pc`);
        expect(suggestedHome(homes, { recent: [] })).toBe(`most`);
    });

    it(`is else one with no project in it, the last used of them`, () => {
        const homes = [home(`never`), home(`before`), home(`lately`), home(`shop`, { projects: [`web`] })];
        expect(suggestedHome(homes, { recent: [`shop`, `lately`, `before`] })).toBe(`lately`);
    });

    it(`is none where each is a project's or others work in it`, () => {
        expect(suggestedHome([home(`shop`, { projects: [`web`] }), home(`team`, { not: `shared`, directs: 2 })], { own: `team`, recent: [] })).toBeUndefined();
    });
});
