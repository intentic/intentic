// jsdom: the subject is what the card renders (a press, a stat), not something readable off the code.
// Pins that the Land button reports progress only for its own action (not archiving), and that the stat row shows a
// fact as soon as the agent has it, not only when a turn ends.
import { STATE_DIR } from "@intentic/constants";
import "@intentic/testing/dom";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { ProgramAsk } from "@intentic/sandbox-contract/events/requests";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { type App, createApp, h, nextTick } from "vue";
import type { PendingAction } from "../laneDrop";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { BAD_OBJECT } from "../../fleet/tests/gitFailures";
import { IconStub } from "@intentic/ui/testing";

// Import chain reads browser globals at import time; setup keeps the device desktop for the drill-in affordance.

// The words in a composer reach a card through this lookup, never through the card's own fields; stubbed so the
// naming case below needs no tab store.
const UNSENT_WORDS = `rename the landing page hero`;
jest.doMock("../../../../models/conversations/panel/useChat-strip", () => ({
    chatStrip: { value: { active: undefined, panes: [], tabs: [] } },
    draftsInTransit: { value: [] },
    chatPreviews: { value: { a4: `rename the landing page hero` } },
    previewOf: (id: string) => (id === `a4` ? `rename the landing page hero` : undefined),
}));

// A reader the daemon takes every press from, so the card offers what an owner sees (a code review of its work among them).
jest.doMock("../../../../client/sandbox/access/useAccess", () => ({
    useAccess: () => ({ known: { value: true }, tier: { value: `owner` }, can: () => true, refusal: () => undefined, holds: () => true }),
}));

const { default: AgentCard } = await import("./AgentCard.vue");
const { router } = await import("../../../../router/index");
// Connected accounts module state; the card reads it to turn a session's account id into a name.
const { providerAccounts } = await import("../../../../models/providers/providerAccounts");
const { queryClient } = await import("../../../../lib/queryPersistence");
const { reviewFileVersion, setAgentViewed } = await import("../../../../models/fleet/board/reviewMarks");
const { rpcKey } = await import("../../../../lib/queryKeys");
const { showLiveMetrics } = await import("../../../../models/sandbox/liveMetrics");
const { adoptSandboxMode } = await import("../../../../app/useAudience");
const NO_ACCOUNTS = providerAccounts.value;

const NO_ATTENTION: AgentSummary[`attention`] = {
    plan: false,
    question: false,
    permission: false,
    capability: false,
    credential: false,
    conflict: false,
};

// Agent holding finished work on its branch, auto-land off; the one status the card offers "Land now" for.
const ready = (status: FleetAgent[`status`] = `ready`): FleetAgent => ({
    id: `a1`,
    status,
    provider: `claude`,
    harness: `native`,
    branch: `agent/a1`,
    title: `fix the thing`,
    updatedAt: 1,
    attention: NO_ATTENTION,
    open: false,
    unread: false,
    unsent: false,
});

// Some cases mount several cards; retire all of them so none keeps a shared clock alive into the next test.
const apps: App[] = [];
const unmount = (): void => {
    for (const app of apps.splice(0)) {
        app.unmount();
    }
};
// Icon and v-tooltip are registered app-wide by installUi; stand-ins here avoid pulling in the whole UI plugin.
// IconStub prints the glyph it's given, since which glyph is what shows a button is in flight.
const mount = (
    agent: FleetAgent,
    pending?: PendingAction,
    handlers: {
        onOpen?: () => void;
        onReview?: () => void;
        onChanges?: () => void;
        onEnter?: () => void;
        onClose?: () => void;
        onReland?: () => void;
        onLand?: () => void;
        onUnwatch?: () => void;
        onKeepDeleted?: (...args: unknown[]) => void;
        onRestoreDeleted?: (...args: unknown[]) => void;
    } = {},
): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({
        render: () =>
            h(AgentCard, {
                agent,
                ...(pending !== undefined ? { pending } : {}),
                ...handlers,
            }),
    });
    apps.push(app);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(router);
    app.mount(el);
    return el;
};

afterEach(() => {
    unmount();
    jest.useRealTimers();
    document.body.innerHTML = ``;
    providerAccounts.value = NO_ACCOUNTS;
    adoptSandboxMode(undefined);
});

// A conversation the daemon refused to register: no branch, no diff, no entry to address.
// The one card the board can do nothing with by id.
const refused = (): FleetAgent => ({
    id: `a3`,
    status: `failed`,
    provider: `claude`,
    harness: `native`,
    title: `make the subagent limit configurable`,
    updatedAt: 0,
    attention: NO_ATTENTION,
    open: true,
    unread: false,
    unsent: false,
});

// The corner's status glyph: the one element that says how the card settled, by its accessible name.
// The glyph that speaks: the header's action buttons draw the kit's own icons ahead of it, silent (aria-hidden) ones.
const corner = (el: HTMLElement): HTMLElement | null => el.querySelector(`[role="img"]:not([aria-hidden="true"])`);

/* THE CORNER SAYS HOW THE CARD SETTLED, AND THAT IS ALL: how far its list got is the identity tile's rim (tileRim). */
it(`leaves a turn that stopped short to the rim, wearing the same bare glyph as one that did not`, () => {
    const el = mount({
        ...ready(`landed`),
        // Dated now: the card's clock is the real one for a resting card, and the rim reads the same checklist.
        unfinished: { at: Date.now(), steps: { open: 1, total: 5, next: `Restore reachability so radarsu-omen can pair` } },
        checklist: { done: 4, total: 5 },
    });
    expect(el.textContent).not.toContain(`Unfinished`);
    const glyph = corner(el)!;
    expect(glyph.getAttribute(`data-icon`)).toBe(`check-circle`);
    expect(glyph.getAttribute(`aria-label`)).toBe(`Landed`);
    // A second mark here would be the rim's reading said twice, in a place with no room to say it properly.
    expect(glyph.children).toHaveLength(0);
});

it(`wears that same glyph when nothing was left open`, () => {
    const glyph = corner(mount(ready(`landed`)))!;
    expect(glyph.getAttribute(`data-icon`)).toBe(`check-circle`);
    expect(glyph.getAttribute(`aria-label`)).toBe(`Landed`);
    expect(glyph.children).toHaveLength(0);
});

/* WHERE ITS LAST TURN'S WORK WENT BESIDES ITS BRANCH is one line of its own when it is work nobody will review or land. */
it(`says where its last turn put work outside its branch, and nothing when it put none there`, () => {
    const el = mount({
        ...ready(`idle`),
        reach: {
            at: 1,
            live: [{ path: `${STATE_DIR}/local/extensions/intentic-maintenance`, extension: `intentic.maintenance` }],
            published: [{ remote: `origin`, branch: `main`, command: `git push origin main` }],
        },
    });
    const line = el.querySelector(`[data-reach]`);
    expect(line?.textContent).toContain(
        `Changed the installed copy of intentic.maintenance: live now, not reviewed, lost on its next update (+1 more)`,
    );
    expect(line?.className).toContain(`text-warning`);
    expect(mount(ready(`idle`)).querySelector(`[data-reach]`)).toBeNull();
});

// A push alone is the corner's glyph, its words in the label and the hover, so a long remote path never wraps the card.
it(`wears a push alone as a glyph in its corner, not a line`, () => {
    const el = mount({
        ...ready(`idle`),
        reach: { at: 1, published: [{ remote: `origin`, branch: `main`, dir: `extensions/maintenance`, command: `git push origin main` }] },
    });
    const glyph = el.querySelector(`[data-reach]`);
    expect(glyph?.tagName).toBe(`SPAN`);
    expect(glyph?.getAttribute(`aria-label`)).toBe(`Pushed to origin/main from extensions/maintenance`);
    expect(glyph?.textContent?.trim()).toBe(``);
});

