import type { ComputedRef, InjectionKey } from "vue";

/* THE WAY OUT OF "NOT SANDBOXED", handed to the chat by the window on a folder of this computer (local/agents/LocalChat.vue)
   rather than reached for from here: making a sandbox from that window is the rail's own Add sandbox
   (features/sandbox/gates/switcherPlace.ts), which the chat may not import, and a test hands in its own. */

export interface SandboxPitchHost {
    /** Add sandbox from this window: the sign-in first while nobody is signed in, else the new sandbox's page. */
    readonly add: () => void;
    /** Whether the account has a sandbox already, so the press offers another rather than the first. */
    readonly hasSandboxes: ComputedRef<boolean>;
}

export const SANDBOX_PITCH: InjectionKey<SandboxPitchHost> = Symbol(`sandbox-pitch`);
