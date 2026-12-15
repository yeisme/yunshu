package app.yunshu.widgets

import android.content.Context
import androidx.glance.appwidget.updateAll
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Entrypoint invoked by YunshuMobilePlugin.kt after atomically writing widget_snapshot.json.
 */
object YunshuWidgetUpdater {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @JvmStatic
    fun reloadAll(context: Context) {
        val appContext = context.applicationContext
        scope.launch {
            runCatching { QuickSpendGlanceWidget().updateAll(appContext) }
            runCatching { BudgetRunwayGlanceWidget().updateAll(appContext) }
            runCatching { UpcomingBillsGlanceWidget().updateAll(appContext) }
            runCatching { QuickCapsuleGlanceWidget().updateAll(appContext) }
            runCatching { PanoramaGlanceWidget().updateAll(appContext) }
        }
    }
}