// "A clone of its own: they won't land" offers the way out on the card itself: fold it into the repository it sits in,
// saying what that drops, or make it a workspace repository.
it(`offers to fold a clone of its own into its repository or make it a workspace repo, naming the commits folding drops`, () => {
    const el = mount({
        ...ready(`idle`),
        reach: {
            at: 1,
            stranded: [
                { dir: `integra`, uncommitted: 40, unpushed: 0, commits: 0, parent: `root` },
                { dir: `api/vendor`, uncommitted: 1, unpushed: 2, commits: 2, parent: `api` },
            ],
        },
    });
    const presses = [...el.querySelectorAll(`[data-stranded-clones] button`)].map((button) => button.textContent?.trim());
    expect(presses).toEqual([
        `Fold into root`,
        `Make it a workspace repo`,
        `Fold into api, dropping its 2 commits`,
        `Make it a workspace repo`,
    ]);
    // Mid-turn the copy is the agent's: nothing is offered until it rests.
    expect(mount({ ...ready(`running`), reach: { at: 1, stranded: [{ dir: `integra`, uncommitted: 1, unpushed: 0 }] } }).querySelector(`[data-stranded-clones]`)).toBeNull();
});

/* ONE NOTICE AT A TIME (cardNotice.ts): the most pressing report stands alone, the rest open behind "N more" on that card. */
it(`stands its failure alone over where its work went, and opens the rest on "1 more"`, async () => {
    const el = mount({
        ...ready(`error`),
        failure: `Your organization has disabled Claude subscription access for Claude Code`,
        reach: { at: 1, live: [{ path: `${STATE_DIR}/local/extensions/intentic-maintenance`, extension: `intentic.maintenance` }] },
    });
    expect(el.querySelector(`[data-failure]`)).not.toBeNull();
    expect(el.querySelector(`[data-reach]`)).toBeNull();
    const more = el.querySelector<HTMLButtonElement>(`[data-notices-more]`);
    expect(more?.textContent).toContain(`1 more`);
    more?.click();
    await nextTick();
    expect(el.querySelector(`[data-failure]`)).not.toBeNull();
    expect(el.querySelector(`[data-reach]`)).not.toBeNull();
    expect(el.querySelector(`[data-notices-more]`)?.textContent).toContain(`Show less`);
    // A card with one thing to say draws no affordance.
    expect(mount({ ...ready(`error`), failure: `refused` }).querySelector(`[data-notices-more]`)).toBeNull();
});

const landButton = (el: HTMLElement): HTMLButtonElement | undefined =>
    [...el.querySelectorAll(`button`)].find((button) => /Land now|Landing/.test(button.textContent ?? ``));

const buttonLabelled = (el: HTMLElement, label: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll(`button`)].find((button) => button.getAttribute(`aria-label`) === label);
const countLabelled = (el: HTMLElement, label: string): HTMLElement | undefined =>
    [...el.querySelectorAll<HTMLElement>(`[aria-label]`)].find((node) => node.getAttribute(`aria-label`) === label);

it(`offers the land on the card, so finished work needs no second surface to release it`, () => {
    expect(landButton(mount(ready()))?.textContent?.trim()).toBe(`Land now`);
});

it(`answers the press on the button that was pressed, glyph and words`, () => {
    const button = landButton(mount(ready(), `land`))!;
    expect(button.textContent?.trim()).toBe(`Landing…`);
    expect(button.querySelector(`[data-icon="spinner"]`)).not.toBeNull();
});

// The daemon flips `ready` to `landing` the moment the lease is taken, from this press or another window's. The block
// stays open on it: a button that vanishes under the click shortens the card mid-press and leaves nothing saying the
// land is running. Disabled because the daemon refuses a second land outright.
it(`holds the land open on the daemon's own landing status, spinning and pressed out`, () => {
    const el = mount(ready(`landing`));
    const button = landButton(el)!;
    expect(button.textContent?.trim()).toBe(`Landing…`);
    expect(button.disabled).toBe(true);
    // A land spends no model: the running readout would date its clock from the turn before it.
    expect(el.textContent).not.toContain(`Working…`);
});

// Any action out on the card holds its other presses; `pending` carries which action, not just a flag. Otherwise a
// Land button would spin through an archive, reporting a land nobody asked for.
it(`leaves the land button alone while some other action holds the card`, () => {
    expect(landButton(mount(ready(), `archive`))?.textContent?.trim()).toBe(`Land now`);
});

/* LAND IS THE ONLY PRESS HERE: the change count opens the diff, without a second review button beside Land now. */

const written = (): FleetAgent => ({ ...ready(), id: `a7`, diff: { files: 2, insertions: 20, deletions: 2 } });
const buttonNamed = (el: HTMLElement, words: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === words);

it(`offers Land now without a separate review button for unread work`, () => {
    const changes = jest.fn();
    const landed = jest.fn();
    const el = mount(written(), undefined, { onChanges: changes, onLand: landed });
    expect(buttonNamed(el, `View changes`)).toBeUndefined();
    expect(landButton(el)?.textContent?.trim()).toBe(`Land now`);
    landButton(el)!.click();
    expect(changes).toHaveBeenCalledTimes(0);
    expect(landed).toHaveBeenCalledTimes(1);
});

it(`offers the same land press once every file is marked reviewed`, () => {
    const files = [`a.ts`, `b.ts`].map((path) => ({ key: JSON.stringify([`root`, path]), version: reviewFileVersion({ status: `modified`, additions: 10, deletions: 1 }) }));
    setAgentViewed(`a7`, files, true);
    try {
        const el = mount(written());
        expect(buttonNamed(el, `View changes`)).toBeUndefined();
        expect(landButton(el)?.textContent?.trim()).toBe(`Land now`);
    } finally {
        setAgentViewed(`a7`, files, false);
    }
});

it(`offers no review for a Ready card with nothing counted to read`, () => {
    expect(buttonNamed(mount(ready()), `View changes`)).toBeUndefined();
});

// The count is a label, not a control: the bar's icons open the review, so a press on the count is a press on the card.
it(`shows the change count as a label that opens neither the diff nor anything of its own`, () => {
    const changes = jest.fn();
    const el = mount(written(), undefined, { onChanges: changes });
    expect(buttonLabelled(el, `View changes: 20 lines added, 2 removed`)).toBeUndefined();
    const count = countLabelled(el, `View changes: 20 lines added, 2 removed`)!;
    expect(count.textContent?.replace(/\s+/g, ` `).trim()).toBe(`+20 −2`);
    count.click();
    expect(changes.mock.calls.length).toBe(0);
});

// Cost is said in the identity tile's hover, never on the card's face: as a stat it took a row of its own, so it cost
// every finished card a line, even with the geek metrics on. The diff, the press into the review, shows either way.
it(`keeps what a card cost off its face, and its change count always`, async () => {
    const spent: FleetAgent = { ...written(), costUsd: 3.26 };
    const plain = mount(spent);
    expect([plain.textContent?.includes(`3.26`), countLabelled(plain, `View changes: 20 lines added, 2 removed`) !== undefined]).toEqual([false, true]);
    showLiveMetrics.value = true;
    try {
        await nextTick();
        expect(plain.textContent).not.toContain(`3.26`);
    } finally {
        showLiveMetrics.value = false;
    }
});

it(`draws no separate review press beside a stranded card's chat-bound drill-in`, () => {
    const stranded: FleetAgent = { ...written(), status: `error`, failureCode: `rate_limit` };
    expect(buttonNamed(mount(stranded), `View changes`)).toBeUndefined();
});

// The card's own face, which is also the press that opens the chat.
const body = (el: HTMLElement): HTMLElement => el.querySelector<HTMLElement>(`.session-card`)!;

// A land takes minutes, and for all of them the transcript is the one thing a reader wants from the card. What the
// press did is the card's own standing, drawn from the press itself (useAgents-provisional), so nothing is laid over
// the card: a dim would say "not yet" over a card already saying "landing", and the click still opens the chat.
it(`opens the chat on a click while a land holds the card, with nothing laid over it`, () => {
    const opened = jest.fn();
    const el = mount(ready(`landing`), `land`, { onOpen: opened });
    // jsdom runs a dispatched click whatever `pointer-events` says, so the class is what witnesses it in a browser.
    expect(body(el).className).not.toContain(`opacity-60`);
    expect(body(el).className).not.toContain(`pointer-events-none`);
    body(el).click();
    expect(opened).toHaveBeenCalledTimes(1);
});

// What an action out on the card does withhold: the presses that would start a SECOND action on the same agent, each
// pressed out on its own button rather than by a sheet over the card that took the click to the chat with it.
it(`presses out the archive while an archive is already running`, () => {
    expect(buttonLabelled(mount(ready(), `archive`), `Archive agent`)?.disabled).toBe(true);
    expect(landButton(mount(ready(), `archive`))?.disabled).toBe(true);
});

