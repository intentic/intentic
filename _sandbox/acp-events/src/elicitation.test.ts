import type { CreateElicitationRequest } from "@agentclientprotocol/sdk/unstable";
import { elicitationForm } from "./elicitation.js";

const form = (properties: Record<string, unknown>, required: string[] = [], message = "Pick"): CreateElicitationRequest => ({
    sessionId: "s",
    mode: "form",
    message,
    // SAFETY: the tests hand malformed and future property kinds on purpose; the form is read through its parser.
    requestedSchema: { type: "object", properties: properties as never, required },
});

const reply = (answers: Record<string, string[]>) => ({ kind: "question" as const, requestId: "r", answers });

test("each property kind becomes the question that fits it", () => {
    const asked = elicitationForm(
        form({
            color: { type: "string", enum: ["red", "blue"] },
            tags: { type: "array", items: { anyOf: [{ const: "a", title: "Alpha" }, { const: "b", title: "Beta" }] } },
            ok: { type: "boolean", title: "OK?" },
            name: { type: "string", description: "Your name" },
            count: { type: "integer" },
        }),
    );
    expect(asked?.questions.map((question) => [question.question, question.multiSelect, question.options.map((option) => option.label)])).toEqual([
        ["Pick\n\ncolor", false, ["red", "blue"]],
        ["tags", true, ["Alpha", "Beta"]],
        ["OK?", false, ["Yes", "No"]],
        ["name: Your name", false, []],
        ["count", false, []],
    ]);
});

test("the person's picks go back as the values the schema named, a number as a number", () => {
    const asked = elicitationForm(
        form({ tags: { type: "array", items: { anyOf: [{ const: "a", title: "Alpha" }, { const: "b", title: "Beta" }] } }, count: { type: "integer" } }),
    );
    expect(asked?.answer(reply({ "Pick\n\ntags": ["Alpha", "Beta"], count: ["3"] }))).toEqual({ action: "accept", content: { tags: ["a", "b"], count: 3 } });
});

test("an answer a required field cannot take is a decline, an optional one is left out", () => {
    const asked = elicitationForm(form({ count: { type: "integer" }, note: { type: "number" } }, ["count"]));
    expect(asked?.answer(reply({ "Pick\n\ncount": ["three"], note: ["1.5"] }))).toEqual({ action: "decline" });
    expect(asked?.answer(reply({ "Pick\n\ncount": ["2"], note: ["lots"] }))).toEqual({ action: "accept", content: { count: 2 } });
});

// What a caller may let something other than a person answer (the daemon, for an owner who is away): never a form that is only a yes.
test("a form of nothing but yes or no asks for consent, one with anything to fill in does not", () => {
    expect(elicitationForm(form({}))?.consent).toBe(true);
    expect(elicitationForm(form({ ok: { type: "boolean" }, sure: { type: "boolean" } }))?.consent).toBe(true);
    expect(elicitationForm(form({ ok: { type: "boolean" }, color: { type: "string", enum: ["red", "blue"] } }))?.consent).toBe(false);
});

test("a dismissed card is the protocol's cancel", () => {
    expect(elicitationForm(form({ ok: { type: "boolean" } }))?.answer({ kind: "question", requestId: "r", cancelled: true })).toEqual({ action: "cancel" });
});

test("a required property no card can ask declines the form outright; an optional one is left out", () => {
    expect(elicitationForm(form({ blob: { type: "object" } }, ["blob"]))).toBeUndefined();
    expect(elicitationForm(form({ blob: { type: "object" }, ok: { type: "boolean" } }))?.questions).toHaveLength(1);
});

test("URL elicitation is never asked on a card", () => {
    expect(elicitationForm({ sessionId: "s", mode: "url", message: "Sign in", elicitationId: "e", url: "https://example.com" })).toBeUndefined();
});

// The two shapes Claude Code's adapter sends its own question tool in: one question's words are the form's message, several
// carry their own, and each choice has a free-text box beside it.
const sandboxes = { type: "string", title: "Sandbox", oneOf: [{ const: "shop", title: "shop", description: "Busy for 2 hours" }, { const: "blog", title: "blog" }] };
const ownWordsBox = { type: "string", title: "Other", description: "Type your own answer, or add a note to the option you chose above (optional)." };

