// What a card renders and which press it offers: the readings behind each (standing, failure line, clocks, resend) are
// tested where they are derived; here is what the card alone decides.
import "@intentic/testing/dom";
import { STATE_DIR } from "@intentic/constants";
import { t } from "@intentic/ui/i18n";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { NO_ATTENTION } from "../../../../models/agent-status/agentStatus-lanes";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { fleetAgent } from "../../../../testing/fleetAgent";
import { mounting } from "../../../../testing/mounting";

// The words in a composer reach a card through this lookup, never through the card's own fields.
const UNSENT_WORDS = `rename the landing page hero`;
jest.doMock("../../../../models/conversations/panel/useChat-strip", () => ({
    chatStrip: { value: { active: undefined, panes: [], tabs: [] } },
    draftsInTransit: { value: [] },
    chatPreviews: { value: { drafted: UNSENT_WORDS } },
    previewOf: (id: string) => (id === `drafted` ? UNSENT_WORDS : undefined),
}));
// A reader the daemon takes every press from, so the card offers what an owner sees.
jest.doMock("../../../../client/sandbox/access/useAccess", () => ({
    useAccess: () => ({ known: { value: true }, tier: { value: `owner` }, can: () => true, refusal: () => undefined, holds: () => true }),
}));

const { default: AgentCard } = await import("./AgentCard.vue");
const { router } = await import("../../../../router/index");
const { providerAccounts } = await import("../../../../models/providers/providerAccounts");
const { queryClient } = await import("../../../../lib/queryPersistence");
const { rpcKey } = await import("../../../../lib/queryKeys");
const NO_ACCOUNTS = providerAccounts.value;

const card = (over: Partial<FleetAgent> = {}): FleetAgent => fleetAgent(`a1`, { title: `fix the thing`, branch: `agent/a1`, ...over });

const onPage = mounting();
const mount = (agent: FleetAgent, props: Record<string, unknown> = {}): HTMLElement => onPage(AgentCard, { agent, ...props }, { plugins: [(app) => app.use(router)] });

afterEach(() => {
    jest.useRealTimers();
    providerAccounts.value = NO_ACCOUNTS;
    queryClient.clear();
});

const buttons = (el: HTMLElement): HTMLButtonElement[] => [...el.querySelectorAll(`button`)];
const pressNamed = (el: HTMLElement, name: string): HTMLButtonElement | undefined =>
    buttons(el).find((button) => button.textContent?.trim() === name || button.getAttribute(`aria-label`) === name);
// Which of the named presses the card offers, a pressed-out one in brackets.
const offers = (el: HTMLElement, ...names: string[]): string[] =>
    names.flatMap((name) => {
        const press = pressNamed(el, name);
        return press === undefined ? [] : [press.disabled ? `(${name})` : name];
    });
const face = (el: HTMLElement): HTMLElement => el.querySelector<HTMLElement>(`.session-card`)!;

// The board draws a title's subject and what about it; the sentence is still what a screen reader is told and a search marks.
describe(`a title with a short form`, () => {
    const titled = card({ title: `Fix smudge artifact during chat panel resize`, titleAction: `fix`, titleShort: { subject: `Chat panel`, detail: `smudge on resize` } });
    const drawn = (el: HTMLElement): string | undefined => el.querySelector(`[data-title-short]`)?.textContent?.replace(/\s+/gu, ` `);

    test(`is drawn as its subject and its detail, the detail marked as what a fix found broken`, () => {
        const el = mount(titled);
        expect(drawn(el)).toBe(`Chat panel smudge on resize`);
        expect(el.querySelector(`[data-title-mark=broken]`)?.textContent).toBe(`smudge on resize`);
        expect(pressNamed(el, t(`agents.agentCard.focusAgent`, { displayTitle: titled.title! }))).toEqual(expect.any(HTMLButtonElement));
    });

    test(`is drawn whole while the board is searched, so the word it was found by is there to mark`, () => {
        const el = mount(titled, { query: `artifact` });
        expect(drawn(el)).toBeUndefined();
        expect(face(el).textContent).toContain(titled.title!);
    });
});

