import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { agentWordsRow, childReportPrompt, peerMessagePrompt } from "@intentic/sandbox-contract/events/agent-words";
import { TURN_CHECKS_SOURCE } from "@intentic/sandbox-contract/events/agent-ui";
import { asSandboxWords, sandboxNotePrompt, sandboxTaskPrompt } from "@intentic/sandbox-contract/events/arrivals/sandbox-words";
import { LAND_FIX_OPENING } from "@intentic/sandbox-contract/events/land-breakage";
import { LAND_CONFLICT_OPENING } from "@intentic/sandbox-contract/events/land-conflict";
import { VERIFY_NUDGE_OPENING } from "@intentic/sandbox-contract/events/verify-nudge";
import { watchWakePrompt, watchWakeRow } from "@intentic/sandbox-contract/events/watch-wake";
import type { AgentActivity, AgentJob, AgentWatch } from "@intentic/sandbox-contract/schemas/agents";
import type { S2sContact } from "@intentic/sandbox-contract/schemas/s2s";
import { foldTurn } from "@intentic/sandbox-contract/transcript-fold";
import { unstubbed } from "@intentic/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { computed, nextTick, reactive, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { adoptSandboxMode } from "../../../../app/useAudience";
import { S2S_CONTACTS } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";
import { clockOffset, resetSandboxClock } from "../../../../models/agent-status/sandboxClock";
import { conversationView, PANE_VIEW } from "../../../../models/conversations/panel/useChat-view";
import { errands } from "../../../../models/conversations/run/errands";
import { Conversation } from "../../../../models/conversations/session/conversation";
import type { RunPhase } from "../../../../models/conversations/session/runPhase";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { accountsLoaded, providerAccounts } from "../../../../models/providers/providerAccounts";
import { endpointProviders, endpointsLoaded, providerModels } from "../../../../models/providers/providerCatalog";
import { provided } from "../../../../testing/inSetup";
import { mounting } from "../../../../testing/mounting";
import { scrollersUnderShut } from "../../../../testing/scrollersUnderShut";
import { shownText } from "../../../../testing/shownText";
import type { LiveStepPeek } from "../liveStep/useLiveStepPeek";

// One transcript row over a real conversation: which of its shapes a row takes, what stays folded, and what each press
// does. What a line says, how rows are grouped and what a card asks have suites of their own (noticeLayout, sandboxNotice,
// failureView, chatIncidents, errands, promptPins, cards/).

// The board's card for the conversation, and what a watch's Stop answers.
interface Roster {
    subagents?: { running: number; total: number };
    watches?: AgentWatch[];
    jobs?: AgentJob[];
    activity?: AgentActivity;
}
const roster = ref<Roster>({});
const stopWatching = jest.fn(async (_chat: string, _watch: string): Promise<{ stopped: boolean; stopReason?: string }> => ({ stopped: true }));
jest.doMock("../../../../models/fleet/useAgents", () => ({
    useAgents: () => ({ agentById: () => roster.value, stopWatching, setBreakPolicy: jest.fn(), fleet: computed(() => []) }),
}));
// A 16 GiB box a connected device can reshape, on an engine a case may resize.
const GIB = 1024 ** 3;
const engine = ref({ memoryBytes: 64 * GIB, cpus: 8 });
jest.doMock("../../../../models/sandbox/devices/useSelfResources", () => ({
    useSelfResources: () => ({
        slug: computed(() => `box`),
        current: computed(() => ({ memoryBytes: 16 * GIB })),
        engine,
        reshapable: computed(() => true),
        applying: ref(false),
        failure: ref(undefined),
        apply: async () => undefined,
    }),
}));
jest.doMock("../../../../models/sandbox/useSandboxSettings", () => ({ useSandboxSettings: () => ({ settings: computed(() => undefined) }) }));
const openLoopbackPreview = jest.fn();
jest.doMock("../../../../models/terminal/portPreview", () => ({ openLoopbackPreview }));

// jsdom has no layout to fire one, so the clamp's and the pin's are fired by hand.
const resizers: { readonly targets: Set<Element>; readonly fire: (target: Element) => void }[] = [];
globalThis.ResizeObserver = class {
    private readonly targets = new Set<Element>();
    constructor(callback: ResizeObserverCallback) {
        resizers.push({
            targets: this.targets,
            fire: (target) => callback([{ target, contentRect: target.getBoundingClientRect() } as ResizeObserverEntry], this as unknown as ResizeObserver),
        });
    }
    observe = (target: Element): void => void this.targets.add(target);
    unobserve = (target: Element): void => void this.targets.delete(target);
    disconnect = (): void => this.targets.clear();
} as unknown as typeof globalThis.ResizeObserver;
globalThis.IntersectionObserver ??= class {
    observe = (): void => {};
    unobserve = (): void => {};
    disconnect = (): void => {};
} as unknown as typeof globalThis.IntersectionObserver;
const watching = (target: Element) => resizers.filter((resizer) => resizer.targets.has(target));

const { default: ChatMessageView } = await import("../ChatMessageView.vue");

const NOW = 1_800_000_000_000;
const mount = mounting();

