import type { DockHost, DockOver, DockState } from "@intentic/web/local-host";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";

// The dock as the app keeps it (src-tauri/src/dock.rs): what is in it, and what is pressed there.

const heard = <Said>(event: string, listener: (said: Said) => void): (() => void) => {
    const listening = getCurrentWebview().listen<Said>(event, ({ payload }) => listener(payload));
    return () => void listening.then((stop) => stop());
};

export const dockHost = (): DockHost => ({
    state: () => invoke<DockState>(`dock_state`),
    onState: (listener) => heard(`desktop://dock`, listener),
    onOver: (listener) => heard<DockOver | null>(`desktop://dock-over`, (over) => listener(over ?? undefined)),
    onPointer: (listener) => heard<number | null>(`desktop://dock-pointer`, (x) => listener(x ?? undefined)),
    drawn: () => invoke(`dock_drawn`),
    reach: (height, holds) => invoke(`dock_reach`, { height, holds }),
    press: (press) => invoke(`dock_press`, { press }),
});
