import { dropGitUrlRewrites } from "./git-env.js";
import { guardModuleMocks } from "./module-mocks.js";

// No per-test budget is set here. Bun 1.4.5 fixes a test's timeout as the test is defined, from the run's `--timeout`
// (5 s by default), and runs this file once per process: a `jest.setTimeout` in a `beforeAll` came after every test of a
// file was defined and changed nothing, and a `setDefaultTimeout` at the top reached the first file only and overrode an
// explicit `--timeout` there, which this file cannot see. Plain `bun test` takes `--timeout`; `suites` passes its own.

// Every module mock in every suite names a real module and stands in for all of it.
guardModuleMocks();

// A forge remote a test writes reads back as itself, not as the sandbox's credential proxy (git-env.ts).
dropGitUrlRewrites(process.env);
