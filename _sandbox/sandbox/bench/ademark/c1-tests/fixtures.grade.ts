// Shared helpers for the C1 grade groups. These files run inside a COPY of the graded arena (`<copy>/test-hidden/`),
// with `node --test`, so `../src/...` is the arena's own source. Their assertions follow ADEMark TASKS.md §4 group by
// group; ADEMark's own hidden tests are private, so these are ours, written from that published description.
import { sampleInvoices } from "../src/invoices.ts";
import type { Invoice } from "../src/invoices.ts";

// Not sampleInvoices' default seed, so a solution that hardcodes the 57 sample invoices fails (TASKS.md §4).
export const SEED = 4242;

export interface Answer {
    readonly status: number;
    readonly headers: Record<string, string>;
    readonly body: unknown;
}

export interface App {
    readonly handle: (request: { method: string; path: string; headers?: Record<string, string>; body?: unknown }) => Answer;
}

// Lowercased header lookup: the spec names headers in lowercase, a solution may not.
export const header = (answer: Answer, name: string): string | undefined => {
    for (const [key, value] of Object.entries(answer.headers ?? {})) {
        if (key.toLowerCase() === name) {
            return String(value);
        }
    }
    return undefined;
};

// A value's own entries, empty when it is not an object: bodies are read without trusting their shape.
const entriesOf = (value: Answer["body"]): [string, Answer["body"]][] => (value instanceof Object ? Object.entries(value) : []);

const entry = (value: Answer["body"], name: string): Answer["body"] => entriesOf(value).find(([key]) => key === name)?.[1];

// A body field as text, undefined when absent: `"bad_request"` for a string, JSON for anything else.
export const textField = (answer: Answer, name: string): string | undefined => {
    const value = entry(answer.body, name);
    return value === undefined ? undefined : value instanceof Object ? JSON.stringify(value) : String(value);
};

export interface Listing {
    readonly ids: readonly string[];
    readonly keys: readonly string[];
    readonly nextCursor: string | null;
    // JSON text of the limit field, so a "20" string does not pass for the number 20.
    readonly limit: string | undefined;
}

// GET /invoices under W3: { items, nextCursor, limit }, checked here rather than assumed.
export const listingOf = (answer: Answer): Listing => {
    const items = entry(answer.body, "items");
    const nextCursor = entry(answer.body, "nextCursor");
    if (!Array.isArray(items)) {
        throw new Error(`items is not an array: ${JSON.stringify(answer.body).slice(0, 200)}`);
    }
    return {
        ids: items.map((item) => String(entry(item, "id"))),
        keys: entriesOf(items[0]).map(([key]) => key).toSorted(),
        nextCursor: nextCursor === null || nextCursor === undefined ? null : String(nextCursor),
        limit: JSON.stringify(entry(answer.body, "limit")),
    };
};

// The seeded invoices in a shuffled order, so "ordered by id" is something the solution has to do.
export const seededInvoices = (count = 57): Invoice[] => {
    const invoices = sampleInvoices(count, SEED);
    let state = SEED;
    const random = (): number => {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
        return state / 2_147_483_648;
    };
    for (let index = invoices.length - 1; index > 0; index -= 1) {
        const other = Math.floor(random() * (index + 1));
        [invoices[index], invoices[other]] = [invoices[other]!, invoices[index]!];
    }
    return invoices;
};

// A clock the test moves by hand, in milliseconds.
export const manualClock = (start = Date.UTC(2026, 5, 1)) => {
    let now = start;
    return {
        now: (): number => now,
        advance: (ms: number): void => {
            now += ms;
        },
    };
};

// A POST /invoices body as W4 specifies it; tests send deliberately wrong values through `overrides`, so every field
// is open to a wrong type.
export interface InvoiceBody {
    readonly client?: unknown;
    readonly issued?: unknown;
    readonly netDays?: unknown;
    readonly currency?: unknown;
    readonly items?: unknown;
    readonly status?: unknown;
}

// A valid POST /invoices body.
export const validBody = (overrides: InvoiceBody = {}): InvoiceBody => ({
    client: "Grader Ltd",
    issued: "2026-03-01",
    netDays: 30,
    currency: "EUR",
    items: [{ description: "Audit", quantity: 2, unitPriceCents: 18_000, taxRate: 0.21 }],
    ...overrides,
});

// The due date computed in UTC, independently of the arena's own date code.
export const expectedDue = (issued: string, netDays: number): string => {
    const [year = 0, month = 1, day = 1] = issued.split("-").map(Number);
    return new Date(Date.UTC(year, month - 1, day + netDays)).toISOString().slice(0, 10);
};
