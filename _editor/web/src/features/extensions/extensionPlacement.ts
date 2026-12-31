import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { t } from "@intentic/ui/i18n";

// What the sandbox did about an extension that failed the others beside it: it runs apart from them now, or, once it
// failed there as well, it is stopped until somebody starts it again. Said for the extension as a whole, whichever of its
// parts it was: its backend, or a connection it keeps open.

export interface ExtensionPlacement {
    /** Stopped, and waiting for a person to start it again; else it runs, from a place of its own. */
    readonly stopped: boolean;
    /** The whole of it in one sentence, with what it did. */
    readonly line: string;
}

export const placementOf = ({ backend, processes = [] }: Pick<ExtensionSummary, "backend" | "processes">): ExtensionPlacement | undefined => {
    const parts = backend === undefined ? processes : [backend, ...processes];
    const stopped = parts.find((part) => part.switchedOff !== undefined)?.switchedOff;
    if (stopped !== undefined) {
        return { stopped: true, line: t(`extensions.extensionPlacement.stopped`, { why: stopped.why }) };
    }
    const moved = parts.find((part) => part.movedOut !== undefined)?.movedOut;
    return moved === undefined ? undefined : { stopped: false, line: t(`extensions.extensionPlacement.apart`, { why: moved.why }) };
};
