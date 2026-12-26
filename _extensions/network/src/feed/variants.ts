import type { Component } from "vue";
import ArticleBody from "./ArticleBody.vue";
import type { CardKind, Presented } from "./envelope";
import PostBody from "./PostBody.vue";
import WorkBody from "./WorkBody.vue";

// Which body a card draws, by what its envelope is; the card's shell, its proof and its presses are the same for all. Each
// body takes the presented envelope (`shown`) and nothing else.
const BODIES: Readonly<Record<CardKind, Component>> = { post: PostBody, article: ArticleBody, work: WorkBody };

export const variantOf = (shown: Presented): Component => BODIES[shown.kind];
