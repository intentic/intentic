import { cliProxyIdOf } from "@intentic/sandbox-contract/models/provider-specs";
import { humanizeModelId } from "@intentic/sandbox-contract/models/model-label";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { KeyedProvider } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";

// The translator's own table of each provider's models (`/routing/model-definitions/<provider>`), the same for every account.

/** How the translator's Management API is reached. */
export interface TranslatorReach {
    readonly fetchFn: typeof fetch;
    readonly managementUrl: string;
    readonly managementToken: string;
}

interface TableRow {
    readonly id?: string;
    readonly display_name?: string;
    readonly description?: string;
    readonly thinking?: { readonly levels?: string[] };
    readonly context_length?: number;
}

/** A provider's rows as the table writes them. Rejects where the translator does not answer. */
export const tableRows = async (reach: TranslatorReach, provider: KeyedProvider, signal?: AbortSignal): Promise<readonly TableRow[]> => {
    const response = await reach
        .fetchFn(`${reach.managementUrl}/routing/model-definitions/${cliProxyIdOf(provider) ?? provider}`, {
            headers: { authorization: `Bearer ${reach.managementToken}` },
            ...(signal === undefined ? {} : { signal }),
        })
        .catch((error: unknown) => {
            throw new Error(`${provider} model catalog unavailable (unreachable)`, { cause: error });
        });
    if (!response.ok) {
        throw new Error(`${provider} model catalog unavailable (${String(response.status)})`);
    }
    return ((await response.json()) as { models?: TableRow[] }).models ?? [];
};

/** The same rows as a picker lists them. */
export const tableModels = async (reach: TranslatorReach, provider: KeyedProvider): Promise<Model[]> =>
    (await tableRows(reach, provider)).flatMap((model) =>
        model.id === undefined || model.id === ""
            ? []
            : [
                  {
                      id: model.id,
                      label: model.display_name ?? humanizeModelId(model.id),
                      ...(model.description !== undefined && model.description !== "" ? { description: model.description } : {}),
                      ...(model.thinking?.levels !== undefined ? { efforts: model.thinking.levels } : {}),
                  },
              ],
    );
