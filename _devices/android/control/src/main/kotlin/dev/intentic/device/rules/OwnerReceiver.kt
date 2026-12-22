package dev.intentic.device.rules

import android.app.admin.DeviceAdminReceiver
import android.content.Context
import android.content.Intent
import dev.intentic.device.Graph

/**
 * What makes this app one Android can give a device to: `dpm set-device-owner dev.intentic.device/.rules.OwnerReceiver`. Being
 * the owner changes nothing by itself. It is used only while somebody has accepted being managed ([RulesKeeper]).
 */
class OwnerReceiver : DeviceAdminReceiver() {
    override fun onEnabled(context: Context, intent: Intent) {
        Graph.log.event("Android made this app the owner of this phone")
        RulesRuntime.look()
    }

    override fun onDisabled(context: Context, intent: Intent) {
        Graph.log.event("This app is no longer the owner of this phone")
        RulesRuntime.look()
    }
}
