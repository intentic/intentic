// Pins the configuration form without mounting it: what a freshly opened tile or connection seeds, which name it
// carries and when that name follows the list, how loudly a box objects and when, what a paste unpacks, the fold,
// the imports that fill it, and what a refused submit shows.
import "@intentic/testing/dom";
import { CAPABILITY_CATALOG, type CapabilityCatalogEntry, contributionEntry } from "@intentic/capability-catalog";
import type { CapabilityField } from "@intentic/extension-manifest";
import type { ForticlientConnection } from "@intentic/sandbox-contract/schemas/vpn";
import { VAULTED } from "@intentic/sandbox-contract/policy/capability-secrets";
import type { CapabilityProbe, CapabilityRecommendation, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import type { NoticeModel } from "@intentic/ui";
import { effectScope, type EffectScope, nextTick, ref } from "vue";
import { takenNameWords, useCapabilityForm } from "./capabilityForm";
import { buildConfig, seedValues } from "../../models/capabilities/form";

const catalogEntry = (id: string): CapabilityCatalogEntry => CAPABILITY_CATALOG.find((entry) => entry.id === id)!;
const VPN = catalogEntry(`vpn`);
const SSH = catalogEntry(`ssh`);
const EXTENSION = catalogEntry(`extension`);
// A device tile as the devices extension contributes it: the platform pinned, the access switches added.
const LINUX = contributionEntry({
    id: `linux`,
    kind: `device`,
    catalog: { name: `Linux PC`, category: `devices`, description: `Your Linux PC.` },
    fields: [],
    skill: `skills/linux/SKILL.md`,
});
const field = (entry: CapabilityCatalogEntry, key: string, when?: string): CapabilityField =>
    entry.fields.find((candidate) => candidate.key === key && (when === undefined || candidate.when === when))!;
const OLD = `9999999999999999999999999999999999999999`;
const connection = (id: string, kind: CapabilitySummary[`kind`], config: Record<string, string>, secrets: string[] = []): CapabilitySummary => ({
    id,
    kind,
    status: { state: `active` },
    config,
    secrets,
});
const office = connection(`office`, `vpn`, { provider: `fortinet`, server: `vpn.acme.dev`, port: `10443`, realm: `staff`, autoConnect: `on` }, [
    `password`,
]);

interface Opening {
    readonly editing?: CapabilitySummary;
    readonly hosted?: boolean;
    readonly instances?: readonly CapabilitySummary[];
    readonly device?: string;
    readonly prefill?: Record<string, string>;
    // What the guardrails' `capabilities.deviceDefaults` answers: allow (Comfort) ticks a new computer's switches.
    readonly newDeviceGrants?: boolean;
}

const scopes: EffectScope[] = [];
beforeEach(() => localStorage.clear());
afterEach(() => {
    for (const scope of scopes.splice(0)) {
        scope.stop();
    }
});

// The form over one tile, as the page hands it over: the URL's tile and connection, the tile's own connections.
const formOn = (entry: CapabilityCatalogEntry, opening: Opening = {}) => {
    const state = {
        hosted: ref(opening.hosted ?? false),
        selected: ref<CapabilityCatalogEntry | undefined>(entry),
        editing: ref<CapabilitySummary | undefined>(opening.editing),
        instances: ref<readonly CapabilitySummary[]>(opening.instances ?? []),
        capabilities: ref<readonly CapabilitySummary[]>(opening.instances ?? []),
        device: ref(opening.device ?? ``),
        adding: ref(false),
        recommendationFor: (tile: string): CapabilityRecommendation | undefined =>
            opening.prefill === undefined ? undefined : { entry: tile, evidence: `.gitlab-ci.yml`, reason: `asked for`, prefill: opening.prefill },
        contributionOf: () => undefined,
        error: ref<NoticeModel | null>(null),
        newDeviceGrants: ref(opening.newDeviceGrants ?? false),
    };
    const scope = effectScope();
    scopes.push(scope);
    return { state, form: scope.run(() => useCapabilityForm(state))! };
};
// Lists a connection as the daemon's next read would, on the tile's own list and the page's.
const listed = (state: ReturnType<typeof formOn>[`state`], instances: readonly CapabilitySummary[]): void => {
    state.instances.value = instances;
    state.capabilities.value = instances;
};
// Opens the new connection's row again, after it closed on an add, a cancel, or another row opening.
const addAgain = async (state: ReturnType<typeof formOn>[`state`]): Promise<void> => {
    state.adding.value = false;
    await nextTick();
    state.adding.value = true;
    await nextTick();
};

// 2026-12-02: under Comfort a new computer opens with Full control ticked (all of it since 2026-12-09); the schema's
// defaults stay off, so a computer connected before, which never set a switch, never widens, and an open one keeps its
// own answers.
describe(`a new computer's switches`, () => {
    const GRANTS = [`write`, `control`, `destructive`, `programs`] as const;
    const ticked = (values: Readonly<Record<string, string>>): string[] => GRANTS.map((key) => values[key] ?? ``);

    it(`open ticked while the guardrails allow it, and off while they ask`, () => {
        expect(ticked(formOn(LINUX, { newDeviceGrants: true }).form.values)).toEqual([`on`, `on`, `on`, `on`]);
        expect(ticked(formOn(LINUX, { newDeviceGrants: false }).form.values)).toEqual([`off`, `off`, `off`, `off`]);
        // Full control, then; the room's and the people's switches keep the tile's own defaults.
        const opened = formOn(LINUX, { newDeviceGrants: true }).form.values;
        expect([opened[`sandboxes`], opened[`admin`], opened[`hearMic`], opened[`remoteView`]]).toEqual([`on`, `on`, `off`, `off`]);
    });

    it(`follow the guardrails answering after the form opened, until somebody touched it`, async () => {
        const { state, form } = formOn(LINUX);
        state.newDeviceGrants.value = true;
        await nextTick();
        expect(ticked(form.values)).toEqual([`on`, `on`, `on`, `on`]);
    });
});

describe(`a freshly opened form`, () => {
    it(`seeds a tile's defaults under a free name, with the fold shut`, () => {
        const { form } = formOn(VPN);

        expect([form.name.value, form.nameEdited.value, form.advancedOpen.value]).toEqual([`vpn`, false, false]);
        expect({ ...form.values }).toEqual(seedValues(VPN, undefined, {}));
        expect([...form.keptSecrets.value]).toEqual([]);
        expect(form.submitLabel.value).toBe(`Connect`);
    });

    it(`opens a live connection on its own settings, keeping the credentials it was never shown`, () => {
        const { form } = formOn(VPN, { editing: office, instances: [office] });

        expect([form.name.value, form.values[`server`], form.values[`port`], [...form.keptSecrets.value]]).toEqual([
            `office`,
            `vpn.acme.dev`,
            `10443`,
            [`password`],
        ]);
        // The realm it was saved with is folded away, so the fold opens rather than hide what the edit is set to.
        expect(form.advancedOpen.value).toBe(true);
        expect(form.fieldPlaceholder(field(VPN, `password`, `provider == 'fortinet'`))).toBe(`•••• already set, blank keeps it`);
        // As stored, the only press worth offering is a second go at it; an answer changed is one to save.
        expect([form.nameCollision.value, form.submitLabel.value]).toEqual([false, `Try again`]);
        form.values[`server`] = `vpn2.acme.dev`;
        expect(form.submitLabel.value).toBe(`Save changes`);
    });
});

describe(`the name`, () => {
    it(`follows the list and whose credential the Test found, until somebody types one`, async () => {
        const { state, form } = formOn(VPN, { instances: [connection(`vpn`, `vpn`, { provider: `wireguard` })] });
        expect(form.name.value).toBe(`vpn-2`);

        listed(state, [...state.instances.value, connection(`vpn-2`, `vpn`, { provider: `wireguard` })]);
        await nextTick();
        expect(form.name.value).toBe(`vpn-3`);

        form.heardWho(VPN, `Ada Lovelace`);
        expect(form.name.value).toBe(`vpn-ada-lovelace`);
        // A later read of the list lands on the same name rather than falling back to a number.
        listed(state, [...state.instances.value]);
        await nextTick();
        expect(form.name.value).toBe(`vpn-ada-lovelace`);

        form.name.value = `home`;
        form.nameEdited.value = true;
        listed(state, [...state.instances.value, connection(`vpn-3`, `vpn`, { provider: `wireguard` })]);
        form.heardWho(VPN, `grace`);
        await nextTick();
        expect(form.name.value).toBe(`home`);
    });

    it(`keeps an edited connection's own name whatever the list or the Test says`, async () => {
        const { state, form } = formOn(VPN, { editing: office, instances: [office] });

        form.heardWho(VPN, `ada`);
        listed(state, [office, connection(`vpn`, `vpn`, { provider: `wireguard` })]);
        await nextTick();
        expect(form.name.value).toBe(`office`);
    });

    it(`shows the repair of a typed name, commits it on leaving the box, and refuses one already taken`, () => {
        const { form } = formOn(VPN, { instances: [office] });

        form.name.value = ` My VPN `;
        expect([form.savedName.value, form.namePreview.value]).toEqual([`My-VPN`, `My-VPN`]);
        form.finishName();
        expect([form.name.value, form.namePreview.value]).toEqual([`My-VPN`, undefined]);

        form.name.value = `office`;
        expect(form.nameCollision.value).toBe(true);
        expect(form.canSubmit.value).toBe(false);
        form.name.value = `  `;
        expect(form.nameProblem.value).toBe(`Name is required.`);
    });

    // Ids are one namespace and the daemon's add is an upsert: a Windows PC typed in under a Linux PC's name was saved
    // over it, platform and all, since the check only looked at the open tile's own machines.
    it(`refuses a name another tile's connection holds, and suggests clear of it`, async () => {
        const WINDOWS = contributionEntry({
            id: `windows`,
            kind: `device`,
            catalog: { name: `Windows PC`, category: `devices`, description: `Your Windows PC.` },
            fields: [],
            skill: `skills/windows/SKILL.md`,
        });
        const z440 = connection(`z440`, `device`, { platform: `linux` });
        const { state, form } = formOn(WINDOWS);
        state.capabilities.value = [z440, connection(`windows`, `ssh`, { host: `pc.lan` })];
        await addAgain(state);
        expect(form.name.value).toBe(`windows-2`);

        form.name.value = `z440`;
        expect([form.nameCollision.value, form.canSubmit.value, form.nameHeld.value.elsewhere]).toEqual([true, false, z440]);
        expect(takenNameWords(`z440`, form.nameHeld.value, [WINDOWS, LINUX])).toBe(
            `"z440" is already your Linux PC connection: open it there to change it, or pick another name.`,
        );
        expect(takenNameWords(`z440`, form.nameHeld.value, [WINDOWS])).toBe(`"z440" is already the name of another connection: pick another name.`);
    });

    // 2026-11-21: the daemon lists a connection once it is stored, before its add's stream ends, so the list read mid-add
    // held the very connection being added: every add said "already exists" under its own name until the page moved on,
    // as if the press had gone out twice, and a name nobody typed slid to the next free one under it.
    it(`is no collision with the add it went out under, mid-write or landed, until a fresh form`, async () => {
        const { state, form } = formOn(VPN);
        expect(form.name.value).toBe(`vpn`);

        form.pressed(`vpn`);
        listed(state, [connection(`vpn`, `vpn`, { provider: `wireguard` })]);
        await nextTick();
        expect([form.name.value, form.nameCollision.value, form.nameHeld.value.taken]).toEqual([`vpn`, false, false]);

        // Another connection's name is still refused; coming back to the pressed one is not.
        form.name.value = `office`;
        listed(state, [...state.capabilities.value, office]);
        expect(form.nameCollision.value).toBe(true);
        form.name.value = `vpn`;
        expect(form.nameCollision.value).toBe(false);

        await addAgain(state);
        expect(form.name.value).toBe(`vpn-2`);
        form.name.value = `vpn`;
        expect(form.nameCollision.value).toBe(true);
    });

    it(`says the name is taken again once the write it went out under failed, unless another press has it now`, () => {
        const { state, form } = formOn(VPN);
        listed(state, [office]);
        form.name.value = `office`;

        form.pressed(`office`);
        expect(form.nameCollision.value).toBe(false);
        form.unpressed(`office`);
        expect(form.nameCollision.value).toBe(true);

        form.pressed(`office`);
        form.unpressed(`elsewhere`);
        expect(form.nameCollision.value).toBe(false);
    });
});

describe(`a box's objections`, () => {
    it(`turns a refused submit into red on every empty required box, and shakes once the DOM has caught up`, async () => {
        const { form } = formOn(SSH);
        form.touchAll();
        expect(form.fieldQuiet(field(SSH, `host`))).toBe(true);

        form.refuse(SSH);
        expect([form.attempted.value, form.shaking.value, form.fieldAlarm(field(SSH, `host`)), form.fieldQuiet(field(SSH, `host`))]).toEqual([
            true,
            false,
            `This field is required.`,
            false,
        ]);
        await nextTick();
        expect(form.shaking.value).toBe(true);
    });
});

describe(`what a box can do for the reader`, () => {
    // A paste as the form's handler reads it: the clipboard's text, the default it may cancel, and the box it lands in.
    const pasteInto = (box: HTMLInputElement | undefined) => (text: string) => {
        const preventDefault = jest.fn();
        return { event: { clipboardData: { getData: () => text }, preventDefault, target: box } as unknown as ClipboardEvent, preventDefault };
    };

    it(`unpacks a paste holding several answers and notes where they went, until the box is edited by hand`, () => {
        const { form } = formOn(SSH);
        const host = field(SSH, `host`);
        const paste = pasteInto(undefined);

        const command = paste(`ssh -p 2222 root@box.acme.dev`);
        form.onFieldPaste(host, command.event);
        expect(command.preventDefault).toHaveBeenCalledTimes(1);
        expect([form.values[`host`], form.values[`port`], form.values[`user`]]).toEqual([`box.acme.dev`, `2222`, `root`]);
        expect(form.pasteNotes[`host`]).toBe(`Read from the paste: host box.acme.dev · port 2222 · user root.`);

        form.onFieldInput(host);
        expect(form.pasteNotes[`host`]).toBeUndefined();
        // A bare hostname is an ordinary paste: the browser puts it in the box.
        const plain = paste(`box.acme.dev`);
        form.onFieldPaste(host, plain.event);
        expect(plain.preventDefault).toHaveBeenCalledTimes(0);
        expect(form.pasteNotes[`host`]).toBeUndefined();
    });

    // A token copied with a line break or an invisible character reached a Test as "Invalid character in header
    // content": the box now holds what will be sent.
    it(`lands a pasted token or URL cleaned at the caret, and leaves an ordinary paste to the browser`, () => {
        const custom = catalogEntry(`custom`);
        const { form } = formOn(custom);
        const paste = pasteInto(Object.assign(document.createElement(`input`), { value: `` }));

        const token = paste(`sk-live-abc123\u200B\n`);
        form.onFieldPaste(field(custom, `token`), token.event);
        expect(token.preventDefault).toHaveBeenCalledTimes(1);
        expect(form.values[`token`]).toBe(`sk-live-abc123`);

        const url = paste(`  https://mcp.acme.dev/mcp\n`);
        form.onFieldPaste(field(custom, `url`), url.event);
        expect(form.values[`url`]).toBe(`https://mcp.acme.dev/mcp`);

        const clean = paste(`sk-live-abc123`);
        form.onFieldPaste(field(custom, `token`), clean.event);
        expect(clean.preventDefault).toHaveBeenCalledTimes(0);
    });

    it(`an edit makes what a Test said stale, but not that no test exists`, () => {
        const custom = catalogEntry(`custom`);
        const { form } = formOn(custom);

        form.probeResult.value = { checked: true, ok: false, message: `Could not reach 172.20.0.1:8323: nothing is listening there.` };
        form.onFieldInput(field(custom, `url`));
        expect(form.probeResult.value).toBeUndefined();

        // No test existing is not a failure, and it is not outdated by an edit either: it retires the Test button.
        form.probeResult.value = { checked: false, ok: false, message: `No test exists for this connection.` };
        form.onFieldInput(field(custom, `url`));
        expect(form.probeResult.value?.checked).toBe(false);
    });
});

describe(`the fold and what the answers add up to`, () => {
    it(`reads an edited private install's versions with the marker for the token it keeps`, () => {
        const ext = connection(`ext`, `extension`, { url: `https://github.com/acme/ext`, ref: OLD }, [`token`]);
        const { form } = formOn(EXTENSION, { editing: ext, instances: [ext] });
        expect(form.versionToken.value).toBe(VAULTED);

        form.values[`token`] = `ghp_new`;
        expect(form.versionToken.value).toBe(`ghp_new`);
    });
});

describe(`what fills the form from elsewhere`, () => {
    it(`sets every access switch from a posture, and ignores one it does not know`, () => {
        const { form } = formOn(LINUX);
        expect(form.hostPresetOptions.map((option) => option.value)).toEqual([`observe`, `full`]);

        const keys = [`shell`, `write`, `screen`, `control`, `sandboxes`, `destructive`, `admin`, `programs`, `hearMic`];
        const switches = () => keys.map((key) => form.values[key]);
        form.applyHostPreset(`full`);
        expect(switches()).toEqual([`on`, `on`, `on`, `on`, `on`, `on`, `on`, `on`, `off`]);
        form.applyHostPreset(`everything`);
        expect(switches()).toEqual([`on`, `on`, `on`, `on`, `on`, `on`, `on`, `on`, `off`]);
        form.applyHostPreset(`observe`);
        expect(switches()).toEqual([`off`, `off`, `on`, `off`, `off`, `off`, `off`, `off`, `off`]);
    });

    it(`imports a FortiClient connection without the credentials an edit was keeping, landing on what still needs typing`, () => {
        const { form } = formOn(VPN, { editing: office, instances: [office] });
        const server = field(VPN, `server`, `provider == 'fortinet'`);
        form.finishField(server);
        const imported: ForticlientConnection = {
            id: `warszawa`,
            label: `ZTM Warszawa`,
            provider: `fortinet`,
            server: `91.234.246.82`,
            port: 10_443,
            needs: [`username`, `password`],
        };

        form.pickForticlient(imported);
        expect([form.name.value, form.nameEdited.value, [...form.keptSecrets.value]]).toEqual([`warszawa`, true, []]);
        expect([form.values[`server`], form.values[`port`], form.values[`username`], form.values[`password`]]).toEqual([
            `91.234.246.82`,
            `10443`,
            ``,
            ``,
        ]);
        expect(form.fieldQuiet(field(VPN, `username`, `provider == 'fortinet'`))).toBe(false);
    });
});

describe(`a fresh form`, () => {
    it(`is seeded again, clean, when the URL opens another tile, and not when the list merely re-reads`, async () => {
        const { state, form } = formOn(VPN);
        form.values[`server`] = `typed`;
        form.finishField(field(VPN, `server`, `provider == 'fortinet'`));
        form.refuse(VPN);
        form.pasteNotes[`server`] = `Read from the paste: host typed.`;
        form.probeResult.value = { checked: true, ok: true, message: `Signed in as ada.` } satisfies CapabilityProbe;
        state.error.value = { tone: `danger`, title: `Could not add the capability.` };

        state.selected.value = { ...VPN };
        await nextTick();
        expect(form.values[`server`]).toBe(`typed`);

        state.selected.value = SSH;
        await nextTick();
        expect([form.name.value, form.attempted.value, form.shaking.value]).toEqual([`ssh`, false, false]);
        expect({ ...form.pasteNotes }).toEqual({});
        expect(form.probeResult.value).toBeUndefined();
        expect(state.error.value).toBeNull();
        expect({ ...form.values }).toEqual(seedValues(SSH, undefined, {}));
        expect(form.fieldQuiet(field(SSH, `host`))).toBe(false);
    });

    it(`starts clean on the next free name when the new row opens again, and is left alone while it closes`, async () => {
        const { state, form } = formOn(VPN);
        state.adding.value = true;
        await nextTick();
        form.values[`server`] = `typed`;
        listed(state, [connection(`vpn`, `vpn`, { provider: `wireguard` })]);

        // Closing under an add that just landed keeps the form it is still writing.
        state.adding.value = false;
        await nextTick();
        expect(form.values[`server`]).toBe(`typed`);

        state.adding.value = true;
        await nextTick();
        expect([form.name.value, form.nameEdited.value, form.values[`server`] ?? ``]).toEqual([`vpn-2`, false, ``]);
    });
});

// What a connection's form asks about before it is left (<LeaveAsk>): what somebody typed, never what it opened with.
it(`has something to lose once an answer or a name is typed, until it is saved`, async () => {
    const { form } = formOn(VPN);
    await nextTick();
    expect(form.unsaved.value).toBe(false);

    form.values[`server`] = `vpn.acme.dev`;
    expect(form.unsaved.value).toBe(true);
    form.settled();
    expect(form.unsaved.value).toBe(false);
});

// (2026-12-29) An endpoint's headers came back whole and stood in the box, a pasted Authorization among them.
describe(`an endpoint's extra headers`, () => {
    const ENDPOINT = catalogEntry(`endpoint`);
    const headers = field(ENDPOINT, `headers`);
    const told = { baseUrl: `https://llm.acme.dev/v1`, protocol: `openai`, hasHeaders: true, headerNames: `Authorization, X-Tenant` };
    const gateway: CapabilitySummary = { id: `gw`, kind: `endpoint`, status: { state: `active` }, config: told, secrets: [`headers`] };
    const sent = (form: ReturnType<typeof formOn>[`form`]) => buildConfig(ENDPOINT, form.values, form.keptSecrets.value);

    it(`are named and kept, never shown, and replaced by what is typed`, () => {
        const { form } = formOn(ENDPOINT, { editing: gateway });
        // Folded away they would read as none.
        expect(form.advancedOpen.value).toBe(true);
        expect(form.values[`headers`]).toBe(``);
        expect(form.fieldHeld(headers)).toEqual({ text: expect.stringContaining(`Authorization, X-Tenant`), forget: true });
        expect(sent(form)[`headers`]).toBe(VAULTED);
        form.values[`headers`] = `X-Tenant: other`;
        expect(form.fieldHeld(headers)).toBeUndefined();
        expect(sent(form)[`headers`]).toBe(`X-Tenant: other`);
    });

    it(`are taken away by their own press, which the save says`, () => {
        const { form } = formOn(ENDPOINT, { editing: gateway });
        expect(form.changed.value).toBe(false);
        form.forgetHeld(headers);
        expect(form.changed.value).toBe(true);
        expect(form.fieldHeld(headers)).toBeUndefined();
        expect(sent(form)[`headers`]).toBe(``);
    });

    // A sandbox from before says nothing of them being a secret and sends them whole.
    it(`stand in the box where the sandbox still sends them`, () => {
        const { hasHeaders: _hasHeaders, headerNames: _headerNames, ...config } = told;
        const { form } = formOn(ENDPOINT, { editing: { ...gateway, config: { ...config, headers: `X-Tenant: acme` }, secrets: [] } });
        expect(form.advancedOpen.value).toBe(true);
        expect(sent(form)[`headers`]).toBe(`X-Tenant: acme`);
        form.values[`headers`] = ``;
        expect(sent(form)).not.toHaveProperty(`headers`);
    });
});
