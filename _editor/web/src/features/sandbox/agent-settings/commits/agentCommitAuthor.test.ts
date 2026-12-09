// Commit author (2026-12-09): the reader's commit name and address read where it stands and changed in a panel off it,
// the connected account's suggestion part of that same row and saved only by its own press, and each choice above saying
// what it does in the line under it. jsdom: mounts the group with its two seams (the sandbox's settings, the reader's
// commit identity) handed fakes through provide.
import "@intentic/testing/dom";
import {
    type CommitAttribution,
    type CommitIdentityState,
    type GitPerson,
    type SandboxSettings,
    SandboxSettingsSchema,
} from "@intentic/sandbox-contract/schemas/settings";
import { waitFor } from "@intentic/testing/bun";
import type { NoticeModel } from "@intentic/ui";
import { installI18n } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, nextTick, ref } from "vue";
import { COMMIT_IDENTITY_KEY, type CommitIdentityModel } from "../../../../models/sandbox/useCommitIdentity";
import { SANDBOX_SETTINGS_KEY, type SandboxSettingsSeam } from "../../../../models/sandbox/useSandboxSettings";
import AgentCommitAuthor from "./AgentCommitAuthor.vue";

const DEFAULTS: SandboxSettings = SandboxSettingsSchema.parse({});
const ADA: GitPerson = { name: `Ada Lovelace`, email: `81234+ada@users.noreply.github.com` };
const COULDNT_SAVE = `Couldn't save your commit name and address.`;

// The sandbox's settings as the group reads them, and every patch it was handed, each kept at once.
const settingsHolding = (attribution: CommitAttribution) => {
    const stored = ref<SandboxSettings>({ ...DEFAULTS, commitAttribution: attribution });
    const patches: Partial<SandboxSettings>[] = [];
    const seam: SandboxSettingsSeam = {
        settings: computed(() => stored.value),
        patch: (fields) => {
            patches.push(fields);
            stored.value = { ...stored.value, ...fields };
        },
        refusal: computed(() => undefined),
    };
    return { seam, patches };
};

// The reader's commit identity: what is kept, what is suggested while nothing is, and every write the row made, each kept,
// or refused when `refuse` says so (as the daemon's refusal reads under the fields).
const identityHolding = (identity: GitPerson | undefined, refuse = false) => {
    const kept = ref<GitPerson | undefined>(identity);
    const refused = ref<NoticeModel | undefined>(undefined);
    const writes: (GitPerson | null)[] = [];
    const state = computed((): CommitIdentityState => {
        const answer: CommitIdentityState = { attribution: `trailer` };
        if (kept.value === undefined) {
            answer.suggested = ADA;
        } else {
            answer.identity = kept.value;
        }
        return answer;
    });
    const model: CommitIdentityModel = {
        supported: computed(() => true),
        state,
        setIdentity: async (next) => {
            writes.push(next);
            if (refuse) {
                refused.value = { tone: `danger`, title: COULDNT_SAVE };
                return false;
            }
            kept.value = next ?? undefined;
            return true;
        },
        saving: ref(false),
        saveRefusal: refused,
        refusal: refused,
    };
    return { model, writes };
};

let app: App | undefined;
const mount = (settings: SandboxSettingsSeam, identity: CommitIdentityModel): void => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp(AgentCommitAuthor);
    app.use(PrimeVue);
    // The suggestion is a sentence with the name and address set in it (an <i18n-t>).
    installI18n(app);
    app.provide(SANDBOX_SETTINGS_KEY, settings);
    app.provide(COMMIT_IDENTITY_KEY, identity);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

const shown = (): string => (document.body.textContent ?? ``).replace(/\s+/g, ` `);
const one = <E extends HTMLElement>(selector: string): E => {
    const found = document.body.querySelector<E>(selector);
    if (found === null) {
        throw new Error(`nothing matches ${selector}; shown: ${shown()}`);
    }
    return found;
};
const button = (label: string): HTMLButtonElement => {
    const found = [...document.body.querySelectorAll<HTMLButtonElement>(`button`)].find((node) => node.textContent?.trim() === label);
    if (found === undefined) {
        throw new Error(`no button "${label}"; shown: ${shown()}`);
    }
    return found;
};
// A press that opens the panel: its anchor given a size first, since a panel closes at once off one with nothing to point at.
const pressAnchored = async (target: HTMLElement, anchor: HTMLElement = target): Promise<void> => {
    anchor.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 100, width: 240, height: 32 });
    target.click();
    await nextTick();
};
const type = async (input: HTMLInputElement, value: string): Promise<void> => {
    input.value = value;
    input.dispatchEvent(new Event(`input`));
    await nextTick();
};
const fields = (): HTMLInputElement[] => [...document.body.querySelectorAll<HTMLInputElement>(`[data-commit-identity-editor] input`)];