// Once the daemon re-derives status after a land, the button is simply gone, not locally hidden.
it(`drops the button once the work is in the workspace`, () => {
    expect(landButton(mount(ready(`landed`)))).toBeUndefined();
});

// A refused send has no daemon entry, so every id-based exit (archive, discard, land) is unavailable, correctly.
// Closing the tab is the only exit possible, so it's offered on the card itself, not only on the chat rail.
it(`offers a close on a card the daemon has no entry for: the only way it can leave the board`, () => {
    expect(buttonLabelled(mount(refused()), `Close agent`)).not.toBeUndefined();
});

it(`asks the board to close it on the press`, () => {
    const closed = jest.fn();
    buttonLabelled(mount(refused(), undefined, { onClose: closed }), `Close agent`)!.click();
    expect(closed).toHaveBeenCalledTimes(1);
});

// Archive and Close never appear together and share one slot: registered work gets Archive (kept), an unregistered
// conversation gets Close (nothing to keep).
// Offering the wrong one is worse than neither: an archive here would post an id that 404s.
it(`withholds the archive from a card with no entry to archive`, () => {
    expect(buttonLabelled(mount(refused()), `Archive agent`)).toBeUndefined();
});

it(`withholds the close from a registered agent, which archives instead`, () => {
    const landed = mount(ready(`landed`));
    expect(buttonLabelled(landed, `Close agent`)).toBeUndefined();
    expect(buttonLabelled(landed, `Archive agent`)).not.toBeUndefined();
});

// Same rule as the archive above, for the same reason: a mark is addressed by id, and this card has no id the
// daemon knows. A registered one is offered the press.
it(`withholds the reaction press from a card with no entry to attach one to`, () => {
    expect(buttonLabelled(mount(refused()), `Add reaction`)).toBeUndefined();
    expect(buttonLabelled(mount(ready(`landed`)), `Add reaction`)).not.toBeUndefined();
});

// A draft has no roster entry either, but its marks are kept with the draft (agents.reactDraft) until its first turn.
it(`offers a draft the reaction press, and draws the marks its draft holds`, () => {
    const draft: FleetAgent = { ...refused(), status: `draft`, reactions: [{ emoji: `🔥`, by: [{ email: `ada@acme.dev`, at: 1 }] }] };
    const card = mount(draft);
    expect(buttonLabelled(card, `Add reaction`)).not.toBeUndefined();
    expect(card.textContent).toContain(`🔥`);
});

// It rides in the hover bar floated over the card's top edge (CardHoverBar), with the card's other presses: the bar takes
// no width at rest, so the title keeps the whole row, and revealing it resizes nothing.
it(`reveals that press in the floating bar, by fading rather than by appearing`, () => {
    const press = buttonLabelled(mount(ready(`landed`)), `Add reaction`)!;
    const bar = press.closest(`[data-card-bar]`)!;
    expect(bar.className).toContain(`opacity-0`);
    expect(bar.className).toContain(`group-hover:opacity-100`);
    expect(bar.parentElement?.className).toContain(`absolute`);
    expect(bar.className).not.toContain(`hidden`);
});

// Either one gives an element a compositor layer whether or not it is seen, and so does every card drawn after it: on
// every card of an unfolded lane that ran Chromium out of tile memory, and it left bands of the page black.
it(`frosts and pins the floating bar only while it is shown`, () => {
    const bar = buttonLabelled(mount(ready(`landed`)), `Add reaction`)!.closest(`[data-card-bar]`)!;
    const layered = [...bar.classList].filter((name) => /(?:^|:)(?:backdrop-(?:blur|saturate).*|sticky|will-change.*)$/.test(name));
    expect(layered).toContain(`group-hover:backdrop-blur-xl`);
    expect(layered).toContain(`group-focus-within:sticky`);
    expect(layered.filter((name) => !name.startsWith(`group-hover:`) && !name.startsWith(`group-focus-within:`))).toEqual([]);
});

// The bar's quick reactions sit beside the picker, so the common ones need no panel.
it(`offers the quick reactions beside the picker`, () => {
    const card = mount(ready(`landed`));
    expect([`👍`, `👎`, `👀`].map((emoji) => buttonLabelled(card, `React with ${emoji}`) !== undefined)).toEqual([true, false, false]);
});

// The diff is "View changes" and the fresh session is "Code review": never two presses both called review.
it(`names a card's diff and its code review apart`, () => {
    const card = mount({ ...ready(`landed`), diff: { files: 2, insertions: 20, deletions: 2 } });
    expect(buttonLabelled(card, `View changes`)).not.toBeUndefined();
    expect(buttonLabelled(card, `Code review`)).not.toBeUndefined();
});

// A `resuming` agent (its turn restarting after e.g. a credential rotation) must render as work in flight, not as
// idle/finished.
// Archive is withheld too: the worktree belongs to a turn about to run in it again.
it(`draws an agent whose turn is being resumed as work still in flight`, () => {
    const card = mount(ready(`resuming`));
    // In flight is the corner's ticking elapsed, not a spinner beside it.
    expect(card.querySelector(`[data-card-when="working"]`)).not.toBeNull();
    expect(buttonLabelled(card, `Archive agent`)).toBeUndefined();
});

// A sent turn the daemon hasn't filed yet: drawn from identity fields alone, showing just a title and its elapsed.
// Pinned here: it shows starting, elapsed runs from send, and the close exit stays available.
const starting = (): FleetAgent => ({
    id: `a4`,
    status: `starting`,
    provider: `claude`,
    harness: `native`,
    title: `check the vue patterns`,
    model: `claude-opus-5`,
    updatedAt: 0,
    startedAt: Date.now(),
    attention: NO_ATTENTION,
    open: true,
    unread: false,
    unsent: false,
});

it(`draws a sent turn the daemon has not filed as work in flight, with what this browser knows`, () => {
    const card = mount(starting());
    expect(card.querySelector(`[data-card-when="working"]`)).not.toBeNull();
    // The model it went out under, and an elapsed measured from the send.
    expect(card.textContent).toContain(`Opus 5`);
    expect(card.textContent).toContain(`0s`);
});

it(`ticks its own elapsed readout without a clock prop from the transition group`, async () => {
    jest.useFakeTimers();
    jest.setSystemTime(1_000);
    const card = mount(starting());
    expect(card.textContent).toContain(`0s`);

    await advanceTimersByTimeAsync(1_000);
    await nextTick();
    expect(card.textContent).toContain(`1s`);
});

it(`advances a settled card's age without a click or new roster data`, async () => {
    jest.useFakeTimers();
    jest.setSystemTime(60_000_000);
    const card = mount({ ...ready(`landed`), updatedAt: Date.now() - 26 * 60_000 });
    expect(card.textContent).toContain(`26m`);

    await advanceTimersByTimeAsync(19 * 60_000);
    await nextTick();
    expect(card.textContent).toContain(`45m`);
});

it(`advances an archived card's age from when it left the board`, async () => {
    jest.useFakeTimers();
    jest.setSystemTime(60_000_000);
    const card = mount({ ...ready(`landed`), archivedAt: Date.now() - 26 * 60_000 });
    // In the corner, under the archive's box, with no "ago": the corner already says it is an age.
    const when = (): Element | null => card.querySelector(`[data-card-when="archived"]`);
    expect(when()?.textContent).toBe(`26m`);
    expect(when()?.querySelector(`[data-icon="box"]`)).not.toBeNull();

    await advanceTimersByTimeAsync(60_000);
    await nextTick();
    expect(when()?.textContent).toBe(`27m`);
});

// A `starting` turn has no daemon entry yet, so archive is unavailable; close must stay, or the card would offer no
// exit at all.
it(`keeps a close on it and withholds the archive it has no entry for`, () => {
    const card = mount(starting());
    expect(buttonLabelled(card, `Close agent`)).not.toBeUndefined();
    expect(buttonLabelled(card, `Archive agent`)).toBeUndefined();
});

// A session refused on its first request (access disabled, spent plan, unknown model) shows its failure reason directly
// on the card, not just an opaque "Error".
it(`says why a session died, on the card that reports it died`, () => {
    const failure = `Your organization has disabled Claude subscription access for Claude Code`;
    const card = mount({ ...ready(`error`), failure });
    expect(card.textContent).toContain(failure.slice(0, 40));
});

