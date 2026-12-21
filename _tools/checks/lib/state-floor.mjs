/* STATE FLOOR: which frozen state shapes are below a proposed data-support floor.

   A frozen shape is past a floor only when its successor shipped at or below that floor. A shape first written before
   the floor but still current at the floor can still be present in a file the floor release wrote, so it stays. This is
   the same boundary shape-releases.ts uses while generating the daemon's conversion type checks, reproduced here so
   the check runs before dependencies are installed. */
import { compareReleases, isRelease } from "./peer-floors.mjs";

const isFrozenRelease = (since) => since.startsWith("v") && isRelease(since.slice(1));

// `shapes` is state-shapes.json. Each result identifies the older shape and the first release which stopped writing it.
// The caller removes that record and the conversion branch it named before it can raise to `floor`.
export const frozenFormsBelowStateFloor = (records, floor) =>
    Object.entries(records).flatMap(([document, list]) =>
        list.flatMap((form, index) => {
            const successor = list[index + 1];
            if (!isFrozenRelease(form.since) || successor === undefined || !isFrozenRelease(successor.since) || compareReleases(successor.since.slice(1), floor) > 0) {
                return [];
            }
            return [{ document, since: form.since, through: successor.since }];
        }),
    );

// The line explains the associated conversion work without pretending that a frozen type can identify one exact
// `history` entry: transforms can be nested or deliberately shared by several documents. The state compat tag on a
// branch is the precise ownership record for a conversion, structural step or importer.
export const describeRetiredForm = ({ document, since, through }) =>
    `${document}: frozen shape ${since} ended at ${through}; remove this shape and the conversion history that only reads it`;
