import { z } from "zod";
import { objectParse } from "./unknown-keys.js";

const Schema = z.object({ hashlineEdits: z.boolean().default(false), toolSearch: z.boolean().optional(), toolSearchHoldout: z.boolean().optional() });

test("a key the schema does not declare is dropped and named, with the closest declared one when one is close", () => {
    const problems: unknown[] = [];
    const raw = { hashlineEdits: true, HashlineEdit: false, toolSearchHoldou: 1, somethingElse: 1 };
    expect(objectParse(Schema)(raw, (problem) => problems.push(problem))).toEqual({ hashlineEdits: true });
    expect(problems).toEqual([
        { kind: "unknownKey", detail: "HashlineEdit", suggestion: "hashlineEdits" },
        { kind: "unknownKey", detail: "toolSearchHoldou", suggestion: "toolSearchHoldout" },
        { kind: "unknownKey", detail: "somethingElse" },
    ]);
    expect(objectParse(Schema)({ hashlineEdits: "not a boolean" }, () => {})).toBeUndefined();
});
