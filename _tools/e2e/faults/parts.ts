import { REBUILT_PARTS, type RebuiltPart } from "../../../_sandbox/sandbox/src/seams/rebuilt-parts.js";

export type { RebuiltPart };

/** The parts a run switches on beyond what the image has on by itself, read as the daemon reads them (rebuilt-parts.ts). */
export const partsOn = (asked: string): ReadonlySet<RebuiltPart> => {
    const words = asked
        .split(",")
        .map((word) => word.trim())
        .filter((word) => word !== "");
    const unknown = words.map((word) => word.replace(/^-/u, "")).filter((name) => name !== "all" && !REBUILT_PARTS.some((part) => part === name));
    if (unknown.length > 0) {
        throw new Error(`no rebuilt part is called ${unknown.join(", ")}; there are ${REBUILT_PARTS.join(", ")}`);
    }
    return new Set(REBUILT_PARTS.filter((part) => !words.includes(`-${part}`) && (words.includes("all") || words.includes(part))));
};
