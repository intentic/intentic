import { useT } from "@intentic/ui/i18n";
import type { Ref } from "vue";
import type { ownerSegments } from "../../../../models/fleet/board/boardScope";
import { type BarControl, focusBarField, useBarControls } from "../../../../workbench/bar/barControls";
import { useVocabulary } from "../../../../workbench/views/vocabulary";
import type { useAgentFilter } from "../useAgentFilter";
import { useLateAnswer } from "./lateAnswer";

// THE BOARD'S HEADER ON THE BROWSER'S BAR (workbench/bar/barControls.ts), where the board is a tab of Intentic Browser: the
// same filter, scope and presses its header has (AgentsView.vue), said rather than drawn. Night and the metrics say
// themselves (BoardAway.vue, BoardMetrics.vue), and stand after these.

export interface BoardBarHost {
    /** Its header is there, and not on the board. */
    readonly carried: Readonly<Ref<boolean>>;
    readonly filter: Pick<ReturnType<typeof useAgentFilter>, "query" | "matchCase" | "partial">;
    /** There is nothing on the board to filter yet. */
    readonly bare: () => boolean;
    readonly tally: Readonly<Ref<string>>;
    readonly walk: (by: 1 | -1) => boolean;
    /** Whose sessions are shown; none where access names one person. */
    readonly owners: () => ReturnType<typeof ownerSegments>;
    readonly owner: Ref<string>;
    readonly project: () => { readonly name: string; readonly hidden: number; readonly clear: () => void } | undefined;
    /** The chats side by side, to be made one: how many, and whether that is on its way. */
    readonly synthesis: () => { readonly of: number; readonly busy: boolean; readonly start: () => void };
    /** What a new agent is asked for by; none where none may be. */
    readonly start: () => { readonly label: string; readonly press: () => void } | undefined;
}

const FILTER = `filter`;

export const useBoardBar = (host: BoardBarHost) => {
    const t = useT();
    const words = useVocabulary();
    const { query, matchCase } = host.filter;
    const late = useLateAnswer(host.filter);

    const filterControl = (): BarControl => ({
        id: FILTER,
        icon: `search`,
        label: words.value.searchAgentsHint,
        centre: true,
        field: {
            text: query.value,
            hint: words.value.searchAgents,
            tally: host.tally.value,
            busy: late.value,
            toggles: [{ id: `case`, label: t(`ui.searchBar.aa`), title: t(`ui.searchBar.matchCase`), on: matchCase.value }],
            write: (text) => (query.value = text),
            step: (by) => void host.walk(by),
        },
        choose: () => (matchCase.value = !matchCase.value),
    });
    // The app knows a choice by a word, and an owner goes by an address: each is said by its place.
    const ownerControl = (options: ReturnType<typeof ownerSegments>): BarControl => ({
        id: `whose`,
        icon: `users`,
        label: t(`agents.agentsView.whoseSessions`),
        choices: options.map(({ label, title, value }, at) => ({ id: `owner-${at}`, label, title, on: value === host.owner.value })),
        choose: (choice) => {
            const chosen = options.find((_, at) => `owner-${at}` === choice);
            if (chosen !== undefined) {
                host.owner.value = chosen.value;
            }
        },
    });

    useBarControls(() => {
        if (!host.carried.value) {
            return [];
        }
        const [owners, project, synthesis, start] = [host.owners(), host.project(), host.synthesis(), host.start()];
        return [
            ...(host.bare() ? [] : [filterControl()]),
            ...(owners.length === 0 ? [] : [ownerControl(owners)]),
            ...(project === undefined
                ? []
                : [
                      {
                          id: `project`,
                          icon: `folder-open`,
                          label: project.name,
                          title: t(`ui.projectChip.clickShowsAll`),
                          named: true,
                          on: true,
                          count: project.hidden,
                          press: project.clear,
                      },
                  ]),
            ...(synthesis.of < 2
                ? []
                : [
                      {
                          id: `synthesize`,
                          icon: `sparkles`,
                          label: t(`agents.agentsView.synthesize`),
                          named: true,
                          count: synthesis.of,
                          off: synthesis.busy,
                          press: synthesis.start,
                      },
                  ]),
            ...(start === undefined ? [] : [{ id: `new-agent`, icon: `plus`, label: start.label, named: true, press: start.press }]),
        ];
    });
    /** Into the field there, for the key that goes to the one on the board. */
    return { focus: (): void => focusBarField(FILTER) };
};
