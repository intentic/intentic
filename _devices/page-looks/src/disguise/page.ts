import { disguise, type Given } from "./disguise.js";

// Runs in the page's own world, and in its workers', before anything of theirs. `intenticGiven` is a name of the function the
// app wraps this in, so the page finds none of it.
declare const intenticGiven: Given;

disguise(intenticGiven);
