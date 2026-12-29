import { z } from "zod";
import { type AgentPress, defaultFloor, type RouteMeta } from "./route-meta.js";
import type { ManageInput } from "../schemas/manage.js";
import type { MemberTier } from "../schemas/shared.js";

// The actions of the editor's an agent may press for a person (route-meta.ts `AgentPress`), read off the contract: each
// with its route's own words and inputs, so none is described a second time.

/** One action, as the daemon's gate judges it and the `manage` command lists it. */
export interface PressRoute {
    readonly name: string;
    readonly press: AgentPress;
    readonly method: string;
    readonly path: string;
    readonly floor: MemberTier;
    readonly summary: string;
    readonly description: string;
    readonly inputs: readonly ManageInput[];
    // What the request's parts say, read as the route reads them: the input its own schema takes, or what was wrong with it.
    readonly read: (parts: RequestParts) => { readonly input: Readonly<Record<string, unknown>> } | { readonly issues: readonly PressIssue[] };
}

export interface RequestParts {
    readonly path: Readonly<Record<string, string>>;
    readonly query: Readonly<Record<string, string | undefined>>;
    readonly body: Readonly<Record<string, unknown>>;
}

export interface PressIssue {
    readonly message: string;
    readonly path: readonly (string | number)[];
}

// What oRPC attaches to a procedure, read structurally as routes.ts reads it: its internal types are not public.
interface PressProcedure {
    readonly "~orpc": {
        readonly route?: {
            readonly method?: string;
            readonly path?: string;
            readonly summary?: string;
            readonly description?: string;
            readonly inputStructure?: "compact" | "detailed";
        };
        readonly meta?: RouteMeta;
        readonly inputSchema?: z.ZodType;
    };
}

const isProcedure = (value: unknown): value is PressProcedure => typeof value === "object" && value !== null && "~orpc" in value;

const ObjectSchema = z.looseObject({ properties: z.record(z.string(), z.record(z.string(), z.unknown())).optional(), required: z.array(z.string()).optional() });

const inputsOf = (schema: unknown, where: (name: string) => ManageInput["in"]): ManageInput[] => {
    const { properties = {}, required = [] } = ObjectSchema.parse(schema);
    return Object.entries(properties).map(([name, property]) => ({ name, in: where(name), required: required.includes(name), schema: property }));
};

// A route takes one flat object (`compact`: the path's parameters beside the body, or the query of a GET), or `{ query,
// body }` (`detailed`). Either way an action's inputs are listed flat, each knowing where it travels.
const listed = ({ route, inputSchema }: PressProcedure["~orpc"]): ManageInput[] => {
    if (inputSchema === undefined) {
        return [];
    }
    const schema = z.toJSONSchema(inputSchema, { io: "input" });
    const params = new Set([...(route?.path ?? "").matchAll(/\{(\w+)\}/g)].map(([, name]) => name));
    if (route?.inputStructure !== "detailed") {
        return inputsOf(schema, (name) => (params.has(name) ? "path" : route?.method === "GET" ? "query" : "body"));
    }
    const { properties = {} } = ObjectSchema.parse(schema);
    const part = (key: string, where: ManageInput["in"]): ManageInput[] => (properties[key] === undefined ? [] : inputsOf(properties[key], () => where));
    return [...part("params", "path"), ...part("query", "query"), ...part("body", "body")];
};

const reader =
    ({ route, inputSchema }: PressProcedure["~orpc"]): PressRoute["read"] =>
    ({ path, query, body }) => {
        const flat = { ...query, ...body, ...path };
        if (inputSchema === undefined) {
            return { input: {} };
        }
        const bare = Object.keys(body).length === 0;
        const asked = route?.inputStructure === "detailed" ? { params: path, query, ...(bare ? {} : { body }) } : flat;
        const parsed = inputSchema.safeParse(asked);
        return parsed.success
            ? { input: flat }
            : { issues: parsed.error.issues.map((issue) => ({ message: issue.message, path: issue.path.map((key) => (typeof key === "symbol" ? String(key) : key)) })) };
    };

/** Every action an agent may press, by name, from the aggregated contract. */
export const pressRoutes = (contract: Record<string, unknown>): ReadonlyMap<string, PressRoute> => {
    const found = new Map<string, PressRoute>();
    for (const [group, procedures] of Object.entries(contract)) {
        for (const [key, procedure] of Object.entries(procedures as Record<string, unknown>)) {
            const spec = isProcedure(procedure) ? procedure["~orpc"] : undefined;
            const press = spec?.meta?.agent;
            if (spec?.route?.method === undefined || spec.route.path === undefined || press === undefined || press === true) {
                continue;
            }
            const { method, path, summary = "", description = "" } = spec.route;
            const name = `${group}.${key}`;
            found.set(name, { name, press, method, path, floor: spec.meta?.floor ?? defaultFloor(method), summary, description, inputs: listed(spec), read: reader(spec) });
        }
    }
    return new Map([...found].toSorted(([a], [b]) => a.localeCompare(b)));
};
