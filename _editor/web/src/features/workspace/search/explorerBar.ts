import { useT } from "@intentic/ui/i18n";
import { barHasControls, focusBarField, useBarControls } from "../../../workbench/bar/barControls";
import { matchToggles } from "../../../models/workspace/search/useSearchOptions";
import type { ExplorerSearchBox } from "./useExplorerSearch";

// THE EXPLORER'S SEARCH FIELD ON THE BROWSER'S BAR (workbench/bar/barControls.ts), where the workspace is a tab of Intentic
// Browser: the one field, in the middle of the bar, where the board has its own. Its scope and what the list leaves out stay
// over the list they are about (ExplorerSearchBar.vue).

export interface ExplorerBarHost {
    readonly search: ExplorerSearchBox;
    /** Brings an answer on screen, where none is: its column folded, say, or showing something else. */
    readonly reveal: () => void;
    /** The keyboard into the file tree. */
    readonly enterTree: () => void;
}

const FILES = `files`;

export const useExplorerBar = ({ search, reveal, enterTree }: ExplorerBarHost) => {
    const t = useT();
    const { filter, contentMode, results } = search;
    const toggleId = (at: number): string => `match-${at}`;
    useBarControls(() => {
        const name = contentMode.value ? t(`workspace.words.searchInFiles`) : t(`workspace.workspaceDesktop.filterFiles`);
        const toggles = contentMode.value ? matchToggles() : [];
        return [
            {
                id: FILES,
                icon: `search`,
                label: name,
                centre: true,
                field: {
                    text: filter.value,
                    hint: name,
                    busy: contentMode.value && (results.searching.value || results.pending.value),
                    toggles: toggles.map(({ label, title, state }, at) => ({ id: toggleId(at), label, title, on: state.value })),
                    write: (text) => {
                        filter.value = text;
                        if (text !== ``) {
                            reveal();
                        }
                    },
                    // Matches in the files are no tree: there is nothing there the arrows walk.
                    ...(contentMode.value ? {} : { enter: enterTree }),
                },
                choose: (choice) => {
                    const toggle = toggles.find((_, at) => toggleId(at) === choice);
                    if (toggle !== undefined) {
                        toggle.state.value = !toggle.state.value;
                    }
                },
            },
        ];
    });
    return { carried: barHasControls(), focus: (): void => focusBarField(FILES) };
};
