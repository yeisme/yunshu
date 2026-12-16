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

class BudgetRunwayGlanceWidget : GlanceAppWidget() {
    companion object {
        private val MEDIUM = DpSize(270.dp, 110.dp)
        private val LARGE = DpSize(270.dp, 250.dp)
    }

    override val sizeMode: SizeMode = SizeMode.Responsive(setOf(MEDIUM, LARGE))

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val snap = YunshuWidgetState.load(context)
        val state = WidgetDisplayLogic.computeDisplayState(
            YunshuWidgetState.displayInput(snap, YunshuWidgetState.nowShanghaiIso())
        )
        provideContent {
            if (LocalSize.current.height >= 220.dp) {
                PanoramaContent(snap = snap, state = state)
            } else {
                BudgetRunwayMediumContent(snap = snap, state = state)
            }
        }
    }
}

@Composable
private fun BudgetRunwayMediumContent(snap: WidgetSnapshotV1, state: DisplayStateResult) {
    val ctx = LocalContext.current
    val budget = snap.budget
    val hasBudget = budget.state == "complete"
    val toneColor = when (state.runwayTone) {
        "over" -> YunshuGlanceTheme.negative
        "warning" -> YunshuGlanceTheme.warningText
        "accent" -> YunshuGlanceTheme.accentText
        else -> YunshuGlanceTheme.inkSecondary
    }
    val runwayWidth = (LocalSize.current.width.value - 32f).coerceAtLeast(140f)

    Column(
        modifier = GlanceModifier
            .fillMaxSize()
            .appWidgetBackground()
            .background(YunshuGlanceTheme.surface)
            .cornerRadius(20.dp)
            .padding(16.dp)
            .clickable(actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, "yunshu://budgets")))
    ) {
        Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.Vertical.CenterVertically) {
            Text(
                text = if (state.masked) "预算跑道 · 隐私" else "预算跑道",
                style = TextStyle(color = YunshuGlanceTheme.inkPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium),
                maxLines = 1
            )
            Spacer(modifier = GlanceModifier.width(6.dp))
            WidgetStatusBadge(state, snap.asOfDate, snap.syncSummary.openConflictsCount)
            Spacer(modifier = GlanceModifier.defaultWeight())
            Text(
                text = if (!hasBudget) "未设预算" else "已用 ${budget.usedBp / 100}%",
                style = TextStyle(color = toneColor, fontSize = 12.sp, fontWeight = FontWeight.Medium),
                maxLines = 1
            )
        }

        Spacer(modifier = GlanceModifier.height(6.dp))
        YunshuRunway(
            usedBp = budget.usedBp,
            monthElapsedBp = budget.monthElapsedBp,
            tone = state.runwayTone,
            empty = !hasBudget,
            masked = state.masked,
            trackHeightDp = 8,
            availableWidthDp = runwayWidth
        )
        Spacer(modifier = GlanceModifier.height(4.dp))

        Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.Vertical.CenterVertically) {
            Text(
                text = budget.remainingText,
                style = TextStyle(color = YunshuGlanceTheme.inkSecondary, fontSize = 11.sp),
                maxLines = 1
            )
            Spacer(modifier = GlanceModifier.defaultWeight())
            if (snap.today.dailySafeText.isNotBlank() && snap.today.dailySafeText != "—") {
                Text(
                    text = "今日可花 ${snap.today.dailySafeText}",
                    style = TextStyle(color = YunshuGlanceTheme.inkPrimary, fontSize = 11.sp, fontWeight = FontWeight.Medium),
                    maxLines = 1
                )
            }
        }

        Spacer(modifier = GlanceModifier.height(6.dp))
        if (budget.topCategories.isEmpty()) {
            Text(
                text = "在云枢配置分类预算后展示 Top 3 进度",
                style = TextStyle(color = YunshuGlanceTheme.inkSecondary, fontSize = 11.sp),
                maxLines = 1
            )
        } else {
            budget.topCategories.take(3).forEach { cat ->
                Row(
                    modifier = GlanceModifier.fillMaxWidth().padding(vertical = 1.dp),
                    verticalAlignment = Alignment.Vertical.CenterVertically
                ) {
                    Spacer(
                        modifier = GlanceModifier
                            .width(6.dp)
                            .height(6.dp)
                            .cornerRadius(6.dp)
                            .background(YunshuGlanceTheme.categoryToneColor(cat.categoryTone))
                    )
                    Spacer(modifier = GlanceModifier.width(6.dp))
                    Text(
                        text = cat.name,
                        style = TextStyle(color = YunshuGlanceTheme.inkPrimary, fontSize = 11.sp),
                        maxLines = 1
                    )
                    Spacer(modifier = GlanceModifier.defaultWeight())
                    Text(
                        text = "${cat.spentText} · ${cat.usedPercent}%",
                        style = TextStyle(color = YunshuGlanceTheme.inkSecondary, fontSize = 11.sp),
                        maxLines = 1
                    )
                }
            }
        }
    }
}
