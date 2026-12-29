import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { AskQuestion } from "@intentic/sandbox-contract/events/requests";

// OpenCode's forms as question cards. Its `question` tool raises a form on the session and waits for its answer; the
// daemon draws the form as the same card the `ask` tool raises and answers the form from the card's reply
// (opencode-agent.ts). An MCP server that asks the person something in the middle of a call (elicitation/create) raises
// one too, but on no session: OpenCode cannot tell which session's call asked, so it files the form under APP_SESSION
// with the server's name in its metadata, and answers it by the directory it was raised in (2.6.7). A server's name says
// which conversation mounted it (opencode-mcp.ts mountedServer), which is whose card it is.

/** The session OpenCode names for a form an MCP server raised, which is no session at all. */
const APP_SESSION = "global";

// A form as far as a card reads it, whether it came on `form.created` or from the session's own list (two generated
// types of one shape).
interface FormOption {
    readonly value: string;
    readonly label: string;
    readonly description?: string;
}
type FormField = { readonly key: string; readonly title?: string; readonly description?: string; readonly hidden?: boolean } & (
    | { readonly type: "string"; readonly options?: readonly FormOption[] }
    | { readonly type: "multiselect"; readonly options: readonly FormOption[] }
    | { readonly type: "boolean" | "number" | "integer" | "external" }
);
export interface OpenCodeForm {
    readonly id: string;
    readonly sessionID: string;
    readonly metadata?: Readonly<Record<string, unknown>>;
    readonly fields: readonly FormField[];
}
type Answer = Record<string, string | number | boolean | readonly string[]>;
type QuestionReply = Extract<AgentReply, { kind: "question" }>;

// What OpenCode's tool hands the model when the card was dismissed: the form is cancelled with this as its message,
// which the question tool returns as the call's failure, so the model does not wait.
export const FORM_DISMISSED =
    "The user dismissed these questions without answering.";

// A form a card cannot carry: a field that sends the person off to a page (`external`) has no answer a card could give.
export const FORM_UNRENDERABLE =
    "This form could not be shown to the user here, so it got no answer.";

// An answer the form does not take: own words where only its choices count, a field it needs left out.
export const FORM_UNANSWERED =
    "The user's answer was not one this form takes, so it got no answer.";

/** Whether an MCP server raised the form, rather than one of the sessions. */
export const isAppForm = (form: Pick<OpenCodeForm, "sessionID">): boolean => form.sessionID === APP_SESSION;

const wordsIn = (form: OpenCodeForm, key: string): string | undefined => {
    const value = form.metadata?.[key];
    return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
};

/** The server that raised an app's form, by the name OpenCode has it mounted under; undefined for any other form. */
export const appServerOf = (form: OpenCodeForm): string | undefined => (isAppForm(form) ? wordsIn(form, "server") : undefined);

/** What a request about the form carries besides it: an app's is found by the directory it was raised in, a session's by its session. */
export const formLocation = (form: OpenCodeForm, directory: string | undefined): { readonly headers: Record<string, string> } | undefined =>
    isAppForm(form) && directory !== undefined ? { headers: { "x-opencode-directory": encodeURIComponent(directory) } } : undefined;

const BOOLEAN_OPTIONS = [
    { label: "Yes", description: "" },
    { label: "No", description: "" },
];

// The fields a person answers: a hidden field keeps its default, and is never put on a card.
const shown = (form: OpenCodeForm): FormField[] => form.fields.filter((field) => field.type === "external" || field.hidden !== true);

// What a question says, and the short label beside it.
interface Wording {
    readonly said: string;
    readonly header: string;
}

// The `question` tool puts its question in a field's `description` and its short label in `title`. An app's form asks in
// its own message, which opens the first question, each field adding its title and description, and the label says which
// app is asking.
const wordingOf = (form: OpenCodeForm, field: FormField, app: string | undefined, first: boolean): Wording => {
    const label = field.title ?? field.key;
    if (app === undefined) {
        return { said: field.description ?? label, header: label };
    }
    const own = field.description === undefined || field.description === label ? label : `${label}: ${field.description}`;
    const message = first ? wordsIn(form, "message") : undefined;
    return { said: message === undefined ? own : `${message}\n\n${own}`, header: app };
};

// What a card asks for one field. The question's text doubles as the answer's key, so two fields saying the same thing
// are told apart by their key.
const questionOf = (field: Exclude<FormField, { type: "external" }>, { said, header }: Wording, taken: ReadonlySet<string>): AskQuestion => {
    const question = taken.has(said) ? `${said} (${field.key})` : said;
    if (field.type === "boolean") {
        return { question, header, multiSelect: false, options: BOOLEAN_OPTIONS };
    }
    if (field.type === "multiselect") {
        return { question, header, multiSelect: true, options: field.options.map((option) => ({ label: option.label, description: option.description ?? "" })) };
    }
    const options = field.type === "string" ? (field.options ?? []) : [];
    return { question, header, multiSelect: false, options: options.map((option) => ({ label: option.label, description: option.description ?? "" })) };
};

/**
 * The card's questions for a form, each with the field it answers; undefined for a form no card can carry. `app` names
 * the MCP server that raised it, as the person knows it.
 */
export const formQuestions = (form: OpenCodeForm, app?: string): { readonly field: FormField; readonly question: AskQuestion }[] | undefined => {
    const fields = shown(form);
    if (fields.length === 0 || fields.some((field) => field.type === "external")) {
        return undefined;
    }
    const taken = new Set<string>();
    return fields.flatMap((field, index) => {
        if (field.type === "external") {
            return [];
        }
        const question = questionOf(field, wordingOf(form, field, app, index === 0), taken);
        taken.add(question.question);
        return [{ field, question }];
    });
};

// A chosen label as the option's value, else the person's own words as they typed them.
const valueOf = (options: readonly FormOption[] | undefined, picked: string): string =>
    options?.find((option) => option.label === picked)?.value ?? picked;

// One field's answer from the labels picked for its question; undefined leaves the field unanswered. Words of the person's
// own that are no answer to it go as they typed them, for OpenCode to refuse: left out, an app would read the form as
// accepted without them.
const fieldAnswer = (field: FormField, picked: readonly string[]): Answer[string] | undefined => {
    const first = picked[0];
    switch (field.type) {
        case "multiselect":
            return picked.length === 0 ? undefined : picked.map((label) => valueOf(field.options, label));
        case "boolean":
            return first === "Yes" ? true : first === "No" ? false : first;
        case "number":
        case "integer": {
            const value = Number(first);
            return Number.isNaN(value) ? first : value;
        }
        case "string":
            return first === undefined ? undefined : valueOf(field.options, first);
        case "external":
            return undefined;
    }
};

/** The form's answer from the card's reply, keyed by field; undefined when the card was dismissed. */
export const formAnswer = (questions: NonNullable<ReturnType<typeof formQuestions>>, reply: QuestionReply): Answer | undefined => {
    if (reply.cancelled === true || reply.answers === undefined) {
        return undefined;
    }
    const answer: Answer = {};
    for (const { field, question } of questions) {
        const value = fieldAnswer(field, reply.answers[question.question] ?? []);
        if (value !== undefined) {
            answer[field.key] = value;
        }
    }
    return answer;
};
