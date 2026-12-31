import type { JsonRecord, JsonType } from "posthog-js";
import { isStaleChunkError } from "@intentic/ui/chunk";
import { maskText } from "./replayText";

/* AN ERROR IN THE APP'S OWN CODE, AS POSTHOG'S ERROR TRACKING GETS IT (2026-12-30): which errors are ours to fix, and what
   of one may leave the browser. Until then they reached only the log of whichever sandbox was open, so nobody heard of one
   that a hundred people hit. Each new kind becomes an issue that an agent starts on (the problems extension), so what is not
   a fault of the app's code is left out here rather than filtered there. Changes here must also update the privacy policy
   (legal.ts). */

// The app's own hashed files, wherever this page was served from.
const OWN_FILE = /^https?:\/\/[^/]+(\/assets\/[\w./-]+?\.m?js)(?:[?#].*)?$/;
const FIRST_FILE = /(?:https?|blob|file|[a-z-]+-extension):[^\s()]+?(?=(?::\d+){1,2}\b|[\s)]|$)/;

/** The path of one of the app's own files, or undefined for an address anything else was loaded from. */
const ownFile = (address: string, host: string | undefined): string | undefined => {
    const path = OWN_FILE.exec(address)?.[1];
    return path !== undefined && URL.canParse(address) && new URL(address).host === host ? path : undefined;
};

// A press taken back, a clock that ran out, a permission the person refused.
const EXPECTED = new Set([`AbortError`, `TimeoutError`, `NetworkError`, `NotAllowedError`]);
// `fetch` with nobody answering, as each browser words it: the sandbox, the platform or the network is away.
const UNANSWERED = /^(?:Failed to fetch|Load failed|NetworkError when attempting|network error)/i;

/** Whether an error nothing caught is a fault of this app: not the network, not an answer somebody refused (`status`), not a
 *  build this tab outlived, and thrown from one of the app's own files rather than an extension's. */
export const appFault = (error: unknown, host: string | undefined = globalThis.location?.host): error is Error => {
    if (!(error instanceof Error) || error.stack === undefined || `status` in error || EXPECTED.has(error.name)) {
        return false;
    }
    if ((error instanceof TypeError && UNANSWERED.test(error.message)) || isStaleChunkError(error)) {
        return false;
    }
    const thrownFrom = FIRST_FILE.exec(error.stack)?.[0];
    return thrownFrom !== undefined && ownFile(thrownFrom, host) !== undefined;
};

// The words a browser's own errors are built from, and the DOM and framework names they quote. A message quotes whatever
// failed, so a word is kept only for being on this list, whatever it is about.
const ENGINE_WORDS = new Set(
    (
        `a an the is are not no of on in at to by with was were be been must before after into from as and or this that which has have ` +
        `cannot can't could read set setting reading access property properties undefined null function object array string number symbol bigint ` +
        `defined iterable constructor evaluating expected unexpected token end input json position invalid length time value date range ` +
        `maximum call stack size exceeded assignment constant variable converting circular structure initialization lexical declaration ` +
        `failed execute parameter type instance class extends super private member already new node child removed inserted element document window ` +
        `out memory recursion quota storage regular expression argument arguments required only present promise module export provided ` +
        `insertbefore removechild appendchild parentnode nextsibling firstchild setitem getitem setattribute queryselector observe ` +
        `component subtree emitsoptions exposed vnode proxy ref`
    ).split(` `),
);
// What a word may stand in: quotes, brackets and the marks that end one. Anything else in it (a slash, a dot, a dash) makes it
// a path or a name.
const WORD = /^(["'`“”‘’([{<]*)(.*?)(["'`“”‘’)\]}>.,:;!?]*)$/;
const MASKED_RUN = /\*(?:[\s*./\\:@#&=?+~,;|-]*\*)?/g;

// However long what it stands for was: two messages that differ only in a path are one kind.
const folded = (masked: string): string => masked.replace(MASKED_RUN, `***`);
const starred = (text: string): number => text.match(/\*/g)?.length ?? 0;

const engineWord = (written: string): string => {
    const [, before = ``, word = ``, after = ``] = WORD.exec(written) ?? [];
    return word === `` || ENGINE_WORDS.has(word.toLowerCase().replace(`’`, `'`)) ? written : `${before}${`*`.repeat(word.length)}${after}`;
};

/** An error's message with everything in it hidden but the app's own wording (the replay's rule) and a browser's. */
export const maskFaultMessage = (message: string): string => {
    const app = maskText(message);
    const engine = message.replace(/\S+/g, engineWord);
    return folded(starred(app) <= starred(engine) ? app : engine);
};

const isText = (value: JsonType | undefined): value is string => typeof value === `string`;
const isRecord = (value: JsonType | undefined): value is JsonRecord => typeof value === `object` && value !== null && !Array.isArray(value);
const listOf = (value: JsonType | undefined): readonly JsonType[] => (Array.isArray(value) ? value : []);

// A frame in the app's own file keeps where it was; any other is only said to be there, since the file, the function and the
// line are then somebody's own extension on their own sandbox's address.
const maskFrame = (frame: JsonType, host: string | undefined): JsonType => {
    if (!isRecord(frame)) {
        return frame;
    }
    const { filename, function: _name, lineno: _line, colno: _column, ...rest } = frame;
    return isText(filename) && ownFile(filename, host) !== undefined ? frame : { platform: rest[`platform`] ?? `web:javascript`, filename: `<outside>`, function: `?`, in_app: false };
};

const maskException = (item: JsonType, host: string | undefined): JsonType => {
    if (!isRecord(item)) {
        return item;
    }
    const { value, stacktrace } = item;
    return {
        ...item,
        ...(isText(value) ? { value: maskFaultMessage(value) } : {}),
        ...(isRecord(stacktrace) ? { stacktrace: { ...stacktrace, frames: listOf(stacktrace[`frames`]).map((frame) => maskFrame(frame, host)) } } : {}),
    };
};

// The build's name for a chunk without its hash, which every release changes.
const chunkName = (file: string): string => (file.split(`/`).at(-1) ?? file).replace(/-[\w-]{8}\.m?js$/, ``);

// WHAT MAKES TWO ONE ISSUE. PostHog groups by file and line, and every release renames the files and moves the lines, so each
// release would open every known issue again, with an agent on each. The kind of error, its words, the page and the chunks it
// was thrown from outlast a release.
const fingerprintOf = (thrown: JsonRecord, page: JsonType | undefined, host: string | undefined): string => {
    const frames = isRecord(thrown[`stacktrace`]) ? listOf(thrown[`stacktrace`][`frames`]) : [];
    const chunks = frames.flatMap((frame) => {
        const file = isRecord(frame) && isText(frame[`filename`]) ? ownFile(frame[`filename`], host) : undefined;
        return file === undefined ? [] : [chunkName(file)];
    });
    // The SDK lists the frame that threw last.
    const nearest = [...new Set(chunks.toReversed())].slice(0, 2).join(` < `);
    return [thrown[`type`], thrown[`value`], isText(page) ? page : ``, nearest].join(` | `);
};

/** The properties of an `$exception`, addresses already reduced to routes, with what is anybody's own taken out. */
export const maskFault = (properties: JsonRecord, host: string | undefined): JsonRecord => {
    const list = properties[`$exception_list`];
    if (!Array.isArray(list)) {
        return properties;
    }
    const masked = list.map((item) => maskException(item, host));
    const [thrown] = masked;
    return { ...properties, $exception_list: masked, ...(isRecord(thrown) ? { $exception_fingerprint: fingerprintOf(thrown, properties[`$pathname`], host) } : {}) };
};
