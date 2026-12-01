// What crypto-primitives.mjs reads a file for, kept callable on bare text so its suite can feed it some.
import { doorRule } from "../doors.rules.mjs";
import { findSites } from "./doors.mjs";

const rule = doorRule(`crypto-primitives`);

/** Every raw public-key use in `text`, read as the file at `path`, as `{ line, why }`, less the ones an allow excuses. */
export const cryptoCalls = (text, path = `src/a.ts`) => findSites(rule, path, text).sites;

/** The `allow(crypto-primitives)` lines in `text` that excuse nothing. */
export const idleAllows = (text, path = `src/a.ts`) => findSites(rule, path, text).idle;

/** Whether the file at `path` is read at all: a source file outside the suites' homes and the tests. */
export const cryptoSubject = (path) => rule.subjects(path);
