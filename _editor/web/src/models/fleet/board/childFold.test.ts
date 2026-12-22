import { standsAlone } from "@intentic/sandbox-contract/models/board/places";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { NO_ATTENTION } from "../../agent-status/agentStatus-lanes";
import { type FleetAgent, laneGroups } from "../useAgents-fleet";
import {
    cardKey,
    FINISHED_FOLD,
    foldChildren,
    NEST_DEPTH,
    reportsTo,
    startersIn,
    steadyFold,
    stopOf,
    trayCount,
    type TrayState,
    trayOf,
    trayRows,
} from "./childFold";

// Pins which children ride under their parent's card and which keep a card of their own: every child rides while its
// parent is on the board, save one owing a press a row cannot carry; a child calling the reader moves its family's card
// to Attention instead of standing there itself; a grandchild rides with its parent. Then what a tray draws: asks and
// working children always, stopped ones one row per thing they stopped on, settled ones behind the fold, a filter's
// matches unfolded, a grandchild under its starter's row or naming it; and the subagents its runtime ran in-process
// dealt into those same rows.

const card = (id: string, over: Partial<FleetAgent> = {}): FleetAgent => ({
    id,
    title: `agent ${id}`,
    status: `landed`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 1_000,
    attention: NO_ATTENTION,
    open: false,
    unread: false,
    unsent: false,
    ...over,
});
const child = (id: string, parent: string, over: Partial<FleetAgent> = {}): FleetAgent => card(id, { startedBy: `agent:${parent}`, ...over });
const working = (id: string, over: Partial<FleetAgent> = {}): FleetAgent => card(id, { status: `running`, startedAt: 1_000, ...over });
const limited = (id: string, parent: string, over: Partial<FleetAgent> = {}): FleetAgent =>
    child(id, parent, { status: `error`, failureCode: `rate_limit`, provider: `codex`, ...over });
const permission = { ...NO_ATTENTION, permission: true };
const ids = (agents: readonly { readonly id: string }[] | undefined): string[] => (agents ?? []).map((agent) => agent.id);
const folded = (...fleet: FleetAgent[]) => foldChildren(laneGroups(fleet));