// The screenshot that redrew this: two cards in Attention, each reading "Error" in the corner over two red lines of the
// same refusal. The corner names the kind the daemon coded, the line uses the chat's sentence for that kind in the card's
// own ink, and the provider's words wait in the hover.
it(`names a classified failure in the corner and keeps one line of it on the card`, () => {
    const failure = `Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access`;
    const card = mount({ ...ready(`error`), failureCode: `claude-not-entitled`, failure });
    expect(card.querySelector(`.ui-tag`)?.textContent?.trim()).toBe(`No access`);
    const line = card.querySelector<HTMLElement>(`[data-failure]`)!;
    expect(line.textContent?.trim()).toBe(`The provider refused this account: its plan or organization does not allow it`);
    expect(card.textContent).not.toContain(`Use an Anthropic API key`);
    // Not a red paragraph: only the glyph wears the tone, and a refusal's tone is the one asking for a decision.
    expect(line.classList.contains(`text-danger`)).toBe(false);
    expect(line.querySelector(`[data-icon="exclamation-triangle"]`)?.classList.contains(`text-warning`)).toBe(true);
});

// A refusal the conversation has moved past (the sandbox moved it to another account, or a person picked one) no longer
// stands: the card says where it went in its place and asks nothing in the corner, rather than "No access" over a fix
// already made (2026-10-28). The refused account still being the one it runs on keeps the refusal, corner and all.
it(`says where a refused conversation went once it runs on an account that can serve, instead of the refusal`, () => {
    const failure = `Your organization has disabled Claude subscription access for Claude Code`;
    const seatOff = { id: `acct-work`, label: `Work`, connectedAt: 1, seatRefusal: failure };
    providerAccounts.value = { ...NO_ACCOUNTS, claude: [seatOff, { id: `acct-home`, label: `radarsu@gmail.com`, connectedAt: 2 }] };
    const noAccess = { ...ready(`error`), failureCode: `claude-not-entitled`, failure };

    const moved = mount({ ...noAccess, account: `acct-home` });
    const line = moved.querySelector<HTMLElement>(`[data-failure]`)!;
    expect([line.textContent?.trim(), line.hasAttribute(`data-moved`)]).toEqual([`Moved to radarsu@gmail.com`, true]);
    expect(line.querySelector(`[data-icon="arrow-right"]`)?.classList.contains(`text-subtle`)).toBe(true);
    expect(moved.querySelector(`.ui-tag`)?.textContent?.trim()).not.toBe(`No access`);
    // The corner rests as an idle card's does, rather than wearing the error glyph the line contradicts.
    expect(moved.querySelector(`[role="img"][aria-label="Error"]`)).toBeNull();

    const standing = mount({ ...noAccess, account: `acct-work` });
    expect(standing.querySelector(`[data-failure]`)?.textContent?.trim()).toBe(`The provider refused this account: its plan or organization does not allow it`);
    expect(standing.querySelector(`.ui-tag`)?.textContent?.trim()).toBe(`No access`);
    providerAccounts.value = NO_ACCOUNTS;
});

// `failure` is present only while the card reads as failed; a healthy card must not render an empty line from the same
// markup.
it(`keeps the line off a card with nothing to explain`, () => {
    expect(mount(ready()).querySelector(`[data-failure]`)).toBeNull();
});

// Landed work later discarded from the workspace: the card must say so, offer a way back (not as the primary/green
// press), and this replaces "Land now" rather than sitting beside it where both would apply.
const discarded = (present: number, landed: number, status: FleetAgent[`status`] = `landed`): FleetAgent => ({
    ...ready(status),
    landedPresence: { landed, present },
});

const relandButton = (el: HTMLElement): HTMLButtonElement | undefined =>
    [...el.querySelectorAll(`button`)].find((button) => /Land again|Landing/.test(button.textContent ?? ``));

it(`says so when the whole of a land has left the workspace`, () => {
    const card = mount(discarded(0, 4));
    expect(card.textContent).toContain(`Removed`);
    expect(card.textContent).toContain(`on branch`);
});

// Shows the fraction that survived, not the remainder: the question is whether enough survived to leave it.
it(`counts what survived when only part of a land was discarded`, () => {
    expect(mount(discarded(9, 12)).textContent).toContain(`9/12`);
});

// Pairs with 'Removed' so it doesn't read as destroyed: the branch still holds all of it.
it(`says the work is not lost, in the same breath`, () => {
    expect(mount(discarded(0, 4)).textContent ?? ``).toContain(`on branch`);
});

it(`shows a compact fraction when only part of a land was discarded`, () => {
    const card = mount(discarded(1, 2));
    expect(card.textContent ?? ``).toContain(`1/2`);
    expect(card.querySelector(`[data-icon="arrows-h"]`)).not.toBeNull();
});

it(`offers the way back, and reports its own press`, () => {
    expect(relandButton(mount(discarded(0, 4)))?.textContent?.trim()).toBe(`Land again`);
    const pressed = relandButton(mount(discarded(0, 4), `reland`))!;
    expect(pressed.textContent?.trim()).toBe(`Landing…`);
    expect(pressed.querySelector(`[data-icon="spinner"]`)).not.toBeNull();
});

// The card reads `landing` from the press on (useAgents-provisional), and on from any window's press: the one land an
// `away` card offers is this one, so the button says so and is pressed out, since the daemon refuses a second land.
it(`holds the way back pressed out while the card is landing, whoever pressed it`, () => {
    const landing = relandButton(mount(discarded(0, 4, `landing`)))!;
    expect(landing.textContent?.trim()).toBe(`Landing…`);
    expect(landing.disabled).toBe(true);
});

it(`asks the board to re-land on the press`, () => {
    const relanded = jest.fn();
    relandButton(mount(discarded(0, 4), undefined, { onReland: relanded }))!.click();
    expect(relanded).toHaveBeenCalledTimes(1);
});

// Land now and Land again never share a card: Land now applies only the new remainder and leaves the discarded half
// untouched.
// Land again measures from the branch's base and covers both, so it replaces Land now rather than sitting beside it.
it(`replaces the plain land rather than sitting beside it`, () => {
    const card = mount(discarded(0, 4, `ready`));
    expect(relandButton(card)?.textContent?.trim()).toBe(`Land again`);
    expect(landButton(card)).toBeUndefined();
});

// An agent that took landed work out did so on purpose (an orchestrator tidying a reviewer's patches away): the card names
// it and offers nothing to put it back, and what is new on the branch still lands the plain way.
it(`names the agent that took landed work out, offering Land now for what is new and no Land again`, () => {
    const card = mount({
        ...discarded(0, 4, `ready`),
        landedPresence: { landed: 4, present: 0, removedBy: { kind: `agent`, id: `o`, title: `Orchestrator` } },
    });
    expect(card.textContent).toContain(`Removed by Orchestrator`);
    expect(relandButton(card)).toBeUndefined();
    expect(landButton(card)?.textContent?.trim()).toBe(`Land now`);
});

// A land in a sandbox made for one folder also reached the folder on the computer: the card says
// where, and which files it left as the owner had them, as a fact with no press of its own.
it(`says what a land did in the owner's own folder, and what it kept out`, () => {
    const delivered = mount({
        ...ready(`landed`),
        delivery: { state: `delivered`, at: 1, project: `my-app`, folder: `~/code/my-app`, applied: 2, conflicts: [] },
    });
    expect(delivered.textContent).toContain(`Delivered to ~/code/my-app`);
    expect(delivered.querySelector(`[data-icon="folder"]`)).not.toBeNull();

    const kept = mount({
        ...ready(`landed`),
        delivery: { state: `partial`, at: 1, project: `my-app`, folder: `~/code/my-app`, applied: 1, conflicts: [{ path: `src/app.ts`, reason: `edited` }] },
    });
    expect(kept.textContent).toContain(`1 file kept out of ~/code/my-app: you edited it too`);
    expect(kept.querySelectorAll(`button`).length).toBe(mount(ready(`landed`)).querySelectorAll(`button`).length);
});

// Kept by the sandbox until a land goes through, after the next turn cleared the turn's own failure.
it(`says a land broke on a card whose turn since ended cleanly`, () => {
    const card = mount({ ...ready(), landFailure: { reason: `This agent's copy of the workspace lost its link`, code: `unlinked`, at: 1 } });
    expect(card.querySelector(`.ui-tag`)?.textContent?.trim()).toBe(`Couldn't land`);
    // The corner says it couldn't land, so the line is the reason alone, not the corner's words again.
    expect(card.querySelector(`[data-failure]`)?.textContent?.trim()).toBe(`This agent's copy lost its link to your workspace's history`);
});

