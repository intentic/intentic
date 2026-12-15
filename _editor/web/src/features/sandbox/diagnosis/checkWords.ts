import type { HostCheck, HostCheckId } from "@intentic/api-contract";
import type { DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { t } from "@intentic/ui/i18n";

// A MACHINE'S CHECKS IN THE READER'S WORDS, pure. `ic` names each check in English and words its problem and remedy for a
// terminal ("restart it: ic sandbox fix does this once you say yes"); the recovery panel shows a button for that, so it
// names each check in the reader's language, says who closes it, and keeps the remedy only for a step that is theirs.

const CHECK_KEYS = {
    prerequisites: `sandbox.diagnosis.check.prerequisites`,
    "docker-app": `sandbox.diagnosis.check.dockerApp`,
    docker: `sandbox.diagnosis.check.docker`,
    wsl: `sandbox.diagnosis.check.wsl`,
    disk: `sandbox.diagnosis.check.disk`,
    container: `sandbox.diagnosis.check.container`,
    daemon: `sandbox.diagnosis.check.daemon`,
    registration: `sandbox.diagnosis.check.registration`,
    network: `sandbox.diagnosis.check.network`,
    tunnel: `sandbox.diagnosis.check.tunnel`,
    agent: `sandbox.diagnosis.check.agent`,
} as const satisfies Record<HostCheckId, string>;

const isKnown = (id: string): id is HostCheckId => Object.hasOwn(CHECK_KEYS, id);

/** A check's name in the reader's language; `ic`'s own label for one a later `ic` added. */
export const checkLabel = (check: Pick<HostCheck, "id" | "label">): string => (isKnown(check.id) ? t(CHECK_KEYS[check.id]) : check.label);

/** Who closes a finding, as two or three words beside its name; nothing where the report did not say. */
export const whoFixes = (check: Pick<HostCheck, "fix" | "state">): string | undefined => {
    if (check.state === `fixing`) {
        return t(`sandbox.diagnosis.who.fixing`);
    }
    switch (check.fix) {
        case `auto`:
            return t(`sandbox.diagnosis.who.auto`);
        case `consent`:
            return t(`sandbox.diagnosis.who.consent`);
        case `you`:
            return t(`sandbox.diagnosis.who.you`);
        case undefined:
            return undefined;
    }
};

/** Whether a finding's remedy is worth printing: only a step the reader takes. The fix's button does the others. */
export const remedyShown = (check: Pick<HostCheck, "fix" | "remedy">): boolean => check.remedy !== undefined && (check.fix === `you` || check.fix === undefined);

/* WHAT ANOTHER OF THE OWNER'S SANDBOXES SEES OF THIS ONE'S MACHINE (2026-12-15). A machine that has not reported left the
panel with nothing but "its computer may be off, asleep or offline, or Docker isn't running there", while a sibling on
the same machine had just listed its containers: proof the computer is on, its engine answers, and whether this
sandbox's container runs. Said as checks in the report's own shape, so one list draws both. */
export interface CheckLists {
    readonly findings: readonly HostCheck[];
    readonly passed: readonly HostCheck[];
}

export const doorChecks = (box: DeviceSandbox): CheckLists => {
    const passed: HostCheck[] = [check(`agent`, `ok`), check(`docker`, `ok`)];
    const findings: HostCheck[] = [];
    if (box.parked === true) {
        findings.push(check(`container`, `fail`, t(`sandbox.diagnosis.door.parked`)));
    } else if (box.asleep === true) {
        findings.push(check(`container`, `warn`, t(`sandbox.diagnosis.door.asleep`)));
    } else if (!box.running) {
        findings.push(check(`container`, `fail`, t(`sandbox.diagnosis.door.stopped`)));
    } else {
        passed.push(check(`container`, `ok`));
    }
    if (box.running && box.tunnelRunning === false) {
        findings.push(check(`tunnel`, `fail`, t(`sandbox.diagnosis.door.tunnelDown`)));
    }
    return { findings, passed };
};

const check = (id: HostCheckId, state: HostCheck[`state`], problem?: string): HostCheck =>
    problem === undefined ? { id, label: id, state } : { id, label: id, state, problem };