describe(`which children ride under their parent`, () => {
    it(`takes a working child and a settled one off the board and hangs them under the card that started them`, () => {
        const fold = folded(working(`p`), working(`c1`, { startedBy: `agent:p` }), child(`c2`, `p`));
        expect(ids(fold.lanes.active)).toEqual([`p`]);
        expect(ids(fold.lanes.finished)).toEqual([]);
        expect(ids(fold.children.get(`p`))).toEqual([`c1`, `c2`]);
        expect(fold.hosts.get(`c2`)?.id).toBe(`p`);
    });

    it(`draws the working ones first, as Active orders them, then the settled ones newest first`, () => {
        const fold = folded(
            working(`p`),
            child(`old`, `p`, { updatedAt: 2_000 }),
            working(`late`, { startedBy: `agent:p`, startedAt: 9_000 }),
            child(`new`, `p`, { updatedAt: 8_000 }),
            working(`early`, { startedBy: `agent:p`, startedAt: 3_000 }),
        );
        expect(ids(fold.children.get(`p`))).toEqual([`late`, `early`, `new`, `old`]);
    });

    it(`keeps Attention quiet for children stopped under a parent still supervising them: they are its news`, () => {
        const fold = folded(
            working(`p`),
            ...Array.from({ length: 15 }, (_unused, at) => limited(`c${at}`, `p`)),
            child(`broke`, `p`, { status: `error` }),
            child(`asked`, `p`, { status: `awaiting`, attention: { ...NO_ATTENTION, question: true } }),
        );
        expect(fold.lanes.attention).toEqual([]);
        expect(ids(fold.lanes.active)).toEqual([`p`]);
        expect(fold.children.get(`p`)).toHaveLength(17);
        expect(fold.calls.get(`p`)).toBeUndefined();
    });

    it(`moves the family's card to Attention for a child asking what only the reader can give, however busy the parent`, () => {
        const fold = folded(
            working(`p`),
            child(`keys`, `p`, { status: `awaiting`, attention: permission }),
            working(`port`, { startedBy: `agent:p` }),
        );
        expect(ids(fold.lanes.attention)).toEqual([`p`]);
        expect(fold.lanes.active).toEqual([]);
        expect(ids(fold.children.get(`p`))).toEqual([`keys`, `port`]);
        expect(ids(fold.calls.get(`p`))).toEqual([`keys`]);
    });

    it(`hands a stopped child to the reader through its parent's card once the parent stops supervising`, () => {
        const fold = folded(card(`p`), limited(`a`, `p`), child(`b`, `p`, { status: `stopped` }), child(`done`, `p`));
        expect(ids(fold.lanes.attention)).toEqual([`p`]);
        expect(ids(fold.calls.get(`p`)).toSorted()).toEqual([`a`, `b`]);
        expect(ids(fold.children.get(`p`))).toContain(`done`);
    });

    // An orchestrator whose children spent their allowances, carried on, and landed: it heard every stop (each is
    // reported to it), so the stops are its family's history in the tray, and the card is as finished as it says.
    it(`files a parent in Finished once it moved past its children's stops, keeping them in its tray`, () => {
        const fold = folded(
            card(`p`, { updatedAt: 9_000 }),
            limited(`a`, `p`, { updatedAt: 2_000 }),
            child(`b`, `p`, { status: `error`, updatedAt: 2_000 }),
            child(`done`, `p`, { updatedAt: 3_000 }),
        );
        expect(fold.lanes.attention).toEqual([]);
        expect(fold.lanes.active).toEqual([]);
        expect(ids(fold.lanes.finished)).toEqual([`p`]);
        expect(fold.calls.get(`p`)).toBeUndefined();
        expect(ids(fold.children.get(`p`)).toSorted()).toEqual([`a`, `b`, `done`]);
    });

    it(`still lifts a parent that moved past a stop for what no report settles, or for a pause booked to run again`, () => {
        const asked = folded(
            card(`p`, { updatedAt: 9_000 }),
            child(`q`, `p`, { status: `awaiting`, attention: { ...NO_ATTENTION, question: true }, updatedAt: 2_000 }),
        );
        expect(ids(asked.lanes.attention)).toEqual([`p`]);
        const later = folded(card(`p`, { updatedAt: 9_000 }), limited(`late`, `p`, { updatedAt: 9_500 }));
        expect(ids(later.lanes.attention)).toEqual([`p`]);
        const booked = folded(card(`p`, { updatedAt: 9_000 }), limited(`resumes`, `p`, { updatedAt: 2_000, next: { kind: `rerun`, at: 5_000 } }));
        expect(ids(booked.lanes.active)).toEqual([`p`]);
    });

    it(`keeps a card only for a child owing a press a row cannot carry, and lets one asking the reader ride`, () => {
        const question = { ...NO_ATTENTION, question: true };
        const fold = folded(
            card(`p`, { status: `awaiting`, attention: question }),
            child(`asks`, `p`, { status: `awaiting`, attention: question }),
            child(`gone`, `p`, { landedPresence: { landed: 3, present: 1 } }),
            child(`words`, `p`, { unsent: true }),
            child(`quiet`, `p`),
        );
        expect(ids(fold.lanes.attention)).toEqual([`p`]);
        expect(ids(fold.lanes.finished).toSorted()).toEqual([`gone`, `words`]);
        expect(ids(fold.children.get(`p`))).toEqual([`asks`, `quiet`]);
        expect(ids(fold.calls.get(`p`))).toEqual([`asks`]);
    });

    // Sixteen finished children of one orchestrator stood in Finished asking for Land now, and slid back under it once
    // pressed (2026-12-22): their work goes into the parent's checkout, so it is the parent's to take, never a card's press.
    it(`keeps a child whose work waits to land, or is landing, under the parent that takes it`, () => {
        const fold = folded(card(`p`), child(`ready`, `p`, { status: `ready` }), child(`landing`, `p`, { status: `landing` }), child(`leaf`, `ready`, { status: `ready` }));
        expect(ids(fold.lanes.finished)).toEqual([`p`]);
        expect(ids(fold.children.get(`p`)).toSorted()).toEqual([`landing`, `leaf`, `ready`]);
        expect(fold.calls.get(`p`)).toBeUndefined();
    });

    it(`leaves the owner's land its card: a child of a parent on a runner, and one whose parent is filed away`, () => {
        const fold = folded(card(`far`, { runner: `rog` }), child(`ready`, `far`, { status: `ready` }), child(`quiet`, `far`), child(`orphan`, `archived`, { status: `ready` }));
        expect(ids(fold.lanes.finished).toSorted()).toEqual([`far`, `orphan`, `ready`]);
        expect(ids(fold.children.get(`far`))).toEqual([`quiet`]);
    });

    it(`lifts a finished parent into Active while a child still works, rather than burying the work in the ledger`, () => {
        const fold = folded(card(`p`), working(`busy`, { startedBy: `agent:p` }), child(`done`, `p`));
        expect(ids(fold.lanes.active)).toEqual([`p`]);
        expect(fold.lanes.finished).toEqual([]);
        expect(ids(fold.children.get(`p`))).toEqual([`busy`, `done`]);
    });

    it(`puts a lifted card where its lane's own order would: Attention by the newest call, Active by when its family's work started`, () => {
        const calls = folded(
            card(`other`, { status: `error`, updatedAt: 5_000 }),
            card(`late`),
            child(`late-ask`, `late`, { status: `awaiting`, attention: permission, updatedAt: 9_000 }),
            card(`early`),
            child(`early-ask`, `early`, { status: `awaiting`, attention: permission, updatedAt: 2_000 }),
        );
        expect(ids(calls.lanes.attention)).toEqual([`late`, `other`, `early`]);
        const work = folded(
            working(`mid`, { startedAt: 5_000 }),
            card(`p`, { startedAt: 9_000 }),
            working(`kid`, { startedBy: `agent:p`, startedAt: 2_000 }),
        );
        expect(ids(work.lanes.active)).toEqual([`mid`, `p`]);
    });

    // A review or test a person opened on the work under a card (freshSession.ts) belongs under that card in every state,
    // not only once the sandbox has filed it: before it is sent, and after a send the sandbox refused, when it stood
    // alone in Attention as an ordinary session.
    describe(`a fresh session on a card's work`, () => {
        const fresh = { of: `p`, kind: `review`, at: 0 } as const;

        it(`rides its origin's card when its send was refused, the words back in its composer, and calls the reader through it`, () => {
            const fold = folded(card(`p`), child(`review`, `p`, { status: `failed`, unsent: true, fresh }));
            expect(ids(fold.lanes.attention)).toEqual([`p`]);
            expect(ids(fold.children.get(`p`))).toEqual([`review`]);
            expect(ids(fold.calls.get(`p`))).toEqual([`review`]);
        });

        it(`rides as a draft without moving its origin's card or counting as running`, () => {
            const fold = folded(card(`p`), child(`review`, `p`, { status: `draft`, unsent: true, updatedAt: 0, fresh }));
            expect(ids(fold.lanes.finished)).toEqual([`p`]);
            expect(ids(fold.children.get(`p`))).toEqual([`review`]);
            expect(trayCount(fold.children.get(`p`) ?? [])).toEqual({ total: 1, running: 0 });
        });

        it(`calls the reader for a stop while its origin is still at work, since that agent never hears of it`, () => {
            const fold = folded(working(`p`), child(`test`, `p`, { status: `error`, fresh: { ...fresh, kind: `test` } }));
            expect(ids(fold.lanes.attention)).toEqual([`p`]);
            expect(ids(fold.calls.get(`p`))).toEqual([`test`]);
        });

        // An orchestrator's own review of its finished child's work (spawn with `freshOf`), cancelled and replaced while
        // the orchestrator works on: the stop is the orchestrator's news, not the reader's, though the origin the review
        // rides under had finished before it began.
        it(`leaves the family in Active for a review an orchestrator opened and stopped while it works on`, () => {
            const fold = folded(
                working(`o`),
                child(`p`, `o`, { updatedAt: 1_000 }),
                child(`review`, `p`, { status: `stopped`, fresh: { ...fresh, by: `o` }, updatedAt: 2_000 }),
            );
            expect(fold.lanes.attention).toEqual([]);
            expect(ids(fold.lanes.active)).toEqual([`o`]);
            expect(fold.calls.get(`o`)).toBeUndefined();
            // Once the orchestrator moved past it, the stop is history, as any child's is.
            const after = folded(card(`o`, { updatedAt: 9_000 }), child(`p`, `o`), child(`review`, `p`, { status: `stopped`, fresh: { ...fresh, by: `o` }, updatedAt: 2_000 }));
            expect(ids(after.lanes.finished)).toEqual([`o`]);
        });

        it(`rides whatever its draft or its work asks, where an agent's own child keeps a card for its words`, () => {
            expect(standsAlone(child(`review`, `p`, { status: `ready`, fresh }), card(`p`))).toBe(false);
            expect(standsAlone(child(`review`, `p`, { status: `starting`, unsent: true, fresh }), card(`p`))).toBe(false);
            expect(standsAlone(child(`spawned`, `p`, { status: `draft` }), card(`p`))).toBe(true);
            expect(standsAlone(child(`spawned`, `p`, { unsent: true }), card(`p`))).toBe(true);
        });
    });

    it(`leaves a child standing when its parent is not on the board`, () => {
        const fold = folded(child(`orphan`, `archived-parent`));
        expect(ids(fold.lanes.finished)).toEqual([`orphan`]);
        expect(fold.children.size).toBe(0);
    });

    it(`hangs a grandchild under the card its parent rides under, and lets it call the reader through that card`, () => {
        const fold = folded(
            working(`root`),
            working(`mid`, { startedBy: `agent:root` }),
            child(`leaf`, `mid`, { status: `awaiting`, attention: permission }),
        );
        expect(ids(fold.lanes.attention)).toEqual([`root`]);
        expect(ids(fold.children.get(`root`))).toEqual([`leaf`, `mid`]);
        expect(fold.hosts.get(`leaf`)?.id).toBe(`root`);
        expect(ids(fold.calls.get(`root`))).toEqual([`leaf`]);
    });

    it(`hangs a grandchild under its parent's own card when its parent stands apart`, () => {
        const fold = folded(working(`root`), child(`mid`, `root`, { unsent: true }), child(`leaf`, `mid`));
        expect(ids(fold.lanes.finished)).toEqual([`mid`]);
        expect(ids(fold.children.get(`mid`))).toEqual([`leaf`]);
        expect(fold.children.get(`root`)).toBeUndefined();
    });

    it(`ends the walk on a record naming its own descendant as its parent`, () => {
        const fold = folded(child(`a`, `b`), child(`b`, `a`));
        expect(ids([...fold.lanes.finished, ...fold.lanes.active])).toHaveLength(1);
        expect(fold.hosts.size).toBe(1);
    });

    it(`reads a parent's id in its child's own box, so two boxes' same-named conversations never cross`, () => {
        const fold = folded(working(`p`, { sandboxId: `box-a` }), child(`c`, `p`, { sandboxId: `box-b` }), child(`d`, `p`, { sandboxId: `box-a` }));
        expect(ids(fold.lanes.finished)).toEqual([`c`]);
        expect(ids(fold.children.get(cardKey({ id: `p`, sandboxId: `box-a` })))).toEqual([`d`]);
    });

    it(`hands a board with no children back as it came, so nothing downstream recomputes`, () => {
        const lanes = laneGroups([working(`a`), card(`b`)]);
        expect(foldChildren(lanes).lanes).toBe(lanes);
    });

    it(`hangs every filed child under its filed parent in the archive, where nothing asks and nothing moves`, () => {
        const filed = [card(`p`), child(`ready`, `p`, { status: `ready` }), child(`words`, `p`, { unsent: true }), limited(`spent`, `p`)];
        const fold = foldChildren({ attention: [], active: [], finished: filed.map((agent) => ({ ...agent, archivedAt: 9_000 })) });
        expect(ids(fold.lanes.finished)).toEqual([`p`]);
        expect(ids(fold.children.get(`p`))).toEqual([`ready`, `words`, `spent`]);
        expect(fold.calls.size).toBe(0);
    });

    it(`says a draft never rides, and a child asking the reader does`, () => {
        expect(standsAlone(child(`draft`, `p`, { status: `draft` }), card(`p`))).toBe(true);
        expect(standsAlone(child(`quiet`, `p`), card(`p`))).toBe(false);
        expect(standsAlone(child(`asks`, `p`, { status: `awaiting`, attention: permission }), card(`p`))).toBe(false);
    });

    // Landed work taken back out stands alone for its Land again, unless an agent (its orchestrator) took it out on
    // purpose, which offers no press to stand for.
    it(`keeps a card of its own for landed work a person took out, not for work an agent took out`, () => {
        expect(standsAlone(child(`discarded`, `p`, { landedPresence: { landed: 3, present: 0 } }), card(`p`))).toBe(true);
        expect(standsAlone(child(`tidied`, `p`, { landedPresence: { landed: 3, present: 0, removedBy: { kind: `agent`, id: `p` } } }), card(`p`))).toBe(false);
    });
});

