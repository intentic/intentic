import "@intentic/testing/dom";
import type { ChildAgentAsk } from "@intentic/sandbox-contract/events/requests";
import type { TranscriptPermission } from "@intentic/sandbox-contract/events/transcript";
import { nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { setDaemonRoutes } from "../../../../client/sandbox/useDaemonRoutes";
import { modelRequest, settleModelPick } from "../../../../models/conversations/accounts/hostModelPicker";
import type { CardAnswer } from "../../../../models/conversations/session/cardReplies";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { mounting } from "../../../../testing/mounting";
import ChatPermissionCard from "./ChatPermissionCard.vue";

const mount = mounting();
// The card, and every answer its presses sent, in order.
const draw = (over: Partial<TranscriptPermission> = {}) => {
    const sent: CardAnswer[] = [];
    const permission: TranscriptPermission = {
        requestId: `p1`,
        status: `pending`,
        toolName: `Bash`,
        title: `Run the migration against the shared database?`,
        alwaysLabel: `Don't ask again for Bash`,
        ...over,
    };
    const message: ChatMessage = { id: 2, role: `assistant`, text: ``, permission };
    const element = mount(
        ChatPermissionCard,
        { message, settling: false, reply: async (answer: CardAnswer) => void sent.push(answer) },
        { plugins: [(app) => app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] }))] },
    );
    // The answers alone: not the command's pill or copy, nor what a child's sheet offers.
    const answers = (): string[] => [...element.querySelectorAll(`.chat-card-row button`)].map((button) => button.textContent?.trim() || (button.getAttribute(`aria-label`) ?? ``));
    const press = async (label: string): Promise<void> => {
        [...element.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === label)!.click();
        await nextTick();
    };
    return { element, sent, answers, press };
};

afterEach(() => setDaemonRoutes(undefined));

it(`answers this one call yes, no with the turn going on, or no with the turn stopped`, async () => {
    const { sent, answers, press } = draw();
    // The wider yeses (this tool, everything here) fold behind the caret rather than standing beside the bright answer.
    expect(answers()).toEqual([`Skip`, `Stop`, `Allow once`, `More ways to allow`]);
    await press(`Allow once`);
    await press(`Skip`);
    await press(`Stop`);
    expect(sent).toEqual([
        { kind: `permission`, decision: `once` },
        // A denial with words is the one afterReply lets go on (cardReplies.test pins that half).
        { kind: `permission`, decision: `deny`, feedback: `The user declined this one call but wants you to keep going.` },
        { kind: `permission`, decision: `deny` },
    ]);
});

it(`offers nothing wider on a card that always asks, and no answer at all once settled`, () => {
    expect(draw({ alwaysLabel: undefined, alwaysAsks: true }).answers()).toEqual([`Skip`, `Stop`, `Allow once`]);
    const settled = draw({ status: `always` });
    expect(settled.answers()).toEqual([]);
    expect(settled.element.textContent).toContain(`Always allowed`);
});

// The judge's title is about the command, so what it reads and where it runs must be reachable before the yes.
it(`says where a held command runs before it is opened, and shows it whole with its flagged part marked once it is`, async () => {
    const text = `cd /work && rg -n token .env.production`;
    const start = text.indexOf(`.env`);
    const { element } = draw({ program: { text, language: `bash` as const, truncated: true, spans: [{ start, end: text.length }], cwd: `/home/me/project`, in: `wsl:archlinux` } });
    expect(element.querySelector(`pre`)).toBeNull();
    expect(element.querySelector(`[data-command-environment]`)?.textContent).toBe(`In the WSL distro archlinux`);
    expect(element.querySelector(`[data-command-folder] code`)?.textContent).toBe(`/home/me/project`);
    element.querySelector<HTMLButtonElement>(`[data-command-pill]`)!.click();
    await nextTick();
    expect(element.querySelector(`pre`)?.textContent).toContain(text);
    expect(element.querySelector(`.chat-command-mark`)?.textContent).toBe(`.env.production`);
    expect(element.textContent).toContain(`Shortened for this block`);
});

