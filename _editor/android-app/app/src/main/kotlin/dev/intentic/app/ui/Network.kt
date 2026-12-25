package dev.intentic.app.ui

import android.content.Context
import android.net.ConnectivityManager

/** This phone has no network at all: what does not answer is not to blame. */
fun Context.offline(): Boolean = getSystemService(ConnectivityManager::class.java).let { it != null && it.activeNetwork == null }