interface Pane {
    readonly rows?: ChatMessage[];
    readonly phase?: RunPhase;
    readonly view?: object;
    readonly peek?: LiveStepPeek;
    readonly provider?: string;
}
// The row drawn in a chat holding `rows` (itself alone unless a case says more), with the calls its presses make.
const draw = (message: ChatMessage, { rows = [message], phase, view = {}, peek, provider }: Pane = {}, props: Record<string, unknown> = {}) => {
    const chat = new Conversation(`agent-1`);
    chat.transcript.adopt(rows);
    if (phase !== undefined) {
        chat.turn.phase.value = phase;
    }
    if (provider !== undefined) {
        chat.selection.apply({ kind: `selectModel`, pick: { provider, value: `claude-opus-5-5` } });
    }
    const resendKept = jest.spyOn(chat.turn, `resendKept`).mockResolvedValue(undefined);
    const scheduleContinue = jest.spyOn(chat.turn, `scheduleContinue`).mockResolvedValue(true);
    const beginEdit = jest.spyOn(chat.transcript, `beginEdit`).mockReturnValue(true);
    const element = mount(
        ChatMessageView,
        { message, streaming: phase !== undefined, ...props },
        {
            provides: [
                provided(PANE_VIEW, { ...conversationView(computed(() => chat)), ...view }),
                ...(peek === undefined ? [] : [provided(Symbol.for(`intentic.live-step-peek`) as never, peek)]),
            ],
            plugins: [
                (app) => app.use(VueQueryPlugin, { queryClient }),
                (app) => app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] })),
            ],
        },
    );
    const labels = (): string[] => [...element.querySelectorAll(`button, a[href]`)].map((button) => button.textContent?.trim() ?? ``).filter((label) => label !== ``);
    const press = async (target: string | Element): Promise<void> => {
        const button = typeof target === `string` ? [...element.querySelectorAll(`button`)].find((candidate) => candidate.textContent?.trim().startsWith(target)) : target;
        button!.dispatchEvent(new MouseEvent(`click`, { bubbles: true, cancelable: true }));
        for (let turn = 0; turn < 5; turn += 1) {
            await Promise.resolve();
        }
        await nextTick();
    };
    return { element, chat, labels, press, resendKept, scheduleContinue, beginEdit };
};
const running = (over: Partial<Extract<RunPhase, { kind: `running` }>> = {}): RunPhase => ({ kind: `running`, run: `r1`, controller: new AbortController(), startedAt: NOW - 35_000, ...over });

// What an element says with its parts spaced apart, as the gap between them draws it.
const spaced = (element: Element | null): string => {
    const words: string[] = [];
    const walker = document.createTreeWalker(element!, NodeFilter.SHOW_TEXT);
    while (walker.nextNode() !== null) {
        words.push(walker.currentNode.textContent ?? ``);
    }
    return words.join(` `).replaceAll(/\s+/gu, ` `).trim();
};
// A row the daemon's own fold writes, so it is the one a live turn and a reopened chat both draw.
const folded = (...events: Parameters<typeof foldTurn>[1]): ChatMessage => ({ id: 31, ...foldTurn([], events).at(-1)! });

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    engine.value = { memoryBytes: 64 * GIB, cpus: 8 };
    roster.value = {};
    stopWatching.mockClear();
    openLoopbackPreview.mockClear();
});
afterEach(() => {
    jest.useRealTimers();
    adoptSandboxMode(`hands-on`);
    resetSandboxClock();
    resetSandboxScope();
    document.body.className = ``;
});

describe(`the live turn's status line`, () => {
    const LIVE: ChatMessage = { id: 1, role: `assistant`, text: `` };
    const live = (over: Parameters<typeof running>[0] = {}, pane: Pane = {}) => draw(LIVE, { phase: running(over), ...pane });

    it(`counts from the turn's start, however late the view mounts, and keeps counting`, async () => {
        const { element } = live();
        expect(element.textContent).toContain(`(35s)`);
        jest.advanceTimersByTime(30_000);
        await nextTick();
        expect(element.textContent).toContain(`(1m 5s)`);
        expect(live({ startedAt: NOW - 3_960_000 }).element.textContent).toContain(`(1h 6m)`);
    });

    // M2's clock ran 96 s fast: a re-attached turn, stamped by the sandbox a second ago, read "1m 36s" on the browser's clock.
    it(`counts a turn stamped on the sandbox's clock on that clock`, () => {
        clockOffset.value = 96_000;
        expect(live({ clock: `sandbox`, startedAt: NOW - 97_000 }).element.textContent).toContain(`(1s)`);
    });

    // Until its request has left for the provider, the roster's step is still the last turn's.
    it.each<[string, Parameters<typeof running>[0], Roster, string, boolean]>([
        [`that it is being prepared`, { unsent: `unheard` }, { activity: { tool: `Read`, target: `src/a.ts` } }, `Preparing…`, false],
        [`that nothing was sent yet`, { unsent: `waiting` }, { activity: { tool: `Read`, target: `src/a.ts` } }, `Preparing, nothing sent yet…`, false],
        [`the children it waits on`, {}, { subagents: { running: 2, total: 2 }, activity: { tool: `Read`, target: `src/a.ts` } }, `2 subagents`, false],
        [`its step, over the checklist item`, {}, { activity: { tool: `Edit`, target: `src/guard.ts`, todo: `write tests` } }, `Edit src/guard.ts…`, true],
        [`a command past the cd it leads with`, {}, { activity: { tool: `Bash`, target: `cd /work/intentic && pnpm test` } }, `Bash pnpm test…`, true],
        [`the checklist item`, {}, { activity: { todo: `write tests` } }, `write tests…`, false],
        [`that it is thinking, when the roster knows nothing yet`, {}, {}, `Thinking…`, false],
    ])(`says %s, and opens only a step of its own`, (_name, phase, card, said, opens) => {
        roster.value = card;
        const peek = unstubbed<LiveStepPeek>(`peek`, { open: computed({ get: () => false, set: () => undefined }), stand: () => () => undefined });
        const { element } = live(phase, { peek });
        expect(element.textContent).toContain(said);
        expect(element.querySelector(`[aria-haspopup="dialog"]`) !== null).toBe(opens);
    });

    it(`says a turn a person stopped is stopping, with no clock and nothing claimed about its step`, () => {
        roster.value = { activity: { tool: `Edit`, target: `CheckoutPanel.tsx` } };
        const said = live({ ending: `stop` }).element.textContent;
        expect(said).toContain(`Stopping…`);
        expect(said).not.toContain(`(35s)`);
        expect(said).not.toContain(`CheckoutPanel`);
    });
});

