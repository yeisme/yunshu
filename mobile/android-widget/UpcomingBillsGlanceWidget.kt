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

class UpcomingBillsGlanceWidget : GlanceAppWidget() {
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
            val maxItems = if (LocalSize.current.width >= 240.dp) 3 else 2
            UpcomingBillsContent(snap = snap, state = state, maxItems = maxItems)
        }
    }
}

@Composable
private fun UpcomingBillsContent(snap: WidgetSnapshotV1, state: DisplayStateResult, maxItems: Int) {
    val ctx = LocalContext.current
    val bills = snap.upcomingBills.take(maxItems)
    val horizon = if (snap.upcomingHorizonDays > 0) snap.upcomingHorizonDays else 14

    Column(
        modifier = GlanceModifier
            .fillMaxSize()
            .appWidgetBackground()
            .background(YunshuGlanceTheme.surface)
            .cornerRadius(20.dp)
            .padding(14.dp)
            .clickable(actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, "yunshu://subscriptions")))
    ) {
        Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.Vertical.CenterVertically) {
            Text(
                text = if (state.masked) "即将扣款 · 隐私" else "即将扣款",
                style = TextStyle(color = YunshuGlanceTheme.inkPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium),
                maxLines = 1
            )
            Spacer(modifier = GlanceModifier.width(6.dp))
            WidgetStatusBadge(state, snap.asOfDate, snap.syncSummary.openConflictsCount)
            Spacer(modifier = GlanceModifier.defaultWeight())
            Text(
                text = "${horizon} 天内",
                style = TextStyle(color = YunshuGlanceTheme.inkSecondary, fontSize = 11.sp),
                maxLines = 1
            )
        }

        Spacer(modifier = GlanceModifier.height(8.dp))

        if (state.base == "unavailable") {
            Spacer(modifier = GlanceModifier.defaultWeight())
            Text(
                text = "点击打开云枢同步账单",
                style = TextStyle(color = YunshuGlanceTheme.inkSecondary, fontSize = 12.sp)
            )
            Spacer(modifier = GlanceModifier.defaultWeight())
        } else if (bills.isEmpty()) {
            Spacer(modifier = GlanceModifier.defaultWeight())
            Text(
                text = "暂无到期账单",
                style = TextStyle(color = YunshuGlanceTheme.inkPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium)
            )
            Text(
                text = "未来 ${horizon} 天无订阅或周期扣款",
                style = TextStyle(color = YunshuGlanceTheme.inkSecondary, fontSize = 11.sp)
            )
            Spacer(modifier = GlanceModifier.defaultWeight())
        } else {
            bills.forEach { bill ->
                val targetLink = bill.deepLink.ifBlank {
                    if (bill.kind == "recurring") "yunshu://recurring?id=${bill.id}" else "yunshu://subscriptions?id=${bill.id}"
                }
                val dueColor = when {
                    bill.daysLeft == 0 || bill.urgency == "due_today" -> YunshuGlanceTheme.negative
                    bill.daysLeft <= 3 || bill.urgency == "within_3d" -> YunshuGlanceTheme.warningText
                    else -> YunshuGlanceTheme.inkSecondary
                }
                Row(
                    modifier = GlanceModifier
                        .fillMaxWidth()
                        .padding(vertical = 4.dp)
                        .clickable(actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, targetLink))),
                    verticalAlignment = Alignment.Vertical.CenterVertically
                ) {
                    Column(modifier = GlanceModifier.defaultWeight()) {
                        Text(
                            text = bill.title,
                            style = TextStyle(color = YunshuGlanceTheme.inkPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium),
                            maxLines = 1
                        )
                        Text(
                            text = if (bill.daysLeft == 0) "今日到期" else "${bill.daysLeft} 天后 · ${bill.dueDate}",
                            style = TextStyle(color = dueColor, fontSize = 11.sp),
                            maxLines = 1
                        )
                    }
                    Text(
                        text = bill.amountText,
                        style = TextStyle(color = YunshuGlanceTheme.inkPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium),
                        maxLines = 1
                    )
                }
            }
        }
    }
}
