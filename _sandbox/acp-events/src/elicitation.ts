import type { CreateElicitationRequest, CreateElicitationResponse, ElicitationContentValue } from "@agentclientprotocol/sdk/unstable";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { AskQuestion } from "@intentic/sandbox-contract/events/requests";
import { z } from "zod";

// ACP's form elicitation (`elicitation/create`, mode `form`) as the question card every runtime shares. Each property
// of the requested schema is one question on the card:
// - a string with `enum` or `oneOf`: one choice;
// - an array whose items carry `enum` or `anyOf`: several choices;
// - a boolean: Yes or No;
// - a plain string, a number or an integer: the card's own free-text answer, a number read back as one.
// - a plain string that is a choice's own-words box (`<key>_custom` beside `<key>`, as Claude Code's adapter sends its
//   questions): no question of its own, since every question on the card already takes own words. They answer that box.
// - Devin names no box: it says of the whole form that own words may stand where a choice would (`cognition.ai/allowOther`
//   in the request's `_meta`), and reads them there. Unread, every such answer went back as a decline, and Devin told its
//   model that nobody had answered (2026-12-31).
// A property no question fits (a future type) is left out when optional; a required one declines the whole form, since
// no answer the card could collect would satisfy it. URL elicitation is never asked on a card. Where the card parks and
// who answers it is each caller's own: the daemon's parked cards (its runtimes/acp/acp-elicitation.ts), a computer's turn.

// The header every card from an ACP agent wears: the protocol says what is asked, not who in the agent asks it.
const HEADER = "Agent question";
const YES = "Yes";
const NO = "No";
const YES_NO: AskQuestion["options"] = [
    { label: YES, description: "" },
    { label: NO, description: "" },
];

// The two answers that carry no content: the form cannot be asked or was answered with what its schema cannot take, and
// the person put the card away (or the turn ended first).
export const ELICITATION_DECLINED: CreateElicitationResponse = { action: "decline" };
export const ELICITATION_CANCELLED: CreateElicitationResponse = { action: "cancel" };

// One property as a question, and how the person's answer reads back as the value the schema asked for. `read` answers
// undefined for an answer the schema cannot take (own words where only listed choices are valid, a number that is none).
interface Field {
    readonly key: string;
    readonly required: boolean;
    readonly question: Omit<AskQuestion, "question" | "header">;
    readonly label: string;
    readonly description: string | undefined;
    readonly read: (picks: readonly string[]) => ElicitationContentValue | undefined;
    // The property a choice's own words go to, and what of an answer they are; absent where the form has none.
    readonly own?: { readonly key: string; readonly read: (picks: readonly string[]) => string | undefined };
    // Written by its agent as a question to a person, rather than as a value it wants filled in.
    readonly asked?: boolean;
}

// A text the agent may or may not fill: blank or another type reads as absent rather than failing the form.
const optionalText = z
    .string()
    .refine((value) => value.trim() !== "")
    .optional()
    .catch(undefined);

// Titled choices (`oneOf` on a string, `anyOf` on an array's items) and bare ones (`enum`); one malformed entry is
// dropped rather than failing the list.
const TitledChoicesSchema = z
    .array(z.object({ const: z.string(), title: optionalText, description: optionalText }).nullable().catch(null))
    .transform((entries) => entries.flatMap((entry) => (entry === null ? [] : [{ label: entry.title ?? entry.const, value: entry.const, description: entry.description ?? "" }])));
const BareChoicesSchema = z
    .array(z.string().nullable().catch(null))
    .transform((entries) => entries.flatMap((value) => (value === null ? [] : [{ label: value, value, description: "" }])));

const described = { title: optionalText, description: optionalText };

// The property kinds a question fits, parsed at the door. Anything else (a future type) fails the parse and is
// handled as a property no card can ask.
const PropertySchema = z.discriminatedUnion("type", [
    z.object({
        type: z.literal("string"),
        ...described,
        oneOf: TitledChoicesSchema.optional().catch(undefined),
        enum: BareChoicesSchema.optional().catch(undefined),
    }),
    z.object({
        type: z.literal("array"),
        ...described,
        items: z.object({ anyOf: TitledChoicesSchema.optional().catch(undefined), enum: BareChoicesSchema.optional().catch(undefined) }),
    }),
    z.object({ type: z.literal("boolean"), ...described }),
    z.object({ type: z.enum(["number", "integer"]), ...described }),
]);
type Property = z.infer<typeof PropertySchema>;
type Choice = { readonly label: string; readonly value: string; readonly description: string };

