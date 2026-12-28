import { readFileSync } from "node:fs";
import { join } from "node:path";
import "@intentic/testing/dom";
import { repoRoot } from "@intentic/constants/node";
import type {
    CapabilityFacts,
    DocumentProviderRegistration,
    ExtensionContext,
    IntenticApi,
    RepoFacts,
    SideViewRegistration,
    ViewRegistration,
} from "@intentic/extension-api";
import { page } from "@intentic/sandbox-contract/app-routes";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { isIconName } from "@intentic/ui/icons";
import * as operations from "@intentic/ext-operations";
import * as productHealth from "@intentic/ext-product-health";
import * as forgeInbox from "@intentic/ext-forge-inbox";

// Exercises each compiled-in extension package the way loadBuiltins does: activate() against a minimal fake
// IntenticApi, without the app singletons createExtensionApi pulls in. Proves the packages register a working view
// whose detect() behaves.

// The builtins list's import chain pulls every extension package, and theirs pulls app-wide singletons that read
// browser globals at module scope: hence jsdom, stood up by bun.setup.ts before this file loads.

const { builtinModules } = await import("../builtins");
// The core views register outside builtinModules but land in the same rail column, so the glyph check below has to see
// both.
const { coreViews } = await import("../../core-views/coreViews");

// The words, before any activate() below — the order loader.ts's runActivate keeps, and the reason a contribution's
// title reads as a word here instead of the key it was translated from.
await Promise.all(
    [...builtinModules.values()].map((module) =>
        module.messages === undefined ? Promise.resolve() : registerExtensionMessages(extensionIdOf(module.manifest), module.messages),
    ),
);

// A fake host that accepts every registration an extension can make. It must accept all of them, not just the one a
// test reads: activate() runs top to bottom, so a registry the stub is missing throws halfway through and later
// registrations never happen.
const capture = (backend: Pick<IntenticApi[`backend`], `available`> = { available: true }) => {
    const views: ViewRegistration[] = [];
    const documents: DocumentProviderRegistration[] = [];
    const sideViews: SideViewRegistration[] = [];
    const api = {
        backend,
        views: {
            register: (view: ViewRegistration) => {
                views.push(view);
                return { dispose: () => {} };
            },
        },
        viewers: { register: () => ({ dispose: () => {} }) },
        documents: {
            register: (provider: DocumentProviderRegistration) => {
                documents.push(provider);
                return { dispose: () => {} };
            },
        },
        sideViews: {
            register: (view: SideViewRegistration) => {
                sideViews.push(view);
                return { dispose: () => {} };
            },
        },
        commands: { register: () => ({ dispose: () => {} }) },
        links: page,
        // The project scope a detect() may read; none open, which is every fresh sandbox.
        workspace: { project: () => undefined },
    } as unknown as IntenticApi;
    return { api, views, documents, sideViews };
};

const activateAndCapture = (module: { activate: (api: IntenticApi, ctx: ExtensionContext) => void }): ViewRegistration => {
    const { api, views } = capture();
    module.activate(api, { extensionId: `test`, subscriptions: [] });
    const registered = views[0];
    if (registered === undefined) {
        throw new Error(`activate() registered no view`);
    }
    return registered;
};
const discordCap: CapabilityFacts = { id: `bot`, kind: `cli`, config: { provider: `discord` } };
const postHogCap: CapabilityFacts = { id: `analytics`, kind: `cli`, config: { provider: `posthog` } };
const gitHubCap: CapabilityFacts = { id: `repos`, kind: `cli`, config: { provider: `github` } };
const gitLabCap: CapabilityFacts = { id: `gitlab`, kind: `cli`, config: { provider: `gitlab` } };
// One connected capability per provider any rail view gates on. A single discord capability was not enough: a detect()
// gated on a provider the fixture never supplies returns nothing, so its icons are never collected and checks pass it
// by silently. Add a capability here whenever a rail view starts gating on a new provider.
const richCapabilities: readonly CapabilityFacts[] = [
    discordCap,
    gitHubCap,
    { id: `production`, kind: `cli`, config: { provider: `komodo` } },
    postHogCap,
];
// Every fact true, so a detect() that gates on evidence still yields its activations and its icons can be checked.
const richRepo: RepoFacts = {
    repo: `demo`,
    hasPanel: true,
    directoryUi: true,
    monorepo: true,
    tests: true,
    userStories: true,
    docs: true,
};

