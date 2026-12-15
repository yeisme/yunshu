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
import androidx.glance.appwidget.LinearProgressIndicator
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

class BudgetRunwayGlanceWidget : GlanceAppWidget() {
    companion object {
        private val MEDIUM = DpSize(270.dp, 130.dp)
        private val LARGE = DpSize(270.dp, 260.dp)
    }

    override val sizeMode: SizeMode = SizeMode.Responsive(setOf(MEDIUM, LARGE))

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val snap = YunshuWidgetState.load(context)
        provideContent {
            val isLarge = LocalSize.current.height >= 220.dp
            BudgetRunwayContent(snap = snap, showRecentEntries = isLarge)
        }
    }
}

@Composable
private fun BudgetRunwayContent(snap: WidgetSnapshotV1, showRecentEntries: Boolean) {
    val ctx = LocalContext.current
    val budget = snap.budget
    val progress = (budget.usedPercent.coerceIn(0, 100)) / 100f
    val tint = YunshuGlanceColors.progressTint(budget.usedPercent)

    Column(
        modifier = GlanceModifier
            .fillMaxSize().appWidgetBackground()
            .background(YunshuGlanceColors.surface)
            .cornerRadius(20.dp)
            .padding(14.dp)
            .clickable(actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, "yunshu://budgets")))
    ) {
        Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.Vertical.CenterVertically) {
            Text(
                text = "预算与现金流跑道",
                style = TextStyle(color = YunshuGlanceColors.primaryText, fontSize = 13.sp, fontWeight = FontWeight.Bold)
            )
            Spacer(modifier = GlanceModifier.defaultWeight())
            Text(
                text = if (budget.state == "empty") "未设预算" else "已用 ${budget.usedPercent}%",
                style = TextStyle(color = if (budget.state == "empty") YunshuGlanceColors.secondaryText else tint, fontSize = 12.sp, fontWeight = FontWeight.Bold)
            )
        }

        Spacer(modifier = GlanceModifier.height(6.dp))
        LinearProgressIndicator(
            progress = progress,
            modifier = GlanceModifier.fillMaxWidth().height(7.dp),
            color = tint,
            backgroundColor = YunshuGlanceColors.well
        )
        Spacer(modifier = GlanceModifier.height(4.dp))
        Text(
            text = budget.remainingText,
            style = TextStyle(color = YunshuGlanceColors.secondaryText, fontSize = 11.sp),
            maxLines = 1
        )

        Spacer(modifier = GlanceModifier.height(8.dp))
        if (budget.topCategories.isEmpty()) {
            Text(
                text = "在云枢配置分类预算后展示 Top 3 进度",
                style = TextStyle(color = YunshuGlanceColors.secondaryText, fontSize = 11.sp)
            )
        } else {
            budget.topCategories.take(3).forEach { cat ->
                Row(
                    modifier = GlanceModifier.fillMaxWidth().padding(vertical = 2.dp),
                    verticalAlignment = Alignment.Vertical.CenterVertically
                ) {
                    Text(
                        text = cat.name,
                        style = TextStyle(color = YunshuGlanceColors.primaryText, fontSize = 11.sp),
                        maxLines = 1
                    )
                    Spacer(modifier = GlanceModifier.defaultWeight())
                    Text(
                        text = "${cat.spentText} · ${cat.usedPercent}%",
                        style = TextStyle(color = YunshuGlanceColors.secondaryText, fontSize = 11.sp),
                        maxLines = 1
                    )
                }
            }
        }

        if (showRecentEntries) {
            Spacer(modifier = GlanceModifier.height(10.dp))
            Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.Vertical.CenterVertically) {
                Text(
                    text = "最近流水",
                    style = TextStyle(color = YunshuGlanceColors.secondaryText, fontSize = 11.sp, fontWeight = FontWeight.Medium)
                )
                Spacer(modifier = GlanceModifier.defaultWeight())
                Text(
                    text = "+ 快记",
                    modifier = GlanceModifier.clickable(actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, "yunshu://quick-add"))),
                    style = TextStyle(color = YunshuGlanceColors.accent, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                )
            }
            Spacer(modifier = GlanceModifier.height(4.dp))
            if (snap.recentEntries.isEmpty()) {
                Text(
                    text = "暂无近期流水记录",
                    style = TextStyle(color = YunshuGlanceColors.secondaryText, fontSize = 11.sp)
                )
            } else {
                snap.recentEntries.take(3).forEach { entry ->
                    Row(
                        modifier = GlanceModifier.fillMaxWidth().padding(vertical = 3.dp),
                        verticalAlignment = Alignment.Vertical.CenterVertically
                    ) {
                        Column(modifier = GlanceModifier.defaultWeight()) {
                            Text(
                                text = entry.merchant,
                                style = TextStyle(color = YunshuGlanceColors.primaryText, fontSize = 12.sp, fontWeight = FontWeight.Medium),
                                maxLines = 1
                            )
                            Text(
                                text = "${entry.categoryName} · ${entry.businessDate}",
                                style = TextStyle(color = YunshuGlanceColors.secondaryText, fontSize = 10.sp),
                                maxLines = 1
                            )
                        }
                        Text(
                            text = entry.amountText,
                            style = TextStyle(
                                color = if (entry.direction == "income") YunshuGlanceColors.positive else YunshuGlanceColors.primaryText,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold
                            ),
                            maxLines = 1
                        )
                    }
                }
            }
        }
    }
}
