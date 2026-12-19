// Needs jsdom: Dismiss beside Send threw away an answer already picked and ended the turn, so with an answer under way
// it asks first.
import "@intentic/testing/dom";
import type { QuestionDraftState } from "@intentic/sandbox-contract/schemas/composer-drafts";
import { ATTACHMENTS_DIR } from "@intentic/sandbox-contract/state/workspace-state";
import { IconStub } from "@intentic/ui/testing";
import { type App, createApp, effectScope, h, nextTick, reactive } from "vue";
import type { CardAnswer } from "../../../../models/conversations/session/cardReplies";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { activeSandboxId } from "../../../../app/storage/activeSandbox";
import { heardRuntimeDomains } from "../../../../client/sandbox/daemon/runtimePushes";
import { SANDBOX_SCOPE, sandboxScopeOf } from "../../../../client/sandbox/scope/useSandboxScope";
import { flushAutosave } from "../../../../workbench/autosave/autosave";
import { answers, releaseQuestion } from "../../drafts/questionAnswer";
import { startQuestionDrafts } from "../../session/questionDrafts";
import { OTHER_LABEL, questionFiles, readQuestionDraft, writeQuestionDraft } from "../../drafts/questionDraft";
import type { PendingAttachment } from "../../drafts/useChatAttachments";
import ChatQuestionCard from "./ChatQuestionCard.vue";

const CARD: ChatMessage = {
    id: 2,
    role: `assistant`,
    text: ``,
    question: {
        requestId: `q-dismiss`,
        status: `pending`,
        questions: [
            {
                question: `Which licence?`,
                header: `Licence`,
                multiSelect: false,
                options: [
                    { label: `MIT`, description: `` },
                    { label: `Apache-2.0`, description: `` },
                ],
            },
        ],
    },
};

let app: App | undefined;
let runner: ReturnType<typeof effectScope>;
let stored: QuestionDraftState;
let delayAck: Promise<void> | undefined;
beforeEach(() => {
    delayAck = undefined;
    stored = { pending: true, revision: 0 };
    runner = effectScope();
    runner.run(() => startQuestionDrafts({
        reachable: () => true,
        read: async () => stored,
        write: async ({ revision }, draft) => {
            if (!stored.pending || revision !== stored.revision) {
                return { ...stored, conflict: true };
            }
            const accepted = { draft, revision: revision + 1, pending: true };
            stored = accepted;
            await delayAck;
            return accepted;
        },
    }));
});
const sent: CardAnswer[] = [];
const mount = (message: ChatMessage = CARD, sandbox?: string): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({
        render: () =>
            h(ChatQuestionCard, {
                message,
                settling: false,
                reply: async (answer: CardAnswer) => {
                    sent.push(answer);
                },
            }),
    });
    if (sandbox !== undefined) {
        app.provide(SANDBOX_SCOPE, sandboxScopeOf(sandbox));
    }
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    return element;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    sent.length = 0;
    localStorage.clear();
    runner.stop();
    activeSandboxId.value = undefined;
    releaseQuestion(`q-dismiss`, undefined, true);
});

const labels = (element: HTMLElement): string[] => [...element.querySelectorAll(`button`)].map((button) => button.textContent?.trim() ?? ``);
const press = async (element: HTMLElement, label: string): Promise<void> => {
    const button = [...element.querySelectorAll(`button`)].find((candidate) => candidate.textContent?.trim().startsWith(label));
    if (button === undefined) {
        throw new Error(`no "${label}" on the card`);
    }
    button.click();
    await nextTick();
};

it(`dismisses at once while nothing is picked`, async () => {
    const card = mount();

    await press(card, `Dismiss`);

    expect(sent).toEqual([{ kind: `question`, cancelled: true }]);
});

it(`asks before dismissing a picked answer, and keeps it on "Keep my answer"`, async () => {
    const card = mount();
    await press(card, `MIT`);

    await press(card, `Dismiss`);
    expect(sent).toEqual([]);
    expect(card.textContent).toContain(`Dismissing drops the answer you picked and stops the turn.`);
    expect(labels(card).slice(-3)).toEqual([`Dismiss anyway`, `Keep my answer`, `Submit`]);

    await press(card, `Keep my answer`);
    expect(labels(card).slice(-2)).toEqual([`Dismiss`, `Submit`]);
    await press(card, `Dismiss`);
    await press(card, `Dismiss anyway`);
    expect(sent).toEqual([{ kind: `question`, cancelled: true }]);
});

