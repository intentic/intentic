import { type AgentRunPicker, useAgentRunPick } from "@intentic/ui";
import type { NoticeModel } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef } from "vue";
import type { InboxFinding, InboxFixPress } from "@intentic/extension-api";
import { shellModelPicking } from "../../models/conversations/accounts/shellModelPicking";
import { type Operation, type Operations, useOperations } from "../../workbench/operations/operations";
import { INBOX_FIXES, type InboxRow } from "./inboxSources";

export interface FindingPresses {
    readonly picker: AgentRunPicker;
    /** Either press is on its way, which holds both. */
    readonly pressing: ComputedRef<boolean>;
    /** It is the one that takes the finding away. */
    readonly finishing: ComputedRef<boolean>;
    /** Why the last press on this finding did not go through. */
    readonly failure: ComputedRef<Operation["failure"]>;
    /** The press that puts an agent on it, where its source takes one. */
    readonly fixable: ComputedRef<InboxFinding["fix"]>;
    readonly fix: () => void;
    /** The press that takes it away. */
    readonly done: ComputedRef<InboxFinding["done"]>;
    readonly finish: () => void;
}

type Fixes = Operations<void, NoticeModel>;

// A started agent says itself (the row moves under "An agent is on it", the source opens its chat), and a finding taken away
// is gone from the list; a refusal that ends with nobody watching still raises a receipt.
const press = (fixes: Fixes, key: string, what: string, failed: string, task: () => Promise<void>): void =>
    void fixes.run(key, { tag: key, what, failed, quietWhen: () => true, task });

/** Puts an agent on a finding, where its source takes one: `picked` is what the reader set beside the press. */
export const fixFinding = (fixes: Fixes, { source, finding, key }: InboxRow, picked: InboxFixPress = {}): void => {
    if (source.fix !== undefined && fixes.at(key)?.state !== `running`) {
        press(fixes, key, finding.fix?.label ?? finding.title, t(`inbox.row.pressFailed`), () => source.fix!(finding.id, picked));
    }
};

/** Takes a finding away, where its source lets the reader say it is done. */
export const finishFinding = (fixes: Fixes, { source, finding, key }: InboxRow): void => {
    if (source.done !== undefined && finding.done !== undefined && fixes.at(key)?.state !== `running`) {
        press(fixes, key, finding.done.label, t(`inbox.row.doneFailed`), () => source.done!(finding.id));
    }
};

/**
 * What a finding is pressed with, one run a finding wherever it is drawn (the Inbox's row, the board's card): the press
 * outlives the row in the operations ledger, since the list moves under it as sources poll.
 */
export const useFindingPresses = (row: () => InboxRow): FindingPresses => {
    const finding = computed<InboxFinding>(() => row().finding);
    // The source's own job rides the run button, so its caret re-points the model as the source's board did.
    const picker = useAgentRunPick(shellModelPicking, row().finding.fix?.role ?? ``, () => finding.value.fix?.attempt);
    const fixes = useOperations(INBOX_FIXES);
    const run = computed(() => fixes.at(row().key));
    const pressing = computed(() => run.value?.state === `running`);
    const fixable = computed(() => (row().source.fix === undefined ? undefined : finding.value.fix));
    const fix = (): void => {
        if (pressing.value) {
            return;
        }
        // A source with no model job takes no pick: its backend chooses, and the press carries nothing for it.
        const picked = finding.value.fix?.role === undefined ? {} : { pick: picker.overridden.value ? picker.model.value : undefined, resume: picker.resume.value, booking: picker.booking.value };
        picker.clear();
        fixFinding(fixes, row(), picked);
    };
    const done = computed(() => (row().source.done === undefined ? undefined : finding.value.done));
    const finish = (): void => finishFinding(fixes, row());
    const finishing = computed(() => pressing.value && run.value?.what === done.value?.label);
    return { picker, pressing, finishing, failure: computed(() => run.value?.failure), fixable, fix, done, finish };
};
