import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { waitFor } from "@intentic/testing/bun";
import { t } from "@intentic/ui/i18n";
import { rpcKey } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";
import { closeSubagent, subagentOnScreen } from "../../../../models/conversations/panel/subagentView";
import { useChat } from "../../../../models/conversations/run/useChat";
import { setAgents } from "../../../../models/fleet/useAgents-registry";
import { agent, chatList, open, settle } from "../../../../testing/mountedChatList";

// Every agent a chat's conversation started rides under that chat's card, a spawned conversation and an in-process
// subagent alike, and a row's press shows the child in this chat.
const mountList = chatList();

const LEAD = agent(`lead`, { title: `ship the release`, startedAt: 1 });
const PORT = agent(`port`, { title: `port the parser`, startedBy: `agent:lead`, startedAt: 2 });
const MAP_UI: SubagentSession = {
    id: `call-map`,
    kind: `subagent`,
    conversationId: `lead`,
    agentType: `Explore`,
    description: `map the UI`,
    status: `running`,
    startedAt: 3,
    activityAt: 3,
};

afterEach(() => {
    queryClient.removeQueries({ queryKey: rpcKey(`system.subagents`) });
    closeSubagent();
});

const leading = async () => {
    setAgents([LEAD, PORT, agent(`other`, { startedAt: 4 })], 100);
    queryClient.setQueryData(rpcKey(`system.subagents`), { sessions: [MAP_UI] });
    const list = await mountList();
    open(`lead`);
    await settle();
    const tray = (): HTMLElement | null =>
        list.el.querySelector(`[role="group"][aria-label="${t(`agents.childRows.startedBy`, { title: LEAD.title! })}"]`);
    const rows = (): HTMLButtonElement[] => [...(tray()?.querySelectorAll<HTMLButtonElement>(`button:not([aria-expanded])`) ?? [])];
    const press = async (title: string): Promise<void> => {
        rows()
            .find((row) => row.textContent?.includes(title))!
            .click();
        await settle();
    };
    return { ...list, rows, press };
};

it(`opens a spawned child's own chat from its row, riding in the tray rather than standing as a card`, async () => {
    const { rows, press, drawn } = await leading();
    // Newest started first, as Active orders its working cards.
    expect(rows().map((row) => row.textContent)).toEqual([expect.stringContaining(`map the UI`), expect.stringContaining(`port the parser`)]);
    await press(`port the parser`);
    expect(useChat().activeId.value).toBe(`port`);
    expect(Object.values(drawn()).flat()).toEqual([`lead`]);
});

it(`shows an in-process subagent in its parent's column, and the parent's card steps back out of it`, async () => {
    const { row, press } = await leading();
    await press(`map the UI`);
    expect([useChat().activeId.value, subagentOnScreen.value]).toEqual([`lead`, { parentId: `lead`, id: `call-map` }]);
    row(`lead`)!.click();
    await settle();
    expect(subagentOnScreen.value).toBeUndefined();
});

// A list of busy orchestrators must not shake with every helper each of them starts.
it(`shuts the tray under a chat the reader moved away from, and counts its family on its card`, async () => {
    const { el, row } = await leading();
    open(`other`);
    await settle();
    await waitFor(() => expect(el.textContent).not.toContain(`port the parser`));
    expect(
        row(`lead`)!
            .querySelector(`[role="img"][aria-label="${t(`agents.childRows.workingCount`, { running: 2, total: 2 })}"]`)
            ?.textContent?.trim(),
    ).toBe(`2/2`);
});
