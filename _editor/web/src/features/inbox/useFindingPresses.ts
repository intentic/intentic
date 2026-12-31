import { type AgentRunPicker, useAgentRunPick } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, type ComputedRef } from "vue";
import type { InboxFinding } from "@intentic/extension-api";
import { shellModelPicking } from "../../models/conversations/accounts/shellModelPicking";
import { type Operation, useOperations } from "../../workbench/operations/operations";
import { INBOX_FIXES, type InboxRow } from "./inboxSources";

export interface FindingPresses {
    readonly picker: AgentRunPicker;
    readonly pressing: ComputedRef<boolean>;
    /** Why the last press on this finding did not go through. */
    readonly failure: ComputedRef<Operation["failure"]>;
    /** The press that puts an agent on it, where its source takes one. */
    readonly fixable: ComputedRef<InboxFinding["fix"]>;
    readonly fix: () => void;
    /** The press that takes it away. */
    readonly done: ComputedRef<InboxFinding["done"]>;
    readonly finish: () => void;
}

/**
 * What a finding is pressed with, one run a finding wherever it is drawn (the Inbox's row, the board's card): the press
 * outlives the row in the operations ledger, since the list moves under it as sources poll.
 */
export const useFindingPresses = (row: () => InboxRow): FindingPresses => {
    const t = useT();
    const finding = computed<InboxFinding>(() => row().finding);
    // The source's own job rides the run button, so its caret re-points the model as the source's board did.
    const picker = useAgentRunPick(shellModelPicking, row().finding.fix?.role ?? ``, () => finding.value.fix?.attempt);
    const fixes = useOperations(INBOX_FIXES);
    const run = computed(() => fixes.at(row().key));
    const pressing = computed(() => run.value?.state === `running`);
    const press = (what: string, failed: string, task: () => Promise<void>): void => {
        const { key } = row();
        // A started agent says itself (the row moves under "An agent is on it", the source opens its chat), and a finding
        // taken away is gone from the list; a refusal that ends with nobody watching still raises a receipt.
        void fixes.run(key, { tag: key, what, failed, quietWhen: () => true, task });
    };
    const fixable = computed(() => (row().source.fix === undefined ? undefined : finding.value.fix));
    const fix = (): void => {
        const start = row().source.fix;
        if (start === undefined || pressing.value) {
            return;
        }
        const { id, title, fix: offered } = finding.value;
        // A source with no model job takes no pick: its backend chooses, and the press carries nothing for it.
        const picked = offered?.role === undefined ? {} : { pick: picker.overridden.value ? picker.model.value : undefined, resume: picker.resume.value, booking: picker.booking.value };
        picker.clear();
        press(offered?.label ?? title, t(`inbox.row.pressFailed`), () => start(id, picked));
    };
    const done = computed(() => (row().source.done === undefined ? undefined : finding.value.done));
    const finish = (): void => {
        const end = row().source.done;
        if (end === undefined || done.value === undefined || pressing.value) {
            return;
        }
        const { id } = finding.value;
        press(done.value.label, t(`inbox.row.doneFailed`), () => end(id));
    };
    return { picker, pressing, failure: computed(() => run.value?.failure), fixable, fix, done, finish };
};