test(`the connected account's suggestion is part of the row, and only its own press saves it`, async () => {
    const { model, writes } = identityHolding(undefined);
    mount(settingsHolding(`trailer`).seam, model);
    await waitFor(() => expect(document.body.querySelector(`[data-commit-identity-suggested]`)).not.toBeNull());
    // Inside the row it answers, not a line of the list of its own.
    expect(one(`[data-commit-identity]`).contains(one(`[data-commit-identity-suggested]`))).toBe(true);
    expect(one(`[data-commit-identity]`).textContent).toContain(`Not set, so your commits name nobody.`);
    expect(one(`[data-commit-identity-suggested]`).textContent?.replace(/\s+/g, ` `)).toContain(
        `Your connected git account commits as Ada Lovelace, 81234+ada@users.noreply.github.com.`,
    );
    // No field stands open, and nothing is written until the press that names the suggestion.
    expect(document.body.querySelector(`input`)).toBeNull();
    expect(writes).toEqual([]);

    button(`Use these`).click();

    await waitFor(() => expect(document.body.querySelector(`[data-commit-identity-value]`)).not.toBeNull());
    expect(writes).toEqual([ADA]);
    expect(one(`[data-commit-identity-value]`).textContent).toContain(`Ada Lovelace`);
    expect(document.body.querySelector(`[data-commit-identity-suggested]`)).toBeNull();
});

test(`typing another opens the panel empty, never on the suggestion`, async () => {
    mount(settingsHolding(`trailer`).seam, identityHolding(undefined).model);
    await waitFor(() => expect(document.body.querySelector(`[data-commit-identity-suggested]`)).not.toBeNull());
    const another = button(`Type another`);
    await pressAnchored(another, another.parentElement!);
    await waitFor(() => expect(fields()).toHaveLength(2));
    expect(fields().map((input) => input.value)).toEqual([``, ``]);
    // Nothing kept, so nothing to forget.
    expect(document.body.querySelector(`[data-commit-identity-forget]`)).toBeNull();
});

test(`the kept value opens its editor where it stands, saves the change trimmed, and closes`, async () => {
    const { model, writes } = identityHolding(ADA);
    mount(settingsHolding(`trailer`).seam, model);
    await waitFor(() => expect(document.body.querySelector(`[data-commit-identity-value]`)).not.toBeNull());
    await pressAnchored(one(`[data-commit-identity-value]`));
    await waitFor(() => expect(fields()).toHaveLength(2));
    expect(fields().map((input) => input.value)).toEqual([ADA.name, ADA.email]);
    // Nothing to save until something changed.
    expect(button(`Save`).disabled).toBe(true);

    await type(fields()[0]!, `  Ada King `);
    one<HTMLFormElement>(`[data-commit-identity-editor]`).requestSubmit();

    await waitFor(() => expect(document.body.querySelector(`[data-commit-identity-editor]`)).toBeNull());
    expect(writes).toEqual([{ name: `Ada King`, email: ADA.email }]);
    expect(one(`[data-commit-identity-value]`).textContent).toContain(`Ada King`);
});

test(`a refused save keeps the panel open, with what was typed and why`, async () => {
    mount(settingsHolding(`trailer`).seam, identityHolding(ADA, true).model);
    await waitFor(() => expect(document.body.querySelector(`[data-commit-identity-value]`)).not.toBeNull());
    await pressAnchored(one(`[data-commit-identity-value]`));
    await waitFor(() => expect(fields()).toHaveLength(2));

    await type(fields()[0]!, `Ada King`);
    one<HTMLFormElement>(`[data-commit-identity-editor]`).requestSubmit();

    await waitFor(() => expect(one(`[data-commit-identity-editor]`).textContent).toContain(COULDNT_SAVE));
    expect(fields()[0]?.value).toBe(`Ada King`);
    // Said once, where it was typed, not again under the group.
    expect(shown().split(COULDNT_SAVE)).toHaveLength(2);
});

test(`forgetting from the panel says the commits name nobody again, and offers the suggestion`, async () => {
    const { model, writes } = identityHolding(ADA);
    mount(settingsHolding(`trailer`).seam, model);
    await waitFor(() => expect(document.body.querySelector(`[data-commit-identity-value]`)).not.toBeNull());
    await pressAnchored(one(`[data-commit-identity-value]`));
    await waitFor(() => expect(document.body.querySelector(`[data-commit-identity-forget]`)).not.toBeNull());

    one(`[data-commit-identity-forget]`).click();

    await waitFor(() => expect(document.body.querySelector(`[data-commit-identity-suggested]`)).not.toBeNull());
    expect(writes).toEqual([null]);
    expect(document.body.querySelector(`[data-commit-identity-editor]`)).toBeNull();
    expect(one(`[data-commit-identity]`).textContent).toContain(`Not set, so your commits name nobody.`);
});

// The choice is the sandbox's; each press changes the line under it, and Nobody leaves the address kept but unused.
test(`each choice says what it does under it, and Nobody leaves the address unused`, async () => {
    const { seam, patches } = settingsHolding(`trailer`);
    mount(seam, identityHolding(ADA).model);
    await waitFor(() => expect(shown()).toContain(`Your agents' commits name you as a co-author.`));

    button(`Author`).click();
    await waitFor(() => expect(shown()).toContain(`Your agents' commits name you as their author.`));

    button(`Nobody`).click();
    await waitFor(() => expect(shown()).toContain(`Your agents' commits name only intentic.`));
    expect(one(`[data-commit-identity]`).textContent).toContain(`Unused while commits name nobody.`);
    expect(patches).toEqual([{ commitAttribution: `person` }, { commitAttribution: `intentic` }]);
});
