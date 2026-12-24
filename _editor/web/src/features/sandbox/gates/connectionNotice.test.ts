import { classifyFailure, type ConnectionFailure } from "../../../client/sandbox/connection";
import { DETACHED_AFTER_MS } from "../overview/availability";
import { RESTART_PATIENCE_MS } from "../../../models/sandbox/live/sandboxRestart";
import {
    connectionNotice,
    type ConnectionNoticeInput,
    HOSTED_STUCK_AFTER_MS,
    JUST_SET_UP_PATIENCE_MS,
    OWN_STUCK_AFTER_MS,
    UNADDRESSED_PATIENCE_MS,
    USUAL_RECONNECT_MS,
    USUAL_RESTART_MS,
} from "./connectionNotice";

// The ordinary case every test below varies one fact of: somebody's own computer, freshly unreachable.
const notice = (failure: ConnectionFailure | undefined, over: Partial<ConnectionNoticeInput> = {}) =>
    connectionNotice({ failure, sandboxName: `laptop`, hostedMachine: false, outageMs: 0, ...over });

describe(`connectionNotice`, () => {
    it(`offers nothing to click while an ordinary first connect is in flight`, () => {
        const shown = notice(undefined);
        expect(shown.action).toBeUndefined();
        expect(shown.title).toContain(`laptop`);
    });

    it(`sends a never-announced sandbox to setup, not to a reconnect`, () => {
        expect(notice(classifyFailure({ unaddressed: true, message: `no address` })).action).toEqual({ kind: `setup`, label: `Finish setup` });
    });

    // The setup page opened the workspace the moment the sandbox reported in, a beat before this browser's list carried
    // its address: "finish setup" flashed over a setup that had just finished.
    it(`waits, rather than saying "finish setup", for the address of a sandbox a machine just picked up`, () => {
        const unaddressed = classifyFailure({ unaddressed: true, message: `no address` });
        const fresh = notice(unaddressed, { claimed: true, outageMs: UNADDRESSED_PATIENCE_MS - 1 });
        const late = notice(unaddressed, { claimed: true, outageMs: UNADDRESSED_PATIENCE_MS });
        expect({ title: fresh.title, waiting: fresh.waiting, action: fresh.action }).toEqual({
            title: `Opening laptop`,
            waiting: true,
            action: undefined,
        });
        expect(late.action).toEqual({ kind: `setup`, label: `Finish setup` });
    });

    // A hosted machine never claims a setup code, so the claim's half minute never covered it: sixteen seconds after
    // "Start instantly" the gate said "Connect" and "Finish setup" over a machine still routing (UX review 2026-10-18, F02).
    it(`keeps a sandbox setup just opened connecting, address or not, then hands back the doors`, () => {
        const unaddressed = classifyFailure({ unaddressed: true, message: `no address` });
        const hosted = { hostedMachine: true, justSetUp: true } as const;
        const fresh = notice(unaddressed, { ...hosted, outageMs: JUST_SET_UP_PATIENCE_MS - 1 });
        expect({ title: fresh.title, waiting: fresh.waiting, action: fresh.action }).toEqual({
            title: `Opening laptop`,
            waiting: true,
            action: undefined,
        });
        expect(notice(unaddressed, { ...hosted, outageMs: JUST_SET_UP_PATIENCE_MS }).action).toEqual({ kind: `setup`, label: `Finish setup` });
        // An unclaimed row nobody just set up still goes to setup at once.
        expect(notice(unaddressed, { hostedMachine: true, outageMs: 1_000 }).action?.kind).toBe(`setup`);
        // A network silence past the hosted minute is still a wait while the setup is fresh.
        const network = classifyFailure({ message: `failed to fetch` });
        expect(notice(network, { ...hosted, outageMs: HOSTED_STUCK_AFTER_MS + 1 }).waiting).toBe(true);
        expect(notice(network, { hostedMachine: true, outageMs: HOSTED_STUCK_AFTER_MS + 1 }).waiting).toBe(false);
    });

    it(`asks for a sign-in on 401 rather than blaming the sandbox`, () => {
        const shown = notice(classifyFailure({ status: 401, message: `unauthorized` }));
        expect(shown.action?.kind).toBe(`signin`);
        expect(shown.body).toContain(`expired`);
    });

    // Three titles once told a timeout, a close and a silence apart, to a reader who could do nothing with the difference.
    it(`is one wait however the last attempt failed, with nothing to read or press`, () => {
        for (const failure of [undefined, classifyFailure({ watchdog: true, message: `silent` }), classifyFailure({ closed: true, message: `closed` }), classifyFailure({ message: `failed to fetch` })]) {
            const shown = notice(failure);
            expect(shown).toMatchObject({ title: `Opening laptop`, waiting: true });
            expect([shown.body, shown.action]).toEqual([undefined, undefined]);
        }
    });

    it(`keeps a restart's name through the boot that ends it`, () => {
        expect(notice(undefined, { restart: { title: `Restarting laptop`, detail: `Back in a moment.` } }).title).toBe(`Restarting laptop`);
    });

    it(`keeps a mid-restart daemon actionless`, () => {
        expect(notice(classifyFailure({ closed: true, message: `closed` })).action).toBeUndefined();
    });

    it(`names the sandbox even when the list hasn't loaded`, () => {
        expect(connectionNotice({ failure: undefined, sandboxName: undefined, hostedMachine: false, outageMs: 0 }).title).toContain(`your sandbox`);
    });
});

