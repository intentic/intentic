package dev.intentic.device.rules

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import dev.intentic.device.Graph

/**
 * About once an hour a phone that holds rules dials its sandbox, which then sends the rules as they are now and asks what
 * happened. It is how signals that can wait get there, how a phone nobody can wake hears of a change, and how a sandbox
 * tells a managed phone that is quiet from one that is gone. On a link that is up already it says that something waits, if
 * something does. [soon] is the same call, made as soon as there is a network.
 */
class CheckInJob : JobService() {
    private val main = Handler(Looper.getMainLooper())

    override fun onStartJob(params: JobParameters): Boolean {
        if (!Graph.pairings.held()) {
            return false
        }
        RulesRuntime.look()
        RulesRuntime.call()
        val since = SystemClock.elapsedRealtime()
        // The job keeps the process and the phone awake while the sandbox asks, and no longer than that takes.
        main.postDelayed(
            object : Runnable {
                override fun run() {
                    val waited = SystemClock.elapsedRealtime() - since
                    val heard = RulesRuntime.connected() && waited > ASKED_AFTER_MS
                    if (heard || waited > GIVE_UP_MS) {
                        // Not heard, with something urgent waiting: Android tries again, a little later each time.
                        jobFinished(params, !heard && params.jobId == SOON_ID && RulesRuntime.keeper.log.urgentWaiting())
                    } else {
                        main.postDelayed(this, 1_000)
                    }
                }
            },
            1_000,
        )
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        main.removeCallbacksAndMessages(null)
        return params.jobId == SOON_ID
    }

    companion object {
        const val PERIOD_MS = 60 * 60_000L
        private const val HOURLY_ID = 7102
        private const val SOON_ID = 7103
        private const val ASKED_AFTER_MS = 5_000L
        private const val GIVE_UP_MS = 60_000L

        fun schedule(context: Context, wanted: Boolean) {
            val jobs = context.getSystemService(JobScheduler::class.java)
            if (!wanted) {
                jobs.cancel(HOURLY_ID)
                jobs.cancel(SOON_ID)
            } else if (jobs.getPendingJob(HOURLY_ID) == null) {
                jobs.schedule(job(context, HOURLY_ID).setPeriodic(PERIOD_MS).build())
            }
        }

        fun soon(context: Context) {
            val jobs = context.getSystemService(JobScheduler::class.java)
            if (jobs.getPendingJob(SOON_ID) == null) {
                jobs.schedule(job(context, SOON_ID).setBackoffCriteria(60_000, JobInfo.BACKOFF_POLICY_EXPONENTIAL).build())
            }
        }

        private fun job(context: Context, id: Int): JobInfo.Builder =
            JobInfo.Builder(id, ComponentName(context, CheckInJob::class.java)).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true)
    }
}