const FormSchema = z.object({
    properties: z.record(z.string(), z.unknown()).optional().catch(undefined),
    required: z.array(z.string()).nullable().optional().catch(undefined),
});

// A pick read back as its value: a label shown, or the value itself typed in the person's own words.
const valueOf = (choices: readonly Choice[], pick: string): string | undefined =>
    choices.find((choice) => choice.label === pick || choice.value === pick)?.value;

// What of an answer is none of the choices.
const ownWordsIn = (choices: readonly Choice[], picks: readonly string[]): string[] => picks.filter((pick) => pick.trim() !== "" && valueOf(choices, pick) === undefined);

const shown = (choices: readonly Choice[]): AskQuestion["options"] => choices.map(({ label, description }) => ({ label, description }));

// `open`: the form takes own words in a choice's place.
const fieldOf = (key: string, property: Property, required: boolean, open: boolean): Field | undefined => {
    const base = { key, required, label: property.title ?? key, description: property.description, asked: open };
    switch (property.type) {
        case "string": {
            const choices = property.oneOf ?? property.enum;
            if (choices !== undefined && choices.length > 0) {
                return {
                    ...base,
                    question: { multiSelect: false, options: shown(choices) },
                    read: (picks) => {
                        const listed = picks[0] === undefined ? undefined : valueOf(choices, picks[0]);
                        // One value is all it takes, so words said beside a pick go with it.
                        return open && ownWordsIn(choices, picks).length > 0 ? picks.filter((pick) => pick.trim() !== "").join("\n") : listed;
                    },
                };
            }
            return { ...base, question: { multiSelect: false, options: [] }, read: (picks) => picks[0] };
        }
        case "array": {
            const choices = property.items.anyOf ?? property.items.enum;
            if (choices === undefined || choices.length === 0) {
                return undefined;
            }
            return {
                ...base,
                question: { multiSelect: true, options: shown(choices) },
                read: (picks) => {
                    const values = [...picks.flatMap((pick) => valueOf(choices, pick) ?? []), ...(open ? ownWordsIn(choices, picks) : [])];
                    return values.length === 0 ? undefined : values;
                },
            };
        }
        case "boolean":
            return {
                ...base,
                question: {
                    multiSelect: false,
                    options: YES_NO,
                },
                // An answer in the person's own words is neither.
                read: (picks) => (picks[0] === YES ? true : picks[0] === NO ? false : undefined),
            };
        case "number":
        case "integer": {
            const integer = property.type === "integer";
            return {
                ...base,
                question: { multiSelect: false, options: [] },
                read: (picks) => {
                    const parsed = picks[0] === undefined || picks[0].trim() === "" ? Number.NaN : Number(picks[0]);
                    return Number.isFinite(parsed) && (!integer || Number.isInteger(parsed)) ? parsed : undefined;
                },
            };
        }
    }
};

// The box that takes a choice's own words, as Claude Code's adapter names it beside the choice (`question_0_custom`).
const OWN_WORDS = "_custom";

// The choice a property is the own-words box of: a free, optional text named after a choice in the same form.
const ownWordsOf = (key: string, properties: ReadonlyMap<string, Property>, required: ReadonlySet<string>): string | undefined => {
    const choice = key.endsWith(OWN_WORDS) ? key.slice(0, -OWN_WORDS.length) : undefined;
    const box = properties.get(key);
    if (choice === undefined || required.has(key) || box?.type !== "string" || box.oneOf !== undefined || box.enum !== undefined) {
        return undefined;
    }
    const asked = properties.get(choice);
    return asked?.type === "array" || (asked?.type === "string" && (asked.oneOf ?? asked.enum) !== undefined) ? choice : undefined;
};

// A choice with an own-words box: whatever of an answer is none of its choices is said there.
const withOwnWords = (field: Field, box: string): Field => ({
    ...field,
    own: {
        key: box,
        read: (picks) => {
            const words = picks.filter((pick) => pick.trim() !== "" && !field.question.options.some((option) => option.label === pick) && field.read([pick]) === undefined);
            return words.length === 0 ? undefined : words.join("\n");
        },
    },
});

