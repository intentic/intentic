package dev.intentic.device.link

import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import dev.intentic.device.Graph
import dev.intentic.device.R

/**
 * The Quick Settings tile that pauses and resumes the agent. Pausing is one tap; resuming on a locked phone asks for the
 * unlock first, so the agent cannot be handed the phone back by whoever is holding it. On a phone somebody else manages it
 * does nothing, and says why.
 */
class PauseTileService : TileService() {
    private val observer: () -> Unit = { refresh() }

    override fun onStartListening() {
        Graph.changes.add(observer)
        refresh()
    }

    override fun onStopListening() {
        Graph.changes.remove(observer)
    }

    override fun onClick() {
        if (Graph.pairings.get() == null || Graph.managedBy() != null) {
            refresh()
            return
        }
        if (!Graph.settings.paused) {
            Graph.settings.paused = true
            refresh()
        } else if (isLocked) {
            unlockAndRun {
                Graph.settings.paused = false
                refresh()
            }
        } else {
            Graph.settings.paused = false
            refresh()
        }
    }

    private fun refresh() {
        val tile = qsTile ?: return
        val paired = Graph.pairings.get() != null
        val managed = Graph.managedBy() != null
        tile.label = getString(R.string.device_tile_label)
        tile.state = when {
            !paired || managed -> Tile.STATE_UNAVAILABLE
            Graph.settings.paused -> Tile.STATE_INACTIVE
            else -> Tile.STATE_ACTIVE
        }
        if (Build.VERSION.SDK_INT >= 29) {
            tile.subtitle = getString(
                when {
                    !paired -> R.string.device_tile_unpaired
                    managed -> R.string.device_tile_managed
                    Graph.settings.paused -> R.string.device_tile_paused
                    else -> R.string.device_tile_on
                },
            )
        }
        tile.updateTile()
    }
}
