#!/usr/bin/env node
// The editor-module-mock check: its rule, and why, is lib/test-rules.mjs's `editor-module-mock` entry.
import { runDoorRule } from "./lib/doors.mjs";
import { testRule } from "./lib/test-rules.mjs";

runDoorRule(testRule(`editor-module-mock`));