// The form's fields in its own order, or undefined when a required property fits no question.
const fieldsOf = (schema: z.infer<typeof FormSchema>, open: boolean): readonly Field[] | undefined => {
    const required = new Set(schema.required ?? []);
    const properties = new Map(
        Object.entries(schema.properties ?? {}).flatMap(([key, raw]): [string, Property][] => {
            const parsed = PropertySchema.safeParse(raw);
            return parsed.success ? [[key, parsed.data]] : [];
        }),
    );
    const boxes = new Map([...properties.keys()].flatMap((key): [string, string][] => {
        const choice = ownWordsOf(key, properties, required);
        return choice === undefined ? [] : [[choice, key]];
    }));
    const taken = new Set(boxes.values());
    const fields: Field[] = [];
    for (const key of Object.keys(schema.properties ?? {})) {
        if (taken.has(key)) {
            continue;
        }
        const property = properties.get(key);
        const field = property === undefined ? undefined : fieldOf(key, property, required.has(key), open);
        const box = boxes.get(key);
        if (field !== undefined) {
            fields.push(box === undefined ? field : withOwnWords(field, box));
        } else if (required.has(key)) {
            return undefined;
        }
    }
    return fields;
};

// How one field reads on the card. A choice that takes own words is a question its agent wrote as one: its words are the
// property's description, or the form's message when it asks nothing else, and its title is the short name for it. Any
// other property is named by its title, and the form's message opens the first.
const wordedOf = (field: Field, index: number, message: string): { readonly question: string; readonly header: string } => {
    if (field.own !== undefined || field.asked === true) {
        return { question: field.description ?? (message === "" ? field.label : message), header: field.label };
    }
    const own = field.description === undefined || field.description === field.label ? field.label : `${field.label}: ${field.description}`;
    return { question: index === 0 && message !== "" ? `${message}\n\n${own}` : own, header: HEADER };
};

const OwnWordsSchema = z.object({ "cognition.ai/allowOther": z.literal(true) });

// The card for one form, and how its reply becomes the agent's content; undefined when the card cannot ask it.
export const elicitationForm = (
    request: CreateElicitationRequest,
):
    | {
          readonly questions: readonly AskQuestion[];
          // Nothing but a yes or a no is asked, so only a person may answer it: a form with no field to fill, or one of
          // checkboxes alone, is how an agent asks to be allowed something.
          readonly consent: boolean;
          readonly answer: (reply: Extract<AgentReply, { kind: "question" }>) => CreateElicitationResponse;
      }
    | undefined => {
    if (request.mode !== "form" || !("requestedSchema" in request)) {
        return undefined;
    }
    const { _meta: meta, requestedSchema } = request;
    const fields = fieldsOf(FormSchema.parse(requestedSchema), OwnWordsSchema.safeParse(meta).success);
    if (fields === undefined) {
        return undefined;
    }
    // Answers are keyed by question text, so each must be its own: one that would repeat another's carries its
    // property's key.
    const seen = new Set<string>();
    const asked = fields.map((field, index) => {
        const { question: opening, header } = wordedOf(field, index, request.message.trim());
        const question = seen.has(opening) ? `${opening} (${field.key})` : opening;
        seen.add(question);
        return { field, question: { question, header, ...field.question } };
    });
    // A form with nothing to ask is still a request for a yes: it asks the message alone.
    const questions: AskQuestion[] =
        asked.length > 0
            ? asked.map((entry) => entry.question)
            : [{ question: request.message, header: HEADER, multiSelect: false, options: YES_NO }];
    return {
        questions,
        consent: fields.every((field) => field.question.options === YES_NO),
        answer: (reply) => {
            if (reply.cancelled === true) {
                return ELICITATION_CANCELLED;
            }
            if (asked.length === 0) {
                return reply.answers?.[request.message]?.[0] === YES ? { action: "accept", content: {} } : ELICITATION_DECLINED;
            }
            const content: Record<string, ElicitationContentValue> = {};
            for (const { field, question } of asked) {
                const picks = reply.answers?.[question.question] ?? [];
                const value = field.read(picks);
                const words = field.own?.read(picks);
                if (words !== undefined) {
                    content[field.own!.key] = words;
                }
                if (value !== undefined) {
                    content[field.key] = value;
                } else if (field.required && words === undefined) {
                    // An answer the schema can't take: the agent hears a no rather than a value it never asked for.
                    return ELICITATION_DECLINED;
                }
            }
            return { action: "accept", content };
        },
    };
};
