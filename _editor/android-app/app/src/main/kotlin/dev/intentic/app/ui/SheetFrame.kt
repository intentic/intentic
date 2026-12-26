package dev.intentic.app.ui

import android.annotation.SuppressLint
import android.content.Context
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.animation.AccelerateInterpolator
import android.widget.FrameLayout
import kotlin.math.abs

/**
 * What a sheet's window holds: the sheet, [most] of the screen tall at most, as it is held now, and never more than the
 * window has left over the keyboard, so that longer rows scroll under the heading. [fills] takes all of that whatever the
 * rows need.
 *
 * Pulled down by its head, a bare part of it, or rows that stand at their top, the sheet follows the finger as its grabber
 * promises, and let go a third of the way or with a flick it goes, and [shut] is called; else it settles back.
 */
@SuppressLint("ViewConstructor")
internal class SheetFrame(context: Context, private val most: Float, private val fills: Boolean = false, private val shut: () -> Unit) : FrameLayout(context) {
    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private var fromX = 0f
    private var fromY = 0f
    private var pulling = false
    private var leaving = false
    private var speed: VelocityTracker? = null

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val tallest = (resources.displayMetrics.heightPixels * most).toInt()
        val given = if (MeasureSpec.getMode(heightMeasureSpec) == MeasureSpec.UNSPECIFIED) tallest else MeasureSpec.getSize(heightMeasureSpec)
        super.onMeasure(widthMeasureSpec, MeasureSpec.makeMeasureSpec(minOf(tallest, given), if (fills) MeasureSpec.EXACTLY else MeasureSpec.AT_MOST))
    }

    // One kept for its next showing (the board's) stands in its place again.
    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        leaving = false
        getChildAt(0)?.run {
            animate().cancel()
            translationY = 0f
        }
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (leaving) return true
        if (event.actionMasked == MotionEvent.ACTION_DOWN) {
            fromX = event.x
            fromY = event.y
            pulling = false
            speed?.recycle()
            speed = VelocityTracker.obtain()
        }
        speed?.addMovement(event)
        val taken = super.dispatchTouchEvent(event)
        if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) letGo(event.actionMasked == MotionEvent.ACTION_UP)
        return taken
    }

    override fun onInterceptTouchEvent(event: MotionEvent): Boolean = event.actionMasked == MotionEvent.ACTION_MOVE && pulls(event)

    // Only what nothing on the sheet took comes here: its head, or a bare part.
    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_MOVE && pulls(event)) getChildAt(0)?.translationY = (event.y - fromY - slop).coerceAtLeast(0f)
        return true
    }

    private fun pulls(event: MotionEvent): Boolean {
        if (pulling) return true
        val down = event.y - fromY
        if (event.pointerCount > 1 || down <= slop || down <= abs(event.x - fromX) || scrolled(this, fromX, fromY)) return false
        pulling = true
        return true
    }

    /** Whether something under the finger has rows above to scroll to first. */
    private fun scrolled(view: View, x: Float, y: Float): Boolean {
        if (view.canScrollVertically(-1)) return true
        if (view !is ViewGroup) return false
        for (index in 0 until view.childCount) {
            val child = view.getChildAt(index)
            val inX = x + view.scrollX - child.left - child.translationX
            val inY = y + view.scrollY - child.top - child.translationY
            if (child.visibility == VISIBLE && inX >= 0 && inY >= 0 && inX < child.width && inY < child.height && scrolled(child, inX, inY)) return true
        }
        return false
    }

    private fun letGo(lifted: Boolean) {
        val fling = speed?.run {
            computeCurrentVelocity(1000)
            yVelocity
        } ?: 0f
        speed?.recycle()
        speed = null
        if (!pulling) return
        pulling = false
        val sheet = getChildAt(0) ?: return
        if (lifted && (sheet.translationY > sheet.height / 3f || fling > FLICK * resources.displayMetrics.density)) {
            leaving = true
            sheet.animate().translationY(sheet.height.toFloat()).setDuration(LEAVE_MS).setInterpolator(AccelerateInterpolator()).withEndAction(shut).start()
        } else {
            sheet.animate().translationY(0f).setDuration(SETTLE_MS).start()
        }
    }

    private companion object {
        /** How fast, in dp a second, a short pull closes the sheet. */
        const val FLICK = 800f
        const val LEAVE_MS = 140L
        const val SETTLE_MS = 120L
    }
}