// The platform refused to start the machine because the owner's hosted lane is switched off: not a wait, at any age,
// and the words depend on who is reading.
describe(`a machine the platform will not start for its owner`, () => {
    const asleep = classifyFailure({ message: `failed to fetch` });

    it(`tells the owner what is off, that their files remain, and offers their own computer`, () => {
        const shown = notice(asleep, { hostedMachine: true, suspended: true, owner: true });
        expect(shown.waiting).toBe(false);
        expect(shown.title).toContain(`switched off`);
        expect(shown.body).toContain(`own computer`);
        // A sandbox of their own, not this one's setup, which only waits on the machine that will not start.
        expect(shown.action).toEqual({ kind: `ownComputer`, label: `Run it on my computer` });
    });

    it(`tells a guest it is the owner's account, with nothing to press`, () => {
        const shown = notice(asleep, { hostedMachine: true, suspended: true, owner: false });
        expect(shown.waiting).toBe(false);
        expect(shown.body).toContain(`owner's account`);
        expect(shown.action).toBeUndefined();
    });

    it(`outranks spent hours and the stuck wait, and says nothing on a machine the platform does not run`, () => {
        const both = notice(asleep, { hostedMachine: true, suspended: true, hoursSpent: true, owner: true, outageMs: HOSTED_STUCK_AFTER_MS });
        expect(both.title).toContain(`switched off`);
        expect(notice(asleep, { hostedMachine: false, suspended: true }).waiting).toBe(true);
    });
});

// The Android app may not sell a plan nor lead to one (nativeApp.ts `sellsPlans`).
describe(`spent hours where no plan can be bought`, () => {
    it(`names no plan, and offers the owner's own computer`, () => {
        const shown = notice(classifyFailure({ message: `failed to fetch` }), { hostedMachine: true, hoursSpent: true, owner: true, sellsPlans: false });
        expect(shown.title).toBe(`"laptop" has used its hours for this month`);
        expect(shown.body).toContain(`until they come back on the 1st`);
        expect(shown.body).not.toContain(`plan`);
        expect(shown.action).toEqual({ kind: `ownComputer`, label: `Run it on my computer` });
    });
});

