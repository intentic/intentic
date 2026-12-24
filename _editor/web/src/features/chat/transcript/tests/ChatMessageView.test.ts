import "@intentic/testing/dom";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { type App, computed, createApp, h, nextTick, reactive, ref, shallowRef } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import type { AgentActivity, AgentJob, AgentWatch } from "@intentic/sandbox-contract/schemas/agents";
import type { ChildAgentAsk } from "@intentic/sandbox-contract/events/requests";
import type { QueuePause } from "@intentic/sandbox-contract/schemas/agent";
import type { TranscriptPermission, TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { agentWordsRow, childReportPrompt, peerMessagePrompt } from "@intentic/sandbox-contract/events/agent-words";
import { asSandboxWords, sandboxFollowUpPrompt, sandboxNotePrompt, sandboxTaskPrompt } from "@intentic/sandbox-contract/events/arrivals/sandbox-words";
import type { S2sContact } from "@intentic/sandbox-contract/schemas/s2s";
import type { NoticeTier } from "../../../../models/conversations/transcript/noticeLayout";
import { TURN_CHECKS_SOURCE } from "@intentic/sandbox-contract/events/agent-ui";
import { LAND_FIX_OPENING } from "@intentic/sandbox-contract/events/land-breakage";
import { verifyNudgePrompt } from "@intentic/sandbox-contract/events/verify-nudge";
import { watchWakePrompt, watchWakeRow } from "@intentic/sandbox-contract/events/watch-wake";
import { foldTurn } from "@intentic/sandbox-contract/transcript-fold";
import { errandOf, errands, errandPrompt } from "../../../../models/conversations/run/errands";
import { changedNothing, type ChatMessage } from "../../../../models/conversations/transcript/transcript";
import type { ChatIncident } from "../../../../models/conversations/transcript/chatIncidents";
import { accountMovedRow } from "@intentic/sandbox-contract/text/notice-rows";
import { formatClock } from "@intentic/ui/format";
import { clockOffset, resetSandboxClock } from "../../../../models/agent-status/sandboxClock";
import { unstubbed } from "@intentic/testing";
import { IconStub } from "@intentic/ui/testing";
import { scrollersUnderShut } from "../../../../testing/scrollersUnderShut";
import { shownText } from "../../../../testing/shownText";
import { agentStatusMeta, CLOCK_FROM_MS } from "../../../../models/agent-status/agentStatus-meta";
import type { EndingByHand } from "../../../../models/agent-status/agentStatus-standing";
import { setLocale } from "@intentic/ui/i18n";
import { adoptSandboxMode } from "../../../../app/useAudience";
import { IDLE, type RunPhase } from "../../../../models/conversations/session/runPhase";
import { useToolCalls } from "../../../../models/conversations/tools/useToolCalls";
import { releaseQuestion } from "../../drafts/questionAnswer";
import type { LiveStepPeek } from "../liveStep/useLiveStepPeek";
import { accountsLoaded, providerAccounts } from "../../../../models/providers/providerAccounts";
import { endpointProviders, endpointsLoaded, providerModels } from "../../../../models/providers/providerCatalog";

// `onSandbox`: the running turn's start was stamped on the sandbox's clock rather than this browser's.
const clock = { turnStartedAt: undefined as number | undefined, onSandbox: false };
// How far the live turn has got in this window: sent to its provider, unless a test says it is still being prepared.
const turnPhase = { value: IDLE as RunPhase };
const roster = {
    running: 0,
    watches: undefined as AgentWatch[] | undefined,
    jobs: undefined as AgentJob[] | undefined,
    activity: undefined as AgentActivity | undefined,
};
// Async like the action it stands in for: the row awaits it and swallows a failed disarm, so a sync stub rejects.
// A stop answers whether anything stopped (useAgents-actions.ts StopOutcome).
// A press's async work through the operation that holds it, to the render it ends in.
const flushed = async (): Promise<void> => {
    for (let turn = 0; turn < 5; turn += 1) {
        await Promise.resolve();
    }
    await nextTick();
};
const stopWatching = jest.fn(async (): Promise<{ stopped: boolean; stopReason?: string }> => ({ stopped: true }));
// Pane state the edit pencil reads: mid-turn streaming and this message's own armed edit both hide it. The rows and
// the held queue are what a notice's send press reads to decide whether it still has anything to send.
const pane = {
    streaming: true,
    // A person ended the live turn (ConversationView.ending), as the board's card for it reads.
    ending: undefined as EndingByHand | undefined,
    editing: undefined as ChatMessage | undefined,
    messages: [] as ChatMessage[],
    queued: [] as { readonly id: string; readonly text: string }[],
    // When the account the conversation is on reopens, in epoch seconds, while it reads spent (ConversationView).
    spentReopensAt: undefined as number | undefined,
    // Whether several people have typed here (ConversationView.severalPeople), and the signed-in one.
    severalPeople: false,
    self: { email: `owner@example.com`, name: `Owner` } as { email: string; name?: string } | undefined,
    // What the composer runs on: a sign-in, unless a test puts the chat on an API key.
    provider: `claude`,
};
// Why what waits is held, if it is: a held queue's row is said by the held message's own line instead.
interface QueueHold {
    paused: QueuePause | undefined;
}
const queueHold: QueueHold = { paused: undefined };
// The conversation's own release of a held queue, which is all a notice's send press asks of it.
const resume = jest.fn(async () => undefined);
// The conversation's ask that the sandbox run a turn it kept, which is what a press on a sandbox-kept refusal is.
const resendKept = jest.fn(async () => undefined);
// What a press points the composer at before it sends (paneModelPick.ts applyChoice).
const selectionApply = jest.fn();
// A Continue booked for later (TurnClient.scheduleContinue): what a kept turn's press books on a spent account.
const scheduleContinue = jest.fn(async () => true);
const beginEdit = jest.fn();
// The one path every card's answer takes (CardReplies.reply), read back from the one the pane holds.
const reply = jest.fn(async () => true);
// What useMarkdown hands the row under test (prose runs, figures); empty unless the test is about the answer body.
const markdown = {
    parts: [] as { readonly kind: string; readonly html?: string; readonly figure?: { readonly kind: string; readonly items?: readonly { readonly label: string; readonly value: string }[] } }[],
};
const openLoopbackPreview = jest.fn();

// Every ResizeObserver a mounted row builds, with the boxes it watches. jsdom has no layout to fire one, so the pinned
// band's suite fires the row's own by hand; the others are left alone and never fire, as before.
const resizers = [] as { readonly targets: Element[]; readonly fire: (target: Element) => void }[];

(() => {
    // Resize/IntersectionObserver stubs since jsdom lacks both; never firing leaves clamp/pin at their default state.
    const idle = class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
    };
    globalThis.IntersectionObserver ??= idle as unknown as typeof globalThis.IntersectionObserver;
    // Assigned, not `??=`: this replaces the setup file's no-op ResizeObserver with one the suite can fire.
    globalThis.ResizeObserver = class {
        private readonly targets: Element[] = [];
        constructor(callback: ResizeObserverCallback) {
            resizers.push({
                targets: this.targets,
                fire: (target) => callback([{ target, contentRect: target.getBoundingClientRect() } as ResizeObserverEntry], this as unknown as ResizeObserver),
            });
        }
        observe(target: Element): void {
            if (!(target instanceof Element)) {
                throw new TypeError(`ResizeObserver requires an Element`);
            }
            this.targets.push(target);
        }
        // One observer now watches every prompt's bubble (clampWatch.ts), so a released bubble is unobserved, not the
        // observer disconnected.
        unobserve(target: Element): void {
            const at = this.targets.indexOf(target);
            if (at !== -1) {
                this.targets.splice(at, 1);
            }
        }
        disconnect(): void {
            this.targets.length = 0;
        }
    } as unknown as typeof globalThis.ResizeObserver;
})();

// Imported as a namespace since this file already binds `h`/`defineComponent`, which a destructured factory would
// shadow.
jest.doMock("@intentic/ui", async () => {
    const vue = await import("vue");
    // The kit's real formatters, from the subpath this mock does not replace: a row words its times through them.
    const { formatElapsed, timeAgo } = await import("@intentic/ui/format");
    return {
        formatElapsed,
        timeAgo,
        useDevice: () => ({ mobile: vue.ref(false) }),
        // A face that says whose it is; the kit's own picture-or-initials ladder has its own suite.
        Avatar: vue.defineComponent({
            props: { name: { type: String, default: undefined } },
            setup: (props) => () => vue.h(`span`, { role: `img`, "aria-label": props.name }),
        }),
        // Use the kit's button so the notice checks PrimeVue's label and icon slots.
        Button: (await import("../../../../../../ui/src/components/primitives/Button.vue")).default,
        // The kit's own tag, which a subagent's call wears for "Background" and "Needs input".
        StatusBadge: (await import("../../../../../../ui/src/components/feedback/StatusBadge.vue")).default,
        // The kit's real parts loop, from the subpath this mock does not replace: the bubble's prose runs and figures are
        // what it draws.
        MarkdownParts: (await import("@intentic/ui/markdown-parts")).default,
        // The kit's own stub, not a copy of it: a card reaches Icon through this import OR through the app's global
        // registration, and `marks()` has to read one shape either way.
        Icon: (await import(`@intentic/ui/testing`)).IconStub,
        // No layout under jsdom for a textarea to grow into; the card calls it on every keystroke regardless.
        growTextarea: () => {},
        // Copy/clipboard behavior is the design system's own test; here only that a card holding a program still
        // mounts.
        CopyButton: vue.defineComponent({
            props: { text: { type: String, required: true } },
            render(): unknown {
                return vue.h(`button`, { class: `copy-stub` });
            },
        }),
        // A tone's recipes as its plain ink class, so a row's weight is asserted by the colour it is drawn in.
        toneInk: (tone: string, ...extra: string[]) => [`text-${tone}`, ...extra].join(` `),
        toneWash: (tone: string, ...extra: string[]) => [`text-${tone}`, ...extra].join(` `),
        toneDot: (tone: string, ...extra: string[]) => [`bg-${tone}`, ...extra].join(` `),
        toneTint: (tone: string) => `tint-${tone}`,
        toneFill: (tone: string, _weight?: string, ...extra: string[]) => [`fill-${tone}`, ...extra].join(` `),
        // What another agent said is drawn as Markdown; the words are what this suite reads.
        Markdown: vue.defineComponent({
            props: { source: { type: String, required: true } },
            setup: (props) => () => vue.h(`div`, { "data-markdown": `` }, props.source),
        }),
        // Class-recipe stand-ins return their input unchanged, since this suite asserts structure and text, not the
        // kit's geometry. A chip keeps its own class and lit state, which the run chip is asserted by.
        ui: {
            linkButton: (extra: string) => extra,
            textAction: (extra: string) => extra,
            iconButton: (extra: string) => extra,
            textButton: (...args: unknown[]) => args.filter((arg) => typeof arg === `string`).join(` `),
            chip: (variants?: { on?: boolean }, ...extra: unknown[]) =>
                [`ui-chip`, variants?.on === true && `ui-chip-on`, ...extra].filter((arg) => typeof arg === `string`).join(` `),
        },
        // Highlighting never lands in jsdom; returning undefined is the pending-highlight state the block already
        // renders for.
        useHighlighter: () => ({ tokenizeLine: async () => undefined }),
        // Named by the graph (the resources dialog, link and port helpers) but never reached by a card here; bun
        // links an ESM import against exactly what this factory returns.
        SandboxResourcesDialog: vue.defineComponent({ render: () => undefined }),
        // What a session was told, read in a dialog that is its own suite (ChatSystemPrompt); here only its glyph is drawn.
        Modal: vue.defineComponent({ render: () => undefined }),
        MarkdownDocument: vue.defineComponent({ render: () => undefined }),
        Notice: vue.defineComponent({ render: () => undefined }),
        // The permission card's "allow wider" menu; which rows it offers is that card's own suite.
        ContextMenu: vue.defineComponent({ render: () => undefined }),
        // A held turn's "what happens next" (TurnBreakQuestion); which answers it offers is the held line's own suite.
        SegmentedControl: vue.defineComponent({ render: () => undefined }),
        // A file chip's preview, drawn in place while open: where it lands on the page is the kit's own suite.
        AnchoredOverlay: vue.defineComponent({
            props: { modelValue: { type: Boolean, required: true } },
            setup: (props, { slots }) => () => (props.modelValue ? vue.h(`div`, { "data-anchored": `` }, slots[`default`]?.()) : null),
        }),
        // The hover clock without its timers: a pointer that arrives opens at once.
        useHoverIntent: () => {
            const shown = vue.ref(false);
            return {
                shown,
                enter: () => (shown.value = true),
                leave: () => (shown.value = false),
                show: () => (shown.value = true),
                hide: () => (shown.value = false),
                cancel: () => {},
            };
        },
        // The kit's own, for the tiles a pinned prompt's attachments are drawn as.
        useHoverMenu: (await import("../../../../../../ui/src/composables/useHoverMenu")).useHoverMenu,
        ...(await import("../../../../../../ui/src/icons/fileIcon")),
        SectionHeader: vue.defineComponent({
            props: { label: { type: String, default: undefined } },
            setup: (props) => () => vue.h(`div`, { "data-section": `` }, props.label),
        }),
        browserOwnsClick: () => false,
        clipboardOf: () => undefined,
        parseLoopbackLink: (uri: string) => {
            const url = new URL(uri);
            return url.hostname === `localhost` ? { port: Number(url.port), path: `${url.pathname}${url.search}` } : undefined;
        },
        openForwardedPort: () => {},
        // A live reading's freshness, reported where a surface shows its age; nothing here shows one.
        reportFreshness: () => false,
    };
});
// Stub renders one prose run naming its source, enough to tell a drawn document from a folded one without a real
// parser.
jest.doMock("@intentic/ui/markdown", () => ({
    copyCodeFromEvent: jest.fn(),
    parseMarkdownParts: (source: string) => source,
    renderParsedMarkdown: (source: string) => [{ kind: `html`, html: `<p>${source}</p>` }],
}));
// The whole surface, since the question card stages answer files through useChatAttachments, which imports the rest.
jest.doMock("../../drafts/attachmentPreviews", () => ({
    attachmentPreview: () => undefined,
    attachmentAudio: () => undefined,
    attachmentKind: () => undefined,
    rememberMedia: () => undefined,
    mediaLanded: () => undefined,
    forgetMedia: () => undefined,
}));
jest.doMock("../../../../models/agent-status/agentStatus-meta", () => ({ agentStatusMeta, CLOCK_FROM_MS }));
jest.doMock("../../../../models/agent-status/agentStatus-standing", () => ({ effectiveAutoLand: () => false }));
// changedNothing stays real: it decides whether a checklist is drawn at all, which is a card's own reading.
jest.doMock("../../../../models/conversations/transcript/transcript", () => ({ foldsIntoTurn: (message: ChatMessage) => errandOf(message) !== undefined, changedNothing }));
jest.doMock("../../../../lib/markdown/useMarkdown", () => {
    return { useMarkdown: () => computed(() => markdown.parts) };
});
jest.doMock("../../../../models/workspace/files/openFileRef", () => ({ openFileRefFromEvent: jest.fn(), openWorkspaceRef: jest.fn() }));
jest.doMock("../../../../models/terminal/portPreview", () => ({ openLoopbackPreview }));
// The conversation runs here: its `localhost:` links preview this sandbox's own ports.
jest.doMock("../../../../models/placement/runnerPlacement", () => ({ runnerOf: () => undefined }));
jest.doMock("../../../../models/changes/useHistory", () => ({ restoreSnapshot: jest.fn(), invalidateWorkspace: jest.fn() }));
jest.doMock("../../tools/toolGrouping", () => ({ groupConsecutiveTools: () => [] }));
// The shield's marks read the privacy settings and a daemon query per pane; which words they mark is shieldedWords'
// own suite, so a reply here is drawn as written.
jest.doMock("../../panel/privacy/useShieldedWords", async () => {
    const vue = await import("vue");
    return { useShieldedMarks: (body: unknown) => ({ shown: vue.computed(() => vue.toValue(body)), onHover: () => {} }) };
});
jest.doMock("../../composer/ChatAttachmentStrip.vue", () => ({ default: { render: () => undefined } }));
jest.doMock("../ChatTodoList.vue", () => ({ default: { render: () => undefined } }));
jest.doMock("../../tools/ChatToolCard.vue", () => ({ default: { render: () => undefined } }));
jest.doMock("../../tools/ChatToolGroup.vue", () => ({ default: { render: () => undefined } }));
// A need's card reads the sandbox's needs store and carries a connection's whole form; its states are the needs suites'.
jest.doMock("../../../needs/NeedCard.vue", () => ({ default: { render: () => undefined } }));

