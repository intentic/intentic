# Tools

Shared config, test tools, checks and maintainer scripts for people changing the code.

Any part may depend on `_tools/`. A package here that depends on another part loses that standing for `_shared/`.

| Package | What it is |
| --- | --- |
| [attest](attest) | Records which code was read in full or brought to its speed limit, and when that stops holding |
| [base](base) | Small runtime helpers every part shares |
| [blood](blood) | The pinned Blood compiler, and what it builds with for each platform |
| [checks](checks) | The repository's rules, run on each edit and push |
| [ci-base](ci-base), [ci-desktop](ci-desktop) | The images CI jobs run in |
| [code-read](code-read) | Line counts that skip comments |
| [constants](constants) | Ports, paths and addresses packages must agree on |
| [desktop-smoke](desktop-smoke), [desktop-smoke-windows](desktop-smoke-windows) | Install the desktop app and check it works |
| [dind-host](dind-host) | A clean machine in a container for setup tests |
| [e2e](e2e) | Browser tests, screenshots and the promo video |
| [extension-example](extension-example) | The starting files of a new extension |
| [fake-model](fake-model) | A scripted model for testing provider CLIs offline |
| [localhost-https](localhost-https) | A local HTTPS certificate for development |
| [nav](nav) | Measures what the code costs an agent to read |
| [onboarding](onboarding) | Tests sign-in to a connected sandbox |
| [oxlint](oxlint) | Lint setup |
| [perf](perf) | Performance counts and timings |
| [registry-scan](registry-scan) | Proposes extension registry listings |
| [scripts](scripts) | Build, CI, release and verify scripts |
| [selfhost](selfhost) | Run the platform on your own host |
| [testing](testing) | The test runner and shared fakes |
| [tsconfig](tsconfig) | Base TypeScript settings |
