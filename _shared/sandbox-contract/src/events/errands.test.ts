import { errandOfPrompt } from "./errands.js";
import { LAND_BREAKAGE_OPENING, LAND_FIX_OPENING } from "./land-breakage.js";
import { LAND_CONFLICT_OPENING } from "./land-conflict.js";
import { VERIFY_NUDGE_OPENING } from "./verify-nudge.js";

// A transcript row written before rows carried `errand` is still read by its opening.

describe(`which errand a message is`, () => {
    test(`is read by its opening, and a person's own words are none`, () => {
        expect(errandOfPrompt(`${LAND_BREAKAGE_OPENING}\n\n- a failure`)).toBe(`land-breakage`);
        expect(errandOfPrompt(`${LAND_FIX_OPENING}\n\n- a failure`)).toBe(`land-fix`);
        expect(errandOfPrompt(`${VERIFY_NUDGE_OPENING}\n\nx`)).toBe(`verify-nudge`);
        expect(errandOfPrompt(`${LAND_CONFLICT_OPENING}\n\nthe files`)).toBe(`land-conflict`);
        expect(errandOfPrompt(`Please fix the parser`)).toBeUndefined();
    });
});