// A hosted machine that boots and dies leaves the workspace spinning with nothing to press, while the wake reflex
// fires into it forever. Past a minute this gate stops calling it a wait and points at the setup screen instead.
describe(`a machine the platform runs, that is not coming back`, () => {
    const dead = classifyFailure({ message: `failed to fetch` });

    it(`still waits patiently for the first minute`, () => {
        expect(notice(dead, { hostedMachine: true, outageMs: HOSTED_STUCK_AFTER_MS - 1 }).action).toBeUndefined();
    });

    it(`names the machine and offers the way to it once the wait stops being one`, () => {
        const shown = notice(dead, { hostedMachine: true, outageMs: HOSTED_STUCK_AFTER_MS });
        expect(shown.action).toEqual({ kind: `setup`, label: `Check the machine` });
        expect(shown.title).toContain(`laptop`);
    });

    // A watchdog trip and a refused connect are the same fact for a box we run: not answering.
    it(`treats a silent stream and a closed one exactly like a refused connect`, () => {
        for (const failure of [classifyFailure({ watchdog: true, message: `silent` }), classifyFailure({ closed: true, message: `closed` })]) {
            expect(notice(failure, { hostedMachine: true, outageMs: HOSTED_STUCK_AFTER_MS }).action?.kind).toBe(`setup`);
        }
    });

    // Nothing here can tell a closed laptop from a slow pull, so the sentence diagnoses neither — but a minute of
    // silence is itself a fact, and saying nothing about it is what left this screen spinning until the tab closed.
    it(`stops calling a sandbox on the reader's own computer a wait, without guessing why`, () => {
        const shown = notice(dead, { hostedMachine: false, outageMs: OWN_STUCK_AFTER_MS });
        expect(shown.waiting).toBe(false);
        expect(shown.action).toEqual({ kind: `setup`, label: `Check setup` });
        expect(shown.title).toContain(`laptop`);
    });

    it(`still waits out an own-computer restart for the first minute`, () => {
        expect(notice(dead, { hostedMachine: false, outageMs: OWN_STUCK_AFTER_MS - 1 }).waiting).toBe(true);
    });
});

// The edge answered and held no tunnel: the browser's own connection is proven fine, and the box is proven absent.
// The one cause this screen can name on the lane where it used to name nothing.
describe(`a sandbox the edge says is not dialled in`, () => {
    const detached = classifyFailure({ edge: `no-tunnel`, message: `not connected` });

    it(`waits out a restart before saying anything`, () => {
        const shown = notice(detached, { outageMs: DETACHED_AFTER_MS - 1 });
        expect(shown.waiting).toBe(true);
        expect(shown.action).toBeUndefined();
    });

    it(`says the box is not connected, and that the reader's network is not the problem`, () => {
        const shown = notice(detached, { outageMs: DETACHED_AFTER_MS });
        expect(shown.waiting).toBe(false);
        expect(shown.title).toBe(`"laptop" isn't connected`);
        expect(shown.action).toEqual({ kind: `setup`, label: `Check setup` });
    });

    // It is named sooner than the plain silence below it, because it is established rather than merely elapsed.
    it(`beats the generic stuck wording on a sandbox of the reader's own`, () => {
        expect(notice(detached, { hostedMachine: false, outageMs: DETACHED_AFTER_MS }).title).toBe(`"laptop" isn't connected`);
    });

    // A machine the platform runs holds no tunnel while it sleeps, and the wake reflex is already starting it.
    it(`is a wait on a machine the platform runs, then the machine's own words once that wait outlasts one`, () => {
        expect(notice(detached, { hostedMachine: true, outageMs: DETACHED_AFTER_MS }).waiting).toBe(true);
        expect(notice(detached, { hostedMachine: true, outageMs: HOSTED_STUCK_AFTER_MS }).action).toEqual({ kind: `setup`, label: `Check the machine` });
    });
});

