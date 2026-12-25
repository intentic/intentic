import type { Ask, AskSource } from "@intentic/extension-api";
import { type RegisteredSource, rowsOf, viewSources } from "../../workbench/views/viewSources";

/* THE ASKS' EXTENSION SOURCES (2026-12-19): what each extension handed `api.asks.register`, read by the Asks page, its
   tile's badge and the rail that hides each source's own view. The host's own asks (needs, parked turns, held wakes,
   access requests, extensions waiting) are read from its own stores (useAsks.ts), not registered here. */

export type RegisteredAskSource = RegisteredSource<AskSource>;

// allow(module-state): the sources the extensions registered, retired by whoever registered them, like the view registry
export const { register: registerAskSource, all: askSources, claims: asksClaim } = viewSources<AskSource>();

export const asksOf = (entry: RegisteredAskSource): readonly Ask[] => rowsOf(entry, (source) => source.asks());