// A row is a card's title row: what the card says under it that a row must not lose is when it goes.
describe(`a row on its group's panel`, () => {
    const at = Date.now() + 47 * 60_000;
    const says = (over: Partial<FleetAgent>) => {
        const el = mount(card(over), { row: true });
        return { el, text: face(el).textContent ?? ``, marks: [...el.querySelectorAll(`[role=img]`)].map((mark) => mark.getAttribute(`aria-label`)) };
    };

    it(`gives the time a waiting card goes in place of the tag that it waits`, () => {
        const limited = says({ status: `error`, failureCode: `rate_limit`, next: { kind: `rerun`, at } });
        expect([limited.text.includes(`in 47m`), limited.text.includes(`Limit`), limited.marks]).toEqual([true, false, []]);
        const booked = says({ status: `idle`, next: { kind: `send`, at, count: 1 } });
        expect([booked.text.includes(`sends`), booked.text.includes(`Scheduled`), booked.marks]).toEqual([true, false, []]);
    });

    // 2026-12-27: the card said "sends Mon 23:56" and only its chat could send it sooner.
    it(`sends what is booked now, on a row as on a card, and only where the corner says it waits`, () => {
        const sendNow = t(`chat.chatQueue.sendNow`);
        const queue = { items: [{ id: `m1`, text: ``, voice: `person`, revision: 1, until: at, continues: true }], revision: 1, paused: `scheduled`, until: at } as FleetAgent[`queue`];
        const booked: Partial<FleetAgent> = { status: `error`, next: { kind: `send`, at, count: 1 }, queue };
        for (const props of [{ row: true }, {}, { fit: `compact` }]) {
            expect([props, offers(mount(card(booked), props), sendNow)]).toEqual([props, [sendNow]]);
        }
        const none: readonly Partial<FleetAgent>[] = [
            { ...booked, status: `running` },
            { ...booked, archivedAt: 9 },
            { ...booked, sandboxId: `elsewhere` },
            { status: `error`, failureCode: `rate_limit`, next: { kind: `rerun`, at } },
        ];
        expect(none.map((over) => offers(mount(card(over), { row: true }), sendNow))).toEqual(none.map(() => []));
    });

    // The card swaps its countdown for Stop under the pointer, where a row's hover bar lies over both; Stop is in its menu.
    it(`keeps its news beside a watch's countdown, as a mark without its word, and the countdown under the pointer`, () => {
        const watch = { id: `w1`, note: `CI run 4821`, intervalSeconds: 60, deadlineAt: at + 30_000 };
        const waiting: Partial<FleetAgent> = { status: `idle`, awaitingWake: true, unread: true, watches: [watch] };
        const row = says(waiting);
        expect([row.text.includes(`47m`), row.text.includes(`New`), row.marks]).toEqual([true, false, [`New`]]);
        expect([offers(row.el, `Stop watching`), offers(mount(card(waiting)), `Stop watching`)]).toEqual([[], [`Stop watching`]]);
    });

    it(`keeps its stamps beside its standing rather than splitting them with a watch`, () => {
        const watch = { id: `w1`, note: `CI run 4821`, intervalSeconds: 60, deadlineAt: at + 30_000 };
        const row = says({ status: `idle`, awaitingWake: true, unread: true, watches: [watch], proof: { at, verification: `verified` } });
        const stamps = row.el.querySelector(`[data-stamps]`);
        const standing = row.el.querySelector(`[role=img][aria-label=New]`);
        expect(stamps).not.toBeNull();
        expect(stamps?.nextElementSibling).toBe(standing);
    });
});

