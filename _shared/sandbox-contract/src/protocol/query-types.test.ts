import { z } from "zod";
import { sandboxContract } from "../index.js";

// A GET's input arrives as a query string, so every value of it is text. A `z.number()` or `z.boolean()` there refuses
// every request that sends the field, and no test that calls the handler directly can see it: 2026-12-22, `needs.list`
// took `asks` as a boolean, and the editor's whole needs list answered 400 while its route test stayed green.

interface Procedure {
    readonly "~orpc": { readonly route?: { readonly method?: string; readonly path?: string }; readonly inputSchema?: unknown };
}
const isProcedure = (value: unknown): value is Procedure => typeof value === "object" && value !== null && "~orpc" in value;

const unwrapped = (schema: unknown): unknown =>
    schema instanceof z.ZodOptional || schema instanceof z.ZodDefault || schema instanceof z.ZodNullable ? unwrapped(schema.unwrap()) : schema;

const refusesText = (schema: unknown): boolean => {
    const inner = unwrapped(schema);
    return (inner instanceof z.ZodNumber || inner instanceof z.ZodBoolean) && inner.def.coerce !== true;
};

const textRefused = (contract: Record<string, unknown>): string[] =>
    Object.entries(contract).flatMap(([group, routes]) =>
        Object.entries((routes ?? {}) as Record<string, unknown>).flatMap(([name, procedure]) => {
            if (!isProcedure(procedure) || procedure["~orpc"].route?.method !== "GET") {
                return [];
            }
            const input = unwrapped(procedure["~orpc"].inputSchema);
            return input instanceof z.ZodObject
                ? Object.entries(input.shape).flatMap(([field, schema]) => (refusesText(schema) ? [`${group}.${name} ${field}`] : []))
                : [];
        }),
    );

test("every field of a GET reads the text a query string carries", () => {
    expect(textRefused(sandboxContract), "use z.stringbool() for a switch and z.coerce.number() for a number").toEqual([]);
});

test("a number or a switch declared bare is found, and one that reads text is not", () => {
    const route = (inputSchema: unknown): Procedure => ({ "~orpc": { route: { method: "GET", path: "/x" }, inputSchema } });
    expect(
        textRefused({
            some: {
                bare: route(z.object({ on: z.boolean().optional(), page: z.number().default(1) })),
                read: route(z.object({ on: z.stringbool().optional(), page: z.coerce.number().default(1), name: z.string() })),
            },
        }),
    ).toEqual(["some.bare on", "some.bare page"]);
});
