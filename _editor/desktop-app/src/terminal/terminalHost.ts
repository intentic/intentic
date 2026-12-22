import { Channel, invoke } from "@tauri-apps/api/core";
import type { LocalTerminal, LocalTerminalsHost } from "@intentic/web/local-host";
import { AppSocket } from "./appSocket";

// This computer's own shells, answered by the app (src-tauri/src/terminals.rs): each is one of its commands, and a
// terminal's bytes come on a channel of its own rather than over a port another program could reach.

export const terminalsHost = (): LocalTerminalsHost => ({
    list: () => invoke<readonly LocalTerminal[]>(`terminals_list`),
    open: ({ session, cols, rows, away }) =>
        new AppSocket({
            attach: (heard) =>
                invoke<number>(`terminal_attach`, {
                    name: session,
                    cols: Number(cols),
                    rows: Number(rows),
                    away: away !== undefined,
                    said: Object.assign(new Channel<unknown>(), { onmessage: heard }),
                }),
            say: (viewer, said) => invoke(`terminal_say`, { viewer, said }),
        }),
    close: (name) => invoke(`terminal_close`, { name }),
});