describe(`what a waiting card asks`, () => {
    const leftOpen: FleetAgent["leftOpen"] = {
        at: 1,
        run: `r1`,
        items: [
            { id: `q1`, kind: `owner`, asks: `yes-no`, text: `Drop the old column?` },
            { id: `q2`, kind: `owner`, text: `Sign in to the registry` },
            { id: `w1`, kind: `work`, text: `Describe it in the guide` },
        ],
    };
    const waiting = { status: `landed`, attention: { ...NO_ATTENTION, leftOpen: true }, leftOpen } as const;
    const asks = (el: HTMLElement): string[] => [...el.querySelectorAll(`[data-card-ask]`)].map((press) => press.textContent?.trim() ?? ``);
    const corner = (el: HTMLElement) => el.querySelector(`.ui-tag`)?.textContent?.trim();
    const left = (el: HTMLElement) => el.querySelector(`[data-could-do]`);

    it(`counts what nobody waits for in the corner, and drops it once a turn runs`, () => {
        for (const fit of [`full`, `compact`]) {
            const el = mount(card(waiting), { fit });
            expect([left(el)?.textContent, left(el)?.getAttribute(`aria-label`)]).toEqual([`1`, `Could also do\n• Describe it in the guide`]);
        }
        expect(left(mount(card({ ...waiting, status: `running`, attention: NO_ATTENTION })))).toBeNull();
    });

    // (2026-12-25) The question was quoted on the card, and its press was a button on one card and a link on the next, by
    // what the corner happened to say; until 2026-12-28 a phone's compact card had a "Needs you" tag and no press.
    it(`is one press in one look, never the words of the question, whatever else holds the card`, () => {
        const [onReview, limited] = [jest.fn(), { status: `error`, failureCode: `rate_limit`, next: { kind: `rerun`, at: Date.now() + 26 * 60_000 } } as const];
        const faces = [
            mount(card(waiting), { onReview }),
            mount(card({ ...waiting, ...limited })),
            mount(card({ ...waiting, status: `ready` })),
            mount(card(waiting), { fit: `compact` }),
        ];
        expect(faces.map((el) => [asks(el), corner(el)])).toEqual([
            [[`Answer`], undefined],
            [[`Answer`], `Limit`],
            [[`Answer`], undefined],
            [[`Answer`], undefined],
        ]);
        expect(new Set(faces.map((el) => el.querySelector(`[data-card-ask]`)?.className)).size).toBe(1);
        expect(faces.map((el) => el.textContent?.includes(`Drop the old column?`))).toEqual([false, false, false, false]);
        pressNamed(faces[0]!, `Answer`)!.click();
        expect(onReview).toHaveBeenCalledTimes(1);
    });

    it(`is left out where a click on the card is the way on, or the card takes the answer itself`, () => {
        const conflict = { status: `conflict`, attention: { ...NO_ATTENTION, conflict: true } } as const;
        const permission = { status: `awaiting`, attention: { ...NO_ATTENTION, permission: true } } as const;
        const faces: [Partial<FleetAgent>, string[]][] = [
            [{ status: `error` }, []],
            [{ status: `stopped`, diff: { files: 2, insertions: 4, deletions: 1 } }, []],
            [conflict, []],
            [{ ...conflict, conflictCauses: [`workspace`] }, [`What blocked it`]],
            [{ ...permission, permissionAsk: { requestId: `p1`, ask: `Run it?` } }, []],
            [permission, [`Approve`]],
        ];
        expect(faces.map(([over]) => asks(mount(card(over))))).toEqual(faces.map(([, press]) => press));
    });
});

