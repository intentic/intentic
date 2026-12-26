import { inject, type InjectionKey } from "vue";
import type { AgentRunChoice, NoticeModel } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { startAgent } from "../../../models/fleet/agentActions";
import { extensionBrief } from "../../../models/sandbox/extensionBrief";
import { type OperationView, useOperation } from "../../../workbench/operations/operations";
import { SECTION } from "./extensionWork";
import { runInstalled } from "./useExtensionUpdates";

// A NEW EXTENSION, MADE TO THE END IN ONE LEDGER RUN (NewExtensionDialog.vue asks the name). The directory is written,
// the wish is handed to an agent, and the extension host is reloaded so the new extension runs, all as the creation's
// own task: the dialog, or the section behind it, may be gone by the time the write lands, and an `emit` after an await
// is dropped once they are, taking any step that rode on it along. Only the way to its page is left to the dialog.

/** What a creation writes: the extension's id and the directory it was written into. */
export interface CreatedExtension {
    readonly id: string;
    readonly dir: string;
}

/** What a creation reaches beyond the daemon's write: the host it reloads, and the agent it hands a wish to. */
export interface CreationSeams {
    readonly reload: () => Promise<void>;
    readonly startAgent: (brief: string, run: AgentRunChoice | undefined) => void;
}

export const CREATION_SEAMS: InjectionKey<CreationSeams> = Symbol(`extension-creation`);

const REAL: CreationSeams = { reload: runInstalled, startAgent: (brief, run) => void startAgent(brief, undefined, run) };

export interface ExtensionCreation {
    readonly creation: OperationView<CreatedExtension, NoticeModel>;
    /** Creates `publisher.name`; the ended run, or undefined when one was already under way. */
    readonly start: (publisher: string, name: string, wish: string, run?: AgentRunChoice) => ReturnType<OperationView<CreatedExtension, NoticeModel>[`run`]>;
}

export const useExtensionCreation = (create: (publisher: string, name: string) => Promise<CreatedExtension>): ExtensionCreation => {
    const seams = inject(CREATION_SEAMS, REAL);
    const creation = useOperation<CreatedExtension>(`${SECTION}/create`);
    const start: ExtensionCreation[`start`] = (publisher, name, wish, run) => {
        const id = `${publisher}.${name}`;
        return creation.run({
            what: t(`sandbox.newExtensionDialog.creating`, { id }),
            done: () => t(`sandbox.newExtensionDialog.created`, { id }),
            failed: t(`sandbox.newExtensionDialog.couldNotCreate`),
            task: async () => {
                const made = await create(publisher, name);
                if (wish !== ``) {
                    seams.startAgent(extensionBrief({ ...made, wish }), run);
                }
                // Written but not yet running until the host reconciles, as after an install (ExtensionsBrowse.vue).
                await seams.reload();
                return made;
            },
        });
    };
    return { creation, start };
};
