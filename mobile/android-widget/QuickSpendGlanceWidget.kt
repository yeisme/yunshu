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
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle

class QuickSpendGlanceWidget : GlanceAppWidget() {
    companion object {
        private val SMALL = DpSize(130.dp, 110.dp)
        private val MEDIUM = DpSize(270.dp, 110.dp)
    }

    override val sizeMode: SizeMode = SizeMode.Responsive(setOf(SMALL, MEDIUM))

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val snap = YunshuWidgetState.load(context)
        val state = WidgetDisplayLogic.computeDisplayState(
            YunshuWidgetState.displayInput(snap, YunshuWidgetState.nowShanghaiIso())
        )
        provideContent {
            if (LocalSize.current.width >= 240.dp) {
                MediumQuickSpendContent(snap, state)
            } else {
                SmallQuickSpendContent(snap, state)
            }
        }
    }
}

@Composable
private fun SmallQuickSpendContent(snap: WidgetSnapshotV1, state: DisplayStateResult) {
    val ctx = LocalContext.current
    val primaryText = when (state.base) {
        "unavailable" -> "待打开"
        "empty" -> "待记账"
        else -> snap.today.monthExpenseText
    }
    val kpiSp = WidgetDisplayLogic.amountTier(primaryText).androidSp.sp
    val primaryColor = when {
        state.stale -> YunshuGlanceTheme.inkSecondary
        state.runwayTone == "over" -> YunshuGlanceTheme.negative
        else -> YunshuGlanceTheme.inkPrimary
    }
    val cardTarget = if (state.statusSlot == "conflict") "yunshu://sync/conflicts" else "yunshu://today"

    Column(
        modifier = GlanceModifier
            .fillMaxSize()
            .appWidgetBackground()
            .background(YunshuGlanceTheme.surface)
            .cornerRadius(20.dp)
            .padding(14.dp)
            .clickable(actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, cardTarget)))
    ) {
        Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.Vertical.CenterVertically) {
            Text(
                text = if (state.masked) "本月已支 · 隐私" else "本月已支",
                style = TextStyle(color = YunshuGlanceTheme.inkSecondary, fontSize = 11.sp, fontWeight = FontWeight.Medium),
                maxLines = 1
            )
            Spacer(modifier = GlanceModifier.defaultWeight())
            WidgetStatusBadge(state, snap.asOfDate, snap.syncSummary.openConflictsCount)
        }

        Spacer(modifier = GlanceModifier.height(4.dp))
        Text(
            text = primaryText,
            style = TextStyle(color = primaryColor, fontSize = kpiSp, fontWeight = FontWeight.Medium),
            maxLines = 1
        )
        Spacer(modifier = GlanceModifier.height(4.dp))
        val subLine = when {
            snap.today.dailySafeText.isNotBlank() && snap.today.dailySafeText != "—" ->
                "今日可花 ${snap.today.dailySafeText}"
            else ->
                "今日 ${snap.today.todayExpenseText}"
        }
        Text(
            text = subLine,
            style = TextStyle(color = YunshuGlanceTheme.inkSecondary, fontSize = 11.sp),
            maxLines = 1
        )

        if (state.showPendingBadge) {
            Spacer(modifier = GlanceModifier.height(2.dp))
            Text(
                text = "${snap.today.pendingCount} 笔待确认",
                modifier = GlanceModifier.clickable(
                    actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, "yunshu://ledger?status=pending"))
                ),
                style = TextStyle(color = YunshuGlanceTheme.warningText, fontSize = 11.sp, fontWeight = FontWeight.Medium),
                maxLines = 1
            )
        }

        Spacer(modifier = GlanceModifier.defaultWeight())
        Text(
            text = "+ 快记一笔",
            modifier = GlanceModifier.clickable(
                actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, "yunshu://quick-add"))
            ),
            style = TextStyle(color = YunshuGlanceTheme.accentText, fontSize = 12.sp, fontWeight = FontWeight.Medium),
            maxLines = 1
        )
    }
}