const textButton = (el: HTMLElement, text: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === text);

// A permission answered on the card itself: what it asks, then the two answers that let the turn go on.
it(`offers the permission its turn waits on, with what it asks`, () => {
    const asking = { ...ready(`awaiting`), attention: { ...NO_ATTENTION, permission: true } };
    const card = mount({ ...asking, permissionAsk: { requestId: `p1`, ask: "Run `pnpm build`?" } });
    expect(card.textContent).toContain("Run `pnpm build`?");
    expect(textButton(card, `Allow once`)).not.toBeUndefined();
    expect(textButton(card, `Skip`)).not.toBeUndefined();
    // A sandbox too old to say which request waits leaves the drill-in to the chat as the one way.
    expect(textButton(mount(asking), `Allow once`)).toBeUndefined();
});

// Nobody should allow a command they have not seen: a pointer resting on the card raises it, a touch or a press does not.
it(`shows the command a permission holds to a pointer resting on the card`, async () => {
    jest.useFakeTimers();
    const program: ProgramAsk = { text: `adb shell rm -rf /sdcard/Download/old`, language: `bash`, truncated: false, spans: [] };
    const card = mount({ ...ready(`awaiting`), attention: { ...NO_ATTENTION, permission: true }, permissionAsk: { requestId: `p1`, ask: `Run this on omen?`, program } });
    const root = card.querySelector<HTMLElement>(`.session-card`)!;
    // jsdom lays nothing out, and the look closes rather than point at a card of no size.
    root.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 100, width: 480, height: 160 });
    const peek = (): HTMLElement | null => document.body.querySelector(`[data-command-peek]`);

    root.dispatchEvent(new PointerEvent(`pointerenter`, { pointerType: `touch` }));
    await advanceTimersByTimeAsync(1_000);
    expect(peek()).toBeNull();

    root.dispatchEvent(new PointerEvent(`pointerenter`, { pointerType: `mouse` }));
    await advanceTimersByTimeAsync(1_000);
    expect(peek()?.textContent).toContain(program.text);

    root.dispatchEvent(new PointerEvent(`pointerdown`, { pointerType: `mouse` }));
    await nextTick();
    expect(peek()).toBeNull();
});

it(`shows the folder and environment in the board peek when the held command names them`, async () => {
    jest.useFakeTimers();
    const program: ProgramAsk = { text: `rm -rf build`, language: `bash`, truncated: false, spans: [], cwd: `/home/me/project`, in: `wsl:archlinux` };
    const card = mount({ ...ready(`awaiting`), attention: { ...NO_ATTENTION, permission: true }, permissionAsk: { requestId: `p1`, ask: `Run this on rog?`, program } });
    const root = card.querySelector<HTMLElement>(`.session-card`)!;
    root.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 100, width: 480, height: 160 });
    // The card listens for the pointer once it has rendered.
    await nextTick();

    root.dispatchEvent(new PointerEvent(`pointerenter`, { pointerType: `mouse` }));
    await advanceTimersByTimeAsync(1_000);
    const peek = document.body.querySelector(`[data-command-peek]`);
    expect(peek?.querySelector(`[data-command-environment]`)?.textContent).toBe(`In the WSL distro archlinux`);
    expect(peek?.querySelector(`[data-command-folder]`)?.textContent?.trim()).toBe(`In the folder /home/me/project`);
    expect(peek?.textContent).toContain(program.text);
});

// A request about no program has nothing to show, and raises nothing however long the pointer stays.
it(`raises nothing over a permission that holds no program`, async () => {
    jest.useFakeTimers();
    const card = mount({ ...ready(`awaiting`), attention: { ...NO_ATTENTION, permission: true }, permissionAsk: { requestId: `p1`, ask: `WebFetch` } });
    card.querySelector<HTMLElement>(`.session-card`)!.dispatchEvent(new PointerEvent(`pointerenter`, { pointerType: `mouse` }));
    await advanceTimersByTimeAsync(1_000);
    expect(document.body.querySelector(`[data-command-peek]`)).toBeNull();
});

// The steady state (nothing missing) says nothing; announcing it would cost a line on nearly every card.
it(`stays quiet when the landed work is where it was left`, () => {
    const card = mount(ready(`landed`));
    expect(relandButton(card)).toBeUndefined();
    expect(card.textContent).not.toContain(`your workspace`);
});

// A watch keeps a hosted machine awake and lets the agent resume by itself later; the stop press sits beside the
// readout that announces it.
// It asks the board rather than acting locally, disappears once a turn resumes, and survives into the archive since a
// watch can pull a filed-away agent back.
const watching = (over: Partial<FleetAgent> = {}): FleetAgent => ({
    ...ready(`idle`),
    watches: [{ id: `watch-1`, note: `pnpm verify gate in /work/intentic`, intervalSeconds: 30, deadlineAt: 2 + 13 * 60 * 1000 }],
    ...over,
});

const stopWatchButton = (el: HTMLElement): HTMLButtonElement | undefined => buttonLabelled(el, `Stop watching`);

it(`offers the way off a watch beside the readout that announces it`, () => {
    const card = mount(watching());
    expect(card.textContent).toContain(`pnpm verify gate in /work/intentic`);
    expect(stopWatchButton(card)?.textContent?.trim()).toBe(`Stop`);
});

it(`asks the board to disarm on the press`, () => {
    const unwatched = jest.fn();
    stopWatchButton(mount(watching(), undefined, { onUnwatch: unwatched }))!.click();
    expect(unwatched).toHaveBeenCalledTimes(1);
});

// Most cards aren't watching anything; a Stop button there would offer to end something not happening.
it(`shows no such press on a card that is waiting for nothing`, () => {
    expect(stopWatchButton(mount(ready(`idle`)))).toBeUndefined();
});

// The watch readout yields its corner to a running turn; the stop press goes with it rather than pointing at a line no
// longer on the card.
it(`withdraws it while a turn is in flight, with the readout it belongs to`, () => {
    const card = mount(watching({ status: `running`, startedAt: 1 }));
    expect(card.textContent).not.toContain(`pnpm verify gate`);
    expect(stopWatchButton(card)).toBeUndefined();
});

// The one exception to withholding presses on an archived card: every other press could undo the filing, but Stop keeps
// it filed.
it(`keeps it on an archived card, the one press that stops one waking back onto the board`, () => {
    expect(stopWatchButton(mount(watching({ archivedAt: 5 })))).toEqual(expect.any(Object));
});

// Names the machine an agent runs on, since the fleet places fan-out across machines without a per-agent choice
// (runners/runner-scheduler.ts).
// Silent when it runs here, so every ordinary card is unchanged.
it(`names the machine an agent runs on, and says nothing when it runs here`, () => {
    expect(mount({ ...ready(), runner: `rig` }).textContent ?? ``).toContain(`rig`);
    expect(mount(ready()).textContent ?? ``).not.toContain(`rig`);
});

// Names which login a session's turns are charged to, since the choice (personal vs work plan) is made once in the
// composer and otherwise unreadable afterward.
// The summary carries only a UUID; an id the account list can't resolve (a disconnected login) draws nothing, since a
// bare UUID names less than silence.
it(`names the login a session's turns run on, and stays silent about one it cannot name`, () => {
    providerAccounts.value = { ...NO_ACCOUNTS, claude: [{ id: `acct-1`, label: `acme-work@acme.com`, connectedAt: 1 }] };
    expect(mount({ ...ready(), account: `acct-1` }).textContent ?? ``).toContain(`acme-work`);
    expect(mount({ ...ready(), account: `disconnected-since` }).textContent ?? ``).not.toContain(`acme-work`);
});

