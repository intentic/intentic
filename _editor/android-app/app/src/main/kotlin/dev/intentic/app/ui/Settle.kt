package dev.intentic.app.ui

import android.view.animation.Interpolator
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * How a thing that changes its shape gets there (the tabs folding, the ask line growing into the composer): a spring let
 * go, quick away, a hair past its place and back onto it. [MS] is how long it takes; at 1 it is where it was going.
 */
object Settle : Interpolator {
    const val MS = 440L
    private const val DAMPING = 0.8
    private const val SWING = 8.4
    private val turn = SWING * sqrt(1 - DAMPING * DAMPING)

    override fun getInterpolation(at: Float): Float {
        if (at <= 0f) return 0f
        if (at >= 1f) return 1f
        val way = DAMPING * SWING * at
        return (1 - exp(-way) * (cos(turn * at) + DAMPING * SWING / turn * sin(turn * at))).toFloat()
    }

    /** How far past its place it goes at most, as a share of the way. */
    val past: Float = exp(-DAMPING * PI / sqrt(1 - DAMPING * DAMPING)).toFloat()
}

/** Where [at] stands between [from] and [to], 0 before and 1 after: a part of a movement with a start and an end of its own. */
fun part(at: Float, from: Float, to: Float): Float = ((at - from) / (to - from)).coerceIn(0f, 1f)

/** [from] to [to], [at] of the way: past either end when a movement is ([Settle]). */
fun between(from: Float, to: Float, at: Float): Float = from + (to - from) * at
