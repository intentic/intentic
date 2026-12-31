import { REBUILT_PARTS, rebuilt, type RebuiltPart } from "../../../_sandbox/sandbox/src/seams/rebuilt-parts.js";

export type { RebuiltPart };

const WORDS: readonly string[] = ["all", "none", ...REBUILT_PARTS, ...REBUILT_PARTS.map((part) => `-${part}`)];

/** The parts on in a run that asks for `asked`, those this build has on by itself among them. */
export const partsOn = (asked: string): ReadonlySet<RebuiltPart> => {
    const unknown = asked
        .split(",")
        .map((word) => word.trim())
        .filter((word) => word !== "" && !WORDS.includes(word));
    if (unknown.length > 0) {
        throw new Error(`no rebuilt part is called ${unknown.join(", ")}; there are ${REBUILT_PARTS.join(", ")}`);
    }
    return new Set(REBUILT_PARTS.filter((part) => rebuilt(part, asked)));
};