describe(`a prompt`, () => {
    const PROMPT: ChatMessage = { id: 8, role: `user`, text: `fix the bug`, rewindIndex: 2 };
    const TASK = sandboxTaskPrompt({ label: `research-desk`, address: `lab.example.com`, task: `Cut the film.`, hops: 0 });
    const WAKE = watchWakePrompt({ outcome: `met`, id: `watch-2`, note: `CI run 316`, elapsed: `43m`, command: `gh run view 316`, exitCode: 0, output: `completed success` });
    const pencil = (element: HTMLElement): Element | null => element.querySelector(`button[aria-label="Edit this message"]`);

    it(`arms its own edit from the pencil, and no other message's edit takes the pencil away`, async () => {
        const other: ChatMessage = { id: 10, role: `user`, text: `and this`, rewindIndex: 4 };
        const { element, press, beginEdit } = draw(PROMPT, { rows: [PROMPT, other], view: { editing: computed(() => other) } });
        await press(pencil(element)!);
        expect(beginEdit).toHaveBeenCalledWith(PROMPT);
    });

    // A press there would rewind the chat to words the person never wrote, or to files that cannot come back.
    it.each<[string, ChatMessage, Pane]>([
        [`whose files could not come back`, { ...PROMPT, rewindIndex: undefined }, {}],
        [`while a turn runs`, PROMPT, { phase: running() }],
        [`whose own edit is armed`, PROMPT, { view: { editing: computed(() => PROMPT) } }],
        [`that is the agent's reply`, { ...PROMPT, role: `assistant` }, {}],
        [`that is the app's own errand`, { ...PROMPT, text: `${LAND_CONFLICT_OPENING}\n\nsrc/auth.ts` }, {}],
        [`that is another agent's words`, { ...PROMPT, ...agentWordsRow(peerMessagePrompt({ from: `sharp-shale`, title: `Bun`, message: `done` }))! }, {}],
        [`that is another sandbox's words`, { id: 8, ...asSandboxWords({ role: `user`, text: TASK, rewindIndex: 2 }) }, {}],
        [`that is a watch's wake`, { ...PROMPT, ...watchWakeRow(WAKE)! }, {}],
    ])(`offers no edit on a message %s`, (_name, message, pane) => {
        expect(pencil(draw(message, pane).element)).toBeNull();
    });

    // One observer watches every bubble (clampWatch.ts), so one left behind is a leak and one not taken is never measured.
    it(`stops watching a bubble its edit removed, and watches the one that replaces it`, async () => {
        const message = reactive<ChatMessage>({ ...PROMPT });
        const { element } = draw(message);
        const bubble = (): Element | null => element.querySelector(`.chat-prompt-text`);
        await nextTick();
        const first = bubble()!;
        expect(watching(first)).toHaveLength(1);
        message.text = ``;
        await nextTick();
        expect(bubble()).toBeNull();
        expect(watching(first)).toHaveLength(0);
        message.text = `replacement`;
        await nextTick();
        expect(watching(bubble()!)).toHaveLength(1);
    });

    // A clamped prompt has no scrollbar, so a scroll inside it is find-in-page (or a screen reader) showing a match there.
    it(`opens where find-in-page showed a match, instead of scrolling back to the top`, async () => {
        document.caretRangeFromPoint = () => null;
        const { element } = draw(PROMPT);
        const bubble = element.querySelector<HTMLElement>(`.chat-prompt-text`)!;
        bubble.scrollTop = 40;
        bubble.dispatchEvent(new Event(`scroll`));
        await nextTick();
        expect(element.querySelector(`.chat-prompt-open`)).not.toBeNull();
        expect(bubble.scrollTop).toBe(40);
    });

    // A pinned prompt hid its attachments outright: one too short for a chevron left no way to its picture, and one of
    // only pictures pinned as an empty band (2026-12-23). When a prompt counts as pinned is promptPins.test's.
    it.each([`fix this`, ``])(`draws its attachments as tiles while it is pinned, and gives them back in flow (%p)`, async (text) => {
        document.body.className = `chat-scroller`;
        const { element } = draw({ ...PROMPT, text, attachments: [`shots/before.png`, `notes/plan.md`] });
        await nextTick();
        const row = element.querySelector<HTMLElement>(`.chat-prompt`)!;
        const tilesAt = async (top: number): Promise<(string | undefined)[]> => {
            row.getBoundingClientRect = () => new DOMRect(0, top, 0, 0);
            expect(watching(element).length).toBeGreaterThan(0);
            for (const resizer of watching(element)) {
                resizer.fire(element);
            }
            await nextTick();
            return [...row.querySelectorAll(`.chat-prompt-tile`)].map((tile) => tile.textContent?.trim());
        };
        expect(await tilesAt(8)).toEqual([]);
        expect(await tilesAt(-1)).toEqual([`png`, `md`]);
        expect(await tilesAt(8)).toEqual([]);
    });

    it(`wears its author's face only once several people speak here`, () => {
        const ann: ChatMessage = { ...PROMPT, speaker: { kind: `person`, email: `ann@example.com`, name: `Ann Lee` } };
        const faces = (severalPeople: boolean): number =>
            draw(ann, { view: { severalPeople: computed(() => severalPeople) } }).element.querySelectorAll(`[aria-label="Ann Lee"], [title="Ann Lee"], [alt="Ann Lee"]`).length;
        expect([faces(false), faces(true)]).toEqual([0, 1]);
    });

    // Errands the daemon composed are built through the contract both ends share, so a reworded opening fails here rather
    // than filing the sandbox's words as something the person typed.
    it.each([
        [`landConflict`, `${LAND_CONFLICT_OPENING}\n\nroot\n  - src/evidence.ts`],
        [`verifyNudge`, `${VERIFY_NUDGE_OPENING}\n\nThis turn changed code and no check has passed:\n- src/evidence.ts`],
        [`landFix`, [LAND_FIX_OPENING, `\`pnpm verify\` failed on:`, `- src/evidence.ts`].join(`\n\n`)],
    ] as const)(`that is an errand (%s) is named in a line, what it sent one press away`, async (name, text) => {
        const { element, press } = draw({ id: 2, role: `user`, text });
        expect(element.textContent).toContain(errands()[name].label);
        expect(element.querySelector(`.chat-prompt`)).toBeNull();
        expect(shownText(element)).not.toContain(`src/evidence.ts`);
        // A scroller under the shut prompt made Chromium paint the transcript's sticky boxes at a stale offset (chat.css).
        expect(scrollersUnderShut(element)).toEqual([]);
        await press(element.querySelector(`button[aria-expanded]`)!);
        expect(shownText(element)).toContain(`src/evidence.ts`);
    });
});

