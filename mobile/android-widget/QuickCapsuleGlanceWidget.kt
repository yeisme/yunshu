package app.yunshu.widgets

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.appWidgetBackground
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle

class QuickCapsuleGlanceWidget : GlanceAppWidget() {
    companion object {
        private val COMPACT = DpSize(130.dp, 48.dp)
        private val WIDE = DpSize(270.dp, 48.dp)
    }

    override val sizeMode: SizeMode = SizeMode.Responsive(setOf(COMPACT, WIDE))

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val snap = YunshuWidgetState.load(context)
        val state = WidgetDisplayLogic.computeDisplayState(
            YunshuWidgetState.displayInput(snap, YunshuWidgetState.nowShanghaiIso())
        )
        provideContent {
            QuickCapsuleContent(snap = snap, state = state, isWide = LocalSize.current.width >= 240.dp)
        }
    }
}

@Composable
private fun QuickCapsuleContent(snap: WidgetSnapshotV1, state: DisplayStateResult, isWide: Boolean) {
    val ctx = LocalContext.current
    val presets = snap.quickPresets.take(3)

    Row(
        modifier = GlanceModifier
            .fillMaxSize()
            .appWidgetBackground()
            .background(YunshuGlanceTheme.surface)
            .cornerRadius(24.dp)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.Vertical.CenterVertically
    ) {
        Row(
            modifier = GlanceModifier
                .background(YunshuGlanceTheme.accent)
                .cornerRadius(16.dp)
                .padding(horizontal = 12.dp, vertical = 6.dp)
                .clickable(actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, "yunshu://quick-add"))),
            verticalAlignment = Alignment.Vertical.CenterVertically
        ) {
            Text(
                text = "+ 记一笔",
                style = TextStyle(color = YunshuGlanceTheme.surface, fontSize = 13.sp, fontWeight = FontWeight.Medium),
                maxLines = 1
            )
        }

        if (isWide) {
            Spacer(modifier = GlanceModifier.width(8.dp))
            presets.forEachIndexed { idx, preset ->
                if (idx > 0) {
                    Spacer(modifier = GlanceModifier.width(6.dp))
                }
                Row(
                    modifier = GlanceModifier
                        .background(YunshuGlanceTheme.well)
                        .cornerRadius(12.dp)
                        .padding(horizontal = 8.dp, vertical = 6.dp)
                        .clickable(actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, preset.deepLink))),
                    verticalAlignment = Alignment.Vertical.CenterVertically
                ) {
                    Text(
                        text = preset.label,
                        style = TextStyle(
                            color = if (preset.direction == "income") YunshuGlanceTheme.positive else YunshuGlanceTheme.inkPrimary,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Medium
                        ),
                        maxLines = 1
                    )
                }
            }
        } else if (state.statusSlot != "none") {
            Spacer(modifier = GlanceModifier.defaultWeight())
            WidgetStatusBadge(state, snap.asOfDate, snap.syncSummary.openConflictsCount)
        }
    }
}
