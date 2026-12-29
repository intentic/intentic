import { fileURLToPath } from "node:url";
import { allowKey, type PersonalDataClass } from "@intentic/sandbox-contract/schemas/privacy";
import { findAddresses } from "./address.js";
import { findEmails, findPhones } from "./contact.js";
import { findBankAccounts, findIdentityDocuments, findNip, findPaymentCards, findPesel } from "./identifiers.js";
import { builtInLexicon, type Lexicon } from "./lexicon.js";
import { findNames } from "./names.js";
import { type Candidate, resolveSpans } from "./spans.js";
import { metAsItself, standsAlone } from "./standalone.js";
import type { Emit } from "./text.js";

// The detector: personal data in arbitrary text (tool output, database dumps, CSV, JSON, prose, code, mail), found
// synchronously and in one pass per kind, so the gateway can mask a request without waiting on anything. Every value
// it masks is put back in the response, so a false find costs the model a little understanding while a missed one
// leaks; the rules lean to finding, except in code, where identifiers must stay readable.

export type { Candidate, PersonalDataSpan, SpanSource } from "./spans.js";
export { resolveSpans } from "./spans.js";

export interface DetectOptions {
    readonly classes: ReadonlySet<PersonalDataClass>;
    // Values never reported, as allowKey reads them.
    readonly allow?: ReadonlySet<string>;
    // The name lists as the owner set them (createLexicon); the built-in ones when absent.
    readonly lexicon?: Lexicon;
}

const DETECTORS: ReadonlyArray<readonly [PersonalDataClass, (text: string, emit: Emit, lexicon?: Lexicon) => void]> = [
    ["national-id", findPesel],
    ["tax-id", findNip],
    ["identity-document", findIdentityDocuments],
    ["bank-account", findBankAccounts],
    ["payment-card", findPaymentCards],
    ["email", findEmails],
    ["phone", findPhones],
    ["address", findAddresses],
    ["person-name", findNames],
];

// The daemon's native addon (sandbox/native/text-scan.h) reads a text once and says which of the detectors could find
// anything in it: no e-mail address without an @, no card without thirteen digits. Beside this package's sources in a
// checkout, and in the image at the daemon's own directory. Without it every detector reads every text, as each finds the
// same either way (sandbox/native/tests/intentic-accel.integration.test.ts).
interface Prefilter {
    readonly abi: number;
    readonly piiMask: (text: string) => number;
}
const PREFILTER_ABI = 1;

const loadPrefilter = (): Prefilter | undefined => {
    for (const path of [fileURLToPath(new URL("../../sandbox/native/build/intentic_accel.node", import.meta.url)), "/opt/sandbox/native/build/intentic_accel.node"]) {
        const loading: { exports: Partial<Prefilter> } = { exports: {} };
        try {
            process.dlopen(loading, path);
        } catch {
            continue; // not built, or not for this machine
        }
        // SAFETY: the version says which functions the addon has.
        return loading.exports.abi === PREFILTER_ABI ? (loading.exports as Prefilter) : undefined;
    }
    return undefined;
};
let prefilter: { readonly native: Prefilter | undefined } | undefined;

// The bit of the mask each kind cannot be found without, as text-scan.h numbers them.
const NEEDS: Readonly<Record<PersonalDataClass, number>> = {
    email: 1 << 0,
    "tax-id": 1 << 1,
    "national-id": 1 << 2,
    "payment-card": 1 << 3,
    phone: 1 << 4,
    "identity-document": 1 << 5,
    "bank-account": 1 << 6,
    address: 1 << 7,
    "person-name": 1 << 8,
};

/** The kinds a text could hold, as a mask of NEEDS; every one of them where there is no addon to say. */
const possibleIn = (text: string): number => (prefilter ??= { native: loadPrefilter() }).native?.piiMask(text) ?? -1;

// What the built-in detectors propose in a text, each read in its own context; not yet settled, for a caller that adds
// candidates of other sources before the gate.
export const detectorCandidates = (text: string, options: Pick<DetectOptions, "classes" | "lexicon">): Candidate[] => {
    const found: Candidate[] = [];
    if (text === "") {
        return found;
    }
    const possible = possibleIn(text);
    for (const [kind, detect] of DETECTORS) {
        if (options.classes.has(kind) && (possible & NEEDS[kind]) !== 0) {
            detect(text, (start, end, emitted) => found.push({ start, end, class: emitted, value: text.slice(start, end), by: "detector" }), options.lexicon);
        }
    }
    return found;
};

// What a candidate brings for itself: a detector read it in context, and a rule is the owner's own word. A value the
// vault holds is somebody's wherever its matcher meets it as itself (metAsItself: not a list of digits, not a decimal's
// places): a taught one is the owner's word, a learned one is asked standsAlone as the vault holds it (`known`), never as
// the spelling met. A model's guess brings nothing of the place it stands in, so it is asked standsAlone there.
const evidenced = (text: string, candidate: Candidate, lexicon: Lexicon): boolean => {
    switch (candidate.by) {
        case "detector":
        case "rule":
            return true;
        case "taught":
            return metAsItself(text, candidate.start, candidate.end);
        case "learned": {
            const held = candidate.known ?? candidate.value;
            return metAsItself(text, candidate.start, candidate.end) && standsAlone(candidate.class, held, 0, held.length, lexicon);
        }
        case "model":
            return standsAlone(candidate.class, text, candidate.start, candidate.end, lexicon);
    }
};

// THE PIPELINE'S ONE GATE. Every source proposes candidates (the detectors, the owner's rules, the vault, the name
// model) and every one passes here before anything is masked: its kind is looked for, it is not a value the owner never
// masks, and its evidence holds where it stands. Then overlaps are settled once, by one ranking. The gateway, a hooked
// runtime's channels, a sealed prompt, a push and a share all mask through it, so a find it refuses is refused for all.
export interface Gate {
    readonly admits: (text: string, candidate: Candidate) => boolean;
    readonly settle: <T extends Candidate>(text: string, candidates: readonly T[]) => T[];
}

export const createGate = ({ classes, allow, lexicon = builtInLexicon() }: DetectOptions): Gate => {
    const admits = (text: string, candidate: Candidate): boolean =>
        classes.has(candidate.class) &&
        (allow === undefined || allow.size === 0 || !allow.has(allowKey(candidate.value))) &&
        evidenced(text, candidate, lexicon);
    return { admits, settle: (text, candidates) => resolveSpans(candidates.filter((candidate) => admits(text, candidate))) };
};

// Sorted by start and non-overlapping: on overlap the longer is kept, on a tie the more specific class (checksummed
// identifiers, then e-mail and phone, then address, then name).
export const detectPersonalData = (text: string, options: DetectOptions): Candidate[] =>
    options.classes.size === 0 ? [] : createGate(options).settle(text, detectorCandidates(text, options));