describe(`the notes sent ahead of a message`, () => {
    const NOTES = [
        { title: `How to read this message`, text: `## Reading the message below\n\nIt opens with a slash but names no command.` },
        { title: `Dependencies are behind`, text: `Some dependencies are not installed.` },
    ];
    const noted = () => draw({ id: 3, role: `user`, text: `fix the bug`, notes: NOTES });
    const [FIRST, SECOND] = [`It opens with a slash`, `Some dependencies are not installed.`];

    it(`open under it from the paperclip beside its bubble: to their titles, then one at a time to their words`, async () => {
        const { element, press } = noted();
        const row = element.querySelector(`.chat-notes-row`)!;
        // The press is at the bubble (2026-12-27), so what it opens is under it and the bubble does not move.
        expect(row.compareDocumentPosition(element.querySelector(`.chat-prompt`)!)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
        expect(shownText(element)).not.toContain(NOTES[0]!.title);

        const mark = element.querySelector(`.chat-prompt-aside [aria-expanded]`);
        const [first, second] = [...row.querySelectorAll(`[aria-expanded]`)];
        await press(mark!);
        expect(shownText(element)).toContain(NOTES[1]!.title);
        expect(shownText(element)).not.toContain(SECOND);
        await press(first!);
        expect(shownText(element)).toContain(FIRST);
        // The note's own row already says its heading.
        expect(element.textContent).not.toContain(`Reading the message below`);
        await press(second!);
        expect(shownText(element)).toContain(SECOND);
        expect(shownText(element)).not.toContain(FIRST);

        // Shut again with a note left open: nothing under a shut list may scroll (chat.css).
        await press(mark!);
        expect(shownText(element)).not.toContain(SECOND);
        expect(scrollersUnderShut(element)).toEqual([]);
    });

    it(`are reached by find-in-page while shut, opening the list and that note together`, async () => {
        const { element } = noted();
        // Fired, as the browser fires it, on every shut ancestor of the match, innermost first.
        const shut = [...element.querySelectorAll(`[hidden="until-found"]`)].filter((node) => node.textContent?.includes(SECOND)).toReversed();
        expect(shut).toHaveLength(2);
        for (const node of shut) {
            node.dispatchEvent(new Event(`beforematch`));
        }
        await nextTick();
        expect(shownText(element)).toContain(SECOND);
        expect(shownText(element)).not.toContain(FIRST);
    });

    // A reader of plain words is not shown the system prompt the divider opens, so they get the paperclip.
    it(`open once from a fresh start: from its divider, or a maker's paperclip`, () => {
        const started = folded({ kind: `fresh_start`, why: `asked`, summarized: true, model: `claude-haiku-5-5` }, { kind: `preamble`, notes: [{ ...NOTES[1]!, carries: `summary` }] });
        const ways = (): boolean[] => {
            const { element } = draw(started);
            return [element.querySelector(`[data-fresh-start] button[aria-label="Context"]`) !== null, element.querySelector(`.chat-notes-row`) !== null];
        };
        expect(ways()).toEqual([true, false]);
        adoptSandboxMode(`hands-off`);
        expect(ways()).toEqual([false, true]);
    });
});

// A `localhost` link an agent wrote names the sandbox's own loopback, dead from the reader's browser.
it(`opens a localhost link in a reply through the sandbox's forwarded port`, async () => {
    const { element, press } = draw({ id: 3, role: `assistant`, text: `See [the preview](http://localhost:4750/demo?x=1).` });
    await press(element.querySelector(`a[href]`)!);
    expect(openLoopbackPreview).toHaveBeenCalledWith({ port: 4750, path: `/demo?x=1` }, undefined);
});

describe(`what arrives from other agents and sandboxes`, () => {
    const report = (over: Partial<Parameters<typeof childReportPrompt>[0]> = {}, id = 12): ChatMessage => ({
        id,
        ...agentWordsRow(childReportPrompt({ child: `sub-${id}`, title: `Port the parser`, failed: false, report: `**all** green`, verification: undefined, ...over }))!,
    });
    const line = (element: HTMLElement): Element => element.querySelector(`[data-notice-arrival-line]`)!;
    const opened = async (message: ChatMessage): Promise<HTMLElement> => {
        const { element, press } = draw(message);
        await press(line(element));
        return element;
    };

    it(`names who and how it ended on one line, and opens to their words without the sandbox's wrapping`, async () => {
        const { element, press } = draw({ id: 12, ...agentWordsRow(peerMessagePrompt({ from: `sharp-shale-htw8`, title: `Bun migration`, message: `the sweep is done` }))! });
        expect(spaced(line(element))).toContain(`Message from Bun migration`);
        await press(line(element));
        expect(element.textContent).toContain(`the sweep is done`);
        expect(element.textContent).not.toContain(`Those are a peer agent's words`);
        expect(element.querySelector(`[data-notice-open-chat]`)).not.toBeNull();
    });

    it.each<[string, Parameters<typeof report>[0], string]>([
        [`a failure`, { failed: true }, `Subagent report Port the parser failed`],
        [`a stop, never a finish`, { stopped: true, report: `` }, `Subagent report Port the parser stopped`],
        [`a failing check, the one verdict worth the folded line`, { verification: { state: `failing`, check: `pnpm test` } }, `Check failing`],
        [`a report with no words`, { failed: true, report: `` }, `It ended without a report.`],
        [`a review as one`, { review: `review` }, `Code review Port the parser`],
        [`a child with no title by its id`, { title: undefined }, `sub-12`],
    ])(`says %s on a report's folded line`, (_name, over, said) => {
        expect(spaced(line(draw(report(over)).element))).toContain(said);
    });

    it(`keeps where a child ran and an unproven result to the opened report`, async () => {
        const quiet = report({ machine: `omen`, verification: { state: `unproven` } });
        expect(spaced(line(draw(quiet).element))).not.toMatch(/omen|Not verified/u);
        expect(spaced((await opened(quiet)).querySelector(`[data-notice-arrival-foot]`))).toMatch(/omen.*Not verified|Not verified.*omen/u);
    });

    it(`draws a fleet that reported back to back as one card, its outcomes counted, each report behind its own row`, async () => {
        const rows = [report({ title: `Slice: A` }, 60), report({ title: `Slice: B`, failed: true, report: `2 tests fail` }, 61), report({ title: `Slice: C` }, 62), report({ title: `Slice: D`, stopped: true }, 63)];
        const { element, press } = draw(rows[0]!, { rows }, { noticeTier: `arrival`, arrivals: rows });
        expect(spaced(element.querySelector(`[data-notice-arrival] header`))).toContain(`Subagent reports Slice 2 finished 1 failed 1 stopped`);
        const senders = [...element.querySelectorAll(`[data-notice-arrival-row] > button`)];
        expect(senders).toHaveLength(4);
        await press(senders[1]!);
        expect(element.querySelector(`[data-notice-arrival-row] .chat-arrival-meta`)).not.toBeNull();
    });

    // 2026-12-22: a contact's task stood in the owner's own bubble, closing on a line written for the agent.
    it(`signs another sandbox's task, opens to its words alone, and leads to it while it is a contact`, async () => {
        const task: ChatMessage = {
            id: 12,
            ...asSandboxWords({ role: `user`, text: sandboxTaskPrompt({ label: `research-desk`, address: `lab.example.com`, task: `Summarise the delays.`, hops: 0, replyTo: `research-desk` }) }),
        };
        expect(spaced(line(draw(task).element))).toContain(`Task from sandbox research-desk`);
        const stranger = await opened(task);
        expect(stranger.textContent).toContain(`Summarise the delays.`);
        expect(stranger.textContent).not.toMatch(/keeps as a contact|Files go back by message/u);
        expect(stranger.querySelector(`[data-notice-open-chat], [data-notice-open-contact]`)).toBeNull();

        const contact = unstubbed<S2sContact>(`contact`, { id: `c-lab`, name: `Research`, address: `lab.example.com`, host: `lab.example.com`, fingerprint: `ab12`, scope: { kind: `sandbox` } });
        queryClient.setQueryData(S2S_CONTACTS.of(), [contact]);
        expect((await opened(task)).querySelector(`[data-notice-open-contact]`)).not.toBeNull();
        queryClient.removeQueries({ queryKey: S2S_CONTACTS.of() });
    });

    it(`says files sent alone by their count`, () => {
        const note = sandboxNotePrompt({ sandbox: `ada-laptop`, person: `ada@example.com`, text: ``, files: 2, thread: `t1`, message: `m2` });
        expect(spaced(line(draw({ id: 12, ...asSandboxWords({ role: `user`, text: note }) }).element))).toContain(`2 files`);
    });

    it(`opens a watch's wake to exactly what the agent was sent`, async () => {
        const sent = watchWakePrompt({ outcome: `met`, id: `watch-2`, note: `CI run 316`, elapsed: `43m`, command: `gh run view 316`, exitCode: 0, output: `completed success` });
        const { element, press } = draw({ id: 9, ...watchWakeRow(sent)! });
        expect(spaced(line(element))).toContain(`Watch CI run 316 fired after 43m`);
        await press(line(element));
        expect(element.querySelector(`pre`)?.textContent).toBe(sent);
    });
});

// How a job reads in each phase is jobPhase.test's; here, that its row follows the card's own job.
it(`keeps a running job a row counting up, and folds it onto the spine once it ended`, async () => {
    const row: ChatMessage = { id: 7, role: `notice`, text: `Background job`, backgroundJob: { id: `job-1`, label: `Run the e2e suite`, command: `pnpm e2e`, startedAt: NOW - 65_000 } };
    const job: AgentJob = { id: `job-1`, label: `Run the e2e suite`, session: `agent-1`, startedAt: NOW - 65_000 };
    roster.value = { jobs: [job] };
    const { element, press } = draw(row);
    expect(element.textContent).toContain(`Running in the background · 1m 5s`);
    jest.advanceTimersByTime(60_000);
    await nextTick();
    expect(element.textContent).toContain(`2m 5s`);

    roster.value = { jobs: [{ ...job, endedAt: NOW, exitCode: 2 }] };
    await nextTick();
    expect(element.textContent).not.toContain(`Failed`);
    await press(element.querySelector(`button.chat-spine-wash`)!);
    expect(element.textContent).toContain(`Failed (exit 2) after 1m 5s`);
});

describe(`an armed watch's row`, () => {
    const ROW: ChatMessage = { id: 8, role: `notice`, text: `Watching for CI run 316, checked every 60s.`, noticeWait: `watch`, noticeWaitId: `watch-2`, noticeAction: `watchStop` };
    const armed = (id: string): AgentWatch => ({ id, note: id, intervalSeconds: 60, deadlineAt: NOW + 90 * 60_000 });

    it(`counts down to its deadline, and disarms the one watch it names`, async () => {
        roster.value = { watches: [armed(`watch-2`), armed(`watch-7`)] };
        const { element, press } = draw(ROW);
        expect(element.textContent).toContain(`1h 30m`);
        await press(`Stop watching`);
        expect(stopWatching.mock.calls).toEqual([[`agent-1`, `watch-2`]]);
    });

    // Without the row's own id, a chat still parked on a deploy would read as finished when any other watch settled.
    it(`settles when its own watch is gone, though another stays armed`, () => {
        roster.value = { watches: [armed(`watch-7`)] };
        const { element, labels } = draw(ROW);
        expect(element.querySelector(`[data-spin]`)).toBeNull();
        expect(labels()).not.toContain(`Stop watching`);
    });

    it.each<[string, () => Promise<{ stopped: boolean; stopReason?: string }>, string]>([
        [`disarmed nothing`, async () => ({ stopped: false, stopReason: `that watch has already fired` }), `that watch has already fired`],
        [
            `was refused`,
            async () => {
                throw new Error(`The watch registry is read-only.`);
            },
            `The watch registry is read-only.`,
        ],
    ])(`says why a stop that %s did not take, since the watch keeps waking the agent`, async (_name, answer, said) => {
        roster.value = { watches: [armed(`watch-2`)] };
        stopWatching.mockImplementationOnce(answer);
        const { element, press } = draw(ROW);
        await press(`Stop watching`);
        expect(element.querySelector(`[role="alert"]`)?.textContent).toContain(said);
    });
});

// A turn the sandbox kept: its message stays above the row, nothing waits in the queue for it, and one press runs it.
describe(`a turn the sandbox kept`, () => {
    const OPENER: ChatMessage = { id: 20, role: `user`, text: `Investigate the failed pipeline.`, attachments: [`notes/plan.md`], run: `run-1` };
    const memory: ChatMessage = { id: 21, role: `notice`, text: `Sandbox memory is low: 9.5 GiB of 10.0 GiB used. Held.`, noticeAction: `sandboxMemory`, sandboxHeld: true, run: `run-1` };
    const refused: ChatMessage = { ...memory, text: `Claude sign-in was revoked. Nothing has run yet.`, noticeAction: `sendAgain` };
    const WORDS = { text: OPENER.text, attachments: [{ name: `plan.md`, path: `notes/plan.md` }] };

    it.each([
        [`past a memory warning`, memory, `Send anyway`],
        [`past a refusal`, refused, `Send again`],
    ])(`goes again with its own words and files %s`, async (_name, row, label) => {
        // Picking an account draws this window's own divider below it, which says nothing ran since.
        const divider: ChatMessage = { id: 22, role: `notice`, text: `Switched to Claude.`, local: true };
        const { press, resendKept } = draw(row, { rows: [OPENER, row, divider] });
        await press(label);
        expect(resendKept.mock.calls).toEqual([[WORDS]]);
    });

    // Another sandbox's words are drawn as a notice, whose own text only says that they came.
    it(`sends another sandbox's words themselves again, not the line that stands for them`, async () => {
        const task = sandboxTaskPrompt({ label: `research-desk`, address: `lab.example.com`, task: `Cut the film.`, hops: 0 });
        const { press, resendKept } = draw(memory, { rows: [{ ...asSandboxWords({ role: `user`, text: task }), id: 20, run: `run-1` }, memory] });
        await press(`Send anyway`);
        expect(resendKept).toHaveBeenCalledWith({ text: task, attachments: [] });
    });

    // 2026-10-17: a kept turn on an account spent until 05:00 offered only Send anyway, which the allowance could only refuse.
    it(`is booked for the reopen of a spent account`, async () => {
        const reopensAt = NOW / 1000 + 8 * 60 * 60;
        const { labels, press, scheduleContinue, resendKept } = draw(memory, { rows: [OPENER, memory], view: { spentReopensAt: computed(() => reopensAt) } });
        expect(labels()).toContain(`Send anyway`);
        await press(`Send at`);
        expect(scheduleContinue).toHaveBeenCalledWith({ sendAt: reopensAt * 1000, sendAtReopen: true });
        expect(resendKept).not.toHaveBeenCalled();
    });

    // 2026-12-19: reports a dry Anthropic key turned away offered "Send again", which went back to the key, while the
    // same model was ready on the owner's Claude sign-ins.
    it(`goes on the sign-in its refused API key is filed under, and says so`, async () => {
        endpointProviders.value = [{ id: `endpoint/anthropic`, label: `Anthropic`, kind: `endpoint`, beside: `claude` }];
        endpointsLoaded.value = true;
        accountsLoaded.value = true;
        const room = { id: `plan`, gates: `all` as const, windows: [{ id: `plan:7d`, periodSeconds: 604_800, utilization: 40, resetsAt: NOW / 1_000 + 86_400, gates: `all` as const }] };
        providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `max`, label: `Claude Max`, connectedAt: 0, usage: { measuredAt: NOW, groups: [room] } }] };
        providerModels.value = { ...providerModels.value, claude: [{ value: `claude-opus-5-5`, label: `Claude Opus 5.5` }] };
        const row: ChatMessage = { ...refused, noticeCode: { code: `kept`, params: { error: `key-refused` } } };
        const { chat, press, resendKept } = draw(row, { rows: [OPENER, row], provider: `endpoint/anthropic` });
        expect(chat.selection.provider.value).toBe(`endpoint/anthropic`);
        await press(`Send again on Claude Code`);
        expect([chat.selection.provider.value, chat.selection.model.value]).toEqual([`claude`, `claude-opus-5-5`]);
        expect(resendKept).toHaveBeenCalledWith(WORDS);
    });

    it(`keeps no press once a turn runs, or the chat moved on`, () => {
        const reply: ChatMessage = { id: 22, role: `assistant`, text: `Looking at the failing job.` };
        for (const pane of [{ rows: [OPENER, memory], phase: running() }, { rows: [OPENER, memory, reply] }]) {
            const { element, labels } = draw(memory, pane);
            expect(labels()).toEqual([]);
            expect(element.textContent).toContain(`This turn was held: sandbox memory was low`);
        }
    });

    // The WSL guest's 19.53 GiB engine derives exactly the 16 this box has; the raise reaches into its reserve.
    it.each([
        [`the step`, 64 * GIB, `Raise to 20 GiB`],
        [`the engine's own size`, 20_479_632 * 1024, `Raise to 19 GiB`],
        [`nothing, on an engine the cap already fills`, 16.5 * GIB, undefined],
    ])(`offers a raise by %s`, (_name, memoryBytes, offered) => {
        engine.value = { memoryBytes, cpus: 8 };
        const { labels } = draw(memory, { rows: [OPENER, memory] });
        expect(labels().find((label) => label.startsWith(`Raise`))).toBe(offered);
        expect(labels()).toContain(`Send anyway`);
    });
});

