import { codeLangForPath, highlightLangFor } from "./lang-for-path.js";

test.each<[string, ReturnType<typeof codeLangForPath>]>([
    [`src/app/main.ts`, `typescript`],
    [`services/Dockerfile`, `docker`],
    [`.env.local`, `dotenv`],
    [`.dockerignore`, `gitignore`],
    [`Makefile`, `make`],
    [`a.b/.npmrc`, `ini`],
    [`notes.xyz`, undefined],
    [`LICENSE`, undefined],
])(`a path names its grammar, by extension or by name: %s`, (path, lang) => {
    expect(codeLangForPath(path)).toBe(lang);
});

// The first line of an extensionless script, as VS Code reads it.
test.each<[string, ReturnType<typeof highlightLangFor>]>([
    [`#!/bin/sh\nset -eu\n`, `bash`],
    [`#!/usr/bin/env -S bash -eu`, `bash`],
    [`#!/usr/bin/env python3.11`, `python`],
    [`#!/usr/bin/env deno run`, `typescript`],
    [`#!/usr/bin/env perl`, undefined],
    [`#!`, undefined],
    [`set -eu\necho hi\n`, undefined],
])(`a shebang names it when the path does not: %j`, (content, lang) => {
    expect(highlightLangFor(`run`, 100, content)).toBe(lang);
    expect(highlightLangFor(`run.ts`, 100, content)).toBe(`typescript`);
});

test(`nothing over the highlight cap is tokenized, by the size the daemon gave`, () => {
    expect(highlightLangFor(`src/app.ts`, 1_000_000, `export const a = 1;`)).toBeUndefined();
});