// An automation on a ten-minute clock opens a conversation per fire; its runs ride the card of its latest one.
describe(`an automation's runs`, () => {
    const scheduled = { automationId: `x-follow`, provider: `schedule` };
    const run = (id: string, over: Partial<FleetAgent> = {}): FleetAgent => card(id, { origin: scheduled, ...over });

    it(`hang under the card of its latest run, newest first, and leave a person's work alone`, () => {
        const fold = folded(run(`r1`, { updatedAt: 1_000 }), run(`r3`, { updatedAt: 3_000 }), run(`r2`, { updatedAt: 2_000 }), card(`mine`));
        expect(ids(fold.lanes.finished)).toEqual([`r3`, `mine`]);
        expect(ids(fold.children.get(`r3`))).toEqual([`r2`, `r1`]);
    });

    it(`stack the runs a schedule fired before origins were recorded, by the id the daemon minted them under`, () => {
        const fold = folded(card(`a-x-follow-mvn5x1jtu`, { updatedAt: 1_000 }), card(`a-x-follow-mvn5zi8gw`, { updatedAt: 2_000 }), run(`now`, { updatedAt: 3_000 }));
        expect(ids(fold.lanes.finished)).toEqual([`now`]);
        expect(ids(fold.children.get(`now`))).toEqual([`a-x-follow-mvn5zi8gw`, `a-x-follow-mvn5x1jtu`]);
    });

    it(`keep two automations, and two sandboxes' automations of one name, apart`, () => {
        const other = { automationId: `nightly`, provider: `schedule` };
        const fold = folded(run(`x1`), run(`x2`, { updatedAt: 2_000 }), card(`n1`, { origin: other }), run(`far`, { sandboxId: `b` }));
        expect(fold.lanes.finished).toHaveLength(3);
        expect(ids(fold.children.get(`x2`))).toEqual([`x1`]);
    });

    it(`lift the card to Active while its latest run works, without trading places with an earlier run still at it`, () => {
        const fold = folded(
            run(`slow`, { status: `running`, startedAt: 1_000, updatedAt: 9_000 }),
            run(`fresh`, { status: `running`, startedAt: 5_000, updatedAt: 5_100 }),
        );
        expect(ids(fold.lanes.active)).toEqual([`fresh`]);
        expect(ids(fold.children.get(`fresh`))).toEqual([`slow`]);
    });

    it(`file a failure a later run moved past as history in the tray, and keep one the latest run repeats in Attention`, () => {
        const past = folded(run(`failed`, { status: `error`, updatedAt: 1_000 }), run(`fine`, { updatedAt: 2_000 }));
        expect(ids(past.lanes.finished)).toEqual([`fine`]);
        expect(past.calls.size).toBe(0);
        const still = folded(run(`failed`, { status: `error`, updatedAt: 1_000 }), run(`again`, { status: `error`, updatedAt: 2_000 }));
        expect(ids(still.lanes.attention)).toEqual([`again`]);
        expect(ids(still.children.get(`again`))).toEqual([`failed`]);
    });

    it(`call the reader through the card for an earlier run asking what only the reader can give`, () => {
        const fold = folded(run(`asks`, { status: `awaiting`, attention: permission, updatedAt: 1_000 }), run(`latest`, { updatedAt: 2_000 }));
        expect(ids(fold.lanes.attention)).toEqual([`latest`]);
        expect(ids(fold.calls.get(`latest`))).toEqual([`asks`]);
    });

    it(`give a run with work to land its own card`, () => {
        const fold = folded(run(`ready`, { status: `ready`, updatedAt: 1_000 }), run(`latest`, { updatedAt: 2_000 }));
        expect(ids(fold.lanes.finished)).toEqual([`latest`, `ready`]);
        expect(fold.hosts.size).toBe(0);
    });

    it(`carry a run's own child along to the stack's card`, () => {
        const fold = folded(run(`r1`, { updatedAt: 1_000 }), run(`r2`, { updatedAt: 2_000 }), child(`helper`, `r1`));
        expect(ids(fold.lanes.finished)).toEqual([`r2`]);
        expect(fold.hosts.get(`helper`)?.id).toBe(`r2`);
    });

    it(`stack in the archive too, where nothing calls`, () => {
        const filed = [run(`old`, { status: `error`, updatedAt: 1_000, archivedAt: 9_000 }), run(`new`, { updatedAt: 2_000, archivedAt: 9_000 })];
        const fold = foldChildren({ attention: [], active: [], finished: filed });
        expect(ids(fold.lanes.finished)).toEqual([`new`]);
        expect(fold.calls.size).toBe(0);
    });
});