describe(`the presses that land its work`, () => {
    const LANDS = [`Apply now`, `Apply again`, `Applying…`, `Retry`];
    const gone = { landedPresence: { landed: 4, present: 0 } };

    // `landing` is the daemon's own word, from this press or another window's: the button stays, pressed out, since a
    // second land is refused and one that vanished under the click would leave nothing saying the land is running.
    it.each<[string, Partial<FleetAgent>, string | undefined, string[]]>([
        [`finished work waiting on its branch`, { status: `ready` }, undefined, [`Apply now`]],
        [`the same, its land just pressed`, { status: `ready` }, `land`, [`(Applying…)`]],
        [`the same, held by some other action`, { status: `ready` }, `archive`, [`(Apply now)`]],
        [`a land under way`, { status: `landing` }, undefined, [`(Applying…)`]],
        [`work already in the workspace`, {}, undefined, []],
        // Land now would apply the new remainder alone and leave the discarded half missing, so Land again replaces it.
        [`landed work that left the workspace, with more on the branch`, { status: `ready`, ...gone }, undefined, [`Apply again`]],
        [`the same, landing again`, { status: `landing`, ...gone }, undefined, [`(Applying…)`]],
        // An agent that took landed work out did so on purpose: only what is new on the branch is offered.
        [
            `landed work another agent took out`,
            { status: `ready`, landedPresence: { ...gone.landedPresence, removedBy: { kind: `agent`, id: `o`, title: `Orchestrator` } } },
            undefined,
            [`Apply now`],
        ],
        [`a land whose process stopped`, { status: `error`, landFailure: { reason: `the forker exited`, code: `forker_exited`, at: 1 } }, undefined, [`Retry`]],
        [`a land awaiting its restore from the archive`, { status: `ready`, archivedAt: 5 }, undefined, []],
    ])(`offers %s the one land it can take`, (_what, over, pending, lands) => {
        expect(offers(mount(card(over), { pending }), ...LANDS)).toEqual(lands);
    });

    it(`asks the board for the land each one names`, () => {
        const [onLand, onReland] = [jest.fn(), jest.fn()];
        pressNamed(mount(card({ status: `ready` }), { onLand, onReland }), `Apply now`)!.click();
        expect([onLand.mock.calls.length, onReland.mock.calls.length]).toEqual([1, 0]);
        pressNamed(mount(card(gone), { onLand, onReland }), `Apply again`)!.click();
        expect([onLand.mock.calls.length, onReland.mock.calls.length]).toEqual([1, 1]);
    });
});

// Close, archive and a reaction are each addressed to something: a card the daemon holds no entry for has only its tab to
// close, or a broken send would sit on the board for good; an archive of it would post an id that answers 404.
it.each<[string, Partial<FleetAgent>, string | undefined, string[]]>([
    [`a refused send`, { status: `failed` }, undefined, [`Close agent`]],
    [`a sent turn the daemon has not filed`, { status: `starting` }, undefined, [`Close agent`]],
    [`a landed agent`, {}, undefined, [`Archive agent`, `Add reaction`]],
    [`an agent being archived`, {}, `archive`, [`(Archive agent)`, `Add reaction`]],
    // The worktree belongs to a turn about to run in it again.
    [`a turn being resumed`, { status: `resuming` }, undefined, [`Add reaction`]],
])(`files %s only the way it can be filed`, (_what, over, pending, presses) => {
    expect(offers(mount(card(over), { pending }), `Close agent`, `Archive agent`, `Add reaction`)).toEqual(presses);
});

it(`opens the chat on a click even while a land holds it, and its page on a double-click only where that has changes`, () => {
    const [onOpen, onChanges, onEnter] = [jest.fn(), jest.fn(), jest.fn()];
    const calls = (): number[] => [onOpen, onChanges, onEnter].map((press) => press.mock.calls.length);
    const twice = (el: HTMLElement): void => {
        face(el).click();
        face(el).dispatchEvent(new MouseEvent(`dblclick`, { bubbles: true }));
    };
    twice(mount(card({ status: `landing`, diff: { files: 2, insertions: 4, deletions: 1 } }), { pending: `land`, onOpen, onChanges, onEnter }));
    expect(calls()).toEqual([1, 1, 0]);
    twice(mount(card({ status: `error` }), { onOpen, onChanges, onEnter }));
    expect(calls()).toEqual([2, 1, 1]);
});

// The card redraws its clock itself: nothing re-renders it while a turn runs or an age grows.
it(`ticks its own elapsed readout without a clock prop from the transition group`, async () => {
    jest.useFakeTimers();
    jest.setSystemTime(60_000_000);
    const cards = [
        mount(card({ status: `starting`, startedAt: Date.now(), updatedAt: 0 })),
        mount(card({ updatedAt: Date.now() - 26 * 60_000 })),
        mount(card({ archivedAt: Date.now() - 26 * 60_000 })),
    ];
    const when = (): (string | undefined)[] => cards.map((el) => el.querySelector(`[data-card-when]`)?.textContent?.match(/\d+\w$/)?.[0]);
    expect(when()).toEqual([`0s`, `26m`, `26m`]);
    await advanceTimersByTimeAsync(1_000);
    expect(when()[0]).toBe(`1s`);
    await advanceTimersByTimeAsync(19 * 60_000);
    expect(when()).toEqual([`19m`, `45m`, `45m`]);
});

