import type { FileDiff } from "@intentic/sandbox-contract/schemas/history";
import { formatOf } from "@intentic/ui/file-format";

// Answers for a diff, numbered as they are first seen: a key has to be a string.
const numbers = new WeakMap<object, number>();
let last = 0;
const numberOf = (body: object): number => {
    const known = numbers.get(body);
    if (known !== undefined) {
        return known;
    }
    last += 1;
    numbers.set(body, last);
    return last;
};

/**
 * What a diff pane is mounted for. Two whole texts are the file's, whichever version of them: a newer one is drawn in the
 * pane that is up, and the reader keeps their place. A diff drawn from the files' own bytes, or from a patch, is mounted
 * anew for each answer, since such a viewer reads its file once.
 */
export const diffPaneKey = (file: string, path: string, body: FileDiff): string =>
    body.binary === true || (body.before === undefined && body.after === undefined) || formatOf(path).reads === `document` ? `${file}:${numberOf(body)}` : file;