// Stubs the pane's own view, not the focused one (useChat's PANE_VIEW), since this row reads its pane's conversation.
jest.doMock("../../../../models/conversations/panel/useChat-view", () => {
    const conversation = shallowRef({
        conversationId: `agent-1`,
        turn: {
            providerRetry: ref(undefined),
            phase: turnPhase,
            resume,
            resendKept,
            scheduleContinue,
            turnStartedAt: {
                get value(): number | undefined {
                    return clock.turnStartedAt;
                },
            },
            turnOnSandboxClock: {
                get value(): boolean {
                    return clock.onSandbox;
                },
            },
        },
        selection: { apply: selectionApply },
        // Nothing is ever in flight, so the card's buttons stay offered in every mount here.
        requests: { reply, isReplying: () => false },
        transcript: { beginEdit },
    });
    return {
        usePaneView: () => ({
            conversation,
            streaming: computed(() => pane.streaming),
            ending: computed(() => pane.ending),
            awaitingDecision: ref(false),
            editing: computed(() => pane.editing),
            messages: computed(() => pane.messages),
            queued: computed(() => pane.queued),
            // Nothing here is booked for later, so what waits on the hold is the whole queue.
            waiting: computed(() => pane.queued),
            queuePaused: computed(() => queueHold.paused),
            // No card says anything about the last turn here: the rows under test say it themselves.
            lastFailure: computed(() => undefined),
            // A sign-in's own pick unless a test says otherwise: no key whose sign-in a turn could carry on on.
            provider: computed(() => pane.provider),
            model: computed(() => `claude-opus-5-5`),
            continueTurn: jest.fn(),
            spentReopensAt: computed(() => pane.spentReopensAt),
            servingState: computed(() => undefined),
            self: computed(() => pane.self),
            severalPeople: computed(() => pane.severalPeople),
        }),
        // The question card injects the pane's view by this key; nothing provides it here, so it reads none.
        PANE_VIEW: Symbol.for(`intentic.chat-pane-view`),
    };
});

// Roster count of this conversation's live subagents, which the loader reports waiting on, and the outside conditions
// it is parked on, which a watch's own notice row reads to say whether it is still waiting.
jest.doMock("../../../../models/fleet/useAgents", () => ({
    useAgents: () => ({
        agentById: () => ({
            subagents: { running: roster.running, total: roster.running },
            watches: roster.watches,
            jobs: roster.jobs,
            activity: roster.activity,
        }),
        setAutoLand: jest.fn(),
        setResumeAfterOutage: jest.fn(),
        stopWatching,
    }),
}));

jest.doMock("../../../../models/sandbox/useSandboxSettings", () => {
    return {
        useSandboxSettings: () => ({ settings: ref(undefined), save: { mutateAsync: jest.fn() } }),
    };
});

// A 16 GiB box a connected device can reshape, on an engine a test may resize; 64 GiB leaves a raise room to offer.
const ROOMY_ENGINE = { memoryBytes: 64 * 1024 ** 3, cpus: 8 };
const selfEngine = ref(ROOMY_ENGINE);
jest.doMock("../../../../models/sandbox/devices/useSelfResources", () => ({
    useSelfResources: () => ({
        slug: computed(() => `box`),
        current: computed(() => ({ memoryBytes: 16 * 1024 ** 3 })),
        engine: computed(() => selfEngine.value),
        reshapable: computed(() => true),
        applying: ref(false),
        failure: ref(undefined),
        apply: jest.fn(async () => undefined),
    }),
}));

const { default: ChatMessageView } = await import("../ChatMessageView.vue");
// The window's own cache, which an arrival reads this sandbox's contacts from.
const { queryClient } = await import("../../../../lib/queryPersistence");
const { S2S_CONTACTS } = await import("../../../../lib/queryKeys");
// The shell's own picker seam, real: a child-agent card opens it, and the test answers it as the panel's bar would.
const { modelRequest, settleModelPick } = await import("../../../../models/conversations/accounts/hostModelPicker");
// Imported so the loader suite's last test can mount it standalone, asserting the same status line with no message at
// all.
const { default: ChatTurnStatus } = await import("../ChatTurnStatus.vue");

const message: ChatMessage = { id: 1, role: `assistant`, text: `` };
let app: App | undefined;

// A notice row's one line, and what a press on it opens in place under it (NoticeRow): where everything past the line
// is read.
const lineOf = (element: HTMLElement): HTMLButtonElement => element.querySelector<HTMLButtonElement>(`button[data-notice-line]`)!;
const cardOf = async (element: HTMLElement): Promise<HTMLElement> => {
    lineOf(element).click();
    await nextTick();
    return element.querySelector<HTMLElement>(`[data-notice-details]`)!;
};

// What an element says with its parts spaced apart, as a reader sees them: its text nodes, one space between each.
const spaced = (element: Element | null | undefined): string => {
    if (element === null || element === undefined) {
        return ``;
    }
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const words: string[] = [];
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        words.push(node.textContent ?? ``);
    }
    return words.join(` `).replaceAll(/\s+/gu, ` `).trim();
};

const mount = (
    subject: ChatMessage = message,
    extra: { doomed?: boolean; incident?: ChatIncident; noticeTier?: NoticeTier; arrivals?: readonly ChatMessage[] } = {},
    peek?: LiveStepPeek,
): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({ render: () => h(ChatMessageView, { message: subject, streaming: true, ...extra }) });
    if (peek !== undefined) {
        app.provide(Symbol.for(`intentic.live-step-peek`), peek);
    }
    app.use(VueQueryPlugin, { queryClient: new QueryClient() });
    // A card may link into the app (the child-agent card's "Set a rule"); any path resolves, nothing navigates.
    app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] }));
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    return element;
};

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(1_000_000);
    clock.turnStartedAt = Date.now() - 35_000;
    clock.onSandbox = false;
    turnPhase.value = IDLE;
    resetSandboxClock();
    roster.running = 0;
    roster.watches = undefined;
    roster.jobs = undefined;
    roster.activity = undefined;
    stopWatching.mockClear();
    markdown.parts = [];
    pane.streaming = true;
    pane.ending = undefined;
    pane.editing = undefined;
    pane.messages = [];
    pane.queued = [];
    queueHold.paused = undefined;
    resume.mockClear();
    resendKept.mockClear();
    scheduleContinue.mockClear();
    pane.spentReopensAt = undefined;
    pane.severalPeople = false;
    pane.provider = `claude`;
    selectionApply.mockClear();
    reply.mockClear();
    beginEdit.mockClear();
    resizers.length = 0;
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    jest.useRealTimers();
});

it(`releases a removed prompt element and observes its replacement`, async () => {
    const subject = reactive<ChatMessage>({ id: 12, role: `user`, text: `first prompt` });
    const element = mount(subject);
    const errors = jest.fn();
    app!.config.errorHandler = errors;
    await nextTick();
    const first = element.querySelector(`.chat-prompt-text`)!;
    expect(resizers.filter((resizer) => resizer.targets.includes(first))).toHaveLength(1);

    subject.text = ``;
    await nextTick();
    expect(element.querySelector(`.chat-prompt-text`)).toBeNull();
    expect(resizers.filter((resizer) => resizer.targets.includes(first))).toHaveLength(0);
    expect(errors).not.toHaveBeenCalled();

    subject.text = `replacement prompt`;
    await nextTick();
    const replacement = element.querySelector(`.chat-prompt-text`)!;
    expect(replacement.textContent?.trim()).toBe(`replacement prompt`);
    expect(resizers.filter((resizer) => resizer.targets.includes(replacement))).toHaveLength(1);
    expect(errors).not.toHaveBeenCalled();
});

describe(`ChatMessageView loader`, () => {
    it(`counts from the command start even when the view mounts later`, () => {
        const first = mount();
        expect(first.textContent).toContain(`(35s)`);

        app?.unmount();
        app = undefined;
        jest.advanceTimersByTime(12_000);

        const reopened = mount();
        expect(reopened.textContent).toContain(`(47s)`);
    });

    // The press is the ending: the line says so in the board's own word the moment the card does, and stops counting,
    // however long the step the agent was on takes to let go behind it.
    it(`says a turn a person stopped is stopping, with no clock and nothing claimed about its step`, () => {
        roster.activity = { tool: `Edit`, target: `web/src/pricing/CheckoutPanel.tsx` };
        pane.ending = `stopping`;

        const text = mount().textContent ?? ``;

        expect(text).toContain(`Stopping…`);
        expect(text).not.toContain(`(35s)`);
        expect(text).not.toContain(`CheckoutPanel`);
    });

    it(`reads long turns in minutes and hours rather than a growing second count`, () => {
        clock.turnStartedAt = Date.now() - 525_000;
        expect(mount().textContent).toContain(`(8m 45s)`);

        app?.unmount();
        app = undefined;
        clock.turnStartedAt = Date.now() - 3_960_000;
        expect(mount().textContent).toContain(`(1h 6m)`);
    });

    // M2's clock ran 96 s fast: a re-attached turn, stamped by the sandbox a second ago, read "1m 36s" on the browser's clock.
    it(`counts a turn stamped on the sandbox's clock on that clock`, () => {
        clockOffset.value = 96_000;
        clock.onSandbox = true;
        clock.turnStartedAt = Date.now() - 96_000 - 1_000;
        const text = mount().textContent ?? ``;
        expect(text).toContain(`(1s)`);
        expect(text).not.toContain(`1m`);
    });

    it(`names the children it is waiting on instead of its own step`, () => {
        roster.running = 2;
        const text = mount().textContent ?? ``;
        expect(text).toContain(String(roster.running));
        expect(text).toContain(`subagent`);
    });

    it(`says one child in the singular`, () => {
        roster.running = 1;
        const text = mount().textContent ?? ``;
        expect(text).toContain(String(roster.running));
        expect(text).toContain(`subagent`);
    });

    it(`goes back to its own step once they are all in`, () => {
        roster.activity = { tool: `Read`, target: `src/a.ts` };
        const text = mount().textContent ?? ``;
        expect(text).not.toContain(`Waiting on`);
        expect(text).toContain(`Read src/a.ts…`);
    });

    it(`says the step the roster reports: the tool with what it reached for, over the checklist item`, () => {
        roster.activity = { tool: `Edit`, target: `src/guard.ts`, todo: `write tests` };
        expect(mount().textContent).toContain(`Edit src/guard.ts…`);
    });

    // The directory is on every line of a session; the row is short enough without it. The card over the line names it.
    it(`says a command past the cd it leads with`, () => {
        roster.activity = { tool: `Bash`, target: `cd /work/intentic && pnpm test src/guard.ts` };
        const text = mount().textContent ?? ``;
        expect(text).toContain(`Bash pnpm test src/guard.ts…`);
        expect(text).not.toContain(`/work/intentic`);
    });

    // Until its request has left for the provider the turn is not thinking, whatever the card last said it was doing.
    it(`says a turn still being prepared is, and that nothing was sent once the sandbox says so`, () => {
        roster.activity = { tool: `Read`, target: `src/a.ts` };
        const live = { kind: `running`, run: `r1`, controller: new AbortController(), startedAt: 4_000 } as const;
        const said = ([`unheard`, `waiting`, undefined] as const).map((unsent) => {
            app?.unmount();
            turnPhase.value = { ...live, unsent };
            return mount().textContent;
        });
        expect(said).toEqual([
            expect.stringContaining(`Preparing…`),
            expect.stringContaining(`Preparing, nothing sent yet…`),
            expect.stringContaining(`Read src/a.ts…`),
        ]);
    });

    // The roster's step is the last turn's until this one is under way: pressed, the line would open a command not its own.
    it(`offers no step to open while the turn is being prepared`, () => {
        roster.activity = { tool: `Bash`, target: `pnpm test` };
        const peek = unstubbed<LiveStepPeek>(`peek`, { open: computed({ get: () => false, set: () => undefined }), stand: () => () => undefined });
        const live = { kind: `running`, run: `r1`, controller: new AbortController(), startedAt: 4_000 } as const;
        const opens = ([`unheard`, `waiting`, undefined] as const).map((unsent) => {
            app?.unmount();
            turnPhase.value = { ...live, unsent };
            return mount(message, {}, peek).querySelector(`[aria-haspopup="dialog"]`) !== null;
        });
        expect(opens).toEqual([false, false, true]);
    });

    it(`falls back to the checklist item, then to Thinking when the roster knows nothing yet`, () => {
        roster.activity = { todo: `write tests` };
        expect(mount().textContent).toContain(`write tests…`);

        app?.unmount();
        app = undefined;
        roster.activity = undefined;
        expect(mount().textContent).toContain(`Thinking…`);
    });

    it(`ticks while the turn runs and drops the readout when the start is unknown`, async () => {
        const element = mount();
        jest.advanceTimersByTime(30_000);
        await nextTick();
        expect(element.textContent).toContain(`(1m 5s)`);

        app?.unmount();
        app = undefined;
        clock.turnStartedAt = undefined;
        expect(mount().textContent).not.toContain(`(`);
    });

    it(`says the same thing mounted on its own, with no message to hang off`, () => {
        const element = document.createElement(`div`);
        document.body.append(element);
        app = createApp({ render: () => h(ChatTurnStatus) });
        app.use(VueQueryPlugin, { queryClient: new QueryClient() });
        app.component(`Icon`, IconStub);
        app.mount(element);
        expect(element.textContent).toContain(`(35s)`);
    });
});

