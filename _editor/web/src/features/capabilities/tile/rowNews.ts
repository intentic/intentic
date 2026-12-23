import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { t } from "@intentic/ui/i18n";
import { computed, getCurrentScope, onScopeDispose, type Ref, ref, watch } from "vue";
import type { ConnectRun } from "../../../models/capabilities/connect/connectRun";

// What just became of a connection of the open tile, while the reader watched: it landed, said beside its row's name for
// as long as it takes to read, or it was the last one and went, said where its row stood. Another tile starts clean.

const LANDED_MS = 6_000;

const landedWords = ({ adding, who }: ConnectRun): string => {
    if (!adding) {
        return t(`capabilities.connectSteps.saved`);
    }
    return who === undefined ? t(`capabilities.connectSteps.connected`) : t(`capabilities.connectSteps.connectedAs`, { who });
};

export interface NewsHost {
    readonly tile: Readonly<Ref<string>>;
    readonly capabilities: Readonly<Ref<readonly CapabilitySummary[]>>;
}

export const useRowNews = ({ tile, capabilities }: NewsHost) => {
    const last = ref<{ readonly tile: string; readonly name: string }>();
    const fresh = ref<{ readonly id: string; readonly words: string }>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const rest = (): void => {
        clearTimeout(timer);
        fresh.value = undefined;
    };
    if (getCurrentScope() !== undefined) {
        onScopeDispose(rest);
    }
    watch(tile, () => {
        last.value = undefined;
        rest();
    });
    return {
        landed: (run: ConnectRun): void => {
            rest();
            // One still waiting on a step of its own (a sign-in, a pairing) says that instead.
            if (capabilities.value.find((capability) => capability.id === run.id)?.status.state === `active`) {
                fresh.value = { id: run.id, words: landedWords(run) };
                timer = setTimeout(rest, LANDED_MS);
            }
        },
        landedOn: (id: string): string | undefined => (fresh.value?.id === id ? fresh.value.words : undefined),
        // The tile's last connection was taken away here, by its name.
        took: (name: string): void => {
            last.value = { tile: tile.value, name };
        },
        // It is still there after all, or another is on its way.
        kept: (): void => {
            last.value = undefined;
        },
        gone: computed(() => (last.value?.tile === tile.value ? last.value.name : undefined)),
    };
};