// An extension that starts an agent per item (a scene to read) opens a conversation per run; they ride the card of its
// latest run of that job, as an automation's do, but every failure is its own item's and keeps calling.
describe(`an extension's runs`, () => {
    const scan = (id: string, over: Partial<FleetAgent> = {}): FleetAgent => card(id, { extension: { id: `acme.city-twin`, job: `signs` }, ...over });

    it(`hang under the card of its latest run of the job, and leave a person's work and another job alone`, () => {
        const lights = card(`l1`, { extension: { id: `acme.city-twin`, job: `lights` } });
        const fold = folded(scan(`s1`, { updatedAt: 1_000 }), scan(`s3`, { updatedAt: 3_000 }), scan(`s2`, { updatedAt: 2_000 }), card(`mine`), lights);
        expect(ids(fold.lanes.finished).toSorted()).toEqual([`l1`, `mine`, `s3`]);
        expect(ids(fold.children.get(`s3`))).toEqual([`s2`, `s1`]);
    });

    it(`stand in Active as one card while several run`, () => {
        const fold = folded(
            scan(`s1`, { status: `running`, startedAt: 1_000 }),
            scan(`s2`, { status: `running`, startedAt: 2_000 }),
            scan(`s3`, { status: `running`, startedAt: 3_000 }),
        );
        expect(ids(fold.lanes.active)).toEqual([`s3`]);
        expect(ids(fold.children.get(`s3`))).toEqual([`s2`, `s1`]);
    });

    it(`keep an earlier failure calling through the card however many runs went through after it`, () => {
        const fold = folded(scan(`failed`, { status: `error`, updatedAt: 1_000 }), scan(`fine`, { updatedAt: 2_000 }), scan(`also`, { updatedAt: 3_000 }));
        expect(ids(fold.lanes.attention)).toEqual([`also`]);
        expect(ids(fold.calls.get(`also`))).toEqual([`failed`]);
    });

    it(`give a run with work to land its own card`, () => {
        const fold = folded(scan(`ready`, { status: `ready`, updatedAt: 1_000 }), scan(`latest`, { updatedAt: 2_000 }));
        expect(fold.hosts.size).toBe(0);
    });
});

