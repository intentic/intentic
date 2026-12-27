import type { CopyItem, CopyPlan } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { type Ref, shallowRef, watch } from "vue";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import type { CopyChoice } from "../../../models/copies/copyPicks";

// THE FOLDERS OPENED ON THE COPY PAGE: what is in one is asked for the first time it is opened. A plan read again names
// its folders by a new token, so the ones opened under the last are asked for again behind what is drawn, and what was
// ticked in them still names something the daemon knows.

export const useCopyFolders = (
    choice: Ref<CopyChoice>,
    plan: Ref<CopyPlan | undefined>,
    childrenOf: (token: string, id: string) => Promise<readonly CopyItem[]> = async (token, id) =>
        (await sandboxRpc.copies.children({ token, id })).items,
) => {
    const reading = shallowRef<ReadonlySet<string>>(new Set());
    const failed = shallowRef<ReadonlySet<string>>(new Set());
    const mark = (into: Ref<ReadonlySet<string>>, id: string, on: boolean): void => {
        const next = new Set(into.value);
        if (on) {
            next.add(id);
        } else {
            next.delete(id);
        }
        into.value = next;
    };

    const read = async (id: string): Promise<void> => {
        const held = plan.value;
        if (held === undefined || reading.value.has(id)) {
            return;
        }
        mark(reading, id, true);
        mark(failed, id, false);
        try {
            const items = await childrenOf(held.token, id);
            choice.value.tree = new Map(choice.value.tree).set(id, items);
        } catch {
            mark(failed, id, true);
        } finally {
            mark(reading, id, false);
        }
    };

    watch(
        () => plan.value?.token,
        async (token) => {
            const { token: before, tree } = choice.value;
            choice.value.token = token;
            if (token === undefined || before === undefined || before === token) {
                return;
            }
            // In the order they were opened, which is outermost first.
            for (const id of tree.keys()) {
                await read(id);
            }
        },
        { immediate: true },
    );

    return { read, reading, failed };
};