// A hands-off sandbox lands the work by itself; its reader still asks who did it. Its cards said none of this until
// 2026-12-24, so switching the mode emptied the board.
it(`says the same of a session on a hands-off sandbox: its model, login, machine, name and diff`, () => {
    providerAccounts.value = { ...NO_ACCOUNTS, claude: [{ id: `acct-1`, label: `acme-work@acme.com`, connectedAt: 1 }] };
    const agent: FleetAgent = {
        ...ready(`landed`),
        model: `claude-opus-4-8`,
        account: `acct-1`,
        runner: `rig`,
        branch: `agent/donkey-gxq7`,
        diff: { files: 2, insertions: 41, deletions: 6 },
    };
    const facts = (): string => mount(agent).querySelector(`[data-card-diff]`)?.parentElement?.textContent?.replaceAll(/\s+/g, ` `).trim() ?? ``;
    const handsOn = facts();
    adoptSandboxMode(`hands-off`);
    const handsOff = facts();

    for (const fact of [`Opus`, `acme-work`, `rig`, `donkey-gxq7`, `+41`]) {
        expect(handsOff).toContain(fact);
    }
    expect(handsOff).toBe(handsOn);
});

// THE PRESS ON A REFUSED LAND HAS TO BE ONE THAT WORKS. A rebase runs in the agent's own checkout, which cannot see the
// user's uncommitted work and cannot merge through it — so on a refusal held entirely by the user's own edits, "have the
// agent resolve it" was a button whose send the daemon refused the moment it was made. The card offers the Changes panel
// instead, in the same seat, and keeps the agent's press for everything a rebase can still reach.
const conflicted = (causes?: FleetAgent[`conflictCauses`]): FleetAgent => ({
    ...ready(`conflict`),
    attention: { ...NO_ATTENTION, conflict: true },
    ...(causes !== undefined ? { conflictCauses: causes } : {}),
});

const pressFor = (el: HTMLElement, text: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll(`button`)].find((button) => (button.textContent ?? ``).includes(text));

// ...and it says so rather than pressing anything. The card cannot commit the edits in the way; a press that only moved
// the view to the Changes panel read as a button that did nothing, since the card stayed put after it. The sentence
// stays until the daemon re-reads the refusal, and the review link beside it names the files.
it(`says, without a press of its own, that a refusal is the user's own to clear`, () => {
    const el = mount(conflicted([`workspace`]));
    expect(pressFor(el, `Have the agent resolve it`)).toBeUndefined();
    expect(pressFor(el, `Commit or stash yours`)).toBeUndefined();
    expect(el.textContent ?? ``).toContain(`Your own uncommitted changes are on files it needs: commit or discard them and it can go on.`);
    // The chip says whose refusal it is, so the card's corner and its sentence agree.
    expect(el.textContent ?? ``).toContain(`Your edits`);
});

// G4: a refusal held only by files a Sandbox page wrote is not the owner's edits, and the card says so in the review's
// own words, read off the same report the review shows.
it(`names the Sandbox page when a page wrote every file holding the land`, () => {
    const conflicts = [{ repo: `root`, clean: 3, paths: [{ path: `${STATE_DIR}/config/roles.json`, reason: `workspace` as const }] }];
    queryClient.setQueryData(rpcKey(`agents.diff`, { id: `a1` }), { repos: [], conflicts });
    const el = mount(conflicted([`workspace`]));
    queryClient.removeQueries({ queryKey: rpcKey(`agents.diff`, { id: `a1` }) });

    expect(el.textContent ?? ``).toContain(`Changed on the Sandbox page Roles, not saved yet: open its review and press Save them and land.`);
    expect(el.textContent ?? ``).toContain(`Unsaved settings`);
    expect(el.textContent ?? ``).not.toContain(`Your edits`);
});

// deft-lynx-0y1h, 2026-10-26: the owner deleted a report the agent had then edited, and the card said "your edits" with
// no press, so they hunted for an edit that did not exist. Read off the owner's own Changes, a deletion is named as one
// and both of its answers are presses; an edit is named by its file.
const REPORT = `docs/reports/composer.md`;
const heldBy = (status: `deleted` | `modified`): HTMLElement => {
    const conflicts = [{ repo: `root`, clean: 0, mainBranch: `main`, paths: [{ path: REPORT, reason: `workspace` as const }] }];
    const change = { path: REPORT, status };
    queryClient.setQueryData(rpcKey(`agents.diff`, { id: `a1` }), { repos: [], conflicts });
    queryClient.setQueryData(rpcKey(`git.changes`), { repos: [{ repo: `root`, branch: `main`, conflicted: [], staged: [], unstaged: [change] }] });
    return mount(conflicted([`workspace`]), undefined, { onKeepDeleted: keep, onRestoreDeleted: restore });
};
const keep = jest.fn();
const restore = jest.fn();
afterEach(() => {
    queryClient.removeQueries({ queryKey: rpcKey(`agents.diff`, { id: `a1` }) });
    queryClient.removeQueries({ queryKey: rpcKey(`git.changes`) });
    keep.mockReset();
    restore.mockReset();
});

it(`names a file the owner deleted as a deletion, and offers keeping it gone or putting it back`, () => {
    const el = heldBy(`deleted`);
    expect(el.textContent ?? ``).toContain(`You deleted composer.md, which this agent also changed.`);
    expect(el.textContent ?? ``).toContain(`Your deletion`);
    expect(el.textContent ?? ``).not.toContain(`Your edits`);

    pressFor(el, `Keep deleted`)?.click();
    pressFor(el, `Restore & land`)?.click();
    const owner = { kind: `deleted`, blockers: [{ repo: `root`, path: REPORT, reason: `workspace` }], only: REPORT };
    expect(keep.mock.calls).toEqual([[owner, `main`]]);
    expect(restore.mock.calls).toEqual([[owner]]);
});

it(`names the file an owner's edit holds, with no press the card cannot carry out`, () => {
    const el = heldBy(`modified`);
    expect(el.textContent ?? ``).toContain(`Your uncommitted changes to composer.md are in its way: commit or discard them and it can go on.`);
    expect(pressFor(el, `Keep deleted`)).toBeUndefined();
    expect(pressFor(el, `Restore & land`)).toBeUndefined();
    expect(el.textContent ?? ``).toContain(`Your edits`);
});

it(`keeps the agent's press while any cause is still one a rebase reaches`, () => {
    for (const agent of [conflicted([`workspace`, `diverged`]), conflicted()]) {
        const el = mount(agent);
        expect(pressFor(el, `Have the agent resolve it`)).toEqual(expect.any(Object));
        expect(el.textContent ?? ``).not.toContain(`Your own uncommitted changes`);
        unmount();
    }
});

// The card carries `unsent` and nothing else about the message, so that typing rebuilds no card list; both places the
// words appear resolve them by id instead. Breaking that link would leave an untitled card reading "New agent" with a
// mark that says nothing, and no test would have noticed.
it(`names an untitled draft by the words waiting in its composer, and marks them unsent`, () => {
    const el = mount({
        id: `a4`,
        status: `draft`,
        provider: `claude`,
        harness: `native`,
        updatedAt: 0,
        attention: NO_ATTENTION,
        open: true,
        unread: false,
        unsent: true,
        draftAt: Date.now(),
    });

    expect(el.textContent ?? ``).toContain(UNSENT_WORDS);
    // A never-sent draft wears the same pencil among its stamps as any other card with words waiting, not a word-pill,
    // and it is the corner's only mark: a card that never started draws no standing glyph beside it.
    const mark = el.querySelector(`[data-unsent-mark]`);
    expect(mark?.getAttribute(`aria-label`)).toContain(UNSENT_WORDS);
    expect(mark?.textContent?.trim()).toBe(``);
    expect(mark?.parentElement?.lastElementChild).toBe(mark);
    expect(el.querySelector(`[data-icon="circle"]`)).toBeNull();
});

// Words left in a conversation that has a standing of its own ride the corner's stamp list as a pencil, so the standing
// keeps its seat and the draft still reads where every other draft does.
it(`marks words left unsent in a running conversation with a pencil among its corner's stamps`, () => {
    const el = mount({ ...ready(`running`), unsent: true, draftAt: Date.now() });
    expect(el.querySelector(`[data-unsent-mark]`)?.getAttribute(`aria-label`)).toMatch(/^Draft/);
});

// The auto-approve mark in the corner: its own reads plainly, one followed from the session that started it fainter, and
// a card without either wears nothing.
it(`wears the auto-approve mark in its corner, saying whose it is`, () => {
    const own = mount({ ...ready(`running`), autoApprove: `own` }).querySelector(`[data-auto-approve]`);
    expect(own?.getAttribute(`data-auto-approve`)).toBe(`own`);
    expect(own?.getAttribute(`aria-label`)).toMatch(/^Auto-approves every permission, your hard rules included/);
    expect(mount({ ...ready(`running`), autoApprove: `inherited` }).querySelector(`[data-auto-approve]`)?.getAttribute(`aria-label`)).toMatch(
        /because the conversation that started it does/,
    );
    expect(mount(ready(`running`)).querySelector(`[data-auto-approve]`)).toBeNull();
});