// The failure that cost somebody a day's work: an extension route stopped answering, every other call queued behind
// it, and the gate blamed the machine — which was running the whole time, and whose setup screen is where a hosted
// machine gets handed back.
describe(`a route that stopped answering`, () => {
    const silent = classifyFailure({ watchdog: true, message: `silent` });

    it(`names the extension that stopped answering instead of the machine carrying it`, () => {
        const shown = notice(silent, { hostedMachine: true, outageMs: HOSTED_STUCK_AFTER_MS, stalledPath: `/x/mida.przetargi/zadania` });
        expect(shown.body).toContain(`mida.przetargi`);
        expect(shown.body).toContain(`/x/mida.przetargi/zadania`);
        expect(shown.body).not.toContain(`The machine we run this sandbox on`);
    });

    it(`offers nothing to press, since no setup screen repairs a handler`, () => {
        for (const hostedMachine of [true, false]) {
            const shown = notice(silent, { hostedMachine, outageMs: HOSTED_STUCK_AFTER_MS, stalledPath: `/x/acme.thing/slow` });
            expect(shown.action).toBeUndefined();
            expect(shown.waiting).toBe(false);
        }
    });

    it(`names a daemon path plainly, with no extension to attribute it to`, () => {
        const shown = notice(silent, { hostedMachine: true, outageMs: HOSTED_STUCK_AFTER_MS, stalledPath: `/workspace/tree` });
        expect(shown.body).toContain(`/workspace/tree`);
        expect(shown.body).not.toContain(`extension`);
    });

    it(`stays a plain wait until the lane's patience is spent, however loud the stall`, () => {
        const shown = notice(silent, { hostedMachine: true, outageMs: HOSTED_STUCK_AFTER_MS - 1, stalledPath: `/x/acme.thing/slow` });
        expect(shown.waiting).toBe(true);
        expect(shown.body).toBeUndefined();
    });

    it(`yields to the causes that outrank a silence, since a refused wake explains the stall too`, () => {
        const shown = notice(silent, {
            hostedMachine: true,
            owner: true,
            hoursSpent: true,
            outageMs: HOSTED_STUCK_AFTER_MS,
            stalledPath: `/x/acme.thing/slow`,
        });
        expect(shown.action?.kind).toBe(`billing`);
    });
});

// A restart this browser asked for, minutes ago, on a screen the reader has since left. Everything below is true of
// a sandbox mid-swap as well — the edge really does hold no tunnel for a container being replaced — so what decides
// this is not accuracy but which true sentence the reader can act on.
describe(`a silence this browser asked for`, () => {
    const detached = classifyFailure({ edge: `no-tunnel`, message: `not connected` });
    const restart = { title: `Restarting onto the image you built`, detail: `About half a minute, then this page reconnects on its own.` };

    it(`names the reader's own press instead of calling the container absent`, () => {
        const shown = notice(detached, { outageMs: DETACHED_AFTER_MS, restart });
        expect(shown.title).toBe(restart.title);
        expect(shown.body).toBe(restart.detail);
        expect(shown.waiting).toBe(true);
        expect(shown.action).toBeUndefined();
    });

    it(`explains an ordinary silence too, rather than leaving it to the generic wait`, () => {
        expect(notice(classifyFailure({ closed: true, message: `closed` }), { restart }).title).toBe(restart.title);
    });

    it(`hands back to the established cause once the restart has taken too long to be one`, () => {
        const shown = notice(detached, { outageMs: RESTART_PATIENCE_MS, restart });
        expect(shown.title).toBe(`"laptop" isn't connected`);
        expect(shown.action).toEqual({ kind: `setup`, label: `Check setup` });
    });

    it(`never talks over a refusal the platform has already made`, () => {
        const shown = notice(classifyFailure({ message: `failed to fetch` }), { restart, hostedMachine: true, hoursSpent: true, owner: true });
        expect(shown.title).toBe(`"laptop" has used its hours for this month`);
        expect(shown.waiting).toBe(false);
    });
});

// The two certain endings. Neither may be inferred from silence, and neither leaves a spinner up.
describe(`a sandbox that is actually gone`, () => {
    it(`says the container was deleted, and names the machine that deleted it`, () => {
        const shown = notice(classifyFailure({ unaddressed: true, message: `no address` }), { removed: true, removedBy: `radarsu-rog` });
        expect(shown.title).toBe(`"laptop" was removed`);
        expect(shown.body).toContain(`radarsu-rog`);
        expect(shown.waiting).toBe(false);
        expect(shown.action).toEqual({ kind: `setup`, label: `Set it up again` });
    });

    // The farewell says who removed it, not whether its files went to that machine's week-long trash: a reader was
    // told they "went with it" and set the sandbox up afresh while they were still there to restore.
    it(`does not call its files gone, and names the restore on the machine that removed it`, () => {
        const shown = notice(classifyFailure({ unaddressed: true, message: `no address` }), { removed: true, removedBy: `radarsu-rog` });
        expect(shown.body).toBe(
            `Its container was deleted on radarsu-rog. Unless it was deleted for good, its files stay on that computer for 7 days: ` +
                `run ic sandbox restore there to bring it back. Setting it up again here starts it fresh, under the same name and address.`,
        );
    });

    it(`still says it when the remover could not name itself`, () => {
        expect(notice(classifyFailure({ message: `failed to fetch` }), { removed: true }).title).toBe(`"laptop" was removed`);
    });

    it(`outranks every waiting arm, at any age, on either lane`, () => {
        const shown = notice(classifyFailure({ message: `failed to fetch` }), { removed: true, hostedMachine: true, hoursSpent: true, owner: true });
        expect(shown.title).toBe(`"laptop" was removed`);
    });

    it(`says a deleted sandbox no longer exists, with nothing to press and nothing to wait for`, () => {
        const shown = notice(classifyFailure({ edge: `unknown-sandbox`, message: `unknown` }));
        expect(shown.title).toBe(`"laptop" no longer exists`);
        expect(shown.waiting).toBe(false);
        expect(shown.action).toBeUndefined();
    });
});

