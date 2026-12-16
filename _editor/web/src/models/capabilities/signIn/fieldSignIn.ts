import { sandboxScopeGuard, sandboxValue } from "@intentic/extension-api";
import { computed, onScopeDispose, type Ref, shallowRef, watch } from "vue";
import type { FormValues } from "../form";
import { useGoogleSignIn } from "./googleSignIn";
import { useMcpSignIn } from "./mcpSignIn";
import { useDeviceSignIn } from "./microsoftSignIn";

// A need takes a snapshot of its setup at the press. The continuation can finish that setup once, even after
// the card closes. A refused save leaves the grant in the form for a retry.
export interface SignInContext {
    readonly need: string;
    readonly prepare: () => (patch: FormValues) => Promise<boolean> | boolean | void;
}

export const signInForm = (entry: string, connection?: string, need?: string): string => JSON.stringify([entry, connection, need]);

export interface SignInSubject {
    readonly form: string;
    readonly field: string;
    readonly signIn?: SignInContext | undefined;
    readonly publicFields?: readonly string[];
}

interface Controller<Input, Grant, Phase> {
    readonly phase: Ref<Phase>;
    readonly problem: Ref<string | undefined>;
    readonly begin: (input: Input) => Promise<Grant | undefined>;
    readonly cancel: () => void;
}

// Each provider has its own typed waits. Only the sandbox session holds them: a Google grant contains the actual
// credential, which must never enter a persisted or broadcast ledger. Reopening attaches to the same controller.
const defineField = <Args extends unknown[], Input, Grant, Phase>(
    create: (...args: Args) => Controller<Input, Grant, Phase>,
    patchOf: (field: string, grant: Grant) => FormValues,
    inputs?: readonly string[],
) => {
    const make = (...args: Args) => {
        const current = sandboxScopeGuard();
        const flow = create(...args);
        const result = shallowRef<{ grant: Grant; patch: FormValues; answers: FormValues }>();
        let pending: FormValues | undefined;
        const cancel = (): void => {
            pending = undefined;
            flow.cancel();
        };
        const forget = (): void => {
            cancel();
            result.value = undefined;
            flow.problem.value = undefined;
        };
        const begin = async ({ field, signIn, publicFields }: SignInSubject, values: FormValues, input: Input): Promise<void> => {
            if (pending !== undefined || !current()) {
                return;
            }
            const land = signIn?.prepare();
            const answers = Object.fromEntries(
                (inputs ?? publicFields ?? []).filter((key) => values[key] !== undefined).map((key) => [key, values[key] ?? ``]),
            );
            pending = answers;
            const grant = await flow.begin(input);
            if (pending !== answers || !current()) {
                return;
            }
            pending = undefined;
            if (grant === undefined) {
                return;
            }
            const patch = patchOf(field, grant);
            result.value = { grant, patch, answers };
            if (land !== undefined && (await land(patch)) === true && result.value?.grant === grant) {
                forget();
            }
        };
        return { phase: flow.phase, problem: flow.problem, result, begin, cancel, forget, answers: () => pending ?? result.value?.answers };
    };
    const forms = sandboxValue(
        () => new Map<string, Map<string, ReturnType<typeof make>>>(),
        (previous) => {
            for (const fields of previous.values()) {
                for (const field of fields.values()) {
                    field.forget();
                }
            }
        },
    );
    const use = (subject: SignInSubject, values: FormValues, left: () => void, ...args: Args) => {
        const { form, field } = subject;
        const fields = forms.value.get(form) ?? new Map<string, ReturnType<typeof make>>();
        forms.value.set(form, fields);
        const held = fields.get(field) ?? make(...args);
        fields.set(field, held);
        const { phase, problem, result, cancel } = held;
        const marker = () => result.value?.patch[field];
        const fresh = computed(() => (values[field] === marker() ? result.value?.grant : undefined));
        const clear = (previous: string | undefined): void => {
            if (previous !== undefined && values[field] === previous) {
                values[field] = ``;
            }
        };
        // A field can become a plain box (another provider or a paste). Only its displayed copy goes with the row.
        onScopeDispose(() => clear(marker()));
        watch(
            marker,
            (now, previous) => {
                clear(previous);
                if (now !== undefined) {
                    Object.assign(values, result.value?.patch);
                    left();
                }
            },
            { immediate: true, flush: `sync` },
        );
        return {
            phase,
            problem,
            fresh,
            answers: computed(() => result.value?.answers),
            cancel,
            begin: (input: Input) => held.begin(subject, values, input),
        };
    };
    return { use, fields: (form: string) => forms.value.get(form)?.values() ?? [] };
};

export const mcpField = defineField(useMcpSignIn, (field, grant) => ({ [field]: grant.marker }), [`url`]);
export const microsoftField = defineField(useDeviceSignIn, (field, grant) => ({ [field]: grant.marker }));
export const googleField = defineField(
    useGoogleSignIn,
    (field, grant) => {
        const patch: FormValues = { [field]: grant.token };
        if (grant.email !== ``) {
            patch[`email`] = grant.email;
        }
        return patch;
    },
    [`email`, `access`],
);

const fieldsOf = (form: string) => [...mcpField.fields(form), ...microsoftField.fields(form), ...googleField.fields(form)];

export const mcpSignInFor = (form: string, url: string | undefined): boolean =>
    url !== undefined && [...mcpField.fields(form)].some((field) => field.answers()?.[`url`]?.trim() === url.trim());

// Restore only the public inputs that select the row or bind its grant. The credential itself stays with that row.
export const restoreSignIns = (form: string, values: FormValues): void => {
    for (const field of fieldsOf(form)) {
        Object.assign(values, field.answers());
    }
};

// Bound before saving, so a change of tile, need or sandbox while the save waits cannot spend another grant.
export const forgetAfterSave = (form: string) => {
    const same = sandboxScopeGuard();
    return (): void => {
        if (same()) {
            for (const field of fieldsOf(form)) {
                field.forget();
            }
        }
    };
};
