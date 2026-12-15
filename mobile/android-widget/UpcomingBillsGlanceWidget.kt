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
import androidx.glance.appwidget.appWidgetBackground
import androidx.glance.appwidget.action.actionStartActivity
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
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle

class UpcomingBillsGlanceWidget : GlanceAppWidget() {
    companion object {
        private val SMALL = DpSize(130.dp, 130.dp)
        private val MEDIUM = DpSize(270.dp, 130.dp)
    }

    override val sizeMode: SizeMode = SizeMode.Responsive(setOf(SMALL, MEDIUM))

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val snap = YunshuWidgetState.load(context)
        provideContent {
            val maxItems = if (LocalSize.current.width >= 240.dp) 3 else 2
            UpcomingBillsContent(snap = snap, maxItems = maxItems)
        }
    }
}

@Composable
private fun UpcomingBillsContent(snap: WidgetSnapshotV1, maxItems: Int) {
    val ctx = LocalContext.current
    val bills = snap.upcomingBills.take(maxItems)

    Column(
        modifier = GlanceModifier
            .fillMaxSize().appWidgetBackground()
            .background(YunshuGlanceColors.surface)
            .cornerRadius(20.dp)
            .padding(14.dp)
            .clickable(actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, "yunshu://subscriptions")))
    ) {
        Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.Vertical.CenterVertically) {
            Text(
                text = "近期账单",
                style = TextStyle(color = YunshuGlanceColors.primaryText, fontSize = 13.sp, fontWeight = FontWeight.Bold)
            )
            Spacer(modifier = GlanceModifier.defaultWeight())
            Text(
                text = "14 天内",
                style = TextStyle(color = YunshuGlanceColors.secondaryText, fontSize = 10.sp)
            )
        }

        Spacer(modifier = GlanceModifier.height(8.dp))

        if (bills.isEmpty()) {
            Spacer(modifier = GlanceModifier.defaultWeight())
            Text(
                text = "暂无到期账单",
                style = TextStyle(color = YunshuGlanceColors.primaryText, fontSize = 12.sp, fontWeight = FontWeight.Medium)
            )
            Text(
                text = "未来 14 天无订阅或周期扣款",
                style = TextStyle(color = YunshuGlanceColors.secondaryText, fontSize = 11.sp)
            )
            Spacer(modifier = GlanceModifier.defaultWeight())
        } else {
            bills.forEach { bill ->
                Row(
                    modifier = GlanceModifier.fillMaxWidth().padding(vertical = 4.dp),
                    verticalAlignment = Alignment.Vertical.CenterVertically
                ) {
                    Column(modifier = GlanceModifier.defaultWeight()) {
                        Text(
                            text = bill.title,
                            style = TextStyle(color = YunshuGlanceColors.primaryText, fontSize = 12.sp, fontWeight = FontWeight.Medium),
                            maxLines = 1
                        )
                        Text(
                            text = if (bill.daysLeft == 0) "今日到期" else "${bill.daysLeft} 天后 · ${bill.dueDate}",
                            style = TextStyle(
                                color = if (bill.daysLeft <= 2) YunshuGlanceColors.warning else YunshuGlanceColors.secondaryText,
                                fontSize = 10.sp
                            ),
                            maxLines = 1
                        )
                    }
                    Text(
                        text = bill.amountText,
                        style = TextStyle(color = YunshuGlanceColors.primaryText, fontSize = 12.sp, fontWeight = FontWeight.Bold),
                        maxLines = 1
                    )
                }
            }
        }
    }
}