// The held message's own line says all of it at the foot (ChatHeldMessages); a second copy here doubled it.
// Once they went out it was a notice about nothing, and before they were back it stood in the message's place (2026-12-28).
it(`never draws the memory hold of a message the queue holds`, () => {
    const row: ChatMessage = { id: 21, role: `notice`, text: `Sandbox memory is low: 9.5 GiB of 10.0 GiB used.`, noticeAction: `sandboxMemory` };
    const queue = { waiting: computed(() => [{ id: `held` }]), queuePaused: computed(() => `refused`) };
    expect(draw(row, { view: queue }).element.textContent?.trim()).toBe(``);
    expect(draw(row).element.textContent?.trim()).toBe(``);
});

describe(`a notice`, () => {
    const line = (element: HTMLElement): Element | null => element.querySelector(`button[data-notice-line]`);

    // Every other pick is the same spent trial, and the turn already edited files, so there is nothing to resend.
    it(`leads from a turn the free trial stopped partway to connecting a model, not while a turn runs`, () => {
        const row: ChatMessage = {
            id: 23,
            role: `notice`,
            text: `Free trial used up for today.`,
            noticeAction: `switchModel`,
            noticeCode: { code: `stoppedPartway`, params: { message: `Free trial used up for today.`, error: `trial-exhausted`, own: true, switchModel: true } },
        };
        expect(draw(row).labels()).toEqual([`Connect a model`]);
        expect(draw(row, { phase: running() }).labels()).toEqual([]);
    });

    // An older sandbox sends no code, and a newer one may send a code this app has never heard of.
    it.each([undefined, { code: `somethingNewer` }])(`is drawn as the sandbox wrote it with no code this app knows (%j)`, (noticeCode) => {
        expect(draw({ id: 21, role: `notice`, text: `Finished, in words of its own.`, noticeCode }).element.textContent).toContain(`Finished, in words of its own.`);
    });

    it(`says a provider's failure in one line, and opens to all it said: its words, its ids and its links`, async () => {
        const said = [
            `API Error: Opus 5.5's safeguards flagged this session (https://www.anthropic.com/legal/aup). You may be seeing this for the first time.`,
            `Learn more: https://support.claude.com/en/articles/8106465`,
            `Request ID: req_011CfmGgktqWtwzpffP3NhAk`,
        ].join(`\n\n`);
        const { element, press } = draw(folded({ kind: `error`, code: `safeguard-flagged`, message: said }));
        expect(element.textContent).toContain(`The model's safeguards flagged this turn.`);
        expect(element.textContent).not.toMatch(/API Error|Request ID|You may be seeing/u);
        await press(line(element)!);
        const details = element.querySelector(`[data-failure-details]`)!;
        expect(details.textContent).toContain(`You may be seeing this for the first time`);
        expect(details.textContent).toContain(`req_011CfmGgktqWtwzpffP3NhAk`);
        expect([...details.querySelectorAll(`a`)].map((link) => link.getAttribute(`href`))).toEqual([
            `https://www.anthropic.com/legal/aup`,
            `https://support.claude.com/en/articles/8106465`,
        ]);
    });

    it(`draws the sandbox's own sentence whole, with nothing behind a press`, () => {
        const own = `The free trial has ended. Connect your own plan to keep going.`;
        const { element } = draw(folded({ kind: `error`, code: `trial-unavailable`, message: own, own: true }));
        expect(element.textContent).toContain(own);
        expect(line(element)).toBeNull();
    });

    it(`keeps what the end-of-turn checks told the agent one press away, word for word`, async () => {
        const sent = `"CI push checks" in intentic:\n✗ i18n-keys: A.vue: sandbox.gone is in no catalog`;
        const { element, press } = draw(folded({ kind: `agent_notice`, level: `info`, source: TURN_CHECKS_SOURCE, text: `Checks found problems.`, sent }));
        expect(element.querySelector(`pre`)).toBeNull();
        await press(line(element)!);
        expect(element.querySelector(`pre`)?.textContent).toBe(sent);
    });

    // THE BURST THIS ROW REPLACES (2026-11-23): seven subagents reporting into one disabled account, each report and its
    // refusal a row of its own.
    it(`stands for a whole incident: its refused attempts and the reports it turned away counted, each sender once`, async () => {
        const said = `Your organization has disabled Claude subscription access for Claude Code`;
        const report = (id: number, title: string): ChatMessage => ({ id, role: `notice`, text: `failed`, agentWords: { kind: `child`, from: `sub-${title}`, title, failed: true, sent: `report` } });
        const incident = {
            attempts: [
                { at: NOW - 120_000, said },
                { at: NOW - 60_000, said },
            ],
            resolved: false,
            wakes: [report(50, `Matrices`), report(51, `Quaternions`), report(52, `Matrices`)],
        };
        const { element, press } = draw(folded({ kind: `error`, code: `claude-not-entitled`, message: said, held: { ran: false } }), {}, { incident });
        expect(element.querySelector(`[data-notice-tries]`)?.textContent).toContain(`2`);
        expect(element.querySelector(`[data-notice-wakes-count]`)?.textContent).toContain(`2`);
        await press(line(element)!);
        expect([...element.querySelectorAll(`[data-notice-wake]`)].map(spaced)).toEqual([`Matrices ×2 Failed`, `Quaternions Failed`]);
        expect(element.querySelector(`[data-incident-attempts]`)?.textContent).toContain(`2 refused attempts`);
    });
});