// The platform refused the wake (PAYMENT_REQUIRED), not a wait, said at once instead of after the minute. The hours may
// be the account's free ones or the machine's own month on a slot, so neither is named. The owner is offered the plan;
// a guest is told whose hours they are.
describe(`a hosted machine whose hours are spent`, () => {
    const asleep = classifyFailure({ message: `failed to fetch` });

    it(`says so at once, before any wait, and offers the plan to the owner`, () => {
        const shown = notice(asleep, { hostedMachine: true, hoursSpent: true, owner: true, outageMs: 0 });
        expect(shown.title).toBe(`"laptop" has used its hours for this month`);
        expect(shown.body).toContain(`where nothing is metered`);
        expect(shown.action).toEqual({ kind: `billing`, label: `See its plan` });
    });

    it(`outranks the stuck-machine door once the minute has passed`, () => {
        expect(notice(asleep, { hostedMachine: true, hoursSpent: true, owner: true, outageMs: 60 * HOSTED_STUCK_AFTER_MS }).action?.kind).toBe(
            `billing`,
        );
    });

    it(`sells a guest nothing, and names whose hours they are`, () => {
        const shown = notice(asleep, { hostedMachine: true, hoursSpent: true, owner: false });
        expect(shown.action).toBeUndefined();
        expect(shown.body).toContain(`owner`);
    });

    it(`means nothing for a sandbox on the reader's own computer`, () => {
        expect(notice(asleep, { hostedMachine: false, hoursSpent: true, owner: true }).action).toBeUndefined();
    });
});

// THE SETUP DOOR IS THE OWNER'S. A maintainer who pressed "Set it up again" on the owner's sandbox landed on /setup,
// which resumes only an owner's row and so started a sandbox of the maintainer's own, in a browser straight onto a
// machine we run. Every arm that hands the owner that door tells a member whose it is instead, with nothing to press.
describe(`a sandbox the reader is a member of`, () => {
    const dead = classifyFailure({ message: `failed to fetch` });
    const unaddressed = classifyFailure({ unaddressed: true, message: `no address` });
    const detached = classifyFailure({ edge: `no-tunnel`, message: `not connected` });

    it(`says the owner finishes a setup, rather than offering the member the setup screen`, () => {
        const shown = notice(unaddressed, { owner: false });
        expect(shown.action).toBeUndefined();
        expect(shown.title).toBe(`Connect "laptop"`);
        expect(shown.body).toBe(`This sandbox isn't connected yet. Its owner finishes setting it up, and the workspace opens here by itself once they have.`);
    });

    it(`says only the owner brings a removed sandbox back, still naming the machine and the days its files are kept`, () => {
        const shown = notice(unaddressed, { owner: false, removed: true, removedBy: `radarsu-rog` });
        expect(shown.title).toBe(`"laptop" was removed`);
        expect(shown.action).toBeUndefined();
        expect(shown.body).toBe(
            `Its container was deleted on radarsu-rog. Unless it was deleted for good, its files stay on that computer for 7 days, ` +
                `and only its owner can bring it back or set it up again.`,
        );
    });

    it(`still says a sandbox is not dialled in, with no setup to check`, () => {
        const shown = notice(detached, { owner: false, outageMs: DETACHED_AFTER_MS });
        expect(shown.title).toBe(`"laptop" isn't connected`);
        expect(shown.waiting).toBe(false);
        expect(shown.action).toBeUndefined();
    });

    it(`puts a silent machine we run in the owner's hands`, () => {
        const shown = notice(dead, { owner: false, hostedMachine: true, outageMs: HOSTED_STUCK_AFTER_MS });
        expect(shown.title).toBe(`"laptop" isn't answering`);
        expect(shown.action).toBeUndefined();
        expect(shown.body).toBe(
            `The machine we run this sandbox on hasn't come back. Nothing on your side causes this: its owner can see what the machine is doing and start it over from their setup screen.`,
        );
    });

    it(`says a silent sandbox runs on its owner's computer, not the member's`, () => {
        const shown = notice(dead, { owner: false, hostedMachine: false, outageMs: OWN_STUCK_AFTER_MS });
        expect(shown.waiting).toBe(false);
        expect(shown.action).toBeUndefined();
        expect(shown.body).toBe(
            `It has been silent for a while. This sandbox runs on its owner's computer, which may be asleep or have its container stopped. The workspace opens here by itself as soon as it answers.`,
        );
    });

    it(`still hands the owner the setup door on each of those arms`, () => {
        expect(notice(unaddressed, { owner: true }).action).toEqual({ kind: `setup`, label: `Finish setup` });
        expect(notice(dead, { owner: true, hostedMachine: true, outageMs: HOSTED_STUCK_AFTER_MS }).action).toEqual({ kind: `setup`, label: `Check the machine` });
        expect(notice(detached, { owner: true, outageMs: DETACHED_AFTER_MS }).action).toEqual({ kind: `setup`, label: `Check setup` });
    });
});

