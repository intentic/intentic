// Needs jsdom: which answer each button sends, and what its hover says before the press, are what this card decides.
import "@intentic/testing/dom";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { TranscriptFold, userRow } from "@intentic/sandbox-contract/transcript-fold";
import { IconStub } from "@intentic/ui/testing";
import { type App, createApp, h } from "vue";
import { setDaemonRoutes } from "../../../../client/sandbox/useDaemonRoutes";
import type { CardAnswer } from "../../../../models/conversations/session/cardReplies";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import ChatPermissionCard from "./ChatPermissionCard.vue";

// A card waiting on the owner, as the daemon's own fold draws it from the frame that raised it.
const pendingCard = (over: Partial<Extract<AgentEvent, { kind: `permission` }>> = {}): ChatMessage => {
    const fold = new TranscriptFold([userRow(`go`, 1, [])]);
    const raised: AgentEvent = {
        kind: `permission`,
        requestId: `p1`,
        toolName: `Bash`,
        title: `Run the migration against the shared database?`,
        alwaysLabel: `Don't ask again for Bash`,
        ...over,
    };
    fold.apply(raised);
    const row = fold.rows.find((candidate) => candidate.permission !== undefined);
    if (row === undefined) {
        throw new Error(`the fold drew no permission card`);
    }
    return { ...row, id: 2 };
};

let app: App | undefined;
// Every answer a press sent, in order.
const sent: CardAnswer[] = [];
const mount = (over: Partial<Extract<AgentEvent, { kind: `permission` }>> = {}): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({
        render: () =>
            h(ChatPermissionCard, {
                message: pendingCard(over),
                settling: false,
                reply: async (answer: CardAnswer) => {
                    sent.push(answer);
                },
            }),
    });
    app.component(`Icon`, IconStub);
    // The hover a button carries, kept on it where a test can read it.
    app.directive(`tooltip`, {
        mounted: (el: HTMLElement, binding: { value?: string }) => {
            if (binding.value !== undefined) {
                el.dataset[`tip`] = binding.value;
            }
        },
    });
    app.mount(element);
    return element;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    sent.length = 0;
});

const buttons = (element: HTMLElement): HTMLButtonElement[] => [...element.querySelectorAll(`button`)];
const press = (element: HTMLElement, label: string): void => {
    const button = buttons(element).find((candidate) => candidate.textContent?.trim() === label);
    if (button === undefined) {
        throw new Error(`no "${label}" on the card`);
    }
    button.click();
};

const row = (element: HTMLElement) =>
    buttons(element).map((button) => ({ label: button.textContent?.trim() || button.getAttribute(`aria-label`), tip: button.dataset[`tip`] }));

it(`offers skipping this one call beside the Stop that ends the turn, each saying what it does before the press`, () => {
    expect(row(mount())).toEqual([
        { label: `Skip`, tip: `Keeps going` },
        { label: `Stop`, tip: `Stops turn` },
        // The bright answer last; the wider yeses (this tool, everything here) fold behind its caret rather than standing beside it.
        { label: `Allow once`, tip: undefined },
        { label: `More ways to allow`, tip: undefined },
    ]);
});

it(`sends a plain allow-once from the press itself`, () => {
    press(mount(), `Allow once`);

    expect(sent).toEqual([{ kind: `permission`, decision: `once` }]);
});

// A hard rule's card has nothing wider to offer: no always, and no standing yes would answer it.
it(`draws no caret on a card that always asks and can remember nothing`, () => {
    expect(row(mount({ alwaysLabel: undefined, alwaysAsks: true })).map((button) => button.label)).toEqual([
        `Skip`,
        `Stop`,
        `Allow once`,
    ]);
});

// A denial with words is the one afterReply lets go on (cardReplies.test pins that half).
it(`sends the skip as a denial with words for the agent to steer by`, () => {
    press(mount(), `Skip`);

    expect(sent).toEqual([
        {
            kind: `permission`,
            decision: `deny`,
            feedback: `The user declined this one call but wants you to keep going.`,
        },
    ]);
});

it(`still sends No as a bare denial, the one that stops the turn`, () => {
    press(mount(), `Stop`);

    expect(sent).toEqual([{ kind: `permission`, decision: `deny` }]);
});