// builtins.ts names its modules by static import, so the list is held here to the mark every other reader goes by.
it(`compiles in every extension marked for the image that exports a module, and none the registry delivers`, () => {
    const extensions = join(repoRoot(import.meta.url), `_extensions`);
    const read = (path: string) => JSON.parse(readFileSync(join(extensions, path), `utf8`));
    const marked = Object.entries(read(`delivery.json`) as Record<string, string>).flatMap(([name, delivery]) =>
        delivery === `image` && read(`${name}/package.json`).exports?.[`.`] !== undefined
            ? [extensionIdOf(read(`${name}/intentic-extension.json`))]
            : [],
    );
    expect([...builtinModules.keys()].toSorted()).toEqual(marked.toSorted());
});

// The whole-fleet guard: createExtensionApi refuses a registration the manifest doesn't declare, and loadBuiltins swallows
// the throw into a console.error, so a drifted one silently costs an extension everything registered after it. The map's
// key is how the loader pairs a daemon-listed manifest with the code compiled in here, and an icon is an open string in
// the public API, so a typo is a blank tile rather than an error.
it.each([...builtinModules])(`%s registers only what its manifest declares, under its own id, with icons that exist`, (id, module) => {
    const { api, views, documents, sideViews } = capture();
    module.activate(api, { extensionId: id, subscriptions: [] });
    const { views: declaredViews = [], documents: declaredDocuments = [], sideViews: declaredSideViews = [] } = module.manifest.contributes ?? {};
    const undeclared = [
        ...views.filter((view) => !declaredViews.some((declared) => declared.id === view.id && declared.surface === view.surface)),
        ...documents.filter((provider) => !declaredDocuments.some((declared) => declared.id === provider.id)),
        ...sideViews.filter((view) => !declaredSideViews.some((declared) => declared.id === view.id)),
    ];
    expect(undeclared.map((registration) => registration.id)).toEqual([]);
    expect(extensionIdOf(module.manifest)).toBe(id);
    const icons = views.flatMap((view) => view.detect([richRepo], richCapabilities).flatMap(({ icon }) => icon ?? []));
    expect(icons.filter((icon) => !isIconName(icon))).toEqual([]);
});

// A daemon from before an extension's backend: the view would only fail, so neither it nor its poll starts.
it.each([
    [`product-health`, productHealth],
    [`forge-inbox`, forgeInbox],
    [`operations`, operations],
] as const)(`%s registers no view or poll without its backend`, (name, module) => {
    for (const available of [undefined, false]) {
        const { api, views } = capture({ available });
        const context: ExtensionContext = { extensionId: `intentic.${name}`, subscriptions: [] };
        module.activate(api, context);
        expect(views).toEqual([]);
        expect(context.subscriptions).toEqual([]);
    }
});

it(`offers a provider's view only with a connection of that provider`, () => {
    const offered = (module: typeof productHealth | typeof forgeInbox, capabilities: readonly CapabilityFacts[]) =>
        activateAndCapture(module)
            .detect([], capabilities)
            .map(({ key }) => key);
    expect(offered(productHealth, [gitHubCap])).toEqual([]);
    expect(offered(productHealth, [postHogCap])).toEqual([`product-health`]);
    expect(offered(forgeInbox, [postHogCap])).toEqual([]);
    expect(offered(forgeInbox, [gitHubCap])).toEqual([`forge-inbox`]);
    expect(offered(forgeInbox, [gitHubCap, gitLabCap])).toEqual([`forge-inbox`]);
});

it(`shows the core Run view once the workspace holds a repository, and always in the Android app, whose dock has an Apps tab`, () => {
    const run = (inApp: boolean) => coreViews(() => inApp).find((view) => view.id === `run`)!;
    expect(run(false).detect([richRepo], [])).toHaveLength(1);
    expect(run(false).detect([], richCapabilities)).toEqual([]);
    expect(run(true).detect([], [])).toHaveLength(1);
});
