import { t } from "@intentic/ui/i18n";
import { computed, type Ref, watch } from "vue";
import { useAccessRequests } from "../../client/sandbox/access/accessRequest";
import { useTier } from "../../client/sandbox/useTier";
import { useExtensions } from "../../models/extensions/useExtensions";
import { asksStanding } from "../../models/fleet/board/asksStanding";
import { boardReader } from "../../models/fleet/boardReader";
import { accessAsk, askMatches, askOrder, type BoardAsk, extensionAsk, installAsk } from "./boardAsks";
import { askSources, asksOf } from "./askSources";

/* Gathered from the stores that already hold each part: the extensions list, the access requests and each extension's own
   module state. Every read here is one the shell makes anyway, so the Agents tile counts them with the board closed. */
const useAsks = (): Readonly<Ref<readonly BoardAsk[]>> => {
    const { tier } = useTier();
    const { pending } = useExtensions();
    // People's requests are the owner's alone to read, and letting an extension run is a maintainer's yes: below either the
    // daemon refuses the press, so it is no ask of this reader's.
    const { requests } = useAccessRequests(computed(() => tier.value === `owner`));
    return computed(() =>
        askOrder([
            ...requests.value.map((request) => accessAsk(request, t(`sandbox.accessRequests.wants.${request.want}`))),
            ...(boardReader.value.operates ? pending.value : []).map((extension) =>
                installAsk(extension, { kind: t(`agents.asks.extension`), context: extension.approvedBefore ? t(`agents.asks.installMore`) : t(`agents.asks.installFirst`) }),
            ),
            ...askSources().flatMap((entry) => asksOf(entry).map((ask) => extensionAsk(entry, ask))),
        ]),
    );
};

export interface BoardAsksHost {
    readonly archive: () => boolean;
    readonly filter: { readonly active: Readonly<Ref<boolean>>; readonly needle: Readonly<Ref<string>>; readonly matchCase: Readonly<Ref<boolean>> };
}

/** The cards Attention draws: every one, or a query's matches; none over the archive. */
export const useBoardAsks = ({ archive, filter }: BoardAsksHost): Readonly<Ref<readonly BoardAsk[]>> => {
    const asks = useAsks();
    return computed(() => {
        if (archive()) {
            return [];
        }
        return filter.active.value ? asks.value.filter((ask) => askMatches(ask, filter.needle.value, filter.matchCase.value)) : asks.value;
    });
};

/** Called once from the shell, so the Agents tile counts them with the board closed. */
export const trackAsks = (): void => {
    const asks = useAsks();
    watch(
        () => asks.value.length,
        (count) => (asksStanding.value = count),
        { immediate: true },
    );
};
