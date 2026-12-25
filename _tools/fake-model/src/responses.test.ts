import { baseInstructions, developerMessages, hasTool, type JsonValue, type ResponsesRequest, systemInstructions, toolNames, toolOutputs, userMessages } from "./responses.js";

const message = (role: string, text: string): JsonValue => ({ type: "message", role, content: [{ type: "input_text", text }] });

const asked: JsonValue = { type: "function", name: "request_user_input" };
const flat: ResponsesRequest = {
    instructions: "You are a coding agent",
    tools: [asked, { type: "namespace", name: "image_gen", tools: [{ type: "function", name: "create" }] }, { type: "web_search" }],
    input: [message("developer", "APPENDED"), message("user", "do it"), { type: "function_call_output", call_id: "call_1", output: [{ type: "input_text", text: "RAN" }] }],
};
// What `codex exec` sends: no top-level fields, the prompt a developer message and the tools an item.
const namespaced: ResponsesRequest = {
    input: [{ type: "additional_tools", tools: [{ type: "namespace", name: "functions", tools: [{ type: "custom", name: "exec" }, asked] }] }, message("developer", "You are Codex")],
};

test("instructions, messages, tools and outputs are read off both surfaces the binary uses", () => {
    expect([systemInstructions(flat), developerMessages(flat), userMessages(flat), [...toolOutputs(flat)]]).toEqual(["You are a coding agent", ["APPENDED"], ["do it"], [["call_1", "RAN"]]]);
    expect(toolNames(flat)).toEqual(["request_user_input", "image_gen.create", "web_search"]);
    expect([baseInstructions(namespaced), systemInstructions(namespaced), toolNames(namespaced)]).toEqual(["", "You are Codex", ["functions.exec", "functions.request_user_input"]]);
    expect([flat, namespaced].map((request) => hasTool(request, "request_user_input"))).toEqual([true, true]);
    // A suffix match without the dot boundary would say it was offered.
    expect(hasTool(namespaced, "user_input")).toBe(false);
});

// Since Codex 0.164 a resumed thread keeps its first prompt and appends each replacement as a developer message.
test("a resumed thread's last base-prompt replacement wins, and only a whole developer message is one", () => {
    const replacement = (text: string): string => `<model_instructions>\nThe following instructions replace the previous base instructions:\n\n${text}\n</model_instructions>`;
    const resumed = [message("developer", "First."), message("developer", replacement("Second.")), message("developer", replacement("Third.\nMore.")), message("developer", "Other.")];
    expect(systemInstructions({ instructions: "Top.", input: resumed })).toBe("Third.\nMore.");
    expect(systemInstructions({ input: [...resumed, message("developer", replacement(""))] })).toBe("");
    expect(systemInstructions({ instructions: "Top.", input: [message("developer", `Example:\n${replacement("Quoted.")}`), message("user", replacement("Quoted."))] })).toBe("Top.");
});
