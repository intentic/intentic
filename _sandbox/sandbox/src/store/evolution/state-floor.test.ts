import { conversionHorizon, OLDEST_CONVERTED_STATE, stateFloorTag } from "./state-floor.js";

describe("the converted-state floor", () => {
    it("is the oldest frozen release and spells the shape record's tag form", () => {
        expect(OLDEST_CONVERTED_STATE).toBe("1.188.0");
        expect(stateFloorTag()).toBe("v1.188.0");
    });

    it("keeps a document's stricter horizon, but gives every other document the state floor", () => {
        expect(conversionHorizon(undefined)).toBe("v1.188.0");
        expect(conversionHorizon("v1.232.0")).toBe("v1.232.0");
        expect(conversionHorizon("v1.100.0")).toBe("v1.188.0");
    });
});