describe(`a steady fold`, () => {
    it(`keeps the last answer's lists wherever the same cards stand in the same order`, () => {
        const parent = working(`p`);
        const kids = [working(`c1`, { startedBy: `agent:p` }), child(`c2`, `p`)];
        const first = folded(parent, ...kids, card(`other`));
        const next = steadyFold(first, folded(parent, ...kids, card(`other`, { updatedAt: 5_000 })));
        expect(next.children.get(`p`)).toBe(first.children.get(`p`));
        expect(next.lanes.active).toBe(first.lanes.active);
        expect(next.lanes.finished).not.toBe(first.lanes.finished);
    });

    it(`hands back the last answer whole when nothing moved`, () => {
        const fleet = [working(`p`), child(`c1`, `p`), card(`other`), child(`asks`, `p`, { status: `awaiting`, attention: permission })];
        const first = folded(...fleet);
        expect(steadyFold(first, folded(...fleet))).toBe(first);
    });

    it(`hands a changed tray a new list, and keeps the calls it did not change`, () => {
        const asks = child(`asks`, `p`, { status: `awaiting`, attention: permission });
        const first = folded(working(`p`), child(`c1`, `p`), asks);
        const next = steadyFold(first, folded(working(`p`), child(`c1`, `p`), child(`c2`, `p`), asks));
        expect(ids(next.children.get(`p`))).toEqual([`asks`, `c1`, `c2`]);
        expect(next.children.get(`p`)).not.toBe(first.children.get(`p`));
        expect(next.calls).toBe(first.calls);
    });
});

