// The one setting a turn run "as the daemon composes it" (TurnAsk.silenceMs) changes: the silence window of every stall
// guard the provider modules lay over their loops (runtimes/decorators/stall-guard.ts). The suite routes stallGuarded
// through this window, and a driver sets it for exactly the turn that asked; undefined leaves the production window.
export interface StallWindow {
    ms: number | undefined;
}

export const stallWindow: StallWindow = { ms: undefined };
