package dev.intentic.app.recovery

import android.app.Activity
import android.os.Bundle

/**
 * Where the PC's QR code lands (`https://intentic.dev/phone/key#…`, [KeyLink]): it reads the link, hands what it holds to
 * [RecoveryKeyActivity] in this process's memory, and is gone before it draws anything. The link itself stays in this
 * screen's intent only, and this screen is kept out of Recents and out of the tasks Android writes to disk across a restart
 * (AndroidManifest.xml), so the key in it is in no record Android keeps after it.
 */
class KeyLinkActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val link = intent?.dataString
        if (savedInstanceState == null && link != null) startActivity(RecoveryKeyActivity.scanned(this, KeyLink.read(link)))
        finish()
    }
}