// On desktop a double-click opens the agent's page, after its two clicks opened the chat; only where that page has
// something on it (changesToRead), never onto one saying nothing changed. Without, it goes into the chat instead.
it(`opens the agent's page on a double-click`, () => {
    const onOpen = jest.fn();
    const onChanges = jest.fn();
    const el = mount({ ...ready(`error`), diff: { files: 2, insertions: 4, deletions: 1 } }, undefined, { onOpen, onChanges });
    const face = el.querySelector<HTMLElement>(`.session-card`)!;
    face.click();
    face.click();
    face.dispatchEvent(new MouseEvent(`dblclick`, { bubbles: true }));
    expect([onOpen.mock.calls.length, onChanges.mock.calls.length]).toEqual([2, 1]);
    const blank = jest.fn();
    const onEnter = jest.fn();
    mount(ready(`error`), undefined, { onChanges: blank, onEnter })
        .querySelector<HTMLElement>(`.session-card`)!
        .dispatchEvent(new MouseEvent(`dblclick`, { bubbles: true }));
    expect([blank.mock.calls.length, onEnter.mock.calls.length]).toEqual([0, 1]);
});

// The hover bar's tools are fixed: the diff's icon under one name, only with changes to read, and never a drill-in whose
// icon and words change with the card's state ("Details", "Open chat", "View error") (2026-11-04).
it(`leads its hover bar with View changes only, and only with changes to read`, () => {
    const tools = (agent: FleetAgent): (string | null)[] =>
        [...mount(agent).querySelectorAll(`[data-card-bar] button`)].map((button) => button.getAttribute(`aria-label`)).slice(0, 1);
    expect(tools({ ...ready(`error`), diff: { files: 2, insertions: 4, deletions: 1 } })).toEqual([`View changes`]);
    expect(tools(ready(`error`))).not.toContain(`View error`);
    expect(tools({ ...ready(`landed`) })).not.toContain(`Details`);
    expect(tools({ ...ready(`landed`) })).not.toContain(`View changes`);
});

// A chat-bound card (a spent allowance) goes to the same page on a double-click, not to the chat its click already showed.
it(`opens a stranded card's page on a double-click like any other`, () => {
    const onChanges = jest.fn();
    const onReview = jest.fn();
    const el = mount({ ...written(), status: `error`, failureCode: `rate_limit` }, undefined, { onChanges, onReview });
    el.querySelector<HTMLElement>(`.session-card`)!.dispatchEvent(new MouseEvent(`dblclick`, { bubbles: true }));
    expect([onChanges.mock.calls.length, onReview.mock.calls.length]).toEqual([1, 0]);
});

// TABULARIUM's lands failed on a checkout git no longer recognised, and its card sat in Finished with a check mark (B6).
it(`says a broken land in plain words, never git's own command`, () => {
    const el = mount({ ...ready(`error`), failure: BAD_OBJECT, landFailure: { reason: BAD_OBJECT, code: `unlinked`, at: 1 } });
    expect(el.querySelector(`[data-failure]`)?.textContent?.trim()).toBe(`This agent's copy lost its link to your workspace's history`);
    expect(el.textContent).not.toContain(`Command failed`);
    expect(el.querySelector(`.ui-tag`)?.textContent?.trim()).toBe(`Couldn't land`);
});

// A TURN A SPENT ALLOWANCE STRANDED. The card's one press sends it again, offered only while that is the reader's to make,
// and the corner says what comes of the wait. Reset 40 minutes out, floored to the second the roster carries it in, so the
// corner's rounded-up minutes read 40 whenever the mount lands in that second.
const stranded = (over: Partial<FleetAgent> = {}): FleetAgent => ({
    ...ready(`error`),
    failureCode: `rate_limit`,
    limitHeld: true,
    limitResetsAt: Math.floor((Date.now() + 40 * 60 * 1000) / 1000),
    ...over,
});
const sendAgainButton = (el: HTMLElement): HTMLButtonElement | undefined => textButton(el, `Send again`);
const atResetButton = (el: HTMLElement): HTMLButtonElement | undefined => textButton(el, `Send at reset`);
// Either form of the card's one press, for the cases that withhold it whatever it would say.
const resendButton = (el: HTMLElement): HTMLButtonElement | undefined => sendAgainButton(el) ?? atResetButton(el);
// The re-run the sandbox derives for a stranded turn whose answer is to go again at its reset (AgentSummary.next).
const resends = (agent: FleetAgent): FleetAgent => ({ ...agent, next: { kind: `rerun`, at: (agent.limitResetsAt ?? 0) * 1000 } });

// It takes the drill-in's seat in the summary row: that drill-in is "Open chat", where a click on the card goes anyway.
// While the reset is still ahead a re-run now is only refused again, so the press books it for the reset instead (the
// chat's own Send again answer) rather than offering a retry beside "back in 40m".
it(`offers Send at reset on a stranded turn whose window is still shut, in the drill-in's seat`, () => {
    const card = mount(stranded());
    expect(atResetButton(card)).toEqual(expect.any(Object));
    expect(sendAgainButton(card)).toBeUndefined();
    expect(textButton(card, `Open chat`)).toBeUndefined();
    expect(card.textContent).toContain(`back in 40m`);
});

// Once the allowance is back, or the provider published no reset to book against, sending it now is the press.
it(`offers Send again once the window is open or no reset is known`, () => {
    for (const agent of [stranded({ limitResetsAt: Math.floor(Date.now() / 1000) - 60 }), stranded({ limitResetsAt: undefined })]) {
        const card = mount(agent);
        expect(sendAgainButton(card)).toEqual(expect.any(Object));
        expect(atResetButton(card)).toBeUndefined();
        unmount();
    }
});

// witty-maple-9dtg: booked to go again at the reset, the card still offered to send it now, beside a corner saying it
// would go by itself and a hover saying no press was needed.
it(`offers no Send again once a resend is booked, and says when it goes`, () => {
    const card = mount(resends(stranded()));
    expect(resendButton(card)).toBeUndefined();
    // The time alone, beside the card's own Send again glyph: "back in" would be a limit nothing is booked for.
    expect(card.textContent).toContain(`in 40m`);
    expect(card.textContent).not.toContain(`back in`);
});

// A booked move goes on the resume pass's next beat, so the refused account's reset is not when anything happens.
it(`names where a booked move is taking the turn, not the refused account's reset`, () => {
    const card = mount(stranded({ next: { kind: `rerun`, at: Date.now(), onto: `Work` } }));
    expect(resendButton(card)).toBeUndefined();
    expect(card.textContent).toContain(`moving to Work`);
    expect(card.textContent).not.toContain(`in a moment`);
});

// Every press waits for a restore in the archive, and another sandbox's turn is not this daemon's to resend: the seat
// goes back to the drill-in, which for another box's card opens its page, where the crossing lives.
it(`withholds Send again in the archive and on another sandbox's card`, () => {
    for (const agent of [stranded({ archivedAt: 5 }), stranded({ sandboxId: `box-2` })]) {
        const card = mount(agent);
        expect(resendButton(card)).toBeUndefined();
        expect(textButton(card, `Open chat`)).toEqual(expect.any(Object));
        unmount();
    }
});

// ONE CLOCK PER CORNER. A watch firing into a shut window runs nothing, so the reset is the next moment the card moves.
it(`keeps the limit's clock over a watch's, the watch's coming back once the limit has had its say`, () => {
    const card = mount(watching(resends(stranded())));
    expect(card.textContent).toContain(`in 40m`);
    expect(card.textContent).not.toContain(`pnpm verify gate`);
});

// "Completed" was the drill-in's stand-in from when the summary row carried the drill-in on every lane: once that moved
// to the header, the word said itself only where the drill-in was missing, a label no card in a lane named Finished needs.
it(`says no "Completed" on a finished card, with a drill-in or without one`, () => {
    const { branch: _branch, ...unbranched } = ready(`landed`);
    for (const agent of [ready(`landed`), unbranched]) {
        expect(mount(agent).textContent).not.toContain(`Completed`);
        unmount();
    }
});

