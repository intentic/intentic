import type { Ask, AskSource } from "@intentic/extension-api";
import { type RegisteredSource, rowsOf, viewSources } from "../../workbench/views/viewSources";

/* THE ASKS' EXTENSION SOURCES (2026-12-19): what each extension handed `api.asks.register`, drawn as cards in the board's
   Attention lane (boardAsks.ts). They had a page of their own, Asks, until 2026-12-31: most of what it listed was a chat's
   ask, whose card the board already held, so whoever answered had two places to look and one of them to forget. */

export type RegisteredAskSource = RegisteredSource<AskSource>;

// the sources the extensions registered, retired by whoever registered them, like the view registry
export const { register: registerAskSource, all: askSources } = viewSources<AskSource>();

export const asksOf = (entry: RegisteredAskSource): readonly Ask[] => rowsOf(entry, (source) => source.asks());