// Corner and line are read off one failure, and must agree on what it asks. The words are failureView's and cardLine's.
it(`names a refusal in its corner and on one line, and drops both once the conversation runs on an account that can serve`, () => {
    const failure = `Your organization has disabled Claude subscription access for Claude Code`;
    const refused = card({ status: `error`, failureCode: `claude-not-entitled`, failure });
    providerAccounts.value = {
        ...NO_ACCOUNTS,
        claude: [
            { id: `off`, label: `Work`, connectedAt: 1, seatRefusal: failure },
            { id: `on`, label: `radarsu@gmail.com`, connectedAt: 2 },
        ],
    };
    const read = (account: string): (string | undefined)[] => {
        const el = mount({ ...refused, account });
        return [`.ui-tag`, `[data-failure]`].map((part) => el.querySelector(part)?.textContent?.trim());
    };
    expect(read(`off`)).toEqual([`No access`, `The provider refused this account: its plan or organization does not allow it`]);
    // (2026-10-28) A corner still saying "No access" over a fix already made.
    expect(read(`on`)).toEqual([undefined, `Moved to radarsu@gmail.com`]);
});

// TABULARIUM's lands failed on a checkout git no longer recognised, and its card sat in Finished with a check mark. The
// sandbox keeps the refusal until a land goes through, after the next turn cleared the turn's own failure.
it(`says a land broke in plain words, never git's own command`, () => {
    const reason = `Command failed: git --no-optional-locks diff --output=/tmp/out HEAD 3e03\nfatal: bad object 3e03`;
    const el = mount(card({ status: `idle`, landFailure: { reason, code: `unlinked`, at: 1 } }));
    expect(el.querySelector(`.ui-tag`)?.textContent?.trim()).toBe(`Couldn't apply`);
    expect(el.querySelector(`[data-failure]`)?.textContent?.trim()).toBe(`This agent's copy lost its link to your workspace's history`);
});

// THE PRESS ON A REFUSED LAND HAS TO BE ONE THAT WORKS. A rebase runs in the agent's own checkout, which cannot see the
// user's uncommitted work, so on a refusal held by that alone the daemon refuses "have the agent resolve it" on arrival.
describe(`a refused land`, () => {
    const FILE = `docs/reports/composer.md`;
    const PRESSES = [`Have the agent resolve it`, `Keep deleted`, `Restore & apply`];
    const conflicted = (conflictCauses: FleetAgent[`conflictCauses`], props = {}): HTMLElement =>
        mount(card({ status: `conflict`, attention: { ...NO_ATTENTION, conflict: true }, conflictCauses }), props);
    const heldBy = (path: string, status?: `deleted` | `modified`): void => {
        queryClient.setQueryData(rpcKey(`agents.diff`, { id: `a1` }), { repos: [], conflicts: [{ repo: `root`, clean: 0, mainBranch: `main`, paths: [{ path, reason: `workspace` }] }] });
        if (status !== undefined) {
            queryClient.setQueryData(rpcKey(`git.changes`), { repos: [{ repo: `root`, branch: `main`, conflicted: [], staged: [], unstaged: [{ path, status }] }] });
        }
    };

    it(`goes back to the agent while any cause is one a rebase reaches, and never when only the user's edits hold it`, () => {
        expect(offers(conflicted([`workspace`, `diverged`]), ...PRESSES)).toEqual([`Have the agent resolve it`]);
        expect(offers(conflicted(undefined), ...PRESSES)).toEqual([`Have the agent resolve it`]);
        const mine = conflicted([`workspace`]);
        expect(offers(mine, ...PRESSES)).toEqual([]);
        expect(mine.textContent).toContain(`Your own uncommitted changes are on files it needs`);
    });

    // deft-lynx-0y1h, 2026-10-26: the owner deleted a report the agent had then edited, and the card said "your edits" with
    // no press, so they hunted for an edit that did not exist.
    it(`names what the owner did to the file, and offers both answers to a deletion`, () => {
        const [onKeepDeleted, onRestoreDeleted] = [jest.fn(), jest.fn()];
        heldBy(FILE, `deleted`);
        const el = conflicted([`workspace`], { onKeepDeleted, onRestoreDeleted });
        expect(el.textContent).toContain(`You deleted composer.md`);
        expect(offers(el, ...PRESSES)).toEqual([`Keep deleted`, `Restore & apply`]);
        pressNamed(el, `Keep deleted`)!.click();
        pressNamed(el, `Restore & apply`)!.click();
        const owner = { kind: `deleted`, blockers: [{ repo: `root`, path: FILE, reason: `workspace` }], only: FILE };
        expect([onKeepDeleted.mock.calls, onRestoreDeleted.mock.calls]).toEqual([[[owner, `main`]], [[owner]]]);

        heldBy(FILE, `modified`);
        const edited = conflicted([`workspace`]);
        expect(edited.textContent).toContain(`Your uncommitted changes to composer.md`);
        expect(offers(edited, ...PRESSES)).toEqual([]);
    });

    it(`names the Sandbox page that wrote every file holding it, rather than calling them the owner's edits`, () => {
        heldBy(`${STATE_DIR}/config/roles.json`);
        const words = conflicted([`workspace`]).textContent;
        expect(words).toContain(`Changed on the Sandbox page Roles`);
        expect(words).not.toContain(`Your edits`);
    });
});

