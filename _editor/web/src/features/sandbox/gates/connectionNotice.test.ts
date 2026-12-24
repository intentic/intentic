import { classifyFailure, type ConnectionFailure } from "../../../client/sandbox/connection";
import { RESTART_PATIENCE_MS } from "../../../models/sandbox/live/sandboxRestart";
import { DETACHED_AFTER_MS } from "../overview/availability";
import {
    type ConnectionAction,
    connectionNotice,
    type ConnectionNoticeInput,
    HOSTED_STUCK_AFTER_MS,
    JUST_SET_UP_PATIENCE_MS,
    OWN_STUCK_AFTER_MS,
    UNADDRESSED_PATIENCE_MS,
} from "./connectionNotice";

// What the gate says over a sandbox that does not answer. Two things are pinned: a wait is only called one while waiting
// can still end it, and the one press offered is the reader's to make (the setup screen is the owner's alone: a member
// sent there started a sandbox of their own).

// The ordinary case each row varies: somebody's own computer, freshly unreachable, read by its owner.
const notice = (failure: ConnectionFailure | undefined, over: Partial<ConnectionNoticeInput> = {}) =>
    connectionNotice({ failure, sandboxName: `laptop`, hostedMachine: false, outageMs: 0, owner: true, ...over });

const network = classifyFailure({ message: `failed to fetch` });
const closed = classifyFailure({ closed: true, message: `closed` });
const silent = classifyFailure({ watchdog: true, message: `silent` });
const unaddressed = classifyFailure({ unaddressed: true, message: `no address` });
const detached = classifyFailure({ edge: `no-tunnel`, message: `not connected` });
const restart = { title: `Restarting onto the image you built`, detail: `About half a minute.` };
const hosted = { hostedMachine: true };
const spent = { ...hosted, hoursSpent: true };

// When each wait stops being one, to the millisecond, and that the clock it shows promises the same moment.
it.each<[string, ConnectionFailure, Partial<ConnectionNoticeInput>, number]>([
    [`a silent sandbox of the reader's own`, network, {}, OWN_STUCK_AFTER_MS],
    [`a silent machine we run`, silent, hosted, HOSTED_STUCK_AFTER_MS],
    [`a machine we run holding no tunnel, which a sleeping one does not`, detached, hosted, HOSTED_STUCK_AFTER_MS],
    [`a sandbox the edge says is not dialled in`, detached, {}, DETACHED_AFTER_MS],
    [`an address on its way after a machine claimed the setup`, unaddressed, { claimed: true }, UNADDRESSED_PATIENCE_MS],
    [`an address on its way after a setup just made`, unaddressed, { ...hosted, justSetUp: true }, JUST_SET_UP_PATIENCE_MS],
    [`a fresh setup still routing`, network, { ...hosted, justSetUp: true }, JUST_SET_UP_PATIENCE_MS],
    [`a restart this browser asked for`, detached, { restart }, RESTART_PATIENCE_MS],
])(`waits out %s, then says so`, (_, failure, over, patience) => {
    const [before, after] = [patience - 1, patience].map((outageMs) => notice(failure, { ...over, outageMs }));
    expect([before?.waiting, before?.action, before?.wait?.giveUpMs]).toEqual([true, undefined, patience]);
    expect([after?.waiting, after?.wait]).toEqual([false, undefined]);
});

it.each<[string, ConnectionFailure, Partial<ConnectionNoticeInput>, ConnectionAction[`kind`] | undefined, ConnectionAction[`kind`] | undefined]>([
    [`never finished its setup`, unaddressed, {}, `setup`, undefined],
    [`was removed`, unaddressed, { removed: true, removedBy: `rog`, claimed: true }, `setup`, undefined],
    [`was removed, over every wait and refusal`, network, { ...spent, removed: true, restart }, `setup`, undefined],
    [`no longer exists`, classifyFailure({ edge: `unknown-sandbox`, message: `unknown` }), {}, undefined, undefined],
    [`refuses this session`, classifyFailure({ status: 401, message: `unauthorized` }), {}, `signin`, `signin`],
    [`is not dialled in`, detached, { outageMs: DETACHED_AFTER_MS }, `setup`, undefined],
    [`has gone silent on our machine`, network, { ...hosted, outageMs: HOSTED_STUCK_AFTER_MS }, `setup`, undefined],
    [`has gone silent on somebody's computer`, network, { outageMs: OWN_STUCK_AFTER_MS }, `setup`, undefined],
    // Said at once, over the wait, the restart and the stalled route it also explains.
    [`has spent its hours`, silent, { ...spent, restart, stalledPath: `/x/acme.thing/slow` }, `billing`, undefined],
    [`has spent its hours where no plan is sold`, network, { ...spent, sellsPlans: false }, `ownComputer`, undefined],
    [`is switched off with its owner's account`, network, { ...spent, suspended: true }, `ownComputer`, undefined],
    // No setup screen repairs a handler.
    [`has a route that stopped answering`, silent, { ...hosted, outageMs: HOSTED_STUCK_AFTER_MS, stalledPath: `/x/acme.thing/slow` }, undefined, undefined],
])(`for a sandbox that %s, calls it no wait and offers each reader only their own way on`, (_, failure, over, owner, member) => {
    const [asOwner, asMember] = [true, false].map((reader) => notice(failure, { ...over, owner: reader }));
    expect([asOwner?.waiting, asMember?.waiting]).toEqual([false, false]);
    expect([asOwner?.action?.kind, asMember?.action?.kind]).toEqual([owner, member]);
});

it(`names the restart this browser asked for, and what stopped answering, rather than the machine`, () => {
    for (const failure of [detached, closed]) {
        expect(notice(failure, { outageMs: DETACHED_AFTER_MS, restart })).toMatchObject({ title: restart.title, body: restart.detail });
    }
    expect(notice(undefined, { restart }).title).toBe(restart.title);
    const stuck = { ...hosted, outageMs: HOSTED_STUCK_AFTER_MS };
    expect(notice(silent, { ...stuck, stalledPath: `/x/mida.przetargi/zadania` }).body).toContain(`mida.przetargi`);
    expect(notice(silent, { ...stuck, stalledPath: `/workspace/tree` }).body).not.toContain(`extension`);
    // Its files are kept on the machine that removed it; they were once called gone while still there to restore.
    expect(notice(unaddressed, { removed: true, removedBy: `radarsu-rog` }).body).toMatch(/deleted on radarsu-rog.*ic sandbox restore/u);
});

it(`leaves hours and a suspension to machines the platform runs`, () => {
    expect(notice(network, { hoursSpent: true, suspended: true }).waiting).toBe(true);
});