test("a choice's own-words box is no question of its own, and the question reads as its agent wrote it", () => {
    const asked = elicitationForm(form({ question_0: sandboxes, question_0_custom: ownWordsBox }, [], "Which sandbox should I restart?"));
    expect(asked?.questions.map((question) => [question.header, question.question, question.options.map((option) => option.label)])).toEqual([
        ["Sandbox", "Which sandbox should I restart?", ["shop", "blog"]],
    ]);
    expect(asked?.answer(reply({ "Which sandbox should I restart?": ["shop"] }))).toEqual({ action: "accept", content: { question_0: "shop" } });
    expect(asked?.answer(reply({ "Which sandbox should I restart?": ["neither, wait"] }))).toEqual({ action: "accept", content: { question_0_custom: "neither, wait" } });
});

test("several questions each keep their own words and name, and a multiple choice takes picks and own words together", () => {
    const asked = elicitationForm(
        form(
            {
                question_0: { ...sandboxes, description: "Which sandbox should I restart?" },
                question_0_custom: ownWordsBox,
                question_1: { type: "array", title: "Keep", description: "What must survive?", items: { anyOf: [{ const: "files", title: "files" }, { const: "ports", title: "ports" }] } },
                question_1_custom: ownWordsBox,
            },
            [],
            "Please answer the following questions.",
        ),
    );
    expect(asked?.questions.map((question) => [question.header, question.question])).toEqual([
        ["Sandbox", "Which sandbox should I restart?"],
        ["Keep", "What must survive?"],
    ]);
    expect(asked?.answer(reply({ "Which sandbox should I restart?": ["blog"], "What must survive?": ["ports", "the open terminals"] }))).toEqual({
        action: "accept",
        content: { question_0: "blog", question_1: ["ports"], question_1_custom: "the open terminals" },
    });
});

test("a text named like a box but beside no choice, or required, is still asked", () => {
    expect(elicitationForm(form({ name_custom: { type: "string" } }))?.questions).toHaveLength(1);
    expect(elicitationForm(form({ question_0: sandboxes, question_0_custom: ownWordsBox }, ["question_0_custom"]))?.questions).toHaveLength(2);
});

// Devin's own question tool, as its CLI sends it (3000.14): own words are allowed for the form as a whole, each question's
// words are its property's description, and the first is the form's message again.
const devins = (meta: Record<string, unknown> | undefined): CreateElicitationRequest => ({
    ...form(
        {
            q0: { type: "string", title: "Co puścić", description: "Co mam puścić?", oneOf: [{ const: "Film z YouTube", title: "Film z YouTube" }, { const: "Plik lokalny", title: "Plik lokalny" }] },
            q1: { type: "array", title: "Gdzie", description: "Na czym?", minItems: 1, items: { anyOf: [{ const: "Jurek", title: "Jurek" }, { const: "Marta", title: "Marta" }] } },
        },
        ["q0", "q1"],
        "Co mam puścić?",
    ),
    ...(meta === undefined ? {} : { _meta: meta }),
});

test("a form that takes own words in a choice's place gets them there, and its questions read as they were written", () => {
    const asked = elicitationForm(devins({ "cognition.ai/allowOther": true, "cognition.ai/toolCallId": "call_1" }));
    expect(asked?.questions.map((question) => [question.header, question.question])).toEqual([
        ["Co puścić", "Co mam puścić?"],
        ["Gdzie", "Na czym?"],
    ]);
    const answered = (first: string[], second: string[]) => asked?.answer(reply({ "Co mam puścić?": first, "Na czym?": second }));
    expect(answered(["Na YouTube Music"], ["Jurek", "i na telewizorze"])).toEqual({ action: "accept", content: { q0: "Na YouTube Music", q1: ["Jurek", "i na telewizorze"] } });
    expect(answered(["Plik lokalny"], ["Marta"])).toEqual({ action: "accept", content: { q0: "Plik lokalny", q1: ["Marta"] } });
    expect(answered(["Plik lokalny", "ten z wczoraj"], ["Marta"])).toEqual({ action: "accept", content: { q0: "Plik lokalny\nten z wczoraj", q1: ["Marta"] } });
    expect(answered([], ["Marta"])).toEqual({ action: "decline" });
});

test("a form that does not say so still takes only what it lists", () => {
    expect(elicitationForm(devins(undefined))?.answer(reply({ "Co mam puścić?\n\nCo puścić: Co mam puścić?": ["Na YouTube Music"], "Gdzie: Na czym?": ["Jurek"] }))).toEqual({ action: "decline" });
});