describe(`a permission its turn waits on`, () => {
    const asking = (permissionAsk?: FleetAgent[`permissionAsk`]): FleetAgent =>
        card({ status: `awaiting`, attention: { ...NO_ATTENTION, permission: true }, ...(permissionAsk === undefined ? {} : { permissionAsk }) });

    it(`is answered on the card, where the sandbox says which request waits`, () => {
        const el = mount(asking({ requestId: `p1`, ask: "Run `pnpm build`?" }));
        expect(el.textContent).toContain("Run `pnpm build`?");
        expect(offers(el, `Allow once`, `Skip`)).toEqual([`Allow once`, `Skip`]);
        // A sandbox too old to say leaves the ask, which opens the chat, as the one way.
        expect(offers(mount(asking()), `Allow once`, `Skip`)).toEqual([]);
    });
});

// A watch keeps a hosted machine awake and lets the agent resume by itself later. Its Stop is the one press an archived
// card keeps, since a watch can pull a filed-away agent back; a running turn takes readout and press alike.
it(`offers the way off a watch while it is armed and nothing runs, in the archive too`, () => {
    const watches = [{ id: `watch-1`, note: `the verify gate`, intervalSeconds: 30, deadlineAt: 2 + 13 * 60 * 1000 }];
    const onUnwatch = jest.fn();
    const idle = mount(card({ status: `idle`, watches }), { onUnwatch });
    expect(idle.textContent).toContain(`the verify gate`);
    pressNamed(idle, `Stop watching`)!.click();
    expect(onUnwatch).toHaveBeenCalledTimes(1);
    expect(offers(mount(card({ status: `idle`, watches, archivedAt: 5 })), `Stop watching`)).toEqual([`Stop watching`]);
    expect(offers(mount(card({ status: `running`, startedAt: 1, watches })), `Stop watching`)).toEqual([]);
    expect(offers(mount(card({ status: `idle` })), `Stop watching`)).toEqual([]);
});

it(`marks a card opening its review page with the opening state`, () => {
    const el = face(mount(card({ status: `ready` }), { opening: true }));
    expect([el.classList.contains(`session-card-opening`), el.getAttribute(`aria-busy`)]).toEqual([true, `true`]);
    const idle = face(mount(card({ status: `ready` })));
    expect([idle.classList.contains(`session-card-opening`), idle.getAttribute(`aria-busy`)]).toEqual([false, null]);
});

