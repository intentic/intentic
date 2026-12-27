package dev.intentic.app.call

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import dev.intentic.app.ui.MainActivity
import dev.intentic.app.web.WebActivity
import dev.intentic.app.web.WebHost

/**
 * Back to the app from the call's notification, as it was left: started in the app's task, which comes to the front with
 * it, and gone before it draws. Starting [MainActivity] instead would close the call's own screen over it (singleTask).
 * Where the task was swiped away the call went on without a screen, so its page is opened again over the board.
 */
class ReturnActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val page = WebHost.at
        if (isTaskRoot) {
            val board = Intent(this, MainActivity::class.java)
            if (page == null) startActivity(board) else startActivities(arrayOf(board, WebActivity.intent(this, page)))
        }
        finish()
    }
}
