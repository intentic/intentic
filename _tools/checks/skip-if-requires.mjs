#!/usr/bin/env node
// The skip-if-requires check: its rule, and why, is lib/test-rules.mjs's `skip-if-requires` entry.
import { runDoorRule } from "./lib/doors.mjs";
import { testRule } from "./lib/test-rules.mjs";

runDoorRule(testRule(`skip-if-requires`));
