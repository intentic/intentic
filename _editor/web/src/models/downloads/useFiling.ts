import { CAPABILITY_CATALOG } from "@intentic/capability-catalog";
import { shortModelLabel } from "@intentic/sandbox-contract/models/model-label";
import { pinKinds } from "@intentic/sandbox-contract/models/model-pins";
import type { FiledDownload, Filing, FilingRule, NewFolder } from "@intentic/sandbox-contract/schemas/filing";
import { t } from "@intentic/ui/i18n";
import { computed, type MaybeRefOrGetter, toValue, watch } from "vue";
import { floorUnlessPushed } from "../../client/sandbox/daemon/runtimePushes";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { queryClient } from "../../lib/queryPersistence";
import { rpcKey } from "../../lib/queryKeys";
import { suggestName } from "../capabilities/tiles";
import { useCapabilities } from "../capabilities/useCapabilities";
import { modelChoiceLabel } from "../providers/modelPins";
import { modelLabelFor } from "../providers/providerCatalog";
import { roleSources } from "../providers/roleModel";

// WHERE THIS SANDBOX'S DOWNLOADS GO (contract schemas/filing.ts): whether files that arrive are put in the folder they
// belong in, what each folder is for, and what the person's own moves taught it. The sandbox decides; this reads and says.

export const DOWNLOADS = `downloads`;
const FILING = rpcKey(`downloads.filing`);

/** Whether this sandbox files downloads; one from before does not, and then nothing offers it. */
const hasFiling = computed(() => supportsRoute(`downloads.filing`));

export const useFiling = (enabled: MaybeRefOrGetter<boolean> = true) => {
    const { query } = useSandboxQuery({
        queryKey: FILING,
        queryFn: () => sandboxRpc.downloads.filing(),
        enabled: computed(() => toValue(enabled) && hasFiling.value),
        // allow(product-polling): only for a daemon that does not push `downloads` (floorUnlessPushed); none otherwise
        refetchInterval: computed(() => floorUnlessPushed(DOWNLOADS, 30_000)),
    });
    const filing = computed(() => query.data.value);
    const told = (next: Filing): void => {
        queryClient.setQueryData(FILING, next);
    };

    // Either press can put the job on the model ladder, which is in the settings.
    const placed = (): void => void queryClient.invalidateQueries({ queryKey: rpcKey(`settings.get`) });

    // The decision model is a connection like any other: its row says how far its download is, and that it is here.
    const { capabilities, add } = useCapabilities();
    const models = computed(() => capabilities.value.filter(({ kind }) => kind === `localmodel`));
    const held = computed(() => models.value.find(({ config }) => config[`model`] === filing.value?.model.id));
    watch(
        () => held.value?.status.state,
        () => void queryClient.invalidateQueries({ queryKey: FILING }),
    );
    const getModel = async (): Promise<void> => {
        const model = filing.value?.model;
        const card = CAPABILITY_CATALOG.find(({ id }) => id === `localmodel`);
        if (model?.state === `missing` && held.value === undefined && card !== undefined) {
            await add({ id: suggestName(card, models.value, model.label), kind: `localmodel`, config: { model: model.id } });
        }
    };

    return {
        filing,
        /** How far the model's download is, in the sandbox's words, while it is on its way. */
        getting: computed(() => (filing.value?.model.state === `loading` ? (held.value?.status.detail ?? ``) : undefined)),
        /** Why the model did not come. */
        modelFailure: computed(() => (held.value?.status.state === `error` ? held.value.status.detail : undefined)),
        /** Tried with this sandbox's own model, downloaded first where it is not here, or with what the job runs on as it stands. */
        tryIt: async (own: boolean): Promise<void> => {
            if (own) {
                await getModel();
            }
            told(await sandboxRpc.downloads.tryFiling());
            placed();
        },
        turn: async (on: boolean): Promise<void> => {
            told(await sandboxRpc.downloads.setFiling({ on }));
            placed();
            if (on && filing.value?.runsOn.length === 0) {
                await getModel();
            }
        },
        setReformat: async (reformat: boolean): Promise<void> => told(await sandboxRpc.downloads.setFiling({ reformat })),
        restore: (path: string) => sandboxRpc.downloads.restore({ path }),
        dismiss: async (): Promise<void> => told(await sandboxRpc.downloads.setFiling({ dismissed: true })),
        setFolder: async (change: { path: string; line?: string; auto?: boolean }): Promise<void> => told(await sandboxRpc.downloads.setFolder(change)),
        forget: async ({ id }: Pick<FilingRule, `id`>): Promise<void> => told(await sandboxRpc.downloads.forgetRule({ id })),
        writeLines: async (): Promise<void> => told(await sandboxRpc.downloads.writeLines()),
        file: (path: string, folder: string): Promise<FiledDownload> => sandboxRpc.downloads.file({ path, folder }),
        fileSuggested: () => sandboxRpc.downloads.fileSuggested(),
        suggestFolders: async (): Promise<readonly NewFolder[]> => (await sandboxRpc.downloads.suggestFolders()).folders,
        makeFolder: (folder: NewFolder) => sandboxRpc.downloads.makeFolder({ ...folder, files: [...folder.files] }),
    };
};

type FilingModel = Filing[`runsOn`][number];

/** A model filing runs on, by its name alone. */
export const filingModel = ({ provider, model }: FilingModel): string => shortModelLabel(modelLabelFor(provider, model));

/** What filing runs on, in the order they are asked. This sandbox's own is on a connection named after it, so it goes by its name alone. */
export const filingModels = (runsOn: readonly FilingModel[]): string =>
    runsOn
        .map((one) =>
            pinKinds(roleSources.value, one).includes(`decisions`) &&
            roleSources.value.some(({ provider, installed }) => installed && provider === one.provider)
                ? filingModel(one)
                : modelChoiceLabel(one),
        )
        .join(t(`sandbox.agentSafetyJudge.then`));

/** A rule's files in words: "PDF from moj.orange.pl". */
export const ruleFiles = ({ ext, host }: Pick<FilingRule, `ext` | `host`>): string =>
    ext === `` ? t(`downloads.filing.anyRule`, { host }) : t(`downloads.filing.kindFrom`, { kind: ext.toUpperCase(), host });

/** What a move taught, said on the file's own row, which names the site. */
export const taughtLine = ({ ext, folder }: FilingRule): string =>
    t(folder === DOWNLOADS ? `downloads.filing.nextStays` : `downloads.filing.nextGoes`, {
        kind: ext === `` ? t(`downloads.filing.file`) : ext.toUpperCase(),
    });
