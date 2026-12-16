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

class PanoramaGlanceWidget : GlanceAppWidget() {
    companion object {
        private val LARGE = DpSize(270.dp, 250.dp)
    }

    override val sizeMode: SizeMode = SizeMode.Responsive(setOf(LARGE))

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val snap = YunshuWidgetState.load(context)
        val state = WidgetDisplayLogic.computeDisplayState(
            YunshuWidgetState.displayInput(snap, YunshuWidgetState.nowShanghaiIso())
        )
        provideContent {
            PanoramaContent(snap = snap, state = state)
        }
    }
}

@Composable
internal fun PanoramaContent(snap: WidgetSnapshotV1, state: DisplayStateResult) {
    val ctx = LocalContext.current
    val budget = snap.budget
    val hasBudget = budget.state == "complete"
    val heroText = when (state.base) {
        "unavailable" -> "待打开"
        "empty" -> "待记账"
        else -> snap.today.monthExpenseText
    }
    val heroColor = when {
        state.stale -> YunshuGlanceTheme.inkSecondary
        state.runwayTone == "over" -> YunshuGlanceTheme.negative
        else -> YunshuGlanceTheme.inkPrimary
    }
    val runwayWidth = (LocalSize.current.width.value - 32f).coerceAtLeast(160f)
    val headerLink = if (state.statusSlot == "conflict") "yunshu://sync/conflicts" else "yunshu://today"

    Column(
        modifier = GlanceModifier
            .fillMaxSize()
            .appWidgetBackground()
            .background(YunshuGlanceTheme.surface)
            .cornerRadius(20.dp)
            .padding(16.dp)
    ) {
        Row(
            modifier = GlanceModifier
                .fillMaxWidth()
                .clickable(actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, headerLink))),
            verticalAlignment = Alignment.Vertical.CenterVertically
        ) {
            Text(
                text = if (state.masked) "云枢 · 隐私模式" else "云枢 · 本月全景",
                style = TextStyle(color = YunshuGlanceTheme.inkSecondary, fontSize = 11.sp, fontWeight = FontWeight.Medium),
                maxLines = 1
            )
            Spacer(modifier = GlanceModifier.defaultWeight())
            WidgetStatusBadge(state, snap.asOfDate, snap.syncSummary.openConflictsCount)
        }

        Spacer(modifier = GlanceModifier.height(4.dp))
        Row(
            modifier = GlanceModifier
                .fillMaxWidth()
                .clickable(actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, "yunshu://today"))),
            verticalAlignment = Alignment.Vertical.Bottom
        ) {
            Text(
                text = heroText,
                style = TextStyle(color = heroColor, fontSize = 30.sp, fontWeight = FontWeight.Medium),
                maxLines = 1
            )
            Spacer(modifier = GlanceModifier.defaultWeight())
            Column(horizontalAlignment = Alignment.Horizontal.End) {
                Text(
                    text = "今日 ${snap.today.todayExpenseText}",
                    style = TextStyle(color = YunshuGlanceTheme.inkSecondary, fontSize = 11.sp),
                    maxLines = 1
                )
                val safeLine = if (snap.today.dailySafeText.isNotBlank() && snap.today.dailySafeText != "—") {
                    "日均可用 ${snap.today.dailySafeText}"
                } else {
                    "可支配 ${snap.today.safeToSpendText}"
                }
                Text(
                    text = safeLine,
                    style = TextStyle(
                        color = if (state.stale) YunshuGlanceTheme.inkSecondary else YunshuGlanceTheme.inkPrimary,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Medium
                    ),
                    maxLines = 1
                )
            }
        }

        Spacer(modifier = GlanceModifier.height(8.dp))
        Column(
            modifier = GlanceModifier
                .fillMaxWidth()
                .clickable(actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, "yunshu://budgets")))
        ) {
            YunshuRunway(
                usedBp = budget.usedBp,
                monthElapsedBp = budget.monthElapsedBp,
                tone = state.runwayTone,
                empty = !hasBudget,
                masked = state.masked,
                trackHeightDp = 10,
                availableWidthDp = runwayWidth
            )
            Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.Vertical.CenterVertically) {
                Text(
                    text = if (hasBudget) "已用 ${budget.usedBp / 100}% · ${budget.remainingText}" else "未设预算 · 点击配置",
                    style = TextStyle(color = YunshuGlanceTheme.inkSecondary, fontSize = 11.sp),
                    maxLines = 1
                )
                Spacer(modifier = GlanceModifier.defaultWeight())
                if (state.showPendingBadge) {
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
            if (snap.today.excludedCount > 0) {
                Text(
                    text = "另有 ${snap.today.excludedCount} 笔外币未计入",
                    style = TextStyle(color = YunshuGlanceTheme.inkSecondary, fontSize = 11.sp),
                    maxLines = 1
                )
            }
        }

        Spacer(modifier = GlanceModifier.height(10.dp))
        Text(
            text = if (snap.recentEntries.isNotEmpty()) "最近流水" else "即将扣款",
            style = TextStyle(color = YunshuGlanceTheme.inkSecondary, fontSize = 11.sp, fontWeight = FontWeight.Medium),
            maxLines = 1
        )
        Spacer(modifier = GlanceModifier.height(4.dp))

        if (snap.recentEntries.isNotEmpty()) {
            snap.recentEntries.take(3).forEach { entry ->
                Row(
                    modifier = GlanceModifier.fillMaxWidth().padding(vertical = 2.dp),
                    verticalAlignment = Alignment.Vertical.CenterVertically
                ) {
                    Spacer(
                        modifier = GlanceModifier
                            .width(6.dp)
                            .height(6.dp)
                            .cornerRadius(6.dp)
                            .background(YunshuGlanceTheme.categoryToneColor(entry.categoryTone))
                    )
                    Spacer(modifier = GlanceModifier.width(6.dp))
                    Text(
                        text = entry.merchant.ifBlank { entry.categoryName },
                        modifier = GlanceModifier.defaultWeight(),
                        style = TextStyle(color = YunshuGlanceTheme.inkPrimary, fontSize = 13.sp),
                        maxLines = 1
                    )
                    Text(
                        text = entry.amountText,
                        style = TextStyle(
                            color = if (entry.direction == "income") YunshuGlanceTheme.positive else YunshuGlanceTheme.inkPrimary,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium
                        ),
                        maxLines = 1
                    )
                }
            }
        } else if (snap.upcomingBills.isNotEmpty()) {
            snap.upcomingBills.take(3).forEach { bill ->
                Row(
                    modifier = GlanceModifier.fillMaxWidth().padding(vertical = 2.dp),
                    verticalAlignment = Alignment.Vertical.CenterVertically
                ) {
                    Text(
                        text = "${bill.title} · ${if (bill.daysLeft == 0) "今日" else "${bill.daysLeft}天"}",
                        modifier = GlanceModifier.defaultWeight(),
                        style = TextStyle(color = YunshuGlanceTheme.inkPrimary, fontSize = 13.sp),
                        maxLines = 1
                    )
                    Text(
                        text = bill.amountText,
                        style = TextStyle(color = YunshuGlanceTheme.inkPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium),
                        maxLines = 1
                    )
                }
            }
        } else {
            Text(
                text = "还没有流水，记下第一笔",
                style = TextStyle(color = YunshuGlanceTheme.inkSecondary, fontSize = 12.sp)
            )
        }

        Spacer(modifier = GlanceModifier.defaultWeight())
        Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.Vertical.CenterVertically) {
            snap.quickPresets.take(3).forEachIndexed { idx, preset ->
                if (idx > 0) {
                    Spacer(modifier = GlanceModifier.width(6.dp))
                }
                Row(
                    modifier = GlanceModifier
                        .background(YunshuGlanceTheme.well)
                        .cornerRadius(10.dp)
                        .padding(horizontal = 8.dp, vertical = 5.dp)
                        .clickable(actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, preset.deepLink))),
                    verticalAlignment = Alignment.Vertical.CenterVertically
                ) {
                    Text(
                        text = "+ ${preset.label}",
                        style = TextStyle(color = YunshuGlanceTheme.inkPrimary, fontSize = 11.sp, fontWeight = FontWeight.Medium),
                        maxLines = 1
                    )
                }
            }
            Spacer(modifier = GlanceModifier.defaultWeight())
            Row(
                modifier = GlanceModifier
                    .background(YunshuGlanceTheme.accent)
                    .cornerRadius(10.dp)
                    .padding(horizontal = 10.dp, vertical = 5.dp)
                    .clickable(actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, "yunshu://quick-add"))),
                verticalAlignment = Alignment.Vertical.CenterVertically
            ) {
                Text(
                    text = "+ 记一笔",
                    style = TextStyle(color = YunshuGlanceTheme.surface, fontSize = 11.sp, fontWeight = FontWeight.Medium),
                    maxLines = 1
                )
            }
        }
    }
}
