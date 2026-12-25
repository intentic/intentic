import { readableProviderText } from "./provider-error-text.js";

test.each([
    ['API Error: 404 {"error":{"code":"model_not_found","message":"The model `glm-9` does not exist."}}', "API Error: 404 The model `glm-9` does not exist. (model_not_found)"],
    ['{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', "Overloaded (overloaded_error)"],
    ['{"error":"invalid api key"}', "invalid api key"],
    // A code alone still reads better as words.
    ['{"error":{"code":"model_not_found"}}', "model not found"],
    // No body, or one that says nothing, is left as it is.
    ["stopped at {step one}", "stopped at {step one}"],
    ['API Error: 500 {"ok":false}', 'API Error: 500 {"ok":false}'],
])("%s reads as %s", (raw, readable) => {
    expect(readableProviderText(raw)).toBe(readable);
});