// Every wait the gate names carries its own clock (components/progress/ProgressMeter.vue), and the time it says it gives up at is
// the time the gate's own words change: a promise the reader can hold it to.
describe(`a wait's own clock`, () => {
    const network = classifyFailure({ message: `failed to fetch` });

    it(`gives a reconnect the lane's patience, which is when the gate stops calling it a wait`, () => {
        expect(notice(network, { outageMs: 5_000 }).wait).toEqual({ elapsedMs: 5_000, expectedMs: USUAL_RECONNECT_MS, giveUpMs: OWN_STUCK_AFTER_MS });
        expect(notice(network, { outageMs: 5_000, hostedMachine: true, justSetUp: true }).wait?.giveUpMs).toBe(JUST_SET_UP_PATIENCE_MS);
        expect(notice(network, { outageMs: OWN_STUCK_AFTER_MS }).wait).toBeUndefined();
    });

    it(`gives up on a sandbox of the reader's own the edge calls detached when the gate says so`, () => {
        const detached = classifyFailure({ edge: `no-tunnel`, message: `not connected` });
        expect(notice(detached, { outageMs: 1_000 }).wait?.giveUpMs).toBe(DETACHED_AFTER_MS);
    });

    it(`times a restart this browser asked for on the restart's own patience`, () => {
        const restart = { title: `Restarting`, detail: `About half a minute.` };
        expect(notice(network, { outageMs: 10_000, restart }).wait).toEqual({
            elapsedMs: 10_000,
            expectedMs: USUAL_RESTART_MS,
            giveUpMs: RESTART_PATIENCE_MS,
        });
    });

    it(`has nothing to time on a first connect that has not failed, and an address on its way has the claim's patience`, () => {
        expect(notice(undefined).wait).toBeUndefined();
        const unaddressed = classifyFailure({ unaddressed: true, message: `no address` });
        expect(notice(unaddressed, { claimed: true, outageMs: 3_000 }).wait?.giveUpMs).toBe(UNADDRESSED_PATIENCE_MS);
    });

    it(`passes a diagnosis's clock through, and puts none on a cause waiting cannot repair`, () => {
        const diagnosed = { title: `Waking`, body: `About a minute.`, action: undefined, waiting: true, wait: { elapsedMs: 1, expectedMs: 2, giveUpMs: 3 } };
        expect(notice(network, { diagnosed }).wait).toEqual(diagnosed.wait);
        expect(notice(classifyFailure({ status: 401, message: `401` })).wait).toBeUndefined();
    });
});