// The command rides the sentence's own line as a pill naming its first line, and either half opens it.
describe(`the command a request holds`, () => {
    const holding = {
        title: `Run this on omen?`,
        explain: `The safety judge is turned off, so this was decided by the standing rule alone.`,
        program: { text: `adb shell rm -rf /sdcard/Download/old\nadb reboot`, language: `bash`, truncated: false, spans: [] },
    } as const;
    const pill = (element: HTMLElement): HTMLButtonElement => element.querySelector<HTMLButtonElement>(`[data-command-pill]`)!;
    const shown = (element: HTMLElement): boolean => element.querySelector(`pre`) !== null;
    const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

    it(`sits beside the sentence, naming the command's first line, closed`, () => {
        const card = mount({ ...holding, program: { ...holding.program, spans: [] } });
        const sentence = card.querySelector(`[data-permission-sentence]`)!;
        expect(sentence.textContent).toBe(holding.explain);
        expect(pill(card).parentElement).toBe(sentence.parentElement);
        expect(pill(card).textContent?.trim()).toBe(`adb shell rm -rf /sdcard/Download/old`);
        expect(pill(card).getAttribute(`aria-label`)).toBe(`Show the command`);
        expect(shown(card)).toBe(false);
    });

    it(`opens and closes from the pill`, async () => {
        const card = mount({ ...holding, program: { ...holding.program, spans: [] } });
        pill(card).click();
        await tick();
        expect(shown(card)).toBe(true);
        expect(pill(card).getAttribute(`aria-expanded`)).toBe(`true`);
        pill(card).click();
        await tick();
        expect(shown(card)).toBe(false);
    });

    it(`opens from a press on the sentence too`, async () => {
        const card = mount({ ...holding, program: { ...holding.program, spans: [] } });
        card.querySelector<HTMLElement>(`[data-permission-sentence]`)!.click();
        await tick();
        expect(shown(card)).toBe(true);
    });

    it(`stands alone when there is no sentence, and a sentence alone opens nothing`, async () => {
        expect(mount({ ...holding, explain: undefined, program: { ...holding.program, spans: [] } }).querySelector(`[data-permission-sentence]`)).toBeNull();
        app?.unmount();
        document.body.innerHTML = ``;
        const plain = mount({ explain: holding.explain });
        expect(plain.querySelector(`[data-command-pill]`)).toBeNull();
        plain.querySelector<HTMLElement>(`[data-permission-sentence]`)!.click();
        await tick();
        expect(shown(plain)).toBe(false);
    });

    it(`shows the folder and environment on the card before the command is opened, and adds nothing when neither is set`, () => {
        const placed = mount({
            ...holding,
            program: { ...holding.program, spans: [], cwd: `/home/me/project`, in: `wsl:archlinux` },
        });
        // Visible on the collapsed card, not hidden behind the command disclosure.
        expect(shown(placed)).toBe(false);
        expect(placed.querySelector(`[data-command-environment]`)?.textContent).toBe(`In the WSL distro archlinux`);
        expect(placed.querySelector(`[data-command-folder]`)?.textContent?.trim()).toBe(`In the folder /home/me/project`);
        expect(placed.querySelector(`[data-command-folder] code`)?.textContent).toBe(`/home/me/project`);

        const environment = (named: string): string | undefined => {
            app?.unmount();
            document.body.innerHTML = ``;
            const el = mount({ ...holding, program: { ...holding.program, spans: [], in: named } });
            return el.querySelector(`[data-command-environment]`)?.textContent ?? undefined;
        };
        expect(environment(`wsl`)).toBe(`In WSL's default distro`);
        expect(environment(`windows`)).toBe(`On the Windows side, outside WSL`);
        expect(environment(`docker`)).toBe(`In docker`);

        app?.unmount();
        document.body.innerHTML = ``;
        const bare = mount({ ...holding, program: { ...holding.program, spans: [] } });
        expect(bare.querySelector(`[data-command-place]`)).toBeNull();
        expect(bare.querySelector(`[data-command-environment]`)).toBeNull();
        expect(bare.querySelector(`[data-command-folder]`)).toBeNull();
    });
});

// An agent on this computer itself asks about every call it makes (host-agents), and nobody judged the command first.
describe(`a request from an agent on this computer`, () => {
    const asked = {
        title: `Run this command?`,
        call: `call-1`,
        alwaysLabel: undefined,
        program: { text: `docker ps\ndocker logs web`, language: `bash`, truncated: false, spans: [] },
    } as const;
    beforeEach(() => setDaemonRoutes([`agent.run`], undefined, `folder`));
    afterEach(() => setDaemonRoutes(undefined));

    it(`offers the yes to everything beside the yes to this one, with no menu to look for it in`, () => {
        const card = mount({ ...asked, program: { ...asked.program, spans: [] } });

        // The command block's own Copy leads; the answers follow it, with no caret behind them.
        expect(row(card).map((button) => button.label)).toEqual([`Copy`, `Skip`, `Stop`, `Allow all`, `Allow once`]);
        press(card, `Allow all`);
        expect(sent).toEqual([{ kind: `permission`, decision: `everything` }]);
    });

    // The browser's tools ask for themselves, and name no call: no yes to everything reaches a site, or a payment on one.
    it(`offers no yes to everything on a site in the reader's browser`, () => {
        const site = { toolName: `Intentic Browser`, title: `Open shop.example in your browser`, alwaysLabel: `Let it read shop.example in this conversation` };
        expect(row(mount(site)).map((button) => button.label)).toEqual([`Skip`, `Stop`, `Allow once`, `More ways to allow`]);
        app?.unmount();
        document.body.innerHTML = ``;
        expect(row(mount({ ...site, alwaysLabel: undefined, alwaysAsks: true })).map((button) => button.label)).toEqual([`Skip`, `Stop`, `Allow once`]);
    });

    it(`shows the whole command while it waits, with nothing to open`, () => {
        const card = mount({ ...asked, program: { ...asked.program, spans: [] } });

        expect(card.querySelector(`pre`)?.textContent).toContain(`docker logs web`);
        expect(card.querySelector(`[data-command-pill]`)).toBeNull();
    });
});