@Composable
private fun MediumQuickSpendContent(snap: WidgetSnapshotV1, state: DisplayStateResult) {
    val ctx = LocalContext.current
    val presets = snap.quickPresets.take(3)
    val primaryText = when (state.base) {
        "unavailable" -> "待打开"
        "empty" -> "待记账"
        else -> snap.today.monthExpenseText
    }
    val kpiSp = WidgetDisplayLogic.amountTier(primaryText).androidSp.sp
    val primaryColor = when {
        state.stale -> YunshuGlanceTheme.inkSecondary
        state.runwayTone == "over" -> YunshuGlanceTheme.negative
        else -> YunshuGlanceTheme.inkPrimary
    }

    Row(
        modifier = GlanceModifier
            .fillMaxSize()
            .appWidgetBackground()
            .background(YunshuGlanceTheme.surface)
            .cornerRadius(20.dp)
            .padding(16.dp),
        verticalAlignment = Alignment.Vertical.CenterVertically
    ) {
        Column(
            modifier = GlanceModifier
                .defaultWeight()
                .clickable(actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, "yunshu://today")))
        ) {
            Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.Vertical.CenterVertically) {
                Text(
                    text = if (state.masked) "本月已支 · 隐私" else "本月已支",
                    style = TextStyle(color = YunshuGlanceTheme.inkSecondary, fontSize = 11.sp, fontWeight = FontWeight.Medium),
                    maxLines = 1
                )
                Spacer(modifier = GlanceModifier.width(6.dp))
                WidgetStatusBadge(state, snap.asOfDate, snap.syncSummary.openConflictsCount)
            }
            Spacer(modifier = GlanceModifier.height(4.dp))
            Text(
                text = primaryText,
                style = TextStyle(color = primaryColor, fontSize = kpiSp, fontWeight = FontWeight.Medium),
                maxLines = 1
            )
            Spacer(modifier = GlanceModifier.height(6.dp))
            val safe = if (snap.today.dailySafeText.isNotBlank() && snap.today.dailySafeText != "—") {
                "日均可用 ${snap.today.dailySafeText}"
            } else {
                "可支配 ${snap.today.safeToSpendText}"
            }
            Text(
                text = "今日 ${snap.today.todayExpenseText} · $safe",
                style = TextStyle(color = YunshuGlanceTheme.inkSecondary, fontSize = 11.sp),
                maxLines = 1
            )
            if (state.showPendingBadge) {
                Spacer(modifier = GlanceModifier.height(3.dp))
                Text(
                    text = "${snap.today.pendingCount} 笔待确认",
                    modifier = GlanceModifier.clickable(
                        actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, "yunshu://ledger?status=pending"))
                    ),
                    style = TextStyle(color = YunshuGlanceTheme.warningText, fontSize = 11.sp, fontWeight = FontWeight.Medium),
                    maxLines = 1
                )
            }
        }

        Spacer(modifier = GlanceModifier.width(12.dp))

        Column(modifier = GlanceModifier.width(116.dp)) {
            presets.forEachIndexed { idx, preset ->
                if (idx > 0) {
                    Spacer(modifier = GlanceModifier.height(6.dp))
                }
                Row(
                    modifier = GlanceModifier
                        .fillMaxWidth()
                        .background(YunshuGlanceTheme.well)
                        .cornerRadius(10.dp)
                        .padding(horizontal = 10.dp, vertical = 7.dp)
                        .clickable(actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, preset.deepLink))),
                    verticalAlignment = Alignment.Vertical.CenterVertically
                ) {
                    Text(
                        text = "+ ${preset.label}",
                        style = TextStyle(
                            color = if (preset.direction == "income") YunshuGlanceTheme.positive else YunshuGlanceTheme.inkPrimary,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium
                        ),
                        maxLines = 1
                    )
                }
            }
        }
    }
}
