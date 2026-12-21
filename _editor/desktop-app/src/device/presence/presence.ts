import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { DesktopPresence } from "@intentic/web/local-host";
import { readonly, ref, type Ref } from "vue";

// HOW THE ACCOUNT'S SANDBOXES STAND, as the workspace reads them and tells the app (src-tauri/src/presence.rs,
// `desktop://presence`): what this window's rail draws of them, since it can ask none itself. Read once when a window
// opens, then every change heard.

const rows = ref<readonly DesktopPresence[]>([]);

/** Every sandbox's standing; empty until the workspace has been up. */
export const presence: Readonly<Ref<readonly DesktopPresence[]>> = readonly(rows);

let started: Promise<void> | undefined;

/** Read how they stand and follow it, once per window. A failed read is the console's: the next change still arrives. */
export const followPresence = (): Promise<void> =>
    (started ??= (async () => {
        // A change heard while the read is out is the newer word, which the read's answer must not take back.
        let heard = false;
        await listen<DesktopPresence[]>(`desktop://presence`, (event) => {
            heard = true;
            rows.value = event.payload;
        });
        try {
            const held = await invoke<DesktopPresence[]>(`local_presence`);
            if (!heard) {
                rows.value = held;
            }
        } catch (error) {
            console.error(`[presence] how the sandboxes stand could not be read:`, error);
        }
    })());
