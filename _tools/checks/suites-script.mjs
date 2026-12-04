#!/usr/bin/env node
// The suites-script check: its rule, and why, is lib/test-rules.mjs's `suites-script` entry.
import { runDoorRule } from "./lib/doors.mjs";
import { testRule } from "./lib/test-rules.mjs";

runDoorRule(testRule(`suites-script`));
