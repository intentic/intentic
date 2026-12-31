import type { ModelRung, PickedModel } from "@intentic/extension-api";
import { turnPins } from "@intentic/sandbox-contract/models/model-pins";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { computed, type ComputedRef, effectScope } from "vue";
import { setupsView, type SetupView } from "../features/sandbox/agent-settings/models/modelSetups";
import { setupName } from "../features/sandbox/agent-settings/models/roleWords";
import { catalogsReading, readConnectedCatalogs, readLatestCatalogs, roleSources } from "../models/providers/roleModel";
import { useSandboxSettings } from "../models/sandbox/useSandboxSettings";

// `api.models.rungs`: the model ladder as the Jobs page draws it (setupsView over the shell's own settings and the
// connected catalogs), so a rung an extension offers holds the models that page shows. Read in one scope the first read
// opens and nothing stops, so the settings read outlives the view that asked first, as a run button's job does
// (shellModelPicking.ts). No jobs are asked for: which job is on which rung is that page's to show.
const scope = effectScope(true);
let ladder: ComputedRef<readonly SetupView[]> | undefined;

const setups = (): readonly SetupView[] => {
    ladder ??= scope.run(() => {
        const { settings } = useSandboxSettings();
        return computed<readonly SetupView[]>(() => {
            const stored = settings.value;
            if (stored === undefined) {
                return [];
            }
            const view = setupsView({ modelSetups: stored.modelSetups ?? [], roleSetups: stored.roleSetups }, roleSources.value, [], [], catalogsReading.value).setups;
            // A preset nobody edited is worked out from the connected catalogs, read once something asks, and an entry on
            // the latest of its line from its provider's.
            if (view.some((setup) => setup.derived)) {
                readConnectedCatalogs();
            } else {
                readLatestCatalogs(view.flatMap((setup) => setup.pins));
            }
            return view;
        });
    });
    return ladder?.value ?? [];
};

const rungOf = (setup: SetupView, name: (pin: ModelPin) => PickedModel): ModelRung => {
    const said = setupName(setup);
    const rung: ModelRung = { id: setup.id, name: said === `` ? setup.id : said, models: turnPins(setup.pins, roleSources.value).map((pin) => name(pin)) };
    return setup.preset === undefined ? rung : { ...rung, preset: setup.preset };
};

/** Every rung, presets cheapest first and then the owner's own, the models a run can take named by `name`; empty until settings are read. */
export const modelRungs = (name: (pin: ModelPin) => PickedModel): readonly ModelRung[] => setups().map((setup) => rungOf(setup, name));
