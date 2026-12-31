import { useRouter } from "vue-router";
import { inIntenticBrowser } from "../../app/environments/presence/intenticBrowser";
import { frameOf, toHome } from "../../lib/routes/links";
import { assistantDoor, foldedPath, unrolledPath } from "../../models/sandbox/sandboxScreen";
import { registerBuiltin } from "../../workbench/commands/builtinCommands";
import { commandsWhileMounted } from "../../workbench/commands/useCommands";

// THE ASSISTANT AND ALL SANDBOXES, by keyboard and from the palette. On a desktop (`inPlace`) the first is the same press as
// the logo on the rail (features/sandbox/gates/SandboxSwitcher.vue): the assistant of the sandbox on screen, and back to
// where the reader was when pressed again. The second is the cluster under it (shell/rail/OtherSandboxes.vue): it unrolls
// the sandboxes along the rail around the page on screen, and folds the rail back. Until 2026-12-31 the one shortcut was
// the second's, and a reader with one sandbox had no way to the assistant at all.
// A phone has no rail to unroll: there both are Home, its list of sandboxes. A tab of Intentic Browser unrolls none either.
export function useHomeCommand(inPlace = false): void {
    const router = useRouter();
    const goHome = (): void => void router.push(inPlace ? assistantDoor(router.currentRoute.value) : toHome());
    const unroll = (): void => {
        const route = router.currentRoute.value;
        void router.push(frameOf(route) === `home` ? (foldedPath(route) ?? route.fullPath) : unrolledPath(route));
    };
    commandsWhileMounted(() => [
        registerBuiltin(`view.home`, goHome),
        ...(inPlace && !inIntenticBrowser() ? [registerBuiltin(`view.allSandboxes`, unroll)] : []),
    ]);
}
