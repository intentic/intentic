import { canSendTo } from "./sendFiles";
import { askSendTo } from "./sendToAsk";

// "Send to…" for what a message carries: on to another sandbox or contact, or into this sandbox's own Downloads, where
// a message's file is not until somebody puts it there.

interface CarriedFile {
    readonly name: string;
    readonly size: number;
    readonly gone?: true | undefined;
}

/** What sends these files of `message`; undefined where nothing does, or none of them is kept here any more. */
export const messageSend = (message: string, files: readonly CarriedFile[]): ((from?: HTMLElement) => void) | undefined => {
    const kept = files.filter((file) => file.gone !== true);
    return kept.length === 0 || !canSendTo.value
        ? undefined
        : (anchor) =>
              askSendTo(
                  kept.map(({ name, size }) => ({ source: { kind: `message`, message, name }, name, size })),
                  { anchor, here: true },
              );
};