it(`offers Retry for a stopped land process and emits the existing land action`, () => {
    const onLand = jest.fn();
    const el = mount({ ...ready(`error`), landFailure: { reason: `the forker exited`, code: `forker_exited`, at: 1 } }, undefined, { onLand });
    expect(el.textContent).toContain(`The workspace's Git process stopped. Retry to land this agent's work.`);
    expect(el.textContent).not.toContain(`the forker exited`);
    const retry = textButton(el, `Retry`);
    expect(retry?.disabled).toBe(false);
    retry?.click();
    expect(onLand.mock.calls).toEqual([[]]);
});

/* A STACK'S CARD GOES BY ITS STACK (extensionRuns.stackTitleOf). The run's minted title, the provenance line and the
   branch each said the automation's name again; the disc draws what opened it instead of counting its history. */
const xGrowRun = (origin: FleetAgent[`origin`] = { automationId: `x-grow`, provider: `watch` }): FleetAgent => ({
    ...ready(`idle`),
    id: `a-x-grow-mj2rlal`,
    branch: `agent/a-x-grow-mj2rlal`,
    title: `Execute X growth job`,
    origin,
});

it(`names an automation's run by its automation, and says the name once`, () => {
    const el = mount(xGrowRun());
    expect(el.querySelector(`[role="group"]`)?.getAttribute(`aria-label`)).toBe(`x-grow`);
    expect(el.textContent).not.toContain(`Execute X growth job`);
    // Neither the provenance line ("Watch · x-grow") nor the minted branch.
    expect(el.textContent).not.toContain(`Watch`);
    expect(el.textContent).not.toContain(`mj2rlal`);
    // Nor the model or the login, which its setup picked and every run repeats: the disc's hover holds them.
    expect(el.textContent).not.toContain(`Claude Code`);
    // What opened it, in the disc: the watch's eye.
    expect(el.querySelector(`[data-session-kind="automation"] [data-icon="eye"]`)).not.toBeNull();
});

it(`keeps who wrote in on a stack's card, since that changes from run to run`, () => {
    const el = mount(xGrowRun({ automationId: `site-chat`, provider: `webchat`, author: `Ada Lovelace` }));
    expect(el.querySelector(`[role="group"]`)?.getAttribute(`aria-label`)).toBe(`site-chat`);
    expect(el.textContent).toContain(`Ada Lovelace`);
});

// A ROUTINE OF FINISHED'S (laneGroups.isRoutine) IS ITS CARD'S TITLE ROW ALONE, on the plate the lane stands it on: the
// stack's name, its corner, and the hover bar lying over that corner rather than over the row above it.
it(`draws a routine as its title row, with its bar over the row's own end`, () => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(AgentCard, { agent: { ...xGrowRun(), status: `landed`, diff: { files: 1, insertions: 3, deletions: 1 } }, row: true }) });
    apps.push(app);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(router);
    app.mount(el);
    const card = el.querySelector(`[role="group"]`);
    expect(card?.getAttribute(`aria-label`)).toBe(`x-grow`);
    expect(card?.className).toContain(`py-1`);
    // Nothing under the title row: no footer, no facts line.
    expect(el.querySelector(`[data-card-footer]`)).toBeNull();
    expect(el.querySelectorAll(`[data-card-diff]`).length).toBe(1);
    expect(el.querySelector(`[data-card-bar]`)?.parentElement?.className).toContain(`top-1/2`);
});

// A stack's card is its title row at rest: its diff rides that row, ahead of the geek metrics, rather than opening a
// facts line of its own (CardStackFigures). A person's card keeps its diff beside its branch.
it(`draws a stack's diff on its title row, and a person's beside its branch`, () => {
    const diff = { files: 4, insertions: 641, deletions: 63 };
    const titleRowOf = (el: HTMLElement): Element | null | undefined =>
        el.querySelector(`[data-card-diff]`)?.parentElement?.previousElementSibling;
    const stack = mount({ ...xGrowRun(), diff });
    expect(stack.querySelectorAll(`[data-card-diff]`).length).toBe(1);
    expect(titleRowOf(stack)?.textContent?.trim()).toBe(`x-grow`);
    const own = mount({ ...ready(`idle`), diff });
    expect(own.querySelectorAll(`[data-card-diff]`).length).toBe(1);
    expect(titleRowOf(own)?.textContent?.trim()).not.toBe(`fix the thing`);
});

// A card with facts and a bottom-right reading (a scheduled send, a drill-in) shares one non-wrapping footer row, so the
// reading never drops to a row of its own while the facts line can shrink by rank to make room.
it(`pairs facts and the bottom-right corner in one footer row without a middle block`, () => {
    const scheduled = mount({
        ...ready(`idle`),
        next: { kind: `send`, at: Date.now() + 2 * 60 * 60_000, count: 1 },
    });
    const footer = scheduled.querySelector(`[data-card-footer]`);
    expect(footer).not.toBeNull();
    expect(footer?.textContent).toContain(`Claude Code`);
    expect(footer?.textContent).toContain(`sends`);
    expect(footer?.className).not.toContain(`flex-wrap`);

    const attention = mount({ ...ready(`error`), failureCode: `rate_limit`, limitHeld: false });
    const attentionFooter = attention.querySelector(`[data-card-footer]`);
    expect(attentionFooter?.textContent).toContain(`Claude Code`);
    expect(attentionFooter?.textContent).toContain(`Open chat`);
    expect(attentionFooter?.className).not.toContain(`flex-wrap`);
});

// Land presses and middle blocks (loop, conflict, permission ask, retry) own the space above or beside the corner, so
// CardFacts moves above the footer instead of sharing the row with them.
it(`moves facts above the footer when land presses or a middle block is shown`, () => {
    const landCard = mount(ready(`ready`));
    const landFooter = landCard.querySelector(`[data-card-footer]`);
    expect(landFooter).not.toBeNull();
    expect(landFooter?.textContent).toContain(`Land now`);
    expect(landFooter?.textContent).not.toContain(`Claude Code`);
    expect(landCard.textContent).toContain(`Claude Code`);

    const conflictCard = mount(conflicted([`diverged`]));
    const conflictFooter = conflictCard.querySelector(`[data-card-footer]`);
    expect(conflictFooter).not.toBeNull();
    expect(conflictFooter?.textContent).not.toContain(`Claude Code`);
    expect(conflictCard.textContent).toContain(`Claude Code`);
});

// A watch or prompt readout carries a truncating label, so its footer lets both sides share width instead of locking
// shrink-0, down to the clock's own width: narrower than that, the countdown ran past the card's edge.
it(`shares footer width with a watch readout instead of locking it non-shrinking`, () => {
    const watchCard = mount(watching());
    const summaryEl = watchCard.querySelector(`[data-card-summary]`);
    expect(summaryEl?.className).toContain(`flex-auto`);
    expect(summaryEl?.className).toContain(`min-w-max`);
    expect(summaryEl?.className).not.toContain(`shrink-0`);
    expect(watchCard.querySelector(`[data-card-watch]`)).toBeNull();
});

// (2026-12-22) "What's left" and a watch's countdown on one line ran the countdown past the card's edge. Whatever else
// holds the footer (a press, a land, marks), the watch reads on a line of its own above it, once.
it.each([
    [`the park's press`, { attention: { ...NO_ATTENTION, leftOpen: true } }],
    [`a land`, { status: `ready` }],
    [`people's marks`, { reactions: [{ emoji: `👍`, by: [{ email: `ada@acme.dev`, at: 1 }] }] }],
] satisfies [string, Partial<FleetAgent>][])(`gives a watch its own line above a footer that holds %s`, (_what, over) => {
    const card = mount(watching(over));
    const line = card.querySelector(`[data-card-watch]`);
    expect(line?.textContent).toContain(`pnpm verify gate in /work/intentic`);
    expect(card.querySelector(`[data-card-footer]`)?.textContent).not.toContain(`pnpm verify gate`);
    expect(card.textContent?.split(`pnpm verify gate`)).toHaveLength(2);
    expect(stopWatchButton(card)).toEqual(expect.any(Object));
});

it(`leaves a person's own card its title, its branch and its count`, () => {
    const el = mount(ready(`idle`));
    expect(el.querySelector(`[role="group"]`)?.getAttribute(`aria-label`)).toBe(`fix the thing`);
    expect(el.textContent).toContain(`a1`);
    expect(el.textContent).toContain(`Claude Code`);
});