const SHOT = `${ATTACHMENTS_DIR}/a/shot.png`;

// A screenshot can be the whole of an own-words answer: Other with a file and no words still submits, carrying the file.
it(`submits a file attached to Other, under its question, with no words needed`, async () => {
    writeQuestionDraft(`q-dismiss`, { selections: { 0: [OTHER_LABEL] }, otherTexts: {}, otherFiles: { 0: [{ name: `shot.png`, path: SHOT }] } });
    const card = mount();
    await nextTick();

    expect(card.textContent).toContain(`shot.png`);
    await press(card, `Submit`);

    expect(sent).toEqual([
        { kind: `question`, answers: { "Which licence?": [`(see the attached file)`] }, attachments: { "Which licence?": [SHOT] } },
    ]);
});

// Files belong to the Other row: picking a listed option instead leaves them out of the answer.
it(`leaves a row's files out once a listed option is picked instead`, async () => {
    writeQuestionDraft(`q-dismiss`, { selections: { 0: [OTHER_LABEL] }, otherTexts: {}, otherFiles: { 0: [{ name: `shot.png`, path: SHOT }] } });
    const card = mount();
    await press(card, `MIT`);
    await press(card, `Submit`);

    expect(sent).toEqual([{ kind: `question`, answers: { "Which licence?": [`MIT`] } }]);
});

it(`shows the files that went with a decided answer`, async () => {
    const card = mount({
        ...CARD,
        question: { ...CARD.question!, status: `answered`, answers: { "Which licence?": [`like this`] }, attachments: { "Which licence?": [SHOT] } },
    });
    await nextTick();

    expect(card.textContent).toContain(`like this`);
    expect(card.textContent).toContain(`shot.png`);
});

// An upload outlives the card that started it (the pane closed, the transcript re-drawn) and lands on disk regardless:
// the card drawn again shows it still going, holds Submit for it, and puts it in the draft once it lands.
it(`picks up an upload a previous drawing of the card started, and drafts it once it lands`, async () => {
    const upload = reactive<PendingAttachment>({ id: `u1`, name: `shot.png`, path: SHOT, status: `uploading`, progress: 0.4 });
    questionFiles(`q-dismiss`, 0).value = [upload];
    writeQuestionDraft(`q-dismiss`, { selections: { 0: [OTHER_LABEL] }, otherTexts: {} });
    const card = mount();
    await nextTick();

    expect(card.textContent).toContain(`shot.png`);
    await press(card, `Submit`);
    expect(sent).toEqual([]);

    upload.status = `done`;
    upload.progress = 1;
    await nextTick();

    expect(readQuestionDraft(`q-dismiss`, CARD.question!.questions).otherFiles).toEqual({ 0: [{ name: `shot.png`, path: SHOT }] });
    await press(card, `Submit`);
    expect(sent).toEqual([
        { kind: `question`, answers: { "Which licence?": [`(see the attached file)`] }, attachments: { "Which licence?": [SHOT] } },
    ]);
});

// Night hours answered it while the reader slept (agent/night): the card says the sandbox chose, and a question saved
// for the morning draws no pick, since the words the agent was handed are no answer of the reader's.
const nightCard = (outcome: `picked` | `saved`, answer: string, away = false): ChatMessage => ({
    ...CARD,
    question: { ...CARD.question!, status: `answered`, answers: { "Which licence?": [answer] }, night: away ? { outcome, until: `07:00`, away: true } : { outcome, until: `07:00` } },
});

it(`a pick made by night hours says so, beside the pick it made`, () => {
    const card = mount(nightCard(`picked`, `MIT`));

    expect(card.textContent).toContain(`Picked for you`);
    expect(card.querySelector(`.ui-row-select-on`)?.textContent).toContain(`MIT`);
    expect(card.textContent).toContain(`Your night hours were on (until 07:00)`);
});

