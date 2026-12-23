import type { AddCapabilityInput, CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { NoticeModel } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { askedService, askService, CheckRefused, type ConnectRun, followApply } from "../../../models/capabilities/connect/connectRun";
import { submittingWords } from "../../../models/capabilities/form";
import { keyRequestScope } from "../../../models/capabilities/keyRequest";
import { sshKeyScope } from "../../../models/capabilities/sshKey";
import { dismissOperation, operationsUnder, type RunOptions } from "../../../workbench/operations/operations";
import { type KindSlots, type SaveContext, slotsOf } from "../kinds/kindSlots";

// One press on a tile's form, as the run the operations ledger keeps: the service is asked whether it takes the answers,
// then they are written, then a kind's own second write. What the page does with how it ended is the page's
// (capabilitySubmit.ts).

/** What a press took from the form, which may be reseeded or gone by the time the write lands. */
export interface ConnectionPress {
    readonly entry: CapabilityCatalogEntry;
    /** The name it is saved under, until the service names the account. */
    readonly id: string;
    readonly config: Record<string, string>;
    readonly wasEditing: boolean;
    /** Whether the service is asked first. */
    readonly checks: boolean;
    readonly context: SaveContext;
    readonly add: (input: AddCapabilityInput, onLine?: (line: Record<string, unknown>) => void) => Promise<void>;
    /** The service said whose the credential is: the name to save it under now. */
    readonly heard: (who: string) => string;
    /** About to be written under this name. */
    readonly writing: (id: string) => void;
    /** Written, before the kind's own second write. */
    readonly written: () => void;
}

// A kind's second write (the wallet's caps, to the platform) refused after the daemon took the tile: said apart from a
// refused add, since the tile itself was saved.
class AfterSaveRefused extends Error {
    constructor(
        readonly reason: unknown,
        readonly title: string,
    ) {
        super(`a save's second write was refused`);
    }
}

const afterSave = async ({ afterSave: second }: KindSlots, config: Record<string, string>): Promise<void> => {
    if (second === undefined) {
        return;
    }
    try {
        await second.run(config);
    } catch (caught) {
        throw new AfterSaveRefused(caught, second.refused());
    }
};

// A saved connection has spent the credentials the form made for it, even if a later setup step fails.
const spentKeys = (entry: string): void => {
    for (const made of [...operationsUnder(sshKeyScope(entry)), ...operationsUnder(keyRequestScope(entry))]) {
        dismissOperation(made.key);
    }
};

// Why a save ended badly, over the cause: the check's own answer needs no more than whom it came from.
const refusalNotice = (caught: unknown, run: ConnectRun): NoticeModel => {
    if (caught instanceof CheckRefused) {
        return { tone: `danger`, title: t(`capabilities.connectSteps.couldNotConnect`, { service: run.service }), detail: caught.message };
    }
    if (caught instanceof AfterSaveRefused) {
        return noticeFrom(caught.reason, caught.title);
    }
    return noticeFrom(caught, run.adding ? t(`capabilities.capabilitySubmit.couldNotAdd`) : t(`capabilities.capabilitySubmit.couldNotSave`));
};

export interface ConnectionWrite {
    readonly options: RunOptions<void, NoticeModel, ConnectRun>;
    /** The run as it stands: the name and the account can both change on the way. */
    readonly run: () => ConnectRun;
}

export const connectionWrite = (press: ConnectionPress): ConnectionWrite => {
    const { entry, config, wasEditing, checks, context } = press;
    const slots = slotsOf(entry.kind);
    let run: ConnectRun = { id: press.id, adding: !wasEditing, service: askedService(entry, config), checks, step: checks ? `check` : `apply` };
    const input = (): AddCapabilityInput => ({ id: run.id, kind: entry.kind, config });
    const what = (): string => submittingWords(entry.kind, wasEditing, run.id);
    return {
        run: () => run,
        options: {
            what: what(),
            progress: run,
            failed: (caught) => refusalNotice(caught, run),
            task: async (report) => {
                if (checks) {
                    const said = await askService(input(), context.preflight);
                    // The service has named the account, so a name nobody typed can follow it: `github-ada`, not `github-2`.
                    const id = said?.who === undefined ? run.id : press.heard(said.who);
                    run = { ...run, id, checks: said !== undefined, who: said?.who, step: `apply` };
                    report.progress(run);
                    report.facts({ what: what() });
                }
                press.writing(run.id);
                // Only a check that may refuse it (a GPU ask on the host) waits: every other add starts its write at once.
                const checking = slots.beforeSave?.(input(), context);
                if (checking !== undefined) {
                    await checking;
                }
                await press.add(input(), followApply(report, run));
                press.written();
                spentKeys(entry.id);
                await afterSave(slots, config);
            },
        },
    };
};
