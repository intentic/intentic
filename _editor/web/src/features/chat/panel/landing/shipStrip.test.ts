import type { GitChange, RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import type { LandedMessageDraft } from "@intentic/sandbox-contract/schemas/agents";
import { NO_ATTENTION } from "@intentic/sandbox-contract/models/agent-lanes";
import {
    type CommitBlock,
    commitDraftOf,
    type ShipAgent,
    type ShipFacts,
    shipsFrom,
    type ShipReader,
    shipStripOf,
    sessionCommitsSettled,
} from "./shipStrip";

const ID = `brave-otter`;
const change = (path: string): GitChange => ({ path, status: `modified` });
const remote = (ahead: number, behind = 0) => ({ remote: `origin`, upstream: `origin/main`, ahead, behind });
// A repository holding two files this chat landed, level with its remote.
const repo = (over: Partial<RepoChanges> = {}): RepoChanges => ({
    repo: `root`,
    conflicted: [],
    staged: [],
    unstaged: [change(`src/a.ts`), change(`src/b.ts`)],
    origins: {
        "src/a.ts": [ID],
        "src/b.ts": [ID],
    },
    remote: remote(0),
    ...over,
});
const strip = (over: Partial<ShipFacts> = {}) =>
    shipStripOf({
        id: ID,
        repos: [repo()],
        committing: [],
        message: `Add the strip\n\nIts body`,
        draft: undefined,
        commits: undefined,
        push: { running: [], pushed: [], refused: [] },
        ...over,
    });

describe(`the commit of what the chat landed`, () => {
    it(`is of its files in the repositories that hold them, each once, under the drafted message`, () => {
        const both = repo({ staged: [change(`src/a.ts`)], unstaged: [change(`src/a.ts`), change(`notes.md`)], origins: { "src/a.ts": [ID] } });
        const elsewhere = repo({ repo: `docs`, unstaged: [change(`README.md`)], origins: {} });
        expect(strip({ repos: [both, elsewhere] })).toEqual({
            kind: `commit`,
            repos: [`root`],
            files: 1,
            draft: {
                state: `written`,
                text: `Add the strip\n\nIts body`,
                subject: `Add the strip`,
            },
        });
    });

    // What a commit from here would record beside the chat's own work, or could not make.
    it.each<[string, Partial<RepoChanges>, CommitBlock]>([
        [`another session's lines in the same files`, { origins: { "src/a.ts": [`quiet-heron`, ID], "src/b.ts": [ID] } }, `shared`],
        [`other work already staged`, { staged: [change(`notes.md`)] }, `staged`],
        [`staged work too long to list`, { truncated: { staged: 3, unstaged: 0 } }, `staged`],
        [`a conflict`, { conflicted: [change(`src/c.ts`)] }, `conflicts`],
    ])(`goes to the Changes panel over %s`, (_name, over, block) => {
        expect(strip({ repos: [repo(over)] })).toEqual({ kind: `blocked`, files: 2, block });
    });

    it(`is one at a time, and nothing from a repository git could not read`, () => {
        expect(strip({ committing: [`root`] })).toEqual({ kind: `committing`, files: 2 });
        expect(strip({ repos: [repo({ error: `not a git repository` })] })).toBeUndefined();
    });

    it.each<[string, string | undefined, Partial<LandedMessageDraft> | undefined, unknown]>([
        [`being written`, undefined, {}, { state: `drafting`, model: undefined }],
        [`written, but not on the card yet`, undefined, { outcome: `written` }, { state: `drafting`, model: undefined }],
        [`refused`, undefined, { outcome: `failed`, reason: `every model refused` }, { state: `missing`, reason: `every model refused` }],
        [`never asked for`, undefined, undefined, { state: `missing`, reason: undefined }],
        [`blank`, `   `, undefined, { state: `missing`, reason: undefined }],
    ])(`waits for its message or asks the reader: %s`, (_name, message, draft, expected) => {
        expect(commitDraftOf(message, draft === undefined ? undefined : { startedAt: 0, steps: [], ...draft })).toEqual(
            expected as ReturnType<typeof commitDraftOf>,
        );
    });
});

describe(`the push of what it committed`, () => {
    const committed = (over: Partial<RepoChanges> = {}): RepoChanges => repo({ unstaged: [], origins: {}, remote: remote(1), ...over });
    const push = (repos: RepoChanges[], over: Partial<ShipFacts> = {}) => strip({ repos, commits: { root: 1 }, ...over });

    it(`sends only the repositories it committed in, and says whose commits go along`, () => {
        expect(push([committed({ remote: remote(3) }), committed({ repo: `docs` })])).toEqual({
            kind: `push`,
            verb: `push`,
            targets: [
                {
                    repo: `root`,
                    pull: false,
                    push: true,
                },
            ],
            commits: 3,
            others: 2,
            refused: false,
        });
    });

    it(`pulls first where the branch is behind, and publishes one never pushed`, () => {
        expect(push([committed({ remote: remote(1, 2) })])).toMatchObject({ verb: `sync`, targets: [{ repo: `root`, pull: true, push: true }] });
        expect(push([committed({ remote: { remote: `origin`, branch: `main`, ahead: 0, behind: 0 } })])).toMatchObject({
            verb: `publish`,
            commits: 0,
        });
    });

    // Pushed stands ahead of the rescan, which still counts the commits.
    it(`says a push under way, gone or refused`, () => {
        const flow = (over: Partial<ShipFacts[`push`]>) => push([committed()], { push: { running: [], pushed: [], refused: [], ...over } });
        expect([flow({ running: [`root`] }), flow({ pushed: [`root`] })]).toEqual([{ kind: `pushing` }, { kind: `pushed` }]);
        expect(flow({ refused: [`root`] })).toMatchObject({ kind: `push`, refused: true });
    });

    it(`is nothing with nothing to send or nowhere to send it, and stands behind a commit of newer work`, () => {
        expect(push([committed({ remote: remote(0) })])).toBeUndefined();
        expect(push([committed({ remote: undefined })])).toBeUndefined();
        expect(strip({ repos: [committed()] })).toBeUndefined();
        expect(push([repo({ remote: remote(1) })])).toMatchObject({ kind: `commit` });
    });
});

// What the chat remembers of its commits is dropped once settled: dropped early, its push is never offered.
it.each<[string, Record<string, number>, Partial<RepoChanges>, boolean]>([
    [`everything pushed`, { root: 1 }, {}, true],
    [`nowhere to push`, { root: 1 }, { remote: undefined }, true],
    [`a commit unpushed`, { root: 1 }, { remote: remote(1) }, false],
    [`one of its repositories not read`, { root: 1, docs: 1 }, {}, false],
    [`its repository unreadable now`, { root: 1 }, { error: `locked` }, false],
])(`knows whether its commits are settled: %s`, (_name, commits, over, settled) => {
    expect(sessionCommitsSettled(commits, [repo(over)])).toBe(settled);
});

it.each<[string, Partial<ShipAgent> | undefined, Partial<ShipReader>, boolean]>([
    [`a landed chat`, {}, {}, true],
    [`an idle one`, { status: `idle` }, {}, true],
    [`a running one`, { status: `running` }, {}, false],
    [`a draft`, { status: `draft` }, {}, false],
    [`a collaborator`, {}, { canShip: false }, false],
    [`a reader in plain words`, {}, { maker: true }, false],
    [`a turn still streaming`, {}, { streaming: true }, false],
    [`another box's chat`, {}, { elsewhere: true }, false],
    [`an archived chat`, { archivedAt: 1 }, {}, false],
    [`a home conversation`, { id: `home-workspace` }, {}, false],
    [`no card`, undefined, {}, false],
])(`ships from %s: %#`, (_name, agent, reader, ships) => {
    expect(
        shipsFrom(agent && { id: ID, status: `landed`, attention: NO_ATTENTION, ...agent }, {
            canShip: true,
            maker: false,
            streaming: false,
            elsewhere: false,
            ...reader,
        }),
    ).toBe(ships);
});
