import { useRouter } from "vue-router";
import { here, page } from "../../lib/routes/links";
import { registerBuiltin } from "../../workbench/commands/builtinCommands";
import { commandsWhileMounted } from "../../workbench/commands/useCommands";
import { chatFills, chatTucked, toggleChatFills, toggleChatFloating, toggleChatTucked } from "../../models/conversations/panel/chatPanelLayout";
import { useChatFloating } from "../../models/conversations/panel/chatFloating";
import { toggleBrowsersFloating, useBrowsersFloating } from "../../workbench/browsers/browsersFloating";
import { useTerminalPanel } from "../../models/terminal/useTerminalPanel";
import { useTerminalFloating } from "../../features/terminal/terminalFloating";
import { useQuickOpen } from "../../workbench/commands/useQuickOpen";
import { doorTo } from "../../workbench/navigation/doors";
import { useTerminalDoor } from "../../components/heldPlace";
import { t } from "@intentic/ui/i18n";

// Core shell's built-in actions: what the shell can *do*, against the panels it owns. Where these commands can take
// you is useNavigationCommands' half, derived from the rail and the hubs rather than listed. Each handler calls the
// real composable directly; what each command is called and bound to is declared once, in builtinCommands.ts.
export function useShellCommands(): void {
    const router = useRouter();
    const terminal = useTerminalPanel();
    // A terminal is a maintainer's (components/heldPlace.ts): below one its commands are not offered at all, rather than
    // listed and doing nothing, since the daemon refuses the socket they would open.
    const terminalDoor = useTerminalDoor();
    const chat = useChatFloating();
    const terminalFloat = useTerminalFloating();
    const browsersFloat = useBrowsersFloating();
    const { isOpen, mode } = useQuickOpen();

    // The three window toggles' titles say which way a press goes, so they are read live from the state.
    const dockWord = (floats: boolean): string => (floats ? t(`shell.useShellCommands.dockBack`) : t(`shell.useShellCommands.moveIntoNewWindow`));
    commandsWhileMounted(() => [
        registerBuiltin(`workspace.goToAnything`, (): void => {
            mode.value = `all`;
            isOpen.value = true;
        }),
        registerBuiltin(`workspace.commandPalette`, (): void => {
            mode.value = `commands`;
            isOpen.value = true;
        }),
        registerBuiltin(`view.settings`, (): void => void router.push(doorTo(here(page.account())))),
        registerBuiltin(`chat.toggleFloating`, () => toggleChatFloating(), { title: () => dockWord(chat.floats.value) }),
        // In-app counterpart to the pop-out: the chat folded into the strip at the window's edge, or back.
        registerBuiltin(`chat.toggleTucked`, () => toggleChatTucked(), {
            title: () => (chatTucked.value ? t(`shell.useShellCommands.showChat`) : t(`shell.useShellCommands.tuckChat`)),
        }),
        registerBuiltin(`chat.toggleFills`, () => toggleChatFills(), {
            title: () => (chatFills.value ? t(`shell.useShellCommands.showPageBeside`) : t(`shell.useShellCommands.chatOverPage`)),
        }),
        // The jump to its area is a destination (useNavigationCommands), like every other area's.
        registerBuiltin(`browsers.toggleFloating`, () => toggleBrowsersFloating(), { title: () => dockWord(browsersFloat.floats.value) }),
    ]);
    commandsWhileMounted(
        (open) =>
            open
                ? [
                      registerBuiltin(`terminal.toggle`, () => terminal.toggle()),
                      registerBuiltin(`terminal.new`, () => terminal.spawnShell()),
                      registerBuiltin(
                          `terminal.toggleFloating`,
                          (): void => {
                              // Open first: popping out a closed panel would float an empty window.
                              terminal.setOpen(true);
                              terminalFloat.toggle();
                          },
                          { title: () => dockWord(terminalFloat.floats.value) },
                      ),
                  ]
                : [],
        () => terminalDoor.value,
    );
}
