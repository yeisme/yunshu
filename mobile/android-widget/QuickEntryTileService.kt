package app.yunshu.widgets

import android.app.PendingIntent
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/**
 * Android Quick Settings Tile ("云枢速记") that launches yunshu://quick-add directly
 * from the notification shade on Android 7.0+ (with API 34+ PendingIntent support).
 */
class QuickEntryTileService : TileService() {
    override fun onStartListening() {
        super.onStartListening()
        qsTile?.let { tile ->
            tile.state = Tile.STATE_INACTIVE
            tile.label = "云枢速记"
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val snapshot = YunshuWidgetState.load(this)
                tile.subtitle = WidgetDisplayLogic.qsTileSubtitle(snapshot.budget.usedBp, snapshot.budget.pace, snapshot.budget.state, snapshot.privacyMasked)
            }
            tile.updateTile()
        }
    }

    override fun onClick() {
        super.onClick()
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("yunshu://quick-add")).apply {
            `package` = packageName
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val pi = PendingIntent.getActivity(
                this,
                1001,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            startActivityAndCollapse(pi)
        } else {
            @Suppress("DEPRECATION")
            startActivityAndCollapse(intent)
        }
    }
}
