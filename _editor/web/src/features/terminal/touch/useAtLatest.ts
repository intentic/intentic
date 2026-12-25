import type { IDisposable } from "@xterm/xterm";
import { useDevice } from "@intentic/ui";
import { onScopeDispose, ref, type Ref, watch } from "vue";
import type { TerminalSession } from "../terminalSession";

// Whether the terminal on screen shows its newest line, and the way back to it: 30,000 lines up there is no swiping home.
// Read under a finger alone: a mouse has the scrollbar.

export const useAtLatest = (activeName: Readonly<Ref<string | undefined>>, sessionOf: (name: string) => Pick<TerminalSession, `term`> | undefined) => {
    const { coarse } = useDevice();
    const atLatest = ref(true);
    let watched: IDisposable[] = [];
    const unwatch = (): void => {
        for (const listener of watched.splice(0)) {
            listener.dispose();
        }
    };
    const active = (): Pick<TerminalSession, `term`> | undefined => (activeName.value === undefined ? undefined : sessionOf(activeName.value));
    watch(
        [activeName, coarse],
        () => {
            unwatch();
            const term = coarse.value ? active()?.term : undefined;
            const read = (): void => {
                atLatest.value = term === undefined || term.buffer.active.viewportY >= term.buffer.active.baseY;
            };
            read();
            watched = term === undefined ? [] : [term.onScroll(read), term.buffer.onBufferChange(read)];
        },
        { immediate: true },
    );
    onScopeDispose(unwatch);
    return { atLatest, toLatest: (): void => active()?.term.scrollToBottom() };
};
