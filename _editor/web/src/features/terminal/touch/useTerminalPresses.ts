import { watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { here, isPage, page } from "../../../lib/routes/links";
import { terminalPresses } from "../../../models/terminal/useTerminalPanel";

/** On a phone the terminal is a page, not a panel under every view: a press that asks to see it goes there, on the
 *  terminal it asked for. Before, every such press outside the page did nothing a reader could see. */
export const useTerminalPresses = (): void => {
    const route = useRoute();
    const router = useRouter();
    watch(terminalPresses, () => {
        if (!isPage(route, `terminal`)) {
            void router.push(here(page.terminal()));
        }
    });
};
