import { conversionDigest, documentKey } from "../store/evolution/documents.js";
import { stateDocuments, stateSteps } from "./state-registry.js";

test("no two documents share an address", () => {
    const keys = stateDocuments().map(documentKey);
    expect(keys.filter((key, index) => keys.indexOf(key) !== index)).toEqual([]);
});

test("the conversion digest follows the conversion set, not the order or the documents with nothing to convert", () => {
    const documents = stateDocuments();
    const steps = stateSteps();
    const digest = conversionDigest(documents, steps);
    expect(conversionDigest(documents.toReversed(), steps.toReversed())).toBe(digest);
    expect(conversionDigest(documents.filter((spec) => spec.history.length > 0 || spec.movedFrom.length > 0), steps)).toBe(digest);
    expect(conversionDigest(documents, steps.slice(1))).not.toBe(digest);
});
