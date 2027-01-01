# attest

Keeps on record which code was read in full for security or brought to its speed limit, and says when that stops holding.

`pnpm attested` shows, for each package with a claim, how much of its code the claim covers and what to read again. Nothing fails when a claim is lost: the code is then ordinary code again.

## What a claim is

A claim is an [in-toto](https://github.com/in-toto/attestation) statement with a [SCAI](https://github.com/in-toto/attestation/blob/main/spec/predicates/scai.md) report in the package's `attested/` folder. It names:

- **The code**, one digest for each function, constant or declaration. `tokenSha256` is the SHA-256, in lowercase hex, of the unit's tokens and of the imports it uses. Comments, layout, quotes and types are left out.
- **What is claimed**, one of the criteria in [criteria.json](criteria.json). They are worded and implied the way [cargo-vet](https://mozilla.github.io/cargo-vet/audit-criteria.html) does it.
- **Its conditions**: the criterion's exact words, code elsewhere it rests on (`--relies`), and versions (`--pin`).

## Rules

- A unit whose code changed has lost the claim. One that names it is to be read again, and so is one that rests on something that changed. Names are matched within one language.
- Claim what the evidence shows and no more. The report says what was not looked at.
- Whoever changed the code does not do its security read.
- A statement is not signed. The commit that holds it says who made it.
- TypeScript, JavaScript, Vue, Blood and Rust are read. A file in another language can only be relied on as a whole.

## Speed proof

A new or reclaimed unit needs a scenario's `covers` entry and a baseline or budget. Reports require `## What it costs`, `## What was tried` and `## Not looked at`. Stronger marks add `## Best known` and `## Optimality proof`. `## Perf proof` holds explicit fixed-work exceptions. Scenario and fixture changes reopen claims. Baseline pins are per scenario. These checks run only when a claim is written.

## Commands

```sh
pnpm attested                       # every claim, or: pnpm attested <package>…
pnpm attested next                  # settled packages without a claim, quietest first
pnpm attested criteria              # what each claim means
pnpm attested claim _shared/pq-suite security/reviewed --evidence security.md --by <who>
pnpm attested claim _shared/pq-suite security/reviewed --evidence security.md --by <who> 'src/hkem.blood#salt'   # after a change
```

## Key files

- [run.mjs](run.mjs): the commands.
- [lib/statement.mjs](lib/statement.mjs): what a statement holds, and whether it still does.
- [lib/units.mjs](lib/units.mjs): a package as units with digests.
- [lib/speed-proof.mjs](lib/speed-proof.mjs): required speed evidence and its dependencies.
- [lib/lexer.mjs](lib/lexer.mjs): Blood and Rust without their compilers.