describe(`what a tray draws`, () => {
    const [w1, w2, s1, s2] = [working(`w1`), working(`w2`), card(`s1`, { updatedAt: 9_000 }), card(`s2`, { updatedAt: 8_000 })];
    const brood = [w1, w2, s1, s2];
    const at = (over: Partial<TrayState> = {}): TrayState => ({
        opened: new Set(),
        asking: true,
        filtering: false,
        matches: () => true,
        matchesSubagent: () => true,
        selected: undefined,
        ...over,
    });

    it(`shows every working child and folds the settled ones behind a count`, () => {
        expect(trayOf(brood, at())).toEqual({ asks: [], lead: [w1, w2], groups: [], folded: 2, open: false, tail: [], lines: new Map() });
    });

    it(`unfolds the settled ones under the toggle`, () => {
        const tray = trayOf(brood, at({ opened: new Set([FINISHED_FOLD]) }));
        expect(ids(tray?.tail)).toEqual([`s1`, `s2`]);
        expect(ids(trayRows(tray))).toEqual([`w1`, `w2`, `s1`, `s2`]);
    });

    it(`draws one settled child alone as its own row, with no fold to open`, () => {
        expect(trayOf([w1, s1], at())).toEqual({ asks: [], lead: [w1], groups: [], folded: 0, open: false, tail: [s1], lines: new Map() });
        expect(ids(trayRows(trayOf([w1, s1], at())))).toEqual([`w1`, `s1`]);
    });

    it(`keeps a settled child whose work its parent has not taken in sight, whatever its fold says`, () => {
        const held = child(`held`, `p`, { status: `ready` });
        const tray = trayOf([s1, held, s2], at());
        expect([ids(trayRows(tray)), tray?.folded, tray?.open]).toEqual([[`held`], 3, false]);
    });

    it(`keeps the settled child wearing the ring in sight with the fold shut`, () => {
        const tray = trayOf(brood, at({ selected: `s2` }));
        expect(tray?.folded).toBe(2);
        expect(ids(tray?.tail)).toEqual([`s2`]);
    });

    it(`leads with a child asking what only the reader can give, and never asks from the archive`, () => {
        const asks = child(`asks`, `p`, { status: `awaiting`, attention: permission });
        expect(ids(trayOf([w1, asks], at())?.asks)).toEqual([`asks`]);
        expect(trayOf([w1, asks], at({ asking: false }))?.asks).toEqual([]);
    });

    it(`draws children stopped on one thing as one row, a spent allowance by its provider, shut until opened`, () => {
        const spent = Array.from({ length: 3 }, (_unused, index) => limited(`c${index}`, `p`));
        const other = limited(`k`, `p`, { provider: `kimi` });
        const broke = [child(`e1`, `p`, { status: `error` }), child(`e2`, `p`, { status: `error` })];
        const tray = trayOf([w1, ...broke, ...spent, other, s1], at());
        expect(tray?.groups.map((group) => [group.key, ids(group.members), ids(group.shown)])).toEqual([
            [`limit:codex`, [`c0`, `c1`, `c2`], []],
            [`limit:kimi`, [`k`], [`k`]],
            [`error`, [`e1`, `e2`], []],
        ]);
        // The lone settled child is its own row rather than a fold of one.
        expect(ids(trayRows(tray))).toEqual([`w1`, `k`, `s1`]);
        const opened = trayOf([w1, ...broke, ...spent, other, s1], at({ opened: new Set([`error`]), selected: `c1` }));
        expect(ids(trayRows(opened))).toEqual([`w1`, `c1`, `k`, `e1`, `e2`, `s1`]);
    });

    it(`names what a child stopped on`, () => {
        expect(stopOf(limited(`a`, `p`))).toBe(`limit:codex`);
        expect(stopOf(child(`b`, `p`, { status: `awaiting`, attention: { ...NO_ATTENTION, question: true } }))).toBe(`question`);
        expect(stopOf(child(`c`, `p`, { status: `conflict`, attention: { ...NO_ATTENTION, conflict: true } }))).toBe(`conflict`);
        expect(stopOf(child(`d`, `p`, { status: `stopped` }))).toBe(`stopped`);
    });

    it(`lists only a filter's matches, and folds none of them away`, () => {
        const tray = trayOf(brood, at({ filtering: true, matches: (agent) => agent.id === `s2` || agent.id === `w1` }));
        expect(tray).toEqual({ asks: [], lead: [w1, s2], groups: [], folded: 0, open: false, tail: [], lines: new Map() });
    });

    it(`draws nothing for a card with no children, or none the filter kept`, () => {
        expect(trayOf([], at())).toBeUndefined();
        expect(trayOf(undefined, at())).toBeUndefined();
        expect(trayOf(brood, at({ filtering: true, matches: () => false }))).toBeUndefined();
        expect(trayRows(undefined)).toEqual([]);
    });

    // 2026-11-24, jelly-ymz3: an orchestrator started six slices and two of them started five more; its tray drew all
    // eleven flat, as if it had started them. A row another rider started goes a step in under its starter's row where
    // that row is in the same section, else stays flush and names its starter ("via …").
    describe(`with agents its riders started`, () => {
        const by = (id: string, starter: string, over: Partial<FleetAgent> = {}): FleetAgent => working(id, { startedBy: `agent:${starter}`, ...over });
        // Each drawn line as [row, depth, starter, says "via"], in the order the tray met them.
        const drawn = (tray: ReturnType<typeof trayOf>) => [...(tray?.lines ?? [])].map(([id, line]) => [id, line.depth, line.starter.id, line.via]);
        const session = (id: string, startedAt: number): SubagentSession => ({
            id,
            kind: `subagent`,
            conversationId: `root`,
            status: `running`,
            startedAt,
            activityAt: startedAt,
        });

        it(`nests a starter's working rows under its own, and names a starter whose row is in another section`, () => {
            const sliceB = child(`b`, `root`, { updatedAt: 9_500 });
            const riders = [
                by(`a1`, `a`, { startedAt: 5_000 }),
                by(`b1`, `b`, { startedAt: 4_000 }),
                by(`a2`, `a`, { startedAt: 3_000 }),
                by(`c`, `root`, { startedAt: 2_000 }),
                by(`a`, `root`, { startedAt: 1_000 }),
                sliceB,
            ];
            const tray = trayOf(riders, at(), [session(`call`, 4_500)]);
            // The card's own rows keep the section's order (newest started first); a slice's rows follow it, a step in.
            expect(ids(tray?.lead)).toEqual([`call`, `b1`, `c`, `a`, `a1`, `a2`]);
            expect(ids(tray?.tail)).toEqual([`b`]);
            expect(drawn(tray)).toEqual([
                [`b1`, 0, `b`, true],
                [`a1`, 1, `a`, false],
                [`a2`, 1, `a`, false],
            ]);
            expect(ids(trayRows(tray))).toEqual([`b1`, `c`, `a`, `a1`, `a2`, `b`]);
        });

        it(`names the starter of a row whose starter is folded away, and nests it once the fold opens`, () => {
            const riders = [child(`a`, `root`, { updatedAt: 9_000 }), child(`b`, `root`, { updatedAt: 8_000 }), child(`a1`, `a`, { updatedAt: 7_000 })];
            const shut = trayOf(riders, at({ selected: `a1` }));
            expect([shut?.folded, ids(shut?.tail)]).toEqual([3, [`a1`]]);
            expect(drawn(shut)).toEqual([[`a1`, 0, `a`, true]]);
            const opened = trayOf(riders, at({ opened: new Set([FINISHED_FOLD]) }));
            expect(ids(opened?.tail)).toEqual([`a`, `a1`, `b`]);
            expect(drawn(opened)).toEqual([[`a1`, 1, `a`, false]]);
        });

        it(`steps in at most NEST_DEPTH times, and names the starter of a row deeper than that`, () => {
            expect(NEST_DEPTH).toBe(2);
            const tray = trayOf([by(`a`, `root`), by(`b`, `a`), by(`c`, `b`), by(`d`, `c`), by(`e`, `d`)], at());
            expect(ids(tray?.lead)).toEqual([`a`, `b`, `c`, `d`, `e`]);
            expect(drawn(tray)).toEqual([
                [`b`, 1, `a`, false],
                [`c`, 2, `b`, false],
                [`d`, 2, `c`, true],
                [`e`, 2, `d`, true],
            ]);
        });

        it(`names the starter of a grandchild asking the reader, whose ask leads the tray apart from its starter's row`, () => {
            const fold = folded(working(`root`), working(`mid`, { startedBy: `agent:root` }), child(`leaf`, `mid`, { status: `awaiting`, attention: permission }));
            const tray = trayOf(fold.children.get(`root`), at());
            expect([ids(tray?.asks), ids(tray?.lead)]).toEqual([[`leaf`], [`mid`]]);
            expect(drawn(tray)).toEqual([[`leaf`, 0, `mid`, true]]);
        });

        it(`nests within an open stop group, and names the starter of the one member kept in sight while it is shut`, () => {
            const spent = [limited(`x`, `root`), limited(`x1`, `x`), limited(`y`, `root`)];
            const opened = trayOf(spent, at({ opened: new Set([`limit:codex`]) }));
            expect(opened?.groups.map((group) => [ids(group.members), ids(group.shown)])).toEqual([[[`x`, `x1`, `y`], [`x`, `x1`, `y`]]]);
            expect(drawn(opened)).toEqual([[`x1`, 1, `x`, false]]);
            const shut = trayOf(spent, at({ selected: `x1` }));
            expect(shut?.groups.map((group) => ids(group.shown))).toEqual([[`x1`]]);
            expect(drawn(shut)).toEqual([[`x1`, 0, `x`, true]]);
        });

        it(`nests a filter's matches only where the starter matched too`, () => {
            const riders = [by(`a1`, `a`, { title: `fix the parser` }), by(`a`, `root`, { title: `parser slice` }), by(`c`, `root`, { title: `docs` })];
            const alone = trayOf(riders, at({ filtering: true, matches: (agent) => agent.id === `a1` }));
            expect([ids(alone?.lead), drawn(alone)]).toEqual([[`a1`], [[`a1`, 0, `a`, true]]]);
            const both = trayOf(riders, at({ filtering: true, matches: (agent) => agent.title?.includes(`parser`) === true }));
            expect([ids(both?.lead), drawn(both)]).toEqual([[`a`, `a1`], [[`a1`, 1, `a`, false]]]);
        });

        it(`draws rows that name each other as starters once each, rather than walking the ring`, () => {
            const tray = trayOf([by(`x`, `y`), by(`y`, `x`)], at());
            expect(ids(tray?.lead)).toEqual([`x`, `y`]);
            expect(drawn(tray)).toEqual([
                [`x`, 0, `y`, true],
                [`y`, 1, `x`, false],
            ]);
        });

        it(`reads a starter among the riders alone, in the started one's own box`, () => {
            const riders = [by(`a`, `root`), by(`a1`, `a`), by(`far`, `a`, { sandboxId: `box-b` }), card(`run`)];
            expect([...startersIn(riders)].map(([key, starter]) => [key, starter.id])).toEqual([[`a1`, `a`]]);
        });

        it(`names whom a stop group's children report to: the card, and each slice that started some of them`, () => {
            const root = working(`root`);
            const [x, y] = [limited(`x`, `root`), limited(`y`, `root`)];
            const spent = [x, limited(`x1`, `x`), y, limited(`y1`, `y`), limited(`x2`, `x`)];
            expect(ids(reportsTo(spent, startersIn(spent), root))).toEqual([`root`, `x`, `y`]);
            expect(ids(reportsTo([x, y], startersIn([x, y]), root))).toEqual([`root`]);
        });
    });

    // A subagent the card's runtime ran in-process has no conversation, so the roster hands it to the tray, which deals it
    // into the same rows by the same clocks: the working ones among the working as Active orders its cards, the settled
    // ones among the settled as Finished does. It never asks, and a range never walks it, having no chat of its own.
    describe(`with the subagents its runtime ran in-process`, () => {
        const session = (id: string, over: Partial<SubagentSession> = {}): SubagentSession => ({
            id,
            kind: `subagent`,
            conversationId: `p`,
            status: `running`,
            startedAt: 1_000,
            activityAt: 1_000,
            ...over,
        });
        const early = session(`early`, { startedAt: 500 });
        const late = session(`late`, { startedAt: 2_000 });
        const newest = session(`newest`, { status: `completed`, endedAt: 9_500, activityAt: 9_500 });
        const oldest = session(`oldest`, { status: `failed`, endedAt: 7_000, activityAt: 7_000 });

        it(`weaves the working ones among the working by when each started, and counts the settled ones in the one fold`, () => {
            const tray = trayOf(brood, at(), [late, newest, early, oldest]);
            expect(ids(tray?.lead)).toEqual([`late`, `w1`, `w2`, `early`]);
            expect([tray?.asks, tray?.groups, tray?.folded]).toEqual([[], [], 4]);
        });

        it(`unfolds the settled ones among the settled, newest first`, () => {
            expect(ids(trayOf(brood, at({ opened: new Set([FINISHED_FOLD]) }), [oldest, newest])?.tail)).toEqual([`newest`, `s1`, `s2`, `oldest`]);
        });

        it(`leaves them out of a range's walk, having no chat to open`, () => {
            const tray = trayOf(brood, at({ opened: new Set([FINISHED_FOLD]) }), [early, newest]);
            expect(ids(trayRows(tray))).toEqual([`w1`, `w2`, `s1`, `s2`]);
        });

        it(`draws a tray for a card whose only children ran in-process`, () => {
            expect(trayOf([], at(), [early])).toEqual({ asks: [], lead: [early], groups: [], folded: 0, open: false, tail: [], lines: new Map() });
            expect(trayOf(undefined, at(), [newest])).toEqual({ asks: [], lead: [], groups: [], folded: 0, open: false, tail: [newest], lines: new Map() });
        });

        it(`lists the ones a filter matched beside the conversations it matched`, () => {
            const filtered = at({ filtering: true, matches: (agent) => agent.id === `w1`, matchesSubagent: (found) => found.id === `late` });
            expect(ids(trayOf(brood, filtered, [early, late])?.lead)).toEqual([`w1`, `late`]);
            expect(trayOf([], { ...filtered, matchesSubagent: () => false }, [early, late])).toBeUndefined();
        });
    });
});