// Pins that a multi-select question reads as multi-select via mark shape, hint text, and ARIA role together, every
// case.
describe(`ChatMessageView question card`, () => {
    const ask = (multiSelect: boolean): ChatMessage => ({
        id: 3,
        role: `assistant`,
        text: ``,
        question: {
            requestId: multiSelect ? `req-multi` : `req-single`,
            status: `pending`,
            questions: [
                {
                    question: `Which surfaces should the banner appear on?`,
                    header: `Surfaces`,
                    multiSelect,
                    options: [
                        { label: `Chat`, description: `The conversation panel.` },
                        { label: `Agents`, description: `The fleet board.` },
                    ],
                },
            ],
        },
    });

    // Marks for every option row in order; `data-icon` is the testing stub's published attribute for the `name` prop
    // (ui/testing.ts).
    const marks = (element: HTMLElement): (string | null)[] =>
        [...element.querySelectorAll(`button[role="checkbox"] i, button[role="radio"] i`)].map((icon) => icon.getAttribute(`data-icon`));

    afterEach(() => {
        releaseQuestion(`req-multi`, undefined, true);
        releaseQuestion(`req-single`, undefined, true);
    });

    it(`offers a multi-select question as a checkbox list and counts the picks back`, async () => {
        const element = mount(ask(true));
        expect(element.querySelector(`[role="group"]`)).not.toBeNull();
        expect(marks(element)).toEqual([`square`, `square`, `square`]);
        expect(element.querySelector(`button[role="checkbox"]`)).not.toBeNull();

        const rows = [...element.querySelectorAll<HTMLButtonElement>(`button[role="checkbox"]`)];
        rows[0]?.click();
        rows[1]?.click();
        await nextTick();

        expect(marks(element)).toEqual([`check-square`, `check-square`, `square`]);
        expect(rows[0]?.getAttribute(`aria-checked`)).toBe(`true`);
        expect(element.textContent).toContain(String(2));
    });

    // Write-up the question refers to, attached to the card by the daemon (agent.ts). Its opening heading repeats the
    // title, which the card strips (planParts), so the prose below it is what proves the body is drawn.
    const document = { path: `docs/findings.md`, title: `Why it is slow`, markdown: `# Why it is slow\n\nThe index rebuilds on every keystroke.` };
    const BODY = `The index rebuilds on every keystroke.`;

    it(`draws the document a question is about, inside the card, open`, () => {
        const element = mount({ ...ask(false), question: { ...ask(false).question!, document } });
        expect(element.textContent).toContain(`Why it is slow`);
        expect(element.textContent).toContain(BODY);
        expect(element.textContent).toContain(`findings.md`);
    });

    it(`folds it when the write that produced it is already drawn in the same bubble`, async () => {
        const element = mount({
            ...ask(false),
            question: { ...ask(false).question!, document },
            tools: [
                {
                    id: `w1`,
                    name: `Write`,
                    category: `edit`,
                    status: `completed`,
                    content: [{ type: `diff`, path: `docs/findings.md`, newText: document.markdown }],
                },
            ],
        });
        expect(element.textContent).toContain(`Why it is slow`);
        expect(element.textContent).not.toContain(BODY);

        const fold = [...element.querySelectorAll<HTMLButtonElement>(`button[aria-expanded]`)].find((button) =>
            button.textContent?.includes(`Why it is slow`),
        );
        fold?.click();
        await nextTick();
        expect(element.textContent).toContain(BODY);
    });

    it(`keeps a single-select question round, silent, and one-pick-at-a-time`, async () => {
        const element = mount(ask(false));
        expect(element.querySelector(`button[role="checkbox"]`)).toBeNull();
        expect(element.querySelector(`[role="radiogroup"]`)).not.toBeNull();
        expect(marks(element)).toEqual([`circle`, `circle`, `circle`]);

        const rows = [...element.querySelectorAll<HTMLButtonElement>(`button[role="radio"]`)];
        rows[0]?.click();
        rows[1]?.click();
        await nextTick();

        expect(marks(element)).toEqual([`circle`, `check-circle`, `circle`]);
    });

    // Every row of the card — live, settled, and the Other row — is drawn by the one rule that owns a card's column
    // (`.chat-option` in chat.css). A call site that re-answers the geometry, or puts a rim back on an option, is the
    // drift this pins: the options are a list on the card's own margin, not boxes floating inside it.
    const optionRows = (element: HTMLElement): HTMLElement[] => [...element.querySelectorAll<HTMLElement>(`.chat-option`)];

    it(`draws every option as a row of the card's own list, with no box of its own`, () => {
        const element = mount(ask(true));
        const rows = optionRows(element);
        expect(rows).toHaveLength(3);
        expect(rows.map((row) => row.tagName)).toEqual([`BUTTON`, `BUTTON`, `BUTTON`]);
        expect(rows.filter((row) => /(?:^|\s)(?:border|rounded|bg-)/.test(row.className))).toEqual([]);
    });

    it(`shows the mock-up an option carries, and nothing where an option carries none`, () => {
        // Built from the fixture's own first option, so the card under test differs from the others by the preview alone.
        const card = ask(false).question!;
        const asked = card.questions[0]!;
        const previewed = {
            ...card,
            questions: [{ ...asked, options: [{ ...asked.options[0]!, preview: `[ Banner ]\n  body` }, ...asked.options.slice(1)] }],
        };
        const element = mount({ ...ask(false), question: previewed });
        const previews = [...element.querySelectorAll(`.chat-option-preview`)];
        expect(previews).toHaveLength(1);
        expect(previews[0]?.textContent).toBe(`[ Banner ]\n  body`);
        expect(previews[0]?.closest(`.chat-option`)?.textContent).toContain(`Chat`);
    });

    // The answer that leaves the card: picked labels in order, with the typed words standing in for the Other row.
    it(`answers with the picked labels, and with the reader's own words where Other was picked`, async () => {
        const element = mount(ask(true));
        const rows = [...element.querySelectorAll<HTMLButtonElement>(`button[role="checkbox"]`)];
        rows[0]?.click();
        rows[2]?.click();
        await nextTick();

        const field = element.querySelector<HTMLTextAreaElement>(`textarea`);
        expect(field, `picking Other opens the field it is the payload for`).not.toBeNull();
        field!.value = `Only the release notes page`;
        field?.dispatchEvent(new Event(`input`));
        await nextTick();

        const submit = [...element.querySelectorAll<HTMLButtonElement>(`button`)].find((button) => button.textContent?.includes(`Submit`));
        submit?.click();
        expect(reply).toHaveBeenCalledWith(`req-multi`, {
            kind: `question`,
            answers: { "Which surfaces should the banner appear on?": [`Chat`, `Only the release notes page`] },
        });
    });

    it(`freezes a settled card on its pick, keeping what it was chosen over`, () => {
        const settled = mount({
            ...ask(false),
            question: {
                ...ask(false).question!,
                status: `answered`,
                answers: { "Which surfaces should the banner appear on?": [`Agents`, `Only the release notes page`] },
            },
        });
        expect(settled.querySelector(`button[role="radio"]`), `a decided card offers nothing to press`).toBeNull();

        const rows = optionRows(settled);
        expect(rows.map((row) => row.classList.contains(`ui-row-select-on`))).toEqual([false, true, true]);
        expect(rows[0]?.textContent).toContain(`The conversation panel.`);
        expect(rows[2]?.textContent).toContain(`Only the release notes page`);
        expect(settled.textContent).toContain(`Answered`);
    });
});

// An errand is the app's prompt, not the user's; folded so the words the agent actually got stay one press away rather
// than gone.
// Permission card: correctness here is the reading, which part of the sentence stopped the command, not the underlying
// decision.
describe(`ChatMessageView permission card`, () => {
    const COMMAND = `cd /work && rg -n token .env.production`;
    // Offsets derived from the command string, not hand-counted, so a fixture typo doesn't test itself instead of the
    // card.
    const CREDENTIAL = { start: COMMAND.indexOf(`.env.production`), end: COMMAND.length };
    // SAFETY: `extra` only overrides fields of the permission card this literal already spells out, which a test names.
    const held = (extra: Record<string, unknown> = {}): ChatMessage =>
        ({
            id: 3,
            role: `assistant`,
            text: ``,
            permission: {
                requestId: `perm-1`,
                status: `pending`,
                toolName: `Bash`,
                // The gate's own verdict sentence for this command, not a triage class label.
                title: `Searches the workspace for token references and reads a credentials file.`,
                alwaysLabel: `Always: reading .env files under /work is fine`,
                program: { text: COMMAND, language: `bash`, truncated: false, spans: [CREDENTIAL] },
                ...extra,
            },
        }) as ChatMessage;

    // All rendered program text in order, with marked (gate-flagged) fragments named separately.
    const program = (element: HTMLElement): { all: string; marked: string[] } => {
        const spans = [...element.querySelectorAll<HTMLElement>(`pre span`)];
        return {
            all: spans.map((span) => span.textContent).join(``),
            marked: spans.filter((span) => span.classList.contains(`chat-command-mark`)).map((span) => span.textContent ?? ``),
        };
    };

    it(`folds the command behind a labelled control, and shows it whole and marked when opened`, async () => {
        const element = mount(held());
        expect(element.querySelector(`pre`)).toBeNull();

        // A pill naming the command's first line, labelled for what a press does.
        const toggle = element.querySelector<HTMLButtonElement>(`button[aria-label="Show the command"]`);
        expect(toggle?.getAttribute(`aria-expanded`)).toBe(`false`);
        toggle?.click();
        await nextTick();
        expect(program(element)).toEqual({ all: COMMAND, marked: [`.env.production`] });
        expect(toggle?.getAttribute(`aria-label`)).toBe(`Hide the command`);
    });

    it(`offers no fragment chips standing in for a reason`, () => {
        const element = mount(held({ explain: `Wipes the second disk.` }));
        expect(element.textContent).not.toContain(`Stopped for`);
        expect(element.querySelector(`code.chat-command-chip`)).toBeNull();
    });

    it(`shows the judge's sentence under a hard-rule title`, () => {
        const element = mount(held({ title: `This command would wipe a disk`, explain: `Formats the second disk.` }));
        expect(element.querySelector(`.chat-card-title`)?.textContent).toBe(`This command would wipe a disk`);
        expect(element.textContent).toContain(`Formats the second disk.`);
    });

    it(`says when the program was shortened`, async () => {
        const element = mount(held({ program: { text: `cat .env`, language: `bash`, truncated: true, spans: [] } }));
        element.querySelector<HTMLButtonElement>(`button[aria-label="Show the command"]`)?.click();
        await nextTick();
        expect(element.textContent).toContain(`Shortened for this block`);
    });

    it(`wraps its title rather than truncating it`, () => {
        const element = mount(held());
        const title = element.querySelector(`.chat-card-title`);
        expect(title?.textContent).toBe(held().permission!.title);
        expect(title?.classList.contains(`truncate`)).toBe(false);
    });

    it(`freezes with the answer that settled it, and offers nothing once it has`, () => {
        const element = mount(held({ status: `always` }));
        expect(element.querySelector(`[data-icon="check"]`)?.parentElement?.textContent?.trim()).toBe(`Always allowed`);
        expect([...element.querySelectorAll(`button`)].some((button) => button.textContent?.includes(`Allow once`))).toBe(false);
    });
});

// The child-agent gate's card: what would start, on what, and, for a start, the owner's chance to change that before
// allowing it, through the same shell picker a Fix with agent caret opens.
describe(`ChatMessageView child-agent card`, () => {
    const asked: ChildAgentAsk = {
        move: `spawn`,
        task: `Port the parser to zig`,
        provider: `claude`,
        model: `claude-opus-4-6`,
        effort: `max`,
        account: `work`,
        on: `rog`,
    };
    const held = (child: Partial<ChildAgentAsk> = {}, extra: Partial<TranscriptPermission> = {}): ChatMessage => ({
        id: 4,
        role: `assistant`,
        text: ``,
        permission: {
            requestId: `perm-child`,
            status: `pending`,
            toolName: `agents.spawn`,
            title: `Start a subagent on Claude Code?`,
            displayName: `Start it`,
            reason: `this turn has taken in content from outside (shell-fetch)`,
            child: { ...asked, ...child },
            ...extra,
        },
    });
    const button = (element: HTMLElement, text: string): HTMLButtonElement | undefined =>
        [...element.querySelectorAll<HTMLButtonElement>(`button`)].find((candidate) => candidate.textContent?.trim() === text);
    // The Model value, a press while a start still waits; the owner's pick marks it.
    const chip = (element: HTMLElement): HTMLButtonElement | null => element.querySelector<HTMLButtonElement>(`button[data-child-run-pick]`);
    const picked = (element: HTMLElement): boolean => chip(element)?.hasAttribute(`data-picked`) === true;
    const openWords = async (element: HTMLElement): Promise<void> => {
        element.querySelector<HTMLButtonElement>(`[data-child-message-toggle]`)?.click();
        await nextTick();
    };
    // The card's own answers, in order: what the actions row offers, and nothing from its body.
    // The answers a press gives; the Allow caret opens the wider yeses rather than answering (ChatPermissionCard's suite).
    const answers = (element: HTMLElement): string[] =>
        [...element.querySelectorAll<HTMLButtonElement>(`.chat-card-row button:not([aria-haspopup])`)].map((candidate) => candidate.textContent?.trim() ?? ``);

    afterEach(() => {
        settleModelPick(undefined);
    });

    it(`names the child by its task under its move, and everything it runs on`, async () => {
        const element = mount(held({ message: `Port the parser to zig, keeping the tests green.` }, { outside: `a message from another conversation, \`link-vine-6f4e\`` }));
        // The task is the title, the move the quiet line over it; the provider is the run's to say, where the owner may still change it.
        expect(element.querySelector(`.chat-card-title`)?.textContent).toBe(`Port the parser to zig`);
        expect(element.querySelector(`[data-card-kind]`)?.textContent).toBe(`Start a subagent`);
        expect(chip(element)?.textContent).toContain(`Opus 4.6`);
        expect(element.textContent).toContain(`Account: work`);
        expect(element.textContent).toContain(`On rog`);
        // The words fold to one line until opened, then read as the document they are.
        expect(element.querySelector(`[data-child-gist]`)?.textContent).toBe(`Port the parser to zig, keeping the tests green.`);
        expect(element.querySelector(`[data-child-message]`)).toBeNull();
        await openWords(element);
        expect(element.querySelector(`[data-child-message]`)?.textContent?.trim()).toBe(`Port the parser to zig, keeping the tests green.`);
        // Outside content, said to the owner plainly with the conversation's name set as code, and the rule that decides it.
        const reason = element.querySelector(`[data-child-reason]`);
        expect(reason?.textContent?.replaceAll(/\s+/gu, ` `).trim()).toBe(
            `Asked because outside content came into this turn: a message from another conversation, link-vine-6f4e. Set a rule`,
        );
        expect(reason?.querySelector(`code`)?.textContent).toBe(`link-vine-6f4e`);
        // The gate's own reason is the agent's: never on the card.
        expect(element.textContent).not.toContain(`shell-fetch`);
        expect(element.textContent).not.toContain(`Requested because`);
        // Skipping refuses this child alone and lets the turn go on; Stop ends the turn, as on every permission card.
        expect(answers(element)).toEqual([`Skip`, `Stop`, `Start it`]);
    });

    // The owner's own rule asked: nothing to warn them of.
    it(`says no reason where outside content is not why it asks`, () => {
        const element = mount(held());
        expect(element.querySelector(`[data-child-reason]`)).toBeNull();
    });

    it(`names the words by their sections where they have them, and titles a child with no task by its move`, () => {
        const element = mount(held({ task: undefined, message: `## Background\nThe repo…`, headings: [`Background`, `Goal`, `Done when`] }));
        expect(element.querySelector(`.chat-card-title`)?.textContent).toBe(`Start a subagent?`);
        expect(element.querySelector(`[data-card-kind]`)).toBeNull();
        expect(element.querySelector(`[data-child-gist]`)?.textContent).toBe(`Background · Goal · Done when`);
    });

    it(`says nothing of an account nobody chose`, () => {
        const element = mount(held({ account: undefined }));
        expect(element.textContent).not.toContain(`Account`);
    });

    it(`opens the shell picker over the child's run, offering its knobs, and allows with the owner's pick`, async () => {
        const element = mount(held());
        chip(element)?.click();
        expect(modelRequest.value).toMatchObject({
            provider: `claude`,
            model: `claude-opus-4-6`,
            effort: `max`,
            account: `work`,
            chooseRun: true,
            action: `Use for this agent`,
        });

        settleModelPick({ provider: `codex`, model: `gpt-5.5`, label: `GPT-5.5`, effort: `high` });
        await nextTick();
        await nextTick();
        // The card now reads the owner's pick and says what it replaced; the title, naming the task, stands.
        expect(picked(element)).toBe(true);
        expect(chip(element)?.textContent).toContain(`GPT 5.5`);
        expect(element.textContent).toContain(`Changed from the agent's pick: Opus 4.6`);
        expect(element.querySelector(`.chat-card-title`)?.textContent).toBe(`Port the parser to zig`);

        button(element, `Start it`)?.click();
        expect(reply).toHaveBeenCalledWith(`perm-child`, {
            kind: `permission`,
            decision: `once`,
            child: { provider: `codex`, model: `gpt-5.5`, effort: `high` },
        });
    });

    it(`goes back to the agent's pick, and then allows with nothing to replace`, async () => {
        const element = mount(held());
        chip(element)?.click();
        settleModelPick({ provider: `claude`, model: `claude-sonnet-4-6`, label: `Claude Sonnet 4.6` });
        await nextTick();
        await nextTick();
        button(element, `Use the agent's pick`)?.click();
        await nextTick();
        expect(element.textContent).not.toContain(`Changed from`);

        button(element, `Start it`)?.click();
        expect(reply).toHaveBeenCalledWith(`perm-child`, { kind: `permission`, decision: `once` });
    });

    it(`a pick that is the agent's own anyway is no change`, async () => {
        const element = mount(held());
        chip(element)?.click();
        settleModelPick({ provider: `claude`, model: `claude-opus-4-6`, label: `Claude Opus 4.6`, effort: `max`, account: `work` });
        await nextTick();
        await nextTick();
        expect(element.textContent).not.toContain(`Changed from`);
        expect(picked(element)).toBe(false);
    });

    it(`a message to a running child shows the words and the child's run, which it cannot change`, () => {
        const element = mount(
            held({ move: `send`, child: `sub-1`, message: `Now the lexer too.` }, { title: `Send this to a subagent on Claude Code?` }),
        );
        expect(element.querySelector(`[data-card-kind]`)?.textContent).toBe(`Message a subagent`);
        expect(element.textContent).toContain(`Message`);
        expect(element.textContent).toContain(`Now the lexer too.`);
        expect(element.querySelector(`[data-child-run]`)?.textContent).toContain(`Opus 4.6`);
        expect(chip(element)).toBeNull();
        expect(answers(element)).toEqual([`Skip`, `Stop`, `Send it`]);
    });

    it(`once settled, reads what started and what the agent had asked for, and offers nothing`, () => {
        const element = mount(
            held(
                {
                    provider: `codex`,
                    model: `gpt-5.5`,
                    effort: undefined,
                    account: undefined,
                    proposed: { provider: `claude`, model: `claude-opus-4-6` },
                },
                { status: `allowed` },
            ),
        );
        expect(element.querySelector(`[data-icon="check"]`)?.parentElement?.textContent?.trim()).toBe(`Allowed`);
        expect(element.textContent).toContain(`Changed from the agent's pick: Opus 4.6`);
        expect(chip(element)).toBeNull();
        expect(button(element, `Use the agent's pick`)).toBeUndefined();
        expect(answers(element)).toEqual([]);
    });

    // History under the subagent's own row: what identifies it stays, the words fold away, and why it asked is moot.
    it(`once answered, keeps the task and the run, with the words one press away`, async () => {
        const element = mount(held({ move: `send`, child: `sub-1`, message: `Now the lexer too.` }, { status: `allowed`, outside: `shell-fetch` }));
        expect(element.querySelector(`.chat-card-title`)?.textContent?.trim()).toBe(`Port the parser to zig`);
        expect(element.querySelector(`[data-child-run]`)?.textContent).toContain(`Opus 4.6`);
        expect(element.querySelector(`[data-child-message]`)).toBeNull();
        expect(element.querySelector(`[data-child-reason]`)).toBeNull();
        expect(element.textContent).not.toContain(`shell-fetch`);

        await openWords(element);
        expect(element.querySelector(`[data-child-message]`)?.textContent?.trim()).toBe(`Now the lexer too.`);
        await openWords(element);
        expect(element.querySelector(`[data-child-message]`)).toBeNull();
    });
});

