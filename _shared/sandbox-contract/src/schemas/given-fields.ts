import { z } from "zod";

// `.partial()` keeps each field's own `.default()`, so an absent key would still fill in at today's value. Unwrapping
// first keeps it truly absent, so what is given merges over the target's own.
// Strips both ZodDefault and ZodPrefault, in a loop: a field can be one wrapped inside the other.
const bareField = (field: z.ZodType): z.ZodType => {
    let inner = field;
    while (inner instanceof z.ZodDefault || inner instanceof z.ZodPrefault) {
        inner = inner.unwrap() as z.ZodType;
    }
    return inner;
};

/** A schema's fields each absent unless given: what states or changes some of an object whose fields all have defaults. */
export const givenFields = <Shape extends z.ZodRawShape>(shape: Shape): { readonly [K in keyof Shape]: z.ZodOptional<z.ZodType<z.output<Shape[K]>>> } =>
    // SAFETY: each field keeps its own schema less its defaults, so its output is the field's own or absent.
    Object.fromEntries(Object.entries(shape).map(([key, field]) => [key, bareField(field as z.ZodType).optional()])) as unknown as {
        readonly [K in keyof Shape]: z.ZodOptional<z.ZodType<z.output<Shape[K]>>>;
    };