// What a card wears while its tray is shut: every agent it started, and how many of them are still at work.
describe(`what a card counts of its family`, () => {
    const subagent = (id: string, status: SubagentSession["status"]): SubagentSession => ({
        id,
        kind: `subagent`,
        conversationId: `p`,
        agentType: `Explore`,
        status,
        startedAt: 1,
        activityAt: 1,
    });

    it(`counts nothing for a card that started nothing`, () => {
        expect(trayCount([], [])).toBeUndefined();
    });

    it(`counts spawned and in-process children together, only the working ones as running`, () => {
        const children = [
            working(`w`, { startedBy: `agent:p` }),
            child(`done`, `p`),
            child(`asked`, `p`, { status: `awaiting`, attention: permission }),
            limited(`spent`, `p`),
        ];
        expect(trayCount(children, [subagent(`s1`, `running`), subagent(`s2`, `completed`)])).toEqual({ total: 6, running: 2 });
    });

    it(`counts what only waits in Active as not running: a held turn, a watch, a supervisor, a draft, a pending spawn`, () => {
        const children = [
            limited(`held`, `p`, { next: { kind: `rerun`, at: 9_000 } }),
            child(`room`, `p`, { next: { kind: `room` } }),
            child(`watch`, `p`, { awaitingWake: true }),
            child(`boss`, `p`, { subagents: { running: 2, total: 2 } }),
            child(`draft`, `p`, { status: `draft` }),
            working(`landing`, { startedBy: `agent:p`, status: `landing` }),
            working(`stopping`, { startedBy: `agent:p`, status: `stopping` }),
        ];
        expect(trayCount(children, [subagent(`queued`, `pending`), subagent(`asks`, `blocked`)])).toEqual({ total: 9, running: 0 });
    });

    it(`counts a family with none at work as running none`, () => {
        expect(trayCount([child(`done`, `p`)], [subagent(`s`, `completed`)])).toEqual({ total: 2, running: 0 });
    });
});