// Answer body renders as parts (prose plus figures) so an agent's mermaid fence becomes a diagram, not raw arrow
// syntax.
describe(`ChatMessageView answer body`, () => {
    const body = { id: 3, role: `assistant`, text: `Here it is.` } as const satisfies ChatMessage;

    it(`draws a figure the answer wrote, in its place among the prose`, () => {
        markdown.parts = [
            { kind: `html`, html: `<p>Here it is.</p>` },
            // A stats strip: the one figure kind that draws synchronously with no chart engine behind it.
            { kind: `figure`, figure: { kind: `stats`, items: [{ label: `Coverage`, value: `92%` }] } },
            { kind: `html`, html: `<p>And after.</p>` },
        ];
        const element = mount(body);
        const rendered = element.querySelector(`.chat-markdown`)?.children ?? [];
        expect([...rendered].map((child) => `${child.tagName}.${child.classList[0] ?? ``}`)).toEqual([`DIV.md-run`, `DL.my-4`, `DIV.md-run`]);
        expect(rendered[1]?.textContent).toBe(`Coverage92%`);
    });

    it(`keeps a figure-free answer as plain prose wrappers`, () => {
        markdown.parts = [
            { kind: `html`, html: `<p>Settled.</p>` },
            { kind: `html`, html: `<p>Still writing</p>` },
        ];
        const element = mount(body);
        expect(element.querySelectorAll(`.chat-markdown > .md-run`)).toHaveLength(2);
        expect(element.querySelector(`.chat-markdown dl`)).toBeNull();
    });

    it(`opens a localhost link through the sandbox's forwarded port`, () => {
        markdown.parts = [{ kind: `html`, html: `<a href="http://localhost:4750/demo?x=1">Open preview</a>` }];
        const element = mount(body);
        element.querySelector<HTMLAnchorElement>(`a[href]`)!.click();
        // No runner: the conversation runs here.
        expect(openLoopbackPreview).toHaveBeenCalledWith({ port: 4750, path: `/demo?x=1` }, undefined);
    });
});

describe(`ChatMessageView errand row`, () => {
    const errand = errands().landConflict;
    const prompt = errandPrompt(errand, [`What blocked the land:\nroot\n  - src/auth/session.ts`]);

    it(`names the errand and keeps its prompt one press away rather than on screen`, async () => {
        const element = mount({ id: 2, role: `user`, text: prompt });
        expect(element.textContent).toContain(errand.label);
        expect(element.textContent).toContain(errand.detail);
        expect(shownText(element)).not.toContain(`src/auth/session.ts`);
        expect(element.querySelector(`.chat-prompt`)).toBeNull();

        const mark = element.querySelector<HTMLButtonElement>(`button[aria-expanded]`)!;
        // A turn nobody typed still appears as a turn: the line says what it was, the mark holds what it sent.
        expect(mark.textContent).not.toContain(errand.label);
        expect(mark.getAttribute(`aria-label`)).toBe(errand.label);

        mark.click();
        await nextTick();
        expect(shownText(element)).toContain(`src/auth/session.ts`);
    });

    // A scroller under the shut prompt made Chromium paint the transcript's sticky boxes at a stale offset (chat.css).
    it(`caps and scrolls the prompt on its own shut material, never on a box under it`, () => {
        const element = mount({ id: 3, role: `user`, text: prompt });
        const shut = element.querySelector(`[hidden="until-found"]`)!;
        expect(shut.textContent).toContain(`src/auth/session.ts`);
        expect(shut.classList.contains(`overflow-auto`)).toBe(true);
        expect(scrollersUnderShut(element)).toEqual([]);
    });

    // An errand the DAEMON composes rather than this app (verify-nudge.ts). Nothing sends it any more, since nothing
    // checks inside a turn, but transcripts hold it. Built here the way the daemon built it, through the contract both ends
    // share, so a reworded opening on either side fails rather than quietly un-recognising the nudge and filing it as
    // something the user typed.
    it(`recognises the sandbox's own follow-up, composed the way the daemon composes it`, () => {
        const sent = verifyNudgePrompt([`This turn changed code and no check has passed since the last edit:\n- src/parser.ts`]);
        const element = mount({ id: 4, role: `user`, text: sent });

        expect(element.textContent).toContain(errands().verifyNudge.label);
        expect(element.querySelector(`.chat-prompt`)).toBeNull();
        expect(element.querySelector(`button[aria-label="Edit this message"]`)).toBeNull();
        // The asks stay behind the mark: the row says what happened, not the whole of what was asked for.
        expect(shownText(element)).not.toContain(`src/parser.ts`);
    });

    // The brief a fresh conversation opened on when the check after a land failed with nobody holding the work to take
    // it. Nothing starts one any more, but transcripts hold them: the whole first turn is the sandbox's, so it reads as the
    // sandbox's errand, never as the user's own words. Composed the way the daemon composed it: its opening, then the
    // evidence.
    it(`shows a fresh fix-up's brief as the sandbox's errand, its failures one press away`, () => {
        const brief = [LAND_FIX_OPENING, `\`pnpm verify\` in \`web\` failed on:`, `- web/src/pages/changelog.test.ts › lists every release`].join(
            `\n\n`,
        );
        const element = mount({ id: 5, role: `user`, text: brief });

        expect(element.textContent).toContain(errands().landFix.label);
        expect(element.textContent).toContain(errands().landFix.detail);
        expect(element.querySelector(`.chat-prompt`)).toBeNull();
        expect(shownText(element)).not.toContain(`changelog.test.ts`);
    });
});

// Where a conversation starts fresh, the divider is what a reader looks at, so what the new session was told opens there.
describe(`ChatMessageView fresh start`, () => {
    const summary: TurnNote = { title: `Summary of the conversation so far`, text: `The parser is twice as fast.`, carries: `summary` };
    const started = (notes: TurnNote[] | undefined): ChatMessage => ({
        id: 5,
        ...foldTurn([], [{ kind: `fresh_start`, why: `asked`, summarized: true, model: `claude-haiku-5-5` }, { kind: `preamble`, notes: notes ?? [] }])[0]!,
    });

    const contextGlyph = (element: HTMLElement): Element | null => element.querySelector(`[data-fresh-start] button[aria-label="Context"]`);

    afterEach(() => adoptSandboxMode(`hands-on`));

    it(`opens what the fresh session was told from its divider, with no paperclip saying it twice`, () => {
        const element = mount(started([summary]));
        expect(contextGlyph(element)).not.toBeNull();
        expect(element.querySelector(`.chat-notes-row`)).toBeNull();
    });

    it(`offers nothing to open on one recorded before its notes were kept there`, () => {
        const element = mount(started(undefined));
        expect(element.querySelector(`[data-fresh-start]`)).not.toBeNull();
        expect(contextGlyph(element)).toBeNull();
    });

    it(`gives a reader of plain words the paperclip instead, without the system prompt`, () => {
        adoptSandboxMode(`hands-off`);
        const element = mount(started([summary]));
        expect(contextGlyph(element)).toBeNull();
        expect(element.querySelector(`.chat-notes-row`)).not.toBeNull();
    });
});

