import "@intentic/testing/dom";
import { nextTick } from "vue";
import { STATE_DIR } from "@intentic/constants";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import type { TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import { type ChatSurface, CHAT_SURFACE } from "../../../models/conversations/tools/chatToolSurface";
import { adoptSandboxMode } from "../../../app/useAudience";
import { provided } from "../../../testing/inSetup";
import { mounting } from "../../../testing/mounting";
import ChatToolCard from "./ChatToolCard.vue";
import ChatToolRows from "./ChatToolRows.vue";

const mount = mounting();
// With no surface the card falls back to the inert one, as on a publicly shared conversation.
const on = (surface: Partial<ChatSurface> | undefined) => ({
    provides: surface === undefined ? [] : [provided(CHAT_SURFACE, { imageUrl: () => undefined, ...surface })],
});
const card = (tool: TranscriptTool, live = true, surface?: Partial<ChatSurface>): HTMLElement => mount(ChatToolCard, { tool, live }, on(surface));
const row = (element: HTMLElement): HTMLElement => element.querySelector<HTMLElement>(`.group\\/tool`)!;
const fold = async (element: HTMLElement): Promise<void> => {
    element.querySelector<HTMLElement>(`[aria-expanded]`)!.click();
    await nextTick();
    await nextTick();
};

const bash = (over: Partial<TranscriptTool> = {}): TranscriptTool => ({ id: `b1`, name: `Bash`, category: `execute`, status: `completed`, target: `ls -la`, ...over });

afterEach(() => adoptSandboxMode(`hands-on`));

it(`nests a sub-agent's calls and thinking under the call that started it, moving only while its turn is live`, () => {
    const running: TranscriptTool = {
        id: `a1`,
        name: `Agent`,
        category: `other`,
        status: `in_progress`,
        thinking: `weighing the options`,
        children: [bash({ status: `in_progress` })],
    };
    const live = card(running);
    expect(row(live).textContent).toContain(`Subagent`);
    expect(live.textContent).toContain(`ls -la`);
    expect(live.textContent).toContain(`weighing the options`);
    expect(live.querySelectorAll(`[data-spin]`)).toHaveLength(2);

    // A stopped or restored turn left its calls `in_progress`: nothing will ever move them.
    const record = card(running, false);
    expect(record.querySelector(`[data-spin]`)).toBeNull();
    expect(row(record).textContent).toContain(`interrupted`);
});

it(`shows no nested transcript for an ordinary tool call`, () => {
    const element = card({ id: `t1`, name: `Read`, category: `read`, status: `completed`, target: `a.ts` });
    expect(element.textContent).toContain(`a.ts`);
    expect(element.querySelectorAll(`.group\\/tool`)).toHaveLength(1);
});

// A transcript page counts a delegation's calls rather than carrying them; the card asks for them when it would draw them.
it(`fetches a counted delegation's calls when the card opens, once, and only where the surface can`, async () => {
    const counted: TranscriptTool = { id: `a1`, name: `Agent`, category: `other`, status: `completed`, nested: 3 };
    const toolChildren = jest.fn(async (_toolId: string) => [bash()]);
    const element = card(counted, false, { toolChildren });
    expect(toolChildren).not.toHaveBeenCalled();
    await fold(element);
    expect(element.textContent).toContain(`ls -la`);
    await fold(element);
    await fold(element);
    expect(toolChildren.mock.calls).toEqual([[`a1`]]);

    const published = card(counted, false);
    await fold(published);
    expect(row(published).textContent).toContain(`Subagent`);
});

it(`opens a call's picture in the surface's viewer, or as its file where there is none`, () => {
    const path = `${STATE_DIR}/records/artifacts/browser/after.png`;
    const shot: TranscriptTool = { id: `s1`, name: `Browser screenshot`, category: `read`, status: `completed`, content: [{ type: `image`, path }] };
    const openFile = jest.fn();
    const viewPicture = jest.fn();
    const press = (surface: Partial<ChatSurface>): void => card(shot, false, { imageUrl: () => `blob:after`, openFile, ...surface }).querySelector(`img`)!.click();
    press({ viewPicture });
    expect([viewPicture.mock.calls, openFile.mock.calls]).toEqual([[[`s1`, path]], []]);
    press({});
    expect(openFile.mock.calls).toEqual([[path]]);
});

// One thing whichever mechanism started it: the runtime's own Agent tool, or the sandbox's spawn door.
describe(`the subagent a call started`, () => {
    const inProcess: TranscriptTool = {
        id: `call-1`,
        name: `Agent`,
        category: `other`,
        status: `completed`,
        subagent: { kind: `subagent`, agentType: `Explore`, description: `Map the UI`, background: true, status: `running`, lastTool: `Grep`, toolUses: 4 },
    };
    const spawned: TranscriptTool = {
        id: `call-9`,
        name: `mcp__subagents__spawn`,
        category: `other`,
        status: `completed`,
        subagent: { id: `sub-x`, kind: `spawned`, agentType: `Codex`, description: `Port the parser`, background: true, status: `running`, lastTool: `Edit`, toolUses: 4 },
    };
    const conversationRoute = (id: string): string => `/agents/${id}`;
    const link = (element: HTMLElement): string | null | undefined => row(element).querySelector(`a`)?.getAttribute(`href`);

    it(`leads to a spawned one's own conversation, kept current by the roster and claiming nothing once let go`, () => {
        const streaming = card(spawned, true, { conversationRoute });
        expect([link(streaming), row(streaming).textContent]).toEqual([`/agents/sub-x`, expect.stringContaining(`Codex · Port the parser`)]);
        expect(link(card(inProcess, true, { conversationRoute }))).toBeUndefined();

        const blocked: SubagentSession = { id: `sub-x`, kind: `spawned`, conversationId: `c1`, status: `blocked`, startedAt: 1, activityAt: 2 };
        expect(row(card(spawned, false, { conversationRoute, subagent: () => blocked })).textContent).toContain(`Needs input`);
        const letGo = card(spawned, false, { conversationRoute });
        expect([link(letGo), letGo.querySelectorAll(`.ui-tag`).length]).toEqual([`/agents/sub-x`, 0]);
    });

    it(`opens either kind in the chat where the chat can show it`, () => {
        const openSubagent = jest.fn();
        const showing = { conversationRoute, openSubagent };
        card(inProcess, true, showing).querySelector<HTMLElement>(`[aria-label="Open transcript"]`)!.click();
        card(spawned, true, showing).querySelector<HTMLElement>(`[aria-label="Open chat"]`)!.click();
        expect(openSubagent.mock.calls).toEqual([[{ id: `call-1`, kind: `subagent` }], [{ id: `sub-x`, kind: `spawned` }]]);
    });
});

// A maker is told what the call does, never the tool's name or the shell line it ran; a file's path stays.
it.each([
    [`a command`, bash({ target: `cd /work/app && rg -n "size=" src` }), `Looking through the project`, `rg -n`],
    [`a described command`, bash({ target: `git status`, description: `Show what changed` }), `Show what changed`, `git status`],
    [`a file read`, { id: `r1`, name: `Read`, category: `read`, status: `completed`, target: `src/main.ts` } as const, `src/main.ts`, `Read `],
])(`tells a maker what %s does`, (_what, tool, says, never) => {
    adoptSandboxMode(`hands-off`);
    const words = row(card(tool)).textContent;
    expect(words).toContain(says);
    expect(words).not.toContain(never);
    expect(words).not.toContain(`Bash`);
});

it(`draws a developer's command as the command, past its cd, and opens it onto its description and its output`, async () => {
    const element = card(
        bash({ target: `cd /srv && sed -n 125,126p src/a.ts`, description: `Read the grant test`, content: [{ type: `text`, text: `const a = 1;\nconst b = 2;` }] }),
    );
    expect(row(element).textContent).toContain(`sed -n 125,126p src/a.ts`);
    expect(row(element).textContent).not.toContain(`cd /srv`);
    await fold(element);
    expect(element.textContent).toContain(`Read the grant test`);
    expect(element.querySelector(`.chat-code-gutter`)?.textContent).toBe(`125\n126`);
});

it(`opens a collapsed run's file through the surface, and offers no press without one`, () => {
    const tools = [`e1`, `e2`, `e3`].map((id): TranscriptTool => ({
        id, name: `Edit`, category: `edit`, status: `completed`, target: `src/store.ts`, locations: [{ path: `src/store.ts`, line: 12 }],
    }));
    const openFile = jest.fn();
    const chip = (element: HTMLElement) => [...element.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`src/store.ts`));
    chip(mount(ChatToolRows, { tools, live: false }, on({ openFile })))!.click();
    expect(openFile.mock.calls).toEqual([[`src/store.ts`, 12]]);
    const published = mount(ChatToolRows, { tools, live: false });
    expect(published.textContent).toContain(`×3`);
    expect(chip(published)).toBeUndefined();
});