it(`a pick made because nobody had been at the editor says so, and names no hour`, () => {
    const card = mount(nightCard(`picked`, `MIT`, true));

    expect(card.textContent).toContain(`Picked for you`);
    expect(card.textContent).toContain(`Nobody had been at the editor for 30 minutes and your night hours are on`);
    expect(card.textContent).not.toContain(`07:00`);
});

it(`a question saved for the morning draws no pick, and says the agent went on without one`, () => {
    const card = mount(nightCard(`saved`, `Nobody answered: it is the owner's night (their night hours run until 07:00)…`));

    expect(card.textContent).toContain(`Saved for morning`);
    expect(card.querySelector(`.ui-row-select-on`)).toBeNull();
    expect(card.textContent).not.toContain(`Nobody answered`);
    expect(card.textContent).toContain(`ends with this question`);
});

const redraw = async (): Promise<void> => {
    await nextTick();
    await Promise.resolve();
    await nextTick();
};

it(`saves the choice and a file landing after unmount, then restores the sandbox copy without browser storage`, async () => {
    activeSandboxId.value = `sandbox-a`;
    const upload = reactive<PendingAttachment>({ id: `u1`, name: `shot.png`, path: SHOT, status: `uploading`, progress: 0 });
    questionFiles(`q-dismiss`, 0).value = [upload];
    const card = mount();
    await press(card, `MIT`);
    app?.unmount();
    app = undefined;
    await flushAutosave();
    await redraw();
    expect(stored.draft?.selections).toEqual({ 0: [`MIT`] });
    expect(stored.draft?.otherFiles).toBeUndefined();

    upload.status = `done`;
    await nextTick();
    await flushAutosave();
    await redraw();
    expect(stored.draft?.otherFiles).toEqual({ 0: [{ path: SHOT, name: `shot.png` }] });
    expect(answers.value.size).toBe(0);
    expect(readQuestionDraft(`q-dismiss`, CARD.question!.questions).selections).toEqual({});
    const reopened = mount();
    await redraw();
    await press(reopened, `Submit`);
    expect(sent).toEqual([{ kind: `question`, answers: { "Which licence?": [`MIT`] } }]);
});

it(`aims a question drawn outside a pane at the sandbox the card stands in`, async () => {
    activeSandboxId.value = `sandbox-a`;
    const card = mount(CARD, `sandbox-b`);
    await press(card, `MIT`);
    await flushAutosave();
    expect([...answers.value.values()].map((answer) => answer.at)).toEqual([`sandbox-b`]);
    expect(stored.draft?.selections).toEqual({ 0: [`MIT`] });
});

it(`rebases on a phone's edit and follows a later change without echoing it back`, async () => {
    activeSandboxId.value = `sandbox-a`;
    const card = mount();
    await redraw();
    await press(card, `MIT`);
    stored = { pending: true, revision: 1, draft: { selections: {}, otherTexts: { 0: `phone` } } };
    await flushAutosave();
    await redraw();
    await flushAutosave();
    expect(stored).toEqual({ pending: true, revision: 2, draft: { selections: { 0: [`MIT`] }, otherTexts: { 0: `phone` } } });

    stored = { pending: true, revision: 3, draft: { selections: { 0: [OTHER_LABEL] }, otherTexts: { 0: `my own answer` } } };
    heardRuntimeDomains([`drafts`]);
    await redraw();
    await flushAutosave();
    expect(stored.revision).toBe(3);
    await press(card, `Submit`);
    expect(sent).toEqual([{ kind: `question`, answers: { "Which licence?": [`my own answer`] } }]);
});

it(`keeps an edit reverted before the acknowledgement even when the draft push arrives first`, async () => {
    activeSandboxId.value = `sandbox-a`;
    stored = { pending: true, revision: 1, draft: { selections: { 0: [`MIT`] }, otherTexts: {} } };
    const card = mount();
    await redraw();
    const writing = Promise.withResolvers<void>();
    delayAck = writing.promise;
    await press(card, `Apache-2.0`);
    const first = flushAutosave();
    expect(stored.draft?.selections).toEqual({ 0: [`Apache-2.0`] });
    await press(card, `MIT`);
    heardRuntimeDomains([`drafts`]);
    await redraw();
    writing.resolve();
    await first;
    await redraw();
    await flushAutosave();
    expect(stored.draft?.selections).toEqual({ 0: [`MIT`] });
});