// An agent on this computer itself, once its reader turned asking on, asks about every call it makes, and nobody judged the
// command first.
it(`offers an agent on this computer a yes to everything beside an open command, but never to a site in the reader's browser`, async () => {
    setDaemonRoutes([`agent.run`], undefined, `folder`);
    const program = { text: `docker ps\ndocker logs web`, language: `bash` as const, truncated: false, spans: [] };
    const { element, sent, answers, press } = draw({ call: `call-1`, alwaysLabel: undefined, program });
    expect(element.querySelector(`pre`)?.textContent).toContain(`docker logs web`);
    expect(answers()).toEqual([`Skip`, `Stop`, `Allow all`, `Allow once`]);
    await press(`Allow all`);
    expect(sent).toEqual([{ kind: `permission`, decision: `everything` }]);
    // The browser's tools name no call: no yes to everything reaches a site, or a payment on one.
    expect(draw({ toolName: `Browser`, alwaysLabel: undefined, alwaysAsks: true }).answers()).toEqual([`Skip`, `Stop`, `Allow once`]);
});

describe(`a child agent held at the gate`, () => {
    const child: ChildAgentAsk = { move: `spawn`, task: `Port the parser to zig`, provider: `claude`, model: `claude-opus-4-6`, effort: `max`, account: `work`, on: `rog` };
    const held = (over: Partial<ChildAgentAsk> = {}, permission: Partial<TranscriptPermission> = {}) =>
        draw({ toolName: `agents.spawn`, reason: `this turn has taken in content from outside (shell-fetch)`, alwaysLabel: undefined, alwaysAsks: true, child: { ...child, ...over }, ...permission });
    const pick = (element: HTMLElement): HTMLButtonElement | null => element.querySelector<HTMLButtonElement>(`button[data-child-run-pick]`);
    afterEach(() => settleModelPick(undefined));

    it(`names the task and everything it runs on, and warns of outside content without the gate's own words`, () => {
        const { element, answers } = held({}, { outside: `a message from another conversation, \`link-vine-6f4e\`` });
        expect(element.querySelector(`.chat-card-title`)?.textContent).toBe(`Port the parser to zig`);
        for (const said of [`Opus 4.6`, `Account: work`, `On rog`, `outside content came into this turn`, `link-vine-6f4e`]) {
            expect(element.textContent).toContain(said);
        }
        expect(element.textContent).not.toContain(`shell-fetch`);
        expect(answers()).toEqual([`Skip`, `Stop`, `Start it`]);
        // The owner's own rule asked: nothing to warn them of.
        expect(held().element.querySelector(`[data-child-reason]`)).toBeNull();
    });

    it(`starts it on the owner's pick, or on the agent's own again once taken back`, async () => {
        const { element, sent, press } = held();
        pick(element)!.click();
        expect(modelRequest.value).toMatchObject({ provider: `claude`, model: `claude-opus-4-6`, effort: `max`, account: `work`, chooseRun: true });
        settleModelPick({ provider: `codex`, model: `gpt-5.5`, label: `GPT-5.5`, effort: `high` });
        await nextTick();
        await nextTick();
        expect(element.textContent).toContain(`Changed from the agent's pick: Opus 4.6`);
        await press(`Start it`);
        await press(`Use the agent's pick`);
        await press(`Start it`);
        expect(sent).toEqual([
            { kind: `permission`, decision: `once`, child: { provider: `codex`, model: `gpt-5.5`, effort: `high` } },
            { kind: `permission`, decision: `once` },
        ]);
    });

    it(`cannot change the run of a child already running, or of one already answered`, () => {
        const message = held({ move: `send`, child: `sub-1`, message: `Now the lexer too.` });
        expect(message.element.textContent).toContain(`Now the lexer too.`);
        expect(pick(message.element)).toBeNull();
        const settled = held({ provider: `codex`, model: `gpt-5.5`, effort: undefined, proposed: { provider: `claude`, model: `claude-opus-4-6` } }, { status: `allowed` });
        expect(settled.element.textContent).toContain(`Changed from the agent's pick: Opus 4.6`);
        expect(pick(settled.element)).toBeNull();
        expect(settled.answers()).toEqual([]);
    });
});
