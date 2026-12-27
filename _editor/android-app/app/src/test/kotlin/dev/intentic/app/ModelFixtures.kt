package dev.intentic.app

import dev.intentic.app.core.ModelChoice
import dev.intentic.app.core.ModelProvider

/** A model of [family] at [version], named for both. */
fun modelChoice(family: String, version: String, older: Boolean = false, efforts: List<String> = emptyList()): ModelChoice =
    ModelChoice(
        id = "$family-${version.replace('.', '-')}", label = "$family $version", family = family, version = version, older = older,
        reasoning = true, fast = false, efforts = efforts,
    )

/** A provider that can run here, starting on [default] or its first model. */
fun modelProvider(id: String, vararg models: ModelChoice, default: String? = null, runnable: Boolean = true, beside: String? = null, ladder: List<String>? = null): ModelProvider =
    ModelProvider(
        id = id, label = id, runnable = runnable, defaultModel = default ?: models.firstOrNull()?.id, models = models.toList(), accounts = emptyList(),
        mark = beside ?: id, beside = beside, ladder = ladder,
    )
