import type { Activation, ViewRegistration } from "@intentic/extension-api";
import type { ActiveExtension } from "../../workbench/views/registry";
import { personalAppsOf } from "./personalApps";

const view = (id: string, surface: ViewRegistration[`surface`] = `rail`): ViewRegistration => ({
    id,
    label: id,
    surface,
    detect: () => [],
    view: () => Promise.resolve({}),
});
const active = (id: string, activation: Activation, surface?: ViewRegistration[`surface`]): ActiveExtension => ({
    owner: id,
    extension: view(id, surface),
    activation,
});

const mail = active(`imap`, { key: `imap`, title: `Mail`, icon: `envelope` });
const calendar = active(`calendar`, { key: `calendar`, title: `Calendar`, monogram: `CA` });
const crm = active(`crm`, { key: `main`, title: `CRM` });
const repoPanel = active(`repo-apps`, { key: `shop`, title: `Shop`, repo: `shop` }, `directory`);

describe(`personalAppsOf`, () => {
    it(`holds the rail's apps, never a repository's panel, with what each needs to be drawn and opened`, () => {
        const apps = personalAppsOf([mail, calendar, crm, repoPanel], new Set());
        expect(apps.map((app) => app.label).toSorted()).toEqual([`CRM`, `Calendar`, `Mail`]);
        expect(apps.find((app) => app.label === `Mail`)).toMatchObject({ app: `imap`, icon: `envelope` });
        expect(apps.find((app) => app.label === `Mail`)?.view).toBeUndefined();
        expect(apps.find((app) => app.label === `Calendar`)).toMatchObject({ app: `calendar`, monogram: `CA` });
        expect(apps.find((app) => app.label === `CRM`)).toMatchObject({ app: `crm`, view: `main` });
    });

    it(`keeps only the apps pinned on that sandbox's rail, once there are any`, () => {
        const all = personalAppsOf([mail, calendar, crm], new Set());
        const mailKey = all.find((app) => app.app === `imap`)?.key ?? ``;
        expect(personalAppsOf([mail, calendar, crm], new Set([mailKey])).map((app) => app.app)).toEqual([`imap`]);
        // A pin of an app the sandbox no longer has is no reason to show nothing.
        expect(personalAppsOf([calendar], new Set([mailKey])).map((app) => app.app)).toEqual([`calendar`]);
    });
});
