import { type Catalog, registerCatalog } from "@intentic/ui/i18n";
import base from "./locales/en.json";

// This page's own words, under `viewer.`. The language is the browser's (`navigator.languages`): a recipient has no
// account here and nothing is stored to remember a choice by.

// The specifier stays a literal template, so the bundler emits one chunk per language and only `en` is in the
// first download.
export const registerViewerCatalog = (): Promise<void> =>
    registerCatalog({
        namespace: `viewer`,
        base,
        load: (locale) => import(`./locales/${locale}.json`),
    } satisfies Catalog);
