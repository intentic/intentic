import { t } from "@intentic/ui/i18n";
import type { AddCapabilityInput, CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { CapabilityProbe, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { computed, getCurrentScope, onScopeDispose, type Ref } from "vue";
import { useOperation } from "../../workbench/operations/operations";
import type { CapabilityForm } from "./capabilityForm";
import type { ContributionOf } from "./model/effects";
import { checksFirst } from "../../models/capabilities/connect/connectRun";
import { probeCapability } from "../../models/capabilities/useCapabilities";
import { buildConfig } from "../../models/capabilities/form";

// The form's Test: lets the daemon dial the service the way the connection would (capabilities/probe.ts) and shows its
// own words back. It answers "does this still work" for a connection as it is stored: a new one, and a changed one, are
// asked about by the press that saves them (capabilitySubmit.ts). `checked: false` retires the button rather than
// claiming failure.
// The dial is the tile's, in the operations ledger, so a reader who leaves mid-test comes back to it still running, or to
// why it could not be made. What it said belongs to the answers it dialled with, so it lands only on the form that
// pressed, while that form still shows the tile.

export interface ProbeHost {
    readonly selected: Readonly<Ref<CapabilityCatalogEntry | undefined>>;
    readonly form: Pick<CapabilityForm, `savedName` | `values` | `keptSecrets` | `probeResult`>;
    // The connection the form is over; a Test is of one that exists.
    readonly editing?: Readonly<Ref<CapabilitySummary | undefined>>;
    readonly contributionOf?: ContributionOf;
}

export const useCapabilityProbe = ({ selected, form, editing, contributionOf }: ProbeHost) => {
    const probe = useOperation<CapabilityProbe>(() => `capabilities/${selected.value?.id ?? ``}/probe`);
    let showing = true;
    if (getCurrentScope() !== undefined) {
        onScopeDispose(() => {
            showing = false;
        });
    }
    const runProbe = async (): Promise<void> => {
        const entry = selected.value;
        if (entry === undefined || probe.busy.value) {
            return;
        }
        form.probeResult.value = undefined;
        const input: AddCapabilityInput = { id: form.savedName.value || entry.id, kind: entry.kind, config: buildConfig(entry, form.values, form.keptSecrets.value) };
        const ended = await probe.run({
            what: t(`capabilities.capabilityProbe.testing`, { name: input.id }),
            failed: t(`capabilities.capabilityProbe.couldNotTest`),
            // What it said is drawn on the form that asked; nothing to tell anywhere else.
            quiet: true,
            task: () => probeCapability(input),
        });
        const said = ended?.state === `done` ? ended.value : undefined;
        if (said === undefined || !showing || selected.value?.id !== entry.id) {
            return;
        }
        form.probeResult.value = said;
    };
    return {
        probing: probe.busy,
        failure: probe.failure,
        // How far along the test still running is, for the form's <ProgressMeter>; undefined otherwise.
        meter: probe.meter,
        // Only over a stored connection whose service can be asked, and hidden once it answered that no test exists.
        canProbe: computed(
            () =>
                selected.value !== undefined &&
                editing?.value !== undefined &&
                checksFirst(selected.value.kind, contributionOf?.(selected.value.kind, selected.value.id)) &&
                form.probeResult.value?.checked !== false,
        ),
        runProbe,
    };
};