// A TURN A SPENT ALLOWANCE STRANDED: its one press sends it again, offered only while that is the reader's to make. While
// the reset is ahead a re-run now is only refused again, so the press books it.
describe(`a turn a spent allowance stranded`, () => {
    const inSeconds = (minutes: number): number => Math.floor((Date.now() + minutes * 60_000) / 1000);
    it.each<[string, () => Partial<FleetAgent>, string[]]>([
        [`with its window still shut`, () => ({}), [`Send at reset`]],
        [`with its window open again`, () => ({ limitResetsAt: inSeconds(-1) }), [`Send again`]],
        [`with no reset known`, () => ({ limitResetsAt: undefined }), [`Send again`]],
        // witty-maple-9dtg: booked to go again at the reset, the card still offered to send it now.
        [`already booked for its reset`, () => ({ next: { kind: `rerun`, at: Date.now() + 40 * 60_000 } }), []],
        // Every press waits for a restore, and another sandbox's turn is not this daemon's to resend.
        [`in the archive`, () => ({ archivedAt: 5 }), []],
        [`on another sandbox`, () => ({ sandboxId: `box-2` }), []],
    ])(`%s`, (_what, over, presses) => {
        const agent = card({ status: `error`, failureCode: `rate_limit`, limitHeld: true, limitResetsAt: inSeconds(40), ...over() });
        expect(offers(mount(agent), `Send at reset`, `Send again`)).toEqual(presses);
    });
});

// Folding a clone of its own drops the commits only it holds, so the press names them; mid-turn the copy is the agent's.
it(`names the commits folding a stranded clone would drop, and offers nothing while the agent still works in it`, () => {
    const reach = { at: 1, stranded: [{ dir: `api/vendor`, uncommitted: 1, unpushed: 2, commits: 2, parent: `api` }] };
    const folds = (status: FleetAgent[`status`]): string[] => buttons(mount(card({ status, reach }))).flatMap((press) => (press.closest(`[data-stranded-clones]`) === null ? [] : [press.textContent?.trim() ?? ``]));
    expect(folds(`idle`)).toEqual([`Fold into api, dropping its 2 commits`, `Make it a workspace repo`]);
    expect(folds(`running`)).toEqual([]);
});

// The card carries `unsent` and nothing else about the message, so that typing rebuilds no card list; the words are found
// by its id, or an untitled draft reads "New agent" with a mark that says nothing.
it(`names an untitled draft by the words waiting in its composer, and marks them unsent`, () => {
    const el = mount(fleetAgent(`drafted`, { title: undefined, status: `draft`, updatedAt: 0, unsent: true, draftAt: Date.now() }));
    expect(face(el).getAttribute(`aria-label`)).toBe(UNSENT_WORDS);
    expect(el.querySelector(`[data-unsent-mark]`)?.getAttribute(`aria-label`)).toContain(UNSENT_WORDS);
});

it(`keeps the draft mark on a card's search face`, () => {
    const el = mount(fleetAgent(`drafted`, { title: undefined, status: `draft`, updatedAt: 0, unsent: true, draftAt: Date.now() }), { found: `hit` });
    expect(el.querySelector(`[data-unsent-mark]`)?.getAttribute(`aria-label`)).toContain(UNSENT_WORDS);
});

// The run's minted title, the provenance line and the branch each said the automation's name again.
it(`goes by its automation's name, saying who wrote in and nothing the name already says`, () => {
    const run = (origin: FleetAgent[`origin`]): HTMLElement => mount(card({ status: `idle`, title: `Execute the job`, branch: `agent/a-x-grow-mj2rlal`, origin }));
    const watched = run({ automationId: `x-grow`, provider: `watch` });
    expect(face(watched).getAttribute(`aria-label`)).toBe(`x-grow`);
    expect(watched.textContent).not.toMatch(/Execute the job|mj2rlal/);
    expect(run({ automationId: `site-chat`, provider: `webchat`, author: `Ada Lovelace` }).textContent).toContain(`Ada Lovelace`);
});

// Either one gives an element a compositor layer whether or not it is seen, and so does every card drawn after it: on
// every card of an unfolded lane that ran Chromium out of tile memory, and it left bands of the page black.
it(`frosts and pins its floating bar only while it is shown`, () => {
    const classes = [...mount(card()).querySelector(`[data-card-bar]`)!.classList];
    expect(classes.filter((name) => /^(?:backdrop-(?:blur|saturate)|sticky|will-change)/.test(name))).toEqual([]);
});
