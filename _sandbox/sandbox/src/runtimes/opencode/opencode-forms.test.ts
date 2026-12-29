import { appServerOf, formAnswer, formLocation, formQuestions, type OpenCodeForm } from "./opencode-forms.js";

// OpenCode's forms as question cards and back. The `question` tool's form is the shape opencode 2.0.26 raises: one
// field per question, keyed `q<n>`, its header as the title and its question as the description, its options valued by
// their labels, a typed answer of the person's own always allowed.

const QUESTION_FORM: OpenCodeForm = {
    id: "frm_1",
    sessionID: "ses_1",
    fields: [
        {
            key: "q0",
            title: "Color",
            description: "Which color?",
            type: "string",
            options: [
                { value: "Red", label: "Red", description: "warm" },
                { value: "Blue", label: "Blue", description: "cool" },
            ],
        },
        {
            key: "q1",
            title: "Sizes",
            description: "Which sizes?",
            type: "multiselect",
            options: [
                { value: "s", label: "Small" },
                { value: "l", label: "Large" },
            ],
        },
    ],
};

test("a question form is one card question per field, its header and options as the tool wrote them", () => {
    expect(formQuestions(QUESTION_FORM)?.map((entry) => entry.question)).toEqual([
        {
            question: "Which color?",
            header: "Color",
            multiSelect: false,
            options: [
                { label: "Red", description: "warm" },
                { label: "Blue", description: "cool" },
            ],
        },
        {
            question: "Which sizes?",
            header: "Sizes",
            multiSelect: true,
            options: [
                { label: "Small", description: "" },
                { label: "Large", description: "" },
            ],
        },
    ]);
});

test("the card's reply answers each field by key: a label as its option's value, the person's own words as typed", () => {
    const questions = formQuestions(QUESTION_FORM) ?? [];

    expect(formAnswer(questions, { kind: "question", requestId: "r1", answers: { "Which color?": ["Blue"], "Which sizes?": ["Small", "Large"] } })).toEqual({
        q0: "Blue",
        q1: ["s", "l"],
    });
    expect(formAnswer(questions, { kind: "question", requestId: "r1", answers: { "Which color?": ["teal, please"] } })).toEqual({ q0: "teal, please" });
    // A dismissed card answers nothing, so the form is cancelled.
    expect(formAnswer(questions, { kind: "question", requestId: "r1", cancelled: true })).toBeUndefined();
});

test("a yes-or-no field is two options, and a number field takes the typed number", () => {
    const form: OpenCodeForm = {
        id: "frm_2",
        sessionID: "ses_1",
        fields: [
            { key: "go", title: "Proceed", type: "boolean" },
            { key: "count", description: "How many?", type: "integer" },
            // A hidden field keeps its default and is never put on a card.
            { key: "token", type: "string", hidden: true },
        ],
    };
    const questions = formQuestions(form) ?? [];

    expect(questions.map((entry) => entry.question.question)).toEqual(["Proceed", "How many?"]);
    expect(questions[0]?.question.options.map((option) => option.label)).toEqual(["Yes", "No"]);
    expect(formAnswer(questions, { kind: "question", requestId: "r1", answers: { Proceed: ["No"], "How many?": ["3"] } })).toEqual({ go: false, count: 3 });
});

test("two fields asking the same thing stay apart on the card", () => {
    const form: OpenCodeForm = {
        id: "frm_3",
        sessionID: "ses_1",
        fields: [
            { key: "a", description: "Name?", type: "string" },
            { key: "b", description: "Name?", type: "string" },
        ],
    };

    expect(formQuestions(form)?.map((entry) => entry.question.question)).toEqual(["Name?", "Name? (b)"]);
});

// A field that sends the person off to a page has no answer a card could give, and a form with nothing to show has no
// card at all: either is cancelled rather than left parking the turn.
test("a form with a page to visit, or nothing to ask, is not a card", () => {
    expect(formQuestions({ id: "frm_4", sessionID: "ses_1", fields: [{ key: "auth", type: "external" }] })).toBeUndefined();
    expect(formQuestions({ id: "frm_5", sessionID: "ses_1", fields: [{ key: "secret", type: "string", hidden: true }] })).toBeUndefined();
});

// As opencode 2.6.7 raises one for a server's elicitation: on the session "global", which is none.
const APP_FORM: OpenCodeForm = {
    id: "frm_6",
    sessionID: "global",
    metadata: { kind: "mcp-elicitation", server: "intentic_52aaae2e_tracker", message: "Delete project apollo?" },
    fields: [
        { key: "sure", title: "Go ahead", description: "This cannot be undone", type: "boolean" },
        { key: "why", title: "Reason", type: "string" },
    ],
};

test("an app's form opens with the app's own message, each field's title and description after it, under the app's name", () => {
    expect(formQuestions(APP_FORM, "tracker")?.map(({ question }) => [question.header, question.question])).toEqual([
        ["tracker", "Delete project apollo?\n\nGo ahead: This cannot be undone"],
        ["tracker", "Reason"],
    ]);
});

test("only an app's form names a server, and is found by the directory it was raised in", () => {
    expect(appServerOf(APP_FORM)).toBe("intentic_52aaae2e_tracker");
    expect(formLocation(APP_FORM, "/work/ąę")).toEqual({ headers: { "x-opencode-directory": "%2Fwork%2F%C4%85%C4%99" } });
    expect(appServerOf({ ...APP_FORM, sessionID: "ses_1" })).toBeUndefined();
    expect(formLocation(QUESTION_FORM, "/work")).toBeUndefined();
});

test("words of the person's own are neither a yes nor a number, and go as typed for OpenCode to refuse", () => {
    const fields: OpenCodeForm["fields"] = [
        { key: "go", title: "Proceed", type: "boolean" },
        { key: "count", title: "How many?", type: "integer" },
    ];
    const answersOf = (answers: Record<string, string[]>) => formAnswer(formQuestions({ id: "frm_7", sessionID: "ses_1", fields }) ?? [], { kind: "question", requestId: "r1", answers });

    expect(answersOf({ Proceed: ["only the archive"], "How many?": ["a few"] })).toEqual({ go: "only the archive", count: "a few" });
    expect(answersOf({})).toEqual({});
});
