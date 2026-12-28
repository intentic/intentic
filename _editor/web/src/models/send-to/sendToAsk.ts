import type { SendSource } from "@intentic/sandbox-contract/schemas/sends";
import { computed, shallowRef } from "vue";

// The app's one "Send to…", asked for from wherever a file is (the file tree's menu, an open file's bar, an answer's
// results, a message's file, Downloads, a connected computer's files) and drawn once by the shell
// (features/send-to/SendToHost.vue). It lists where files can go: this person's sandboxes, their contacts, and a link
// where the asker can make one. The sandbox carries the bytes (`sends` in the contract).

export interface SendToItem {
    readonly source: SendSource;
    /** What it is called where it lands. */
    readonly name: string;
    /** In bytes, when the asker knows. */
    readonly size?: number | undefined;
}

export interface SendToAsk {
    readonly items: readonly SendToItem[];
    /** The press the panel hangs off, when one is still on screen; without one it is a centred dialog. */
    readonly anchor: HTMLElement | undefined;
    /** Shares it as a link instead, where the asker has a way to one. */
    readonly link: (() => void) | undefined;
    /** Offers this sandbox's own Downloads first: for files that are not here yet. */
    readonly here: boolean;
}

export interface SendToOptions {
    readonly anchor?: HTMLElement | undefined;
    readonly link?: (() => void) | undefined;
    readonly here?: boolean | undefined;
}

// the one panel on screen
const asked = shallowRef<SendToAsk>();
export const sendToAsk = computed(() => asked.value);

export const closeSendTo = (): void => {
    asked.value = undefined;
};

/** Opens "Send to…" on `items`; a second press on the same anchor puts it away, as any popover's button does. */
export const askSendTo = (items: readonly SendToItem[], { anchor, link, here = false }: SendToOptions = {}): void => {
    const again = anchor !== undefined && asked.value?.anchor === anchor;
    asked.value = again || items.length === 0 ? undefined : { items, anchor, link, here };
};