// Notes mark: same bargain as the errand row, for sandbox-prepended context, in two steps — the mark says context was
// added and takes no width from the column, opening it names each note, opening a note gives its verbatim words.
describe(`ChatMessageView added-notes mark`, () => {
    const notes = [
        { title: `How to read this message`, text: `## Reading the message below\n\nIt opens with a slash but names no command.` },
        { title: `Dependencies are behind`, text: `Some dependencies declared under /work are not installed.` },
    ];

    it(`stands for the whole preamble as one mark, and names the notes on press`, async () => {
        const element = mount({ id: 3, role: `user`, text: `fix the bug`, notes });

        const mark = element.querySelector(`[aria-expanded]`)!;
        // A glyph is the whole of it, no count: the name is on hover, so the lane stays out of the reading column.
        expect(mark.textContent?.trim()).toBe(``);
        expect(mark.getAttribute(`aria-label`)).toBe(`Sent ahead of your message`);
        expect(mark.querySelector(`[data-icon="paperclip"]`)).not.toBeNull();
        expect(shownText(element)).not.toContain(notes[0]!.title);

        mark.dispatchEvent(new MouseEvent(`click`, { bubbles: true }));
        await nextTick();
        expect(shownText(element)).toContain(notes[0]!.title);
        expect(shownText(element)).toContain(notes[1]!.title);
        // A list of what was added costs the list, not the text of everything on it.
        expect(shownText(element)).not.toContain(notes[1]!.text);
    });

    it(`opens one note at a time, without repeating the heading its own row already states`, async () => {
        const element = mount({ id: 4, role: `user`, text: `fix the bug`, notes });

        element.querySelector(`[aria-expanded]`)!.dispatchEvent(new MouseEvent(`click`, { bubbles: true }));
        await nextTick();
        const rows = [...element.querySelectorAll(`[aria-expanded]`)].slice(1);
        expect(rows).toHaveLength(notes.length);

        rows[0]!.dispatchEvent(new MouseEvent(`click`, { bubbles: true }));
        await nextTick();
        expect(shownText(element)).toContain(`It opens with a slash but names no command.`);
        expect(shownText(element)).not.toContain(`##`);
        expect(element.textContent).not.toContain(`Reading the message below`);
        expect(shownText(element)).not.toContain(notes[1]!.text);

        rows[1]!.dispatchEvent(new MouseEvent(`click`, { bubbles: true }));
        await nextTick();
        expect(shownText(element)).toContain(notes[1]!.text);
        expect(shownText(element)).not.toContain(`It opens with a slash but names no command.`);
    });

    it(`lets find-in-page reach a shut note, opening the mark and that note together`, async () => {
        const element = mount({ id: 7, role: `user`, text: `fix the bug`, notes });
        expect(shownText(element)).not.toContain(notes[1]!.text);

        // Fired, as the browser fires it, on every shut ancestor of the match, innermost first.
        const shut = [...element.querySelectorAll(`[hidden="until-found"]`)]
            .filter((node) => node.textContent?.includes(notes[1]!.text))
            .toReversed();
        expect(shut).toHaveLength(2);
        for (const node of shut) {
            node.dispatchEvent(new Event(`beforematch`));
        }
        await nextTick();
        expect(shownText(element)).toContain(notes[1]!.text);
        expect(shownText(element)).not.toContain(`It opens with a slash but names no command.`);
    });

    // A note scrolling inside the shut list made Chromium paint the transcript's sticky boxes at a stale offset (chat.css).
    it(`scrolls the opened list as one box, so nothing under a shut list or note can scroll`, async () => {
        const element = mount({ id: 9, role: `user`, text: `fix the bug`, notes });
        const list = element.querySelector(`.chat-notes-row .chat-mark-material`)!;
        expect(list.classList.contains(`overflow-auto`)).toBe(true);
        expect(scrollersUnderShut(element)).toEqual([]);

        // Shut again with a note left open: the list is the lock, and the open note under it still holds no scroller.
        const mark = element.querySelector(`[aria-expanded]`)!;
        mark.dispatchEvent(new MouseEvent(`click`, { bubbles: true }));
        await nextTick();
        [...element.querySelectorAll(`[aria-expanded]`)][1]!.dispatchEvent(new MouseEvent(`click`, { bubbles: true }));
        await nextTick();
        mark.dispatchEvent(new MouseEvent(`click`, { bubbles: true }));
        await nextTick();
        expect(list.getAttribute(`hidden`)).toBe(`until-found`);
        expect(scrollersUnderShut(element)).toEqual([]);
    });

    it(`shows a lone note as the bare paperclip, since a count of one says nothing the glyph does not`, () => {
        const element = mount({ id: 9, role: `user`, text: `fix the bug`, notes: notes.slice(0, 1) });

        const mark = element.querySelector(`[aria-expanded]`)!;
        expect(mark.querySelector(`[data-icon="paperclip"]`)).not.toBeNull();
        expect(mark.textContent?.trim()).toBe(``);
    });

    it(`stands on the spine as a figure, in a row of its own that shut costs the column nothing`, () => {
        const element = mount({ id: 8, role: `user`, text: `fix the bug`, notes });

        const mark = element.querySelector(`[aria-expanded]`)!;
        // The left edge's one language (ChatSpineNode), not a chip in the lane past the column.
        expect(mark.classList.contains(`chat-spine-node`)).toBe(true);
        expect(element.querySelector(`.chat-mark-bar`)).toBeNull();
        expect(mark.closest(`.chat-notes-row`)).not.toBeNull();
    });

    // The model reads the notes first, then a `---`, then the words (turn-preamble.ts), so the chat may not draw them after.
    it(`stands above the message it went out with, in the order the model read them`, () => {
        const element = mount({ id: 10, role: `user`, text: `fix the bug`, notes });

        const row = element.querySelector(`.chat-notes-row`)!;
        const prompt = element.querySelector(`.chat-prompt`)!;
        expect(row.compareDocumentPosition(prompt) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });

    it(`sits outside the prompt, so it never rides in the pinned band`, () => {
        const element = mount({ id: 6, role: `user`, text: `fix the bug`, notes });

        const mark = element.querySelector(`[aria-expanded]`);
        expect(mark).not.toBeNull();
        expect(mark!.closest(`.chat-prompt`)).toBeNull();
        expect(element.querySelector(`.chat-prompt`)).not.toBeNull();
    });

    it(`stays out of the way of an ordinary message`, () => {
        const element = mount({ id: 5, role: `user`, text: `fix the bug` });
        expect(element.querySelector(`[aria-label="Sent ahead of your message"]`)).toBeNull();
        expect(element.querySelector(`.chat-mark-bar`)).toBeNull();
    });
});

// A clamped prompt has no scrollbar, so a scroll inside it is find-in-page (or a screen reader) showing a match there.
describe(`ChatMessageView clamped prompt under find-in-page`, () => {
    it(`opens where the match was shown instead of scrolling back to the top`, async () => {
        // jsdom has no caret hit-testing; null is what a real engine answers for a point on no text.
        document.caretRangeFromPoint = () => null;
        const element = mount({ id: 8, role: `user`, text: `fix the bug` });
        const bubble = element.querySelector<HTMLElement>(`.chat-prompt-text`)!;

        bubble.scrollTop = 40;
        bubble.dispatchEvent(new Event(`scroll`));
        await nextTick();
        expect(element.querySelector(`.chat-prompt-open`)).not.toBeNull();
        expect(bubble.scrollTop).toBe(40);
    });
});

// Sent-time label: hover-only and out of flow, so it costs the transcript no height while still answering when a turn
// was asked.
describe(`ChatMessageView sent time`, () => {
    // Rendered in the runner's own timezone; assertions check the label's shape (HH:MM), not a specific hour.
    const sentAt = Date.UTC(2026, 7, 10, 14, 32);

    it(`shows the minute a message was sent, revealed by hovering it`, () => {
        const label = mount({ id: 6, role: `user`, text: `fix the bug`, sentAt }).querySelector(`.group-hover\\:opacity-100`);

        expect(label?.textContent?.trim()).toMatch(/^\d{2}:\d{2}$/u);
        expect(label?.className).toContain(`absolute`);
        expect(label?.className).toContain(`opacity-0`);
        expect(label?.className).toContain(`right-full`);
        expect(label?.className).toContain(`inset-y-0`);
        expect(label?.className).toContain(`items-center`);
    });

    it(`draws nothing for a message with no stamp`, () => {
        expect(mount({ id: 7, role: `user`, text: `fix the bug` }).querySelector(`.group-hover\\:opacity-100`)).toBeNull();
    });
});

// A prompt wears its author's face only once more than one person has typed into the chat (promptAuthor.ts).
describe(`ChatMessageView prompt author`, () => {
    const ann: ChatMessage = { id: 30, role: `user`, text: `ship it`, speaker: { kind: `person`, email: `ann@example.com`, name: `Ann Lee` } };

    it(`draws no face in a chat only one person speaks in`, () => {
        expect(mount(ann).querySelector(`[aria-label="Ann Lee"]`)).toBeNull();
    });

    it(`names who typed each prompt once several people speak`, () => {
        pane.severalPeople = true;
        expect(mount(ann).querySelector(`[aria-label="Ann Lee"]`)).not.toBeNull();
    });

    it(`gives the bubble this window drew the signed-in person's face, and the agent's words none`, () => {
        pane.severalPeople = true;
        expect(mount({ id: 31, role: `user`, text: `on it`, local: true }).querySelector(`[aria-label="Owner"]`)).not.toBeNull();
        app?.unmount();
        expect(mount({ id: 32, role: `assistant`, text: `done` }).querySelector(`[role="img"]`)).toBeNull();
    });
});

// Edit pencil arms the composer against this message rather than committing anything (TranscriptView.editing); a click
// only arms it.
describe(`ChatMessageView edit control`, () => {
    // Anchored (has a rewindIndex) and settled: the two conditions the edit control requires.
    const prompt: ChatMessage = { id: 8, role: `user`, text: `fix the bug`, rewindIndex: 2 };
    const pencil = (element: HTMLElement): HTMLElement | null => element.querySelector(`button[aria-label="Edit this message"]`);

    it(`offers the pencil in the margin of a settled prompt, and only arms`, () => {
        pane.streaming = false;
        const button = pencil(mount(prompt));

        expect(button).not.toBeNull();
        expect(button?.className).toContain(`absolute`);
        expect(button?.className).toContain(`left-full`);
        expect(button?.className).toContain(`opacity-0`);

        button?.click();
        expect(beginEdit).toHaveBeenCalledWith(prompt);
    });

    it(`offers nothing where the files could not come back`, () => {
        pane.streaming = false;
        expect(pencil(mount({ id: 9, role: `user`, text: `fix the bug` }))).toBeNull();
    });

    it(`offers nothing while a turn is running`, () => {
        pane.streaming = true;
        expect(pencil(mount(prompt))).toBeNull();
    });

    it(`offers nothing on the message whose own edit is armed`, () => {
        pane.streaming = false;
        pane.editing = prompt;
        expect(pencil(mount(prompt))).toBeNull();

        app?.unmount();
        expect(pencil(mount({ id: 10, role: `user`, text: `and this`, rewindIndex: 4 }))).not.toBeNull();
    });

    it(`offers nothing on the agent's own bubble`, () => {
        pane.streaming = false;
        expect(pencil(mount({ id: 11, role: `assistant`, text: `done`, rewindIndex: 2 }))).toBeNull();
    });

    it(`strikes the rows an armed edit would replace`, () => {
        pane.streaming = false;
        expect(mount(prompt, { doomed: true }).querySelector(`.chat-doomed`)).not.toBeNull();
        app?.unmount();
        expect(mount(prompt).querySelector(`.chat-doomed`)).toBeNull();
    });
});

// THE PINNED BAND (.chat-prompt-pinned in chat.css), which is the only thing painting the opaque background a stuck
// prompt needs. CSS cannot ask whether a sticky row is stuck, so the class is measured in JS — and a row is stuck by
// layout alone as readily as by scrolling: content above it loses height, or the box around it resizes. Measured off
// scroll events only, the row lifts with no event behind it and the turn scrolls through a transparent prompt.
describe(`ChatMessageView pinned band`, () => {
    const prompt: ChatMessage = { id: 12, role: `user`, text: `fix the bug` };
    // jsdom lays nothing out, so both boxes answer from here; a test moves the row across the scroller's own edge.
    // The row's flow position starts below it (8px down the scroller), which is a prompt that has not pinned yet.
    const box = { rowTop: 8, scrollerTop: 0 };

    const rectAt = (top: number, height = 0): DOMRect => new DOMRect(0, top, 0, height);

    // The transcript as ChatPane builds it: the scroller the prompt pins against, and the wrapper inside it that
    // grows with the turn.
    // Async because the row's own measurement is a post-flush watcher: it runs, and builds its observers, on the
    // tick after the mount.
    const mountInTranscript = async (subject: ChatMessage = prompt): Promise<{ row: HTMLElement; scroller: HTMLElement; content: HTMLElement }> => {
        box.rowTop = 8;
        const scroller = document.createElement(`div`);
        scroller.className = `chat-scroller`;
        const content = document.createElement(`div`);
        scroller.append(content);
        document.body.append(scroller);
        app = createApp({ render: () => h(ChatMessageView, { message: subject, streaming: false }) });
        app.use(VueQueryPlugin, { queryClient: new QueryClient() });
        app.component(`Icon`, IconStub);
        app.directive(`tooltip`, {});
        app.mount(content);
        await nextTick();
        const row = scroller.querySelector<HTMLElement>(`.chat-prompt`)!;
        scroller.getBoundingClientRect = (): DOMRect => rectAt(box.scrollerTop);
        row.getBoundingClientRect = (): DOMRect => rectAt(box.rowTop);
        return { row, scroller, content };
    };

    // Reports the observation as the browser would, and answers how many observers were watching that box at all —
    // zero means nothing is measuring it, which is the state this suite exists to catch.
    const resize = (target: Element): number => {
        const watching = resizers.filter((resizer) => resizer.targets.includes(target));
        for (const resizer of watching) {
            resizer.fire(target);
        }
        return watching.length;
    };

    it(`paints the band when the turn above the prompt changes height, with nothing scrolled`, async () => {
        const { row, content } = await mountInTranscript();
        expect(row.className).not.toContain(`chat-prompt-pinned`);

        // A card above folds: the row lifts past the scroller's edge while scrollTop never moves, so no scroll
        // event follows the change.
        box.rowTop = -1;
        expect(resize(content)).toBeGreaterThan(0);
        await nextTick();

        expect(row.className).toContain(`chat-prompt-pinned`);
    });

    it(`paints the band when the pane itself resizes under a stuck prompt`, async () => {
        const { row, scroller } = await mountInTranscript();
        expect(row.className).not.toContain(`chat-prompt-pinned`);

        // The floating window fitting itself around a second pane: the box moves, the scroll position does not.
        box.rowTop = -1;
        expect(resize(scroller)).toBeGreaterThan(0);
        await nextTick();

        expect(row.className).toContain(`chat-prompt-pinned`);
    });

    it(`takes the band off again the moment the row is back in flow`, async () => {
        const { row, content } = await mountInTranscript();
        box.rowTop = -1;
        resize(content);
        await nextTick();
        expect(row.className).toContain(`chat-prompt-pinned`);

        // In flow the band must not paint: it would lie over the half-rem a run bar's count mark is pulled into
        // the row's padding, and shave the mark's ring off (see .chat-prompt in chat.css).
        box.rowTop = 8;
        resize(content);
        await nextTick();

        expect(row.className).not.toContain(`chat-prompt-pinned`);
    });

    // A TURN WHOSE REMAINING CONTENT IS WITHIN ONE COLLAPSE OF FILLING THE PANE, read from the foot of the scroller:
    // the band's own one-line title frees the px it saves, there is no scroll left below to absorb them, so the clamped
    // scroll hands them back and the row's flow position drops by that much — below the edge, where the same
    // measurement says unpin. Measured without hysteresis the two states chased each other at frame rate (~180 class
    // flips a second in the popped-out chat). Both boxes answer from the class actually on the row, which is the loop.
    const feedback = (row: HTMLElement, wrapped: { top: number; height: number }, titled: { top: number; height: number }): void => {
        const collapsed = (): boolean => row.className.includes(`chat-prompt-pinned`);
        row.getBoundingClientRect = (): DOMRect => {
            const layout = collapsed() ? titled : wrapped;
            return rectAt(layout.top, layout.height);
        };
    };

    // Each round is the browser observing the height the round before changed, which is how the loop ran.
    const rounds = async (row: HTMLElement, fire: () => void): Promise<number> => {
        let flips = 0;
        let previous = row.className;
        for (let round = 0; round < 10; round += 1) {
            fire();
            await nextTick();
            if (row.className === previous) {
                break;
            }
            previous = row.className;
            flips += 1;
        }
        return flips;
    };

    it(`settles pinned when its own collapse is what drops the row back past the edge`, async () => {
        const { row } = await mountInTranscript();
        // Stuck 44px above the edge while the prompt wraps, 12px below it as a one-line title: 56px of collapse.
        feedback(row, { top: -44, height: 96 }, { top: 12, height: 40 });

        expect(await rounds(row, () => resize(row))).toBe(1);
        expect(row.className).toContain(`chat-prompt-pinned`);
    });

    it(`releases the band once the row sits below the edge by more than its collapse freed`, async () => {
        const { row, scroller } = await mountInTranscript();
        feedback(row, { top: -44, height: 96 }, { top: 12, height: 40 });
        await rounds(row, () => resize(row));
        expect(row.className).toContain(`chat-prompt-pinned`);

        // Scrolled back by more than the 56px the collapse freed: this is the reader moving the row, not the band.
        row.getBoundingClientRect = (): DOMRect => rectAt(60, 40);
        scroller.dispatchEvent(new Event(`scroll`));
        await nextTick();

        expect(row.className).not.toContain(`chat-prompt-pinned`);
    });

    // A pinned prompt hid its attachments outright: one too short for a chevron left no way to its picture, and one of
    // only pictures pinned as an empty band (2026-12-23).
    it.each([
        [`a short prompt`, `fix this`],
        [`a prompt of only pictures`, ``],
    ])(`draws the attachments of %s as tiles while it is pinned, and gives them back in flow`, async (_name, text) => {
        const { row, content } = await mountInTranscript({ ...prompt, text, attachments: [`shots/before.png`, `notes/plan.md`] });
        const tiles = (): (string | undefined)[] => [...row.querySelectorAll(`.chat-prompt-tile`)].map((tile) => tile.textContent?.trim());
        expect(tiles()).toEqual([]);

        box.rowTop = -1;
        resize(content);
        await nextTick();
        expect(tiles()).toEqual([`png`, `md`]);

        box.rowTop = 8;
        resize(content);
        await nextTick();
        expect(tiles()).toEqual([]);
    });

    it(`draws no tiles for a prompt sent with nothing`, async () => {
        const { row, content } = await mountInTranscript();
        box.rowTop = -1;
        resize(content);
        await nextTick();
        expect(row.className).toContain(`chat-prompt-pinned`);
        expect(row.querySelector(`.chat-prompt-tile`)).toBeNull();
    });
});

describe(`another agent's words`, () => {
    const PEER = peerMessagePrompt({ from: `sharp-shale-htw8`, title: `Bun migration`, message: `the sweep is done` });
    const REPORT = childReportPrompt({ child: `sub-x7`, title: `Port the parser`, failed: true, report: `tests fail`, verification: undefined });
    // Built by the daemon's own reader, rather than transcribed.
    const rowOf = (prompt: string): ChatMessage => ({ id: 12, ...agentWordsRow(prompt)! });

    // One arrival's folded line, or a fleet's header.
    const headOf = (element: HTMLElement): string => spaced(element.querySelector(`[data-notice-arrival-line], [data-notice-arrival] header`));
    const openLine = async (element: HTMLElement): Promise<HTMLElement> => {
        element.querySelector<HTMLButtonElement>(`[data-notice-arrival-line]`)!.click();
        await nextTick();
        return element;
    };

    it(`draws a peer's message as one line saying what it is and whose, never as a prompt the user could edit`, () => {
        const element = mount(rowOf(PEER));
        expect(element.querySelector(`.chat-prompt`)).toBeNull();
        expect(element.querySelector(`button[aria-label="Edit this message"]`)).toBeNull();
        expect(element.querySelector(`[data-notice-arrival]`)?.getAttribute(`data-notice-arrival`)).toBe(`single`);
        expect(headOf(element)).toContain(`Message from Bun migration`);
        // The kind says it once: no "sent a message" after it.
        expect(headOf(element)).not.toContain(`sent a message`);
        expect([...element.querySelectorAll(`i`)].map((icon) => icon.getAttribute(`data-icon`))).toContain(`comments`);
    });

    // 2026-12-09: the words are the agent's to read, and its next bubble answers them; folded, the line keeps their first
    // line as a preview and the whole opens in place.
    it(`keeps what the other agent said folded to its first line, the whole a press away`, async () => {
        const element = mount(rowOf(PEER));
        expect(element.querySelector(`[data-markdown]`)).toBeNull();
        expect(element.querySelector(`[data-notice-gist]`)?.textContent).toBe(`the sweep is done`);
        const line = element.querySelector(`[data-notice-arrival-line]`)!;
        expect(line.tagName).toBe(`BUTTON`);
        expect(line.getAttribute(`aria-expanded`)).toBe(`false`);

        await openLine(element);
        expect(line.getAttribute(`aria-expanded`)).toBe(`true`);
        expect(element.querySelector(`[data-markdown]`)?.textContent).toBe(`the sweep is done`);
        // Open, the words under the line start with the same line: said once.
        expect(element.querySelector(`[data-notice-gist]`)?.textContent).toBe(``);
    });

    it(`shows what the other agent said without the sandbox's own wrapping`, async () => {
        const element = await openLine(mount(rowOf(PEER)));
        expect(element.textContent).not.toContain(`Message from another conversation in this workspace`);
        expect(element.textContent).not.toContain(`Those are a peer agent's words`);
    });

    it(`weights a subagent that failed like a watch that gave up`, async () => {
        const element = mount(rowOf(REPORT));
        expect(headOf(element)).toContain(`Subagent report Port the parser failed`);
        expect(element.querySelector(`.text-danger`)).not.toBeNull();
        expect(mount(rowOf(PEER)).querySelector(`.text-danger`)).toBeNull();
        await openLine(element);
        expect(element.querySelector(`[data-markdown]`)?.textContent).toBe(`tests fail`);
    });

    it(`names a code review's report as a review, not a subagent's`, () => {
        const review = childReportPrompt({ child: `sub-r1`, title: `Review: parser port`, failed: false, report: `two findings`, verification: undefined, review: `review` });
        expect(headOf(mount(rowOf(review)))).toContain(`Code review Review: parser port`);
    });

    it(`says a report that ended with no words on its line, rather than an empty preview`, () => {
        const silent = childReportPrompt({ child: `sub-x7`, title: `Port the parser`, failed: true, report: ``, verification: undefined });
        expect(mount(rowOf(silent)).querySelector(`[data-notice-gist]`)?.textContent).toBe(`It ended without a report.`);
    });

    it(`keeps the machine a child ran on to the opened report, and names it by id only when it has no title`, async () => {
        const report = (fields: { title?: string; failed: boolean; machine?: string }): HTMLElement =>
            mount(rowOf(childReportPrompt({ child: `sub-x7`, title: fields.title, failed: fields.failed, machine: fields.machine, report: `done`, verification: undefined })));
        const onOmen = report({ title: `Port the parser`, failed: false, machine: `omen` });
        expect(headOf(onOmen)).toContain(`Port the parser`);
        expect(headOf(onOmen)).not.toContain(`omen`);
        await openLine(onOmen);
        expect(spaced(onOmen.querySelector(`[data-notice-arrival-foot]`))).toContain(`omen`);
        expect(headOf(report({ failed: false }))).toContain(`sub-x7`);
        expect(headOf(report({ failed: true, machine: `omen` }))).toContain(`sub-x7 failed`);
    });

    it(`opens the sender's chat from the opened report's foot, with no row of buttons under a folded one`, async () => {
        const element = mount(rowOf(REPORT));
        expect(element.querySelector(`[data-notice-open-chat]`)).toBeNull();
        await openLine(element);
        const open = element.querySelector(`[data-notice-arrival-foot] [data-notice-open-chat]`);
        expect(open?.tagName).toBe(`BUTTON`);
        expect(open?.textContent).toContain(`Open its chat`);
        expect(open?.querySelector(`[data-icon="arrow-up-right"]`)).not.toBeNull();
    });

    // A failing check is the one verdict worth the folded line; the common "not verified" waits in the opened foot.
    it(`says a failing check on the folded line, and every verdict in words once opened, never as a pill`, async () => {
        const checked = childReportPrompt({ child: `sub-x7`, title: `Port the parser`, failed: false, report: `done`, verification: { state: `failing`, check: `pnpm test` } });
        expect(headOf(mount(rowOf(checked)))).toContain(`Check failing`);
        const unproven = mount(rowOf(childReportPrompt({ child: `sub-x7`, title: `Port the parser`, failed: false, report: `done`, verification: { state: `unproven` } })));
        expect(headOf(unproven)).not.toContain(`Not verified`);
        await openLine(unproven);
        expect(spaced(unproven.querySelector(`[data-notice-arrival-foot]`))).toContain(`Not verified`);
        expect(unproven.querySelector(`.ui-tag`)).toBeNull();
    });

    // A plain finish is the green tick; the word stays for a screen reader, and a failure still says it out loud.
    it(`says "finished" only to a screen reader, and "failed" to everyone`, () => {
        const finished = childReportPrompt({ child: `sub-x7`, title: `Port the parser`, failed: false, report: `done`, verification: undefined });
        const said = (prompt: string): Element | undefined =>
            [...mount(rowOf(prompt)).querySelectorAll(`[data-notice-arrival-line] span`)].find((span) => /^(finished|failed)$/u.test(span.textContent?.trim() ?? ``));
        expect(said(finished)?.classList.contains(`sr-only`)).toBe(true);
        expect(said(REPORT)?.classList.contains(`sr-only`)).toBe(false);
    });

    // A fleet that reported back to back is one card: its outcomes counted, the name its senders share said once.
    it(`draws reports that arrived back to back as one card, one row per sender`, async () => {
        const slice = (id: number, title: string, failed: boolean): ChatMessage => ({
            id,
            ...agentWordsRow(childReportPrompt({ child: `sub-${id}`, title, failed, machine: `omen`, report: failed ? `2 tests fail` : `Keep: 2x faster`, verification: undefined }))!,
        });
        const rows = [slice(60, `Optimizations slice: A`, false), slice(61, `Optimizations slice: B`, true), slice(62, `Optimizations slice: C`, false)];
        const element = mount(rows[0]!, { noticeTier: `arrival`, arrivals: rows });
        expect(element.querySelector(`[data-notice-arrival]`)?.getAttribute(`data-notice-arrival`)).toBe(`group`);
        expect(headOf(element)).toContain(`Subagent reports Optimizations slice 2 finished 1 failed`);
        const named = [...element.querySelectorAll(`[data-notice-arrival-row] > button`)].map((row) => spaced(row));
        expect(named[0]).toContain(`A Keep: 2x faster`);
        expect(named[1]).toContain(`B 2 tests fail`);
        // Where each ran is for a reader of its report, not for every row.
        expect(named[0]).not.toContain(`omen`);
        element.querySelectorAll<HTMLButtonElement>(`[data-notice-arrival-row] > button`)[1]!.click();
        await nextTick();
        expect(element.querySelector(`[data-notice-arrival-row] [data-markdown]`)?.textContent).toBe(`2 tests fail`);
        expect(spaced(element.querySelector(`[data-notice-arrival-row] .chat-arrival-meta`))).toContain(`omen`);
    });
});

// 2026-12-22: a contact's task and its follow-ups stood in the owner's own bubble, closing on a line written for the agent.
describe(`another sandbox's words`, () => {
    const lab = { label: `research-desk`, address: `lab.example.com` };
    const TASK = sandboxTaskPrompt({ ...lab, task: `Summarise **last week's** delays.\n\n- by carrier`, hops: 0, replyTo: `research-desk` });
    const rowOf = (prompt: string): ChatMessage => ({ id: 12, ...asSandboxWords({ role: `user`, text: prompt, messageId: `m1`, rewindIndex: 4 }) });
    const arrivalOf = (element: HTMLElement): HTMLElement => element.querySelector<HTMLElement>(`[data-notice-arrival-line]`)!;
    const footOf = async (element: HTMLElement): Promise<HTMLElement> => {
        arrivalOf(element).click();
        await nextTick();
        return element.querySelector<HTMLElement>(`[data-notice-arrival-foot]`)!;
    };

    // Who this sandbox keeps as a contact, as its read last answered: what those words are linked by.
    const keeps = (contacts: readonly S2sContact[]): void => void queryClient.setQueryData(S2S_CONTACTS.of(), contacts);
    afterEach(() => {
        queryClient.removeQueries({ queryKey: S2S_CONTACTS.of() });
    });

    it(`draws a task as one signed line, never as the owner's bubble or a prompt they could edit`, () => {
        pane.streaming = false;
        const element = mount(rowOf(TASK));
        expect(element.querySelector(`.chat-prompt`)).toBeNull();
        expect(element.querySelector(`button[aria-label="Edit this message"]`)).toBeNull();
        expect(spaced(arrivalOf(element))).toContain(`Task from sandbox research-desk`);
        expect(element.querySelector(`[data-notice-sandbox-face]`)?.getAttribute(`aria-label`)).toBe(`research-desk`);
        // The preview beside the name, and the same words under it where the column has no room there.
        expect(element.querySelector(`[data-notice-gist]`)?.textContent).toBe(`Summarise last week's delays.`);
        expect(element.querySelector(`[data-notice-gist-under]`)?.textContent).toBe(`Summarise last week's delays.`);
    });

    it(`says a follow-up and a queued note as messages`, () => {
        const note = sandboxNotePrompt({ sandbox: `ada-laptop`, person: `ada@example.com`, text: `Use these.`, files: 0, thread: `t1`, message: `m2` });
        expect(spaced(arrivalOf(mount(rowOf(sandboxFollowUpPrompt(lab, `Carry on.`)))))).toContain(`Message from sandbox research-desk`);
        expect(spaced(arrivalOf(mount(rowOf(note))))).toContain(`Message from sandbox ada-laptop`);
    });

    it(`opens to what the sandbox said, without the lines written for the agent, over where it came from`, async () => {
        const element = mount(rowOf(TASK));
        const foot = await footOf(element);
        expect(element.querySelector(`[data-markdown]`)?.textContent).toBe(`Summarise **last week's** delays.\n\n- by carrier`);
        expect(element.querySelector(`[data-notice-gist-under]`)).toBeNull();
        expect(element.textContent).not.toContain(`a sandbox this one keeps as a contact`);
        expect(element.textContent).not.toContain(`Files go back by message`);
        expect(spaced(foot)).toBe(`lab.example.com`);
        // Its conversation is that sandbox's: there is no chat here to open.
        expect(element.querySelector(`[data-notice-open-chat]`)).toBeNull();
    });

    it(`leads to the contact on the Messages page while it is one`, async () => {
        keeps([unstubbed<S2sContact>(`contact`, { id: `c-lab`, name: `Research`, address: `lab.example.com`, host: `lab.example.com`, fingerprint: `ab12`, scope: { kind: `sandbox` } })]);
        const linked = (foot: HTMLElement): string | undefined => foot.querySelector(`a[data-notice-open-contact]`)?.textContent?.trim();
        expect(linked(await footOf(mount(rowOf(TASK))))).toBe(`Open in Messages`);
        app?.unmount();
        keeps([]);
        expect(linked(await footOf(mount(rowOf(TASK))))).toBeUndefined();
    });

    it(`says files sent alone by their count, and nothing about a report`, async () => {
        const files = sandboxNotePrompt({ sandbox: `ada-laptop`, person: `ada@example.com`, text: ``, files: 2, thread: `t1`, message: `m2` });
        const element = mount(rowOf(files));
        expect(element.querySelector(`[data-notice-gist]`)?.textContent).toBe(`2 files`);
        const foot = await footOf(element);
        expect(spaced(foot)).toBe(`for ada@example.com 2 files`);
        expect(element.textContent).not.toContain(`It ended without a report.`);
        expect(element.textContent).not.toContain(`(no words)`);
    });
});

// A job's row is written once, at its start; how it is doing after that is read live off the card.
describe(`background jobs`, () => {
    const jobRow = (): ChatMessage => ({
        id: 7,
        role: `notice`,
        text: `Background job: Run the web e2e suite`,
        backgroundJob: { id: `job-1`, label: `Run the web e2e suite`, command: `pnpm -C web e2e --project=chromium`, startedAt: Date.now() - 65_000 },
    });

    const live = (over: Partial<AgentJob> = {}): AgentJob => ({
        id: `job-1`,
        label: `Run the web e2e suite`,
        session: `agent-1`,
        startedAt: Date.now() - 65_000,
        ...over,
    });

    const icons = (element: HTMLElement): (string | null)[] => [...element.querySelectorAll(`i`)].map((icon) => icon.getAttribute(`data-icon`));

    // An ended job stands folded on the spine while tool calls are hidden; a press opens it back into its row.
    const band = (element: HTMLElement): HTMLButtonElement | null => element.querySelector<HTMLButtonElement>(`button.chat-spine-wash`);
    const opened = async (element: HTMLElement): Promise<HTMLElement> => {
        band(element)!.click();
        await nextTick();
        return element;
    };

    afterEach(() => {
        useToolCalls().showToolCalls.value = false;
        adoptSandboxMode(`hands-on`);
    });

    it(`names the job by the agent's words, not its command, and says it is running and for how long`, () => {
        roster.jobs = [live()];
        const element = mount(jobRow());
        expect(element.textContent).toContain(`Run the web e2e suite`);
        expect(element.textContent).toContain(`Running in the background · 1m 5s`);
        expect(element.textContent).not.toContain(`pnpm`);
        expect(icons(element)).toContain(`spinner`);
        expect(icons(element)).not.toContain(`info-circle`);
    });

    it(`keeps counting while the job runs`, async () => {
        roster.jobs = [live()];
        const element = mount(jobRow());
        jest.advanceTimersByTime(60_000);
        await nextTick();
        expect(element.textContent).toContain(`2m 5s`);
    });

    it(`says how a job ended once the card reports it, weighting a failure`, async () => {
        roster.jobs = [live({ endedAt: Date.now() - 13_000, exitCode: 0 })];
        const finished = await opened(mount(jobRow()));
        expect(finished.textContent).toContain(`Finished in 52s`);
        expect(icons(finished)).toContain(`check`);

        app?.unmount();
        app = undefined;
        roster.jobs = [live({ endedAt: Date.now() - 24_000, exitCode: 2 })];
        const failed = await opened(mount(jobRow()));
        expect(failed.textContent).toContain(`Failed (exit 2) after 41s`);
        expect(failed.querySelector(`.text-danger`)).not.toBeNull();
    });

    // A daemon restart forgets a job's live state; the row then claims nothing about how it went.
    it(`claims no outcome for a job the card no longer knows`, async () => {
        const element = await opened(mount(jobRow()));
        expect(element.textContent).toContain(`Background job · started`);
        expect(element.textContent).not.toContain(`Running`);
        expect(icons(element)).not.toContain(`spinner`);
    });

    it(`keeps the command one press away`, async () => {
        roster.jobs = [live()];
        const element = mount(jobRow());
        element.querySelector<HTMLButtonElement>(`button[aria-expanded="false"]`)!.click();
        await nextTick();
        expect(element.textContent).toContain(`pnpm -C web e2e --project=chromium`);
    });

    // Over, a job is a step the agent took, folded as the call that started it is; only its drawing changes.
    it(`folds an ended job onto the spine while tool calls are hidden, and opens it back on a press`, async () => {
        roster.jobs = [live({ endedAt: Date.now() - 13_000, exitCode: 0 })];
        const row = jobRow();
        const element = mount(row);
        expect(band(element)).not.toBeNull();
        expect(element.textContent).not.toContain(`Finished`);
        expect(element.querySelector(`.chat-spine-shut`)).not.toBeNull();

        await opened(element);
        expect(band(element)).toBeNull();
        expect(element.textContent).toContain(`Finished in 52s`);
        element.querySelector<HTMLButtonElement>(`button[aria-label="Fold the background job"]`)!.click();
        await nextTick();
        expect(band(element)).not.toBeNull();
        expect(row.backgroundJob?.label).toBe(`Run the web e2e suite`);
    });

    it(`tints the band of a job that failed`, () => {
        roster.jobs = [live({ endedAt: Date.now() - 24_000, exitCode: 2 })];
        expect(band(mount(jobRow()))?.classList.contains(`chat-spine-wash-failed`)).toBe(true);
    });

    it(`keeps a running job a row, and every job a row once tool calls are shown`, () => {
        roster.jobs = [live()];
        expect(band(mount(jobRow()))).toBeNull();

        app?.unmount();
        app = undefined;
        useToolCalls().showToolCalls.value = true;
        roster.jobs = [live({ endedAt: Date.now() - 13_000, exitCode: 0 })];
        const element = mount(jobRow());
        expect(band(element)).toBeNull();
        expect(element.textContent).toContain(`Finished in 52s`);
    });

    // A maker is told what the job does, never the shell line, when the agent gave no words of its own.
    it(`says a bare command as the act it is to a maker, and a failure without its exit code`, () => {
        adoptSandboxMode(`hands-off`);
        useToolCalls().showToolCalls.value = true;
        roster.jobs = [live({ endedAt: Date.now() - 24_000, exitCode: 143 })];
        const command = `cd /work && pnpm --filter web test`;
        const element = mount({ ...jobRow(), backgroundJob: { id: `job-1`, label: command, command, startedAt: Date.now() - 65_000 } });
        expect(element.textContent).toContain(`Running checks`);
        expect(element.textContent).not.toContain(`pnpm`);
        expect(element.textContent).toContain(`Ran into a problem after 41s`);
        expect(element.textContent).not.toContain(`143`);

        app?.unmount();
        app = undefined;
        expect(mount(jobRow()).textContent).toContain(`Run the web e2e suite`);
    });
});

// A watch is the one thing in a conversation that acts while nobody is looking: it is armed inside one turn and fires
// into another, hours later. Both moments are rows nobody typed, and drawing either as a user bubble credits the
// reader with words the daemon wrote — which the edit pencil would then offer to rewind the conversation to.
describe(`condition watches`, () => {
    const WAKE = watchWakePrompt({
        outcome: `met`,
        id: `watch-2`,
        note: `CI run 316 on intentic/intentic`,
        elapsed: `43m`,
        command: `gh run view 316 --json status`,
        exitCode: 0,
        output: `completed success`,
    });

    // As the daemon's own readers build it (sandbox-contract/watch-wake.ts), rather than transcribed: a row hand-built
    // here would keep passing after the composer changed under it.
    const wakeRow = (prompt: string = WAKE): ChatMessage => ({ id: 9, ...watchWakeRow(prompt)! });

    const armedRow = (): ChatMessage => ({
        id: 8,
        role: `notice`,
        text: `Watching for CI run 316 on intentic/intentic, checked every 60s.`,
        noticeWait: `watch`,
        noticeWaitId: `watch-2`,
        noticeAction: `watchStop`,
    });

    const armed = (over: Partial<AgentWatch> = {}): AgentWatch => ({
        id: `watch-2`,
        note: `CI run 316 on intentic/intentic`,
        intervalSeconds: 60,
        deadlineAt: Date.now() + 90 * 60_000,
        ...over,
    });

    it(`draws a wake as a card naming what was watched, never as a prompt the user could edit`, () => {
        const element = mount(wakeRow());
        expect(element.querySelector(`.chat-prompt`)).toBeNull();
        expect(element.querySelector(`button[aria-label="Edit this message"]`)).toBeNull();
        expect(spaced(element.querySelector(`[data-notice-arrival-line]`))).toContain(`Watch CI run 316 on intentic/intentic fired after 43m`);
    });

    // The board marks a watch with `eye` (AgentsView's Stop watching command); one conversation's watch reading as two
    // different things in two places is how a reader stops connecting them.
    it(`marks a settled wake with the board's own watch glyph`, () => {
        const icons = [...mount(wakeRow()).querySelectorAll(`i`)].map((icon) => icon.getAttribute(`data-icon`));
        expect(icons).toContain(`eye`);
        expect(icons).not.toContain(`info-circle`);
    });

    it(`keeps the check out of the reading column, one press away, with what was actually sent`, async () => {
        const element = mount(wakeRow());
        expect(element.querySelector(`pre`)).toBeNull();

        // The line itself is the press: no button row under it.
        element.querySelector<HTMLButtonElement>(`[data-notice-arrival-line]`)!.click();
        await nextTick();

        // Verbatim, not a summary: the exit code and the check's own tail are the evidence for a line nobody typed.
        expect(element.querySelector(`pre`)?.textContent).toBe(WAKE);
        expect(element.querySelector(`pre`)?.textContent).toContain(`Last exit code: 0`);
    });

    // The one ending that calls for a different next step, so it is the one that carries weight rather than reading as
    // the good news beside it.
    it(`weights a watch that gave up differently from one that fired`, () => {
        const gaveUp = watchWakePrompt({
            outcome: `timeout`,
            id: `watch-2`,
            note: `the deploy`,
            elapsed: `2h`,
            command: `curl -sf https://example.test/health`,
            exitCode: 22,
            output: ``,
        });
        expect(mount(wakeRow(gaveUp)).querySelector(`.text-warning`)).not.toBeNull();
        expect(mount(wakeRow()).querySelector(`.text-warning`)).toBeNull();
    });

    it(`counts an armed watch down to its deadline, so the row says when the chat next moves`, () => {
        roster.watches = [armed()];
        const element = mount(armedRow());
        expect(element.querySelector(`i[data-spin]`)).not.toBeNull();
        expect(element.textContent).toContain(`1h 30m`);
    });

    // Without the row's own id every armed watch settles when any one of them does, and a chat still parked on a
    // deploy would read as finished.
    it(`settles a row whose own watch is gone, while another stays armed`, () => {
        roster.watches = [armed({ id: `watch-7`, note: `the deploy` })];
        const element = mount(armedRow());
        expect(element.querySelector(`i[data-spin]`)).toBeNull();
        expect(element.textContent).toContain(`Watching for CI run 316 on intentic/intentic, checked every 60s.`);
        expect(element.textContent).not.toContain(`Stop watching`);
    });

    it(`disarms the one watch the row names, leaving the conversation's others alone`, () => {
        roster.watches = [armed(), armed({ id: `watch-7`, note: `the deploy` })];
        const element = mount(armedRow());

        [...element.querySelectorAll(`button`)].find((button) => button.textContent === `Stop watching`)!.click();

        expect(stopWatching).toHaveBeenCalledWith(`agent-1`, `watch-2`);
    });

    it(`says a stop that disarmed nothing, with the daemon's reason, rather than reading it as done`, async () => {
        roster.watches = [armed()];
        stopWatching.mockImplementationOnce(async () => ({ stopped: false, stopReason: `that watch has already fired or was stopped` }));
        const element = mount(armedRow());

        [...element.querySelectorAll(`button`)].find((button) => button.textContent === `Stop watching`)!.click();
        await flushed();

        expect(element.querySelector(`[role="alert"]`)?.textContent).toContain(`that watch has already fired or was stopped`);
    });

    it(`says why a stop the daemon refused didn't take, since the watch keeps waking the agent`, async () => {
        roster.watches = [armed()];
        stopWatching.mockImplementationOnce(async () => {
            throw new Error(`The watch registry is read-only.`);
        });
        const element = mount(armedRow());

        [...element.querySelectorAll(`button`)].find((button) => button.textContent === `Stop watching`)!.click();
        // The refusal settles, then the row redraws with it.
        await flushed();

        expect(element.querySelector(`[role="alert"]`)?.textContent).toBe(`The watch registry is read-only.`);
    });

    it(`offers no stop on a wake, which has already happened`, () => {
        expect(mount(wakeRow()).textContent).not.toContain(`Stop watching`);
    });
});

// Low memory is a warning, not a wall: the daemon lets the next send through. The row says what was short in ONE line,
// and the press stands where the held words are: under a kept turn's message here, or under the held message itself
// at the transcript's foot (ChatHeldMessages), where a queued one waits.
describe(`a low-memory hold`, () => {
    const hold = (noticeAction: `sendAnyway` | `sandboxMemory` = `sendAnyway`): ChatMessage => ({
        id: 21,
        role: `notice`,
        text: `Sandbox memory is low: 9.5 GiB of 10.0 GiB used. Your message is held: send it again to start anyway.`,
        noticeAction,
    });
    // A turn the sandbox kept: its message stays above the row, and nothing waits in the queue for it.
    const opener: ChatMessage = { id: 20, role: `user`, text: `The CI pipeline failed. Investigate and fix it.`, run: `run-1` };
    const kept = (noticeAction: `sendAnyway` | `sandboxMemory` = `sandboxMemory`): ChatMessage => ({
        ...hold(noticeAction),
        sandboxHeld: true,
        run: `run-1`,
    });
    const buttons = (element: HTMLElement): HTMLButtonElement[] => [...element.querySelectorAll<HTMLButtonElement>(`button`)];
    const sendAnyway = (element: HTMLElement): HTMLButtonElement | undefined =>
        buttons(element).find((button) => button.textContent?.trim() === `Send anyway`);
    // By its lead words, so a withdrawal cannot pass on a changed size alone.
    const raise = (element: HTMLElement): HTMLButtonElement | undefined =>
        buttons(element).find((button) => button.textContent?.trim().startsWith(`Raise to`) === true);
    // The row's one line, its parts apart as the gap draws them.
    const line = (element: HTMLElement): string =>
        [...(element.querySelector(`[role="status"]`)?.children ?? [])].map((part) => part.textContent?.trim() ?? ``).join(` `);
    const remount = (row: ChatMessage): HTMLElement => {
        app?.unmount();
        document.body.innerHTML = ``;
        return mount(row);
    };

    beforeEach(() => {
        pane.streaming = false;
        pane.queued = [];
        queueHold.paused = undefined;
        selfEngine.value = ROOMY_ENGINE;
    });

    // The held message's own line says all of it, at the foot; a second copy here is the three-part notice this replaced.
    it(`leaves a live hold's row to the held message's own line, while the queue holds its words`, () => {
        const row = hold(`sandboxMemory`);
        pane.messages = [row];
        pane.queued = [{ id: `held`, text: `fix the flaky test` }];
        queueHold.paused = `refused`;
        const element = mount(row);

        expect(element.textContent?.trim()).toBe(``);
        expect(sendAnyway(element)).toBeUndefined();
        expect(raise(element)).toBeUndefined();
    });

    it(`sends a turn the sandbox kept on one press, under its message, with no raise on a hold that named no ceiling`, () => {
        const row = kept(`sendAnyway`);
        pane.messages = [opener, row];
        const element = mount(row);

        expect(line(element)).toBe(`Not sent · Low memory`);
        expect(raise(element)).toBeUndefined();
        sendAnyway(element)!.click();

        expect(resendKept).toHaveBeenCalledWith({ text: opener.text, attachments: [] });
        expect(resume).not.toHaveBeenCalled();
    });

    // Another sandbox's words are drawn as a notice, whose own text only says that they came.
    it(`sends another sandbox's words themselves again, not the line that stands for them`, () => {
        const task = sandboxTaskPrompt({ label: `research-desk`, address: `lab.example.com`, task: `Cut the film.`, hops: 0 });
        const row = kept(`sendAnyway`);
        pane.messages = [{ ...asSandboxWords({ role: `user`, text: task }), id: opener.id, run: row.run }, row];
        sendAnyway(mount(row))!.click();

        expect(resendKept).toHaveBeenCalledWith({ text: task, attachments: [] });
    });

    // The bug this exists for: a fix press the sandbox started was turned away, and with no composer ever holding its
    // prompt the press never showed. The sandbox keeps those words, so the press stands with nothing queued here.
    it(`offers the send beside the raise on a kept turn whose hold named a ceiling, and asks the sandbox to run it`, () => {
        const row = kept();
        pane.messages = [opener, row];
        const element = mount(row);

        // 16 GiB now plus the component's 4 GiB step, well under this engine's 64.
        expect(raise(element)?.textContent?.trim()).toBe(`Raise to 20 GiB`);
        sendAnyway(element)!.click();

        expect(resendKept).toHaveBeenCalledWith({ text: opener.text, attachments: [] });
        expect(resume).not.toHaveBeenCalled();
    });

    // The WSL guest's 19.53 GiB engine derives exactly the 16 this box has; the raise reaches into its reserve.
    it(`offers a raise past the derived share, up to the engine's own size`, () => {
        selfEngine.value = { memoryBytes: 20479632 * 1024, cpus: 16 };
        const row = kept();
        pane.messages = [opener, row];
        const element = mount(row);

        expect(raise(element)?.textContent?.trim()).toBe(`Raise to 19 GiB`);
    });

    it(`withdraws the raise, and keeps the send, once the cap already reaches the engine's size`, () => {
        selfEngine.value = { memoryBytes: 16.5 * 1024 ** 3, cpus: 16 };
        const row = kept();
        pane.messages = [opener, row];
        const element = mount(row);

        expect(raise(element)).toBeUndefined();
        expect(sendAnyway(element)?.textContent?.trim()).toBe(`Send anyway`);
    });

    // The raise promises the message waits through the restart: false once it has gone, and a restart kills a live turn.
    it(`settles into one past-tense line once the conversation has moved past the warning`, () => {
        const row = hold(`sandboxMemory`);
        pane.messages = [row, { id: 22, role: `user`, text: `fix the flaky test` }];
        pane.queued = [{ id: `held`, text: `fix the flaky test` }];
        queueHold.paused = `refused`;
        const element = mount(row);

        expect(element.textContent?.trim()).toBe(`Your message was held: sandbox memory was low`);
        expect(sendAnyway(element)).toBeUndefined();
        expect(raise(element)).toBeUndefined();
    });

    // The reported bug: picking an account under a kept turn draws this window's own "switched" divider below it, and the
    // press went with it, just when the person wanted the turn sent again on the new account.
    it(`keeps a kept turn's press under this window's own notices, which say nothing ran since`, () => {
        const row = kept(`sendAnyway`);
        const divider: ChatMessage = {
            id: 22,
            role: `notice`,
            text: `Switched to Claude: your next message starts a fresh session with the conversation so far carried over.`,
            local: true,
        };
        pane.messages = [opener, row, divider];
        const element = mount(row);

        sendAnyway(element)!.click();
        expect(resendKept).toHaveBeenCalledWith({ text: opener.text, attachments: [] });
    });

    // 2026-10-17: a kept turn on an account spent until 05:00 offered only Send anyway, which the allowance could only
    // refuse. The solid press books it to run again at the reopen (a Continue booked for later); Send anyway stays, quiet.
    it(`books a kept turn for the reopen of a spent account, Send anyway stepping back to a quiet press`, () => {
        const reopensAt = Math.round(Date.now() / 1000) + 8 * 60 * 60;
        pane.spentReopensAt = reopensAt;
        const row = kept(`sendAnyway`);
        pane.messages = [opener, row];
        const element = mount(row);

        const atReopen = buttons(element).find((button) => button.textContent?.trim().startsWith(`Send at`) === true);
        expect(atReopen?.textContent?.trim()).toMatch(/^Send at \S/u);
        expect(sendAnyway(element)?.textContent?.trim()).toBe(`Send anyway`);
        atReopen!.click();
        expect(scheduleContinue).toHaveBeenCalledWith({ sendAt: reopensAt * 1000, sendAtReopen: true });
        expect(resendKept).not.toHaveBeenCalled();
    });

    it(`says a kept turn was held, once it is no longer waiting`, () => {
        const row = kept();
        pane.messages = [opener, row, { id: 22, role: `assistant`, text: `Looking at the failing job.` }];
        const element = mount(row);

        expect(element.textContent?.trim()).toBe(`This turn was held: sandbox memory was low`);
        expect(sendAnyway(element)).toBeUndefined();
    });

    it(`offers to send again a turn the sandbox kept past a refusal no raise would clear`, () => {
        const withFile: ChatMessage = { id: 20, role: `user`, text: `Carry the parser fix`, attachments: [`notes/plan.md`], run: `run-2` };
        const row: ChatMessage = {
            id: 21,
            role: `notice`,
            text: `Claude sign-in was revoked. Nothing has run yet: the message above is kept here to send again once that is sorted.`,
            noticeAction: `sendAgain`,
            sandboxHeld: true,
            run: `run-2`,
        };
        pane.messages = [withFile, row];
        const element = mount(row);

        expect(sendAnyway(element)).toBeUndefined();
        expect(element.textContent).toContain(`Claude sign-in was revoked.`);
        buttons(element)
            .find((button) => button.textContent?.trim() === `Send again`)!
            .click();

        expect(resendKept).toHaveBeenCalledWith({ text: withFile.text, attachments: [{ name: `plan.md`, path: `notes/plan.md` }] });
    });

    // 2026-12-19: two subagent reports a dry Anthropic key turned away offered "Send again", which went back to the key,
    // while Opus 5.5 was ready on the owner's Claude sign-ins.
    it(`sends a turn its API key turned away on the sign-in the key is filed under, and says so`, () => {
        // The window's own readings (sameModelElsewhere.ts): the key filed under Claude, a Claude sign-in with room.
        const before = { providers: providerAccounts.value, endpoints: endpointProviders.value, models: providerModels.value, endpointsLoaded: endpointsLoaded.value, accountsLoaded: accountsLoaded.value };
        endpointProviders.value = [{ id: `endpoint/anthropic`, label: `Anthropic`, kind: `endpoint`, beside: `claude` }];
        endpointsLoaded.value = true;
        accountsLoaded.value = true;
        const room = { id: `plan`, gates: `all` as const, windows: [{ id: `plan:7d`, periodSeconds: 604_800, utilization: 40, resetsAt: Math.floor(Date.now() / 1_000) + 86_400, gates: `all` as const }] };
        providerAccounts.value = { ...before.providers, claude: [{ id: `max`, label: `Claude Max`, connectedAt: 0, usage: { measuredAt: Date.now(), groups: [room] } }] };
        providerModels.value = { ...before.models, claude: [{ value: `claude-opus-5-5`, label: `Claude Opus 5.5` }] };
        pane.provider = `endpoint/anthropic`;
        const report: ChatMessage = { id: 30, role: `user`, text: `The subagent finished: 3 files changed.`, run: `run-3` };
        const row: ChatMessage = {
            id: 31,
            role: `notice`,
            text: `The API key this chat runs on has no credit left. Nothing ran; the message above is kept to send again.`,
            noticeAction: `sendAgain`,
            sandboxHeld: true,
            noticeCode: { code: `kept`, params: { error: `key-refused` } },
            run: `run-3`,
        };
        pane.messages = [report, row];
        const element = mount(row);

        buttons(element)
            .find((button) => button.textContent?.trim() === `Send again on Claude Code`)!
            .click();

        expect(selectionApply).toHaveBeenCalledWith({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-opus-5-5` } });
        expect(resendKept).toHaveBeenCalledWith({ text: report.text, attachments: [] });
        providerAccounts.value = before.providers;
        endpointProviders.value = before.endpoints;
        providerModels.value = before.models;
        endpointsLoaded.value = before.endpointsLoaded;
        accountsLoaded.value = before.accountsLoaded;
    });

    it(`withdraws both presses with nothing held to send, or a turn already running`, () => {
        const row = hold(`sandboxMemory`);
        pane.messages = [row];
        const empty = mount(row);
        expect(sendAnyway(empty)).toBeUndefined();
        expect(raise(empty)).toBeUndefined();
        expect(empty.textContent?.trim()).toBe(`Your message was held: sandbox memory was low`);

        const keptRow = kept();
        pane.messages = [opener, keptRow];
        pane.streaming = true;
        const running = remount(keptRow);
        expect(sendAnyway(running)).toBeUndefined();
        expect(raise(running)).toBeUndefined();
    });

    // A turn the trial stopped after it had already edited files holds nothing to resend, and every other pick is the same
    // spent trial: its one line is that, its press connecting a model of the reader's own, standing down while a turn runs.
    it(`offers connecting a model, not a resend, under a turn the free trial stopped partway`, () => {
        const row: ChatMessage = {
            id: 23,
            role: `notice`,
            text: `Free trial used up for today. The run stopped partway. The changes it made so far are kept: continue with another model to pick up from here.`,
            noticeAction: `switchModel`,
            noticeCode: { code: `stoppedPartway`, params: { message: `Free trial used up for today.`, error: `trial-exhausted`, own: true, switchModel: true } },
        };
        pane.messages = [opener, row];
        const idle = mount(row);
        expect(idle.querySelector(`[data-notice-connect-model]`)?.textContent?.trim()).toBe(`Connect a model`);
        expect(idle.textContent).not.toContain(`Send again`);
        expect(idle.textContent).not.toContain(`Stopped partway`);

        pane.streaming = true;
        expect(buttons(remount(row))).toEqual([]);
    });
});

// The sandbox writes its notices in English with a code beside them (sandbox-notice.ts); the row draws the code in the
// reader's language and words, and a row without one as it was written.
describe(`a sandbox notice with a code`, () => {
    const held: ChatMessage = {
        id: 21,
        role: `notice`,
        text: `Finished: ready to land from this agent's review.`,
        noticeCode: { code: `landHeld` },
    };

    afterEach(async () => {
        adoptSandboxMode(`hands-on`);
        await setLocale(`en`);
    });

    it(`draws it in the reader's language, and in a maker's words`, async () => {
        expect(mount(held).textContent).toContain(`Finished: ready to land from this agent's review.`);
        app?.unmount();

        await setLocale(`pl`);
        expect(mount(held).textContent).toContain(`Gotowe: do scalenia z przeglądu tego agenta.`);
        app?.unmount();

        adoptSandboxMode(`hands-off`);
        expect(mount(held).textContent).toContain(`Gotowe: szkic czeka na przyjęcie, gdy go obejrzysz.`);
    });

    // An older sandbox sends no code, and a newer one may send a code this app has never heard of.
    it(`draws a row with no code, or an unknown one, as the sandbox wrote it`, async () => {
        await setLocale(`pl`);
        const { noticeCode: _none, ...uncoded } = held;
        expect(mount(uncoded).textContent).toContain(held.text);
        app?.unmount();
        expect(mount({ ...held, noticeCode: { code: `somethingNewer` } }).textContent).toContain(held.text);
    });
});

// A provider's failure says what happened in one line of this build's own, and everything it said is a press away
// (failureView.ts), whichever path it came by.
describe(`a provider's failure`, () => {
    // The Claude CLI's safeguard flag as a sandbox in use wrote it into a transcript.
    const SAID = [
        `API Error: Opus 5.5's safeguards flagged this session (https://www.anthropic.com/legal/aup). You may be seeing this for the first time: Opus 5.5 is more capable and has stronger safeguards as a result, which can sometimes flag non-cybersecurity work. Claude Code can't respond to your last message with Opus 5.5.`,
        `Try rephrasing the request in a new session or change your model.`,
        `Learn more: https://support.claude.com/en/articles/8106465`,
        "Details: `[cyber]`",
        `Request ID: req_011CfmGgktqWtwzpffP3NhAk`,
        `Message ID: msg_011CfmGgmnQdSfvKck2zDhPr`,
    ].join(`\n\n`);
    // As the contract's fold writes it, so the row is the one a live turn and a reopened chat both draw.
    const flagged = (): ChatMessage => ({ id: 31, ...foldTurn([], [{ kind: `error`, code: `safeguard-flagged`, message: SAID }]).at(-1)! });
    const iconsOf = (element: HTMLElement): (string | null)[] => [...element.querySelectorAll(`i`)].map((icon) => icon.getAttribute(`data-icon`));

    it(`draws one line naming what happened, under the warning glyph, with the rest folded away`, () => {
        const element = mount(flagged());
        expect(element.textContent).toContain(`The model's safeguards flagged this turn.`);
        expect(element.textContent).not.toContain(`API Error`);
        expect(element.textContent).not.toContain(`Request ID`);
        expect(element.textContent).not.toContain(`You may be seeing this`);
        expect(iconsOf(element)).toEqual([`exclamation-triangle`, `chevron-down`]);
        expect(element.querySelector(`.text-warning`)).not.toBeNull();
        expect(element.querySelector(`[data-failure-details]`)).toBeNull();
    });

    it(`opens everything it said in place: the prose with its links, the ids to copy, and the help article`, async () => {
        const element = mount(flagged());
        expect(lineOf(element).textContent).toContain(`The model's safeguards flagged this turn.`);
        const card = await cardOf(element);
        const details = card.querySelector(`[data-failure-details]`)!;
        expect(lineOf(element).getAttribute(`aria-expanded`)).toBe(`true`);
        expect(details.textContent).toContain(`You may be seeing this for the first time`);
        expect([...details.querySelectorAll(`dt`)].map((term) => term.textContent)).toEqual([`Category`, `Request ID`, `Message ID`]);
        expect([...details.querySelectorAll(`dd`)].map((value) => value.textContent?.trim())).toEqual([
            `cyber`,
            `req_011CfmGgktqWtwzpffP3NhAk`,
            `msg_011CfmGgmnQdSfvKck2zDhPr`,
        ]);
        expect([...details.querySelectorAll(`a`)].map((link) => link.getAttribute(`href`))).toEqual([
            `https://www.anthropic.com/legal/aup`,
            `https://support.claude.com/en/articles/8106465`,
        ]);
        // One copy per id, and one for the whole of it; a category is a word to read, not to paste.
        expect(details.querySelectorAll(`.copy-stub`)).toHaveLength(2);
        expect(card.querySelectorAll(`.copy-stub`)).toHaveLength(3);
    });

    // A paragraph quoted under the line reads a sentence to a line, never as a block.
    it(`quotes a paragraph a sentence to a line`, async () => {
        const own = `The Claude Code account this conversation runs on cannot serve it: Your organization has disabled Claude subscription access for Claude Code. No other connected Claude Code account can serve right now. Or connect another Claude Code account in Sandbox ▸ Agent.`;
        const element = mount({ id: 38, ...foldTurn([], [{ kind: `error`, code: `claude-not-entitled`, message: own, own: true, held: { ran: false } }]).at(-1)! });
        expect(lineOf(element).textContent).toContain(
            `The Claude Code account this conversation runs on cannot serve it: Your organization has disabled Claude subscription access for Claude Code.`,
        );
        expect(lineOf(element).textContent).not.toContain(`No other connected`);
        const quote = (await cardOf(element)).querySelector(`[data-failure-details] p`)?.textContent ?? ``;
        expect(quote.split(`\n`)).toEqual([
            `The Claude Code account this conversation runs on cannot serve it: Your organization has disabled Claude subscription access for Claude Code.`,
            `No other connected Claude Code account can serve right now.`,
            `Or connect another Claude Code account in Sandbox ▸ Agent.`,
        ]);
    });

    // However short, a provider's words are not the line: how long they ran never decided what the reader sees. Only the
    // sandbox's own sentence is drawn whole, with nothing behind it.
    it(`keeps a short provider's words behind the press too, and draws the sandbox's own sentence whole`, () => {
        const short = mount({ id: 32, ...foldTurn([], [{ kind: `error`, code: `safeguard-flagged`, message: `Flagged.` }]).at(-1)! });
        expect([short.textContent?.includes(`Flagged.`), lineOf(short) !== null]).toEqual([false, true]);
        expect(iconsOf(short)).toEqual([`exclamation-triangle`, `chevron-down`]);
        app?.unmount();
        const own = `The free trial has ended. Connect your own plan to keep going.`;
        const worded = mount({ id: 35, ...foldTurn([], [{ kind: `error`, code: `trial-unavailable`, message: own, own: true }]).at(-1)! });
        expect([worded.textContent?.includes(own), worded.querySelector(`button[aria-expanded]`)]).toEqual([true, null]);
    });

    // A failure nobody named is drawn as one, in what its words say; only words that say nothing are the unclassified
    // kind, the words behind the press (2026-10-21: every one was drawn as unrecognized, its words hidden).
    it(`draws a failure nothing coded in what its words say, and as unclassified only where they say nothing`, () => {
        const said = mount({ id: 36, ...foldTurn([], [{ kind: `error`, message: `stdout maxBuffer length exceeded` }]).at(-1)! });
        expect(said.textContent).toContain(`stdout maxBuffer length exceeded`);
        expect(iconsOf(said)).toContain(`exclamation-triangle`);
        app?.unmount();
        const element = mount({ id: 37, ...foldTurn([], [{ kind: `error`, message: `API Error: 500 {"type":"error"}` }]).at(-1)! });
        expect(element.textContent).toContain(`The agent stopped on an error this app does not recognize.`);
        expect(element.textContent).not.toContain(`API Error`);
    });

    // A sandbox older than its failure codes wrote the provider's words alone: a failure by their marks, said for what it is.
    it(`reads a row with no code by its marks, and names a safeguard flag as one`, () => {
        const element = mount({ id: 33, role: `notice`, text: SAID });
        expect(element.textContent).toContain(`The model's safeguards flagged this turn.`);
        expect(lineOf(element)).not.toBeNull();
    });

    // What only happened to the turn's machinery has no outcome to colour: a bead on the edge, no glyph to decode.
    it(`draws a bead, not a glyph, for a notice that is not a failure`, () => {
        const element = mount({ id: 34, role: `notice`, text: `Plan approved.`, noticeCode: { code: `planApproved` } });
        expect(iconsOf(element)).toEqual([]);
        expect(element.querySelector(`[data-notice-bead]`)).not.toBeNull();
    });
});

describe(`a runtime extension's notice`, () => {
    // As the contract's fold writes it, so the row here is the one a live turn and a reopened chat both draw.
    const noticeRow = (level: `info` | `warning` | `error`, source?: string): ChatMessage => {
        const row = foldTurn([], [{ kind: `agent_notice`, level, text: `Command blocked\nby the guard`, ...(source === undefined ? {} : { source }) }]).at(-1)!;
        return { id: 12, ...row };
    };
    const iconsOf = (element: HTMLElement): (string | null)[] => [...element.querySelectorAll(`i`)].map((icon) => icon.getAttribute(`data-icon`));

    it(`draws a warning in the warning colour with its glyph, naming the extension that said it`, () => {
        const element = mount(noticeRow(`warning`, `guard-ext`));
        const line = element.querySelector(`[data-agent-notice]`);
        expect(line?.getAttribute(`data-agent-notice`)).toBe(`warning`);
        expect(line?.querySelector(`.text-warning`)).not.toBeNull();
        expect(iconsOf(element)).toEqual([`exclamation-triangle`]);
        expect(line?.querySelector(`[data-notice-words]`)?.textContent?.trim()).toBe(`Command blocked\nby the guard`);
        expect(line?.querySelector(`[data-notice-context]`)?.textContent?.trim()).toBe(`guard-ext`);
    });

    it(`keeps an info line as muted as any other notice, and an error in the danger colour`, () => {
        const info = mount(noticeRow(`info`)).querySelector(`[data-agent-notice]`);
        expect(info?.querySelector(`[data-notice-words]`)?.classList.contains(`text-muted`)).toBe(true);
        expect(info?.querySelector(`[data-notice-words]`)?.textContent?.trim()).toBe(`Command blocked\nby the guard`);
        expect(mount(noticeRow(`error`)).querySelector(`[data-agent-notice] .text-danger`)).not.toBeNull();
    });

    // The repositories' end-of-turn checks: a line that names itself, with what the agent was told one press away.
    it(`draws the end-of-turn checks as their own line, the findings behind a press`, async () => {
        const sent = `"CI push checks" in intentic:\n✗ i18n-keys: A.vue: sandbox.gone is in no catalog`;
        const text = `Checks found problems in this change (CI push checks). Sent to the agent.`;
        const row = foldTurn([], [{ kind: `agent_notice`, level: `info`, source: TURN_CHECKS_SOURCE, text, sent }]).at(-1)!;
        const element = mount({ id: 12, ...row });
        expect(iconsOf(element)).toEqual([`list-check`, `chevron-down`]);
        expect(element.querySelector(`[data-agent-notice]`)?.textContent).not.toContain(`turn checks:`);
        expect(element.querySelector(`pre`)).toBeNull();
        const card = await cardOf(element);
        expect(card.querySelector(`[data-notice-sent] [data-section]`)?.textContent).toBe(`Findings sent to the agent`);
        expect(card.querySelector(`pre`)?.textContent).toBe(sent);
    });
});

// The pile one disabled organization left on 2026-10-28, drawn as one row: the latest word on the incident as its line,
// every refused attempt one press away (chatIncidents.ts takes the rest out of the pane).
describe(`a row standing for a refusal incident`, () => {
    const ORG_OFF = `Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access`;
    const moved: ChatMessage = { id: 40, ...accountMovedRow({ why: `refused`, from: `Work`, to: `radarsu@gmail.com`, said: ORG_OFF }) };
    const FIRST = 1_000_000 - 120_000;
    const SECOND = 1_000_000 - 60_000;
    const twice: ChatIncident = {
        attempts: [
            { at: FIRST, said: ORG_OFF },
            { at: SECOND, said: ORG_OFF },
        ],
        resolved: true,
        wakes: [],
    };
    const iconsOf = (element: HTMLElement): (string | null)[] =>
        [...(lineOf(element) ?? element).querySelectorAll(`i`)].map((icon) => icon.getAttribute(`data-icon`));

    it(`says where the turn ran and why, naming both accounts, as a quiet bead with no warning`, () => {
        const element = mount(moved, { incident: twice });
        expect(element.textContent).toContain(`Ran on radarsu@gmail.com: Work's plan or organization doesn't allow it.`);
        expect(element.textContent).not.toContain(`Nothing has run yet`);
        expect(element.querySelector(`[data-notice-bead]`)).not.toBeNull();
        expect(iconsOf(element)).toEqual([`refresh`, `chevron-down`]);
        expect(element.querySelector(`.text-warning`)).toBeNull();
    });

    it(`counts the refused attempts on its line, and says when each was under it, the sentence quoted once`, async () => {
        const element = mount(moved, { incident: twice });
        expect(element.querySelector(`[data-notice-tries]`)?.textContent).toContain(`2`);
        const card = await cardOf(element);
        const attempts = card.querySelector(`[data-incident-attempts]`)!;
        expect(attempts.textContent).toContain(`2 refused attempts`);
        expect(attempts.textContent).toContain(`${formatClock(FIRST)} · ${formatClock(SECOND)}`);
        expect(card.textContent?.split(ORG_OFF)).toHaveLength(2);
    });

    // A move made on a conversation's first turn has no attempts to list: what it was made for is under its line.
    it(`keeps a lone move's reason under its line, as a failure keeps its words`, async () => {
        const element = mount(moved);
        expect(element.querySelector(`[data-notice-tries]`)).toBeNull();
        const card = await cardOf(element);
        expect(card.querySelector(`[data-failure-details]`)?.textContent).toContain(`Your organization has disabled Claude subscription access`);
    });

    it(`draws an incident still standing as its latest refusal, the attempts behind the same press`, () => {
        const kept: ChatMessage = { id: 41, ...foldTurn([], [{ kind: `error`, code: `claude-not-entitled`, message: ORG_OFF, held: { ran: false } }]).at(-1)! };
        const element = mount(kept, { incident: { ...twice, resolved: false } });
        expect(element.textContent).toContain(`The provider refused this account: its plan or organization does not allow it.`);
        expect(iconsOf(element)).toEqual([`exclamation-triangle`, `refresh`, `chevron-down`]);
        expect(element.querySelector(`[data-notice-tries]`)?.textContent).toContain(`2`);
    });

    // THE BURST THIS ROW REPLACES (2026-11-23): seven subagents reporting into one disabled account, each report and its
    // refusal a row, the refusal seven lines long. One line now: the refusal, who reached it as a count, its details
    // naming each once however often a re-send repeated it.
    it(`counts the subagent reports a wall turned away on its line, and names each once under it`, async () => {
        const kept: ChatMessage = { id: 42, ...foldTurn([], [{ kind: `error`, code: `claude-not-entitled`, message: ORG_OFF, held: { ran: false } }]).at(-1)! };
        const report = (id: number, title: string, failed: boolean): ChatMessage => ({
            id,
            role: `notice`,
            text: `Subagent "${title}" failed.`,
            agentWords: { kind: `child`, from: `sub-${title}`, title, failed, sent: `report` },
        });
        const wakes = [report(50, `Render matrices`, true), report(51, `Quaternions`, false), report(52, `Render matrices`, true)];
        const element = mount(kept, { incident: { ...twice, resolved: false, wakes } });
        expect(element.querySelector(`[data-notice-wakes-count]`)?.textContent).toContain(`2`);
        expect(iconsOf(element)).toEqual([`exclamation-triangle`, `users`, `refresh`, `chevron-down`]);
        const card = await cardOf(element);
        expect(card.querySelector(`[data-notice-wakes] [data-section]`)?.textContent).toBe(`Held · 2`);
        const rows = [...card.querySelectorAll(`[data-notice-wake]`)].map((row) => [...row.querySelectorAll(`span`)].map((part) => part.textContent?.trim()));
        expect(rows).toEqual([
            [`Render matrices`, `×2`, `Failed`],
            [`Quaternions`, `Finished`],
        ]);
    });

    // However long its words, a notice is one line: cut with an ellipsis, never wrapped, never opened into the column.
    it(`draws a notice as one line that never wraps`, () => {
        const element = mount({ id: 43, role: `notice`, text: `A sentence `.repeat(40) });
        const words = element.querySelector(`[data-notice-words]`)!;
        expect(words.classList.contains(`truncate`)).toBe(true);
        expect(element.querySelector(`.chat-meta`)?.classList.contains(`flex-wrap`)).toBe(false);
    });
});
