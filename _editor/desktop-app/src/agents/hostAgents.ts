import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { LocalAgentsHost } from "@intentic/web/local-host";

// THE AGENTS THAT RUN ON THIS COMPUTER ITSELF, as the app answers for them (src-tauri/src/host_agents.rs): a first
// message the app holds for this window's folder. The turns themselves are the sidecar's (_devices/host-agents, served
// beside the folder's files). (2026-12-08) The reader's yes to agents here went through the app too, until the step
// that asked for it was removed: agents on this computer are simply on.

// The app holds a first message for some window's folder: each window asks whether it is its own.
const DRAFT_EVENT = `desktop://host-agents-draft`;

export const hostAgentsHost = (): LocalAgentsHost => ({
    takeDraft: async () => (await invoke<string | null>(`host_agents_take_draft`)) ?? undefined,
    onDraft: (listener: () => void) => {
        const heard = listen(DRAFT_EVENT, () => listener());
        return () => {
            // allow(silent-catch): a listener that never attached has nothing to detach
            void heard.then((stop) => stop()).catch(() => undefined);
        };
    },
});
