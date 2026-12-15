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
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle

class QuickSpendGlanceWidget : GlanceAppWidget() {
    companion object {
        private val SMALL = DpSize(130.dp, 130.dp)
        private val MEDIUM = DpSize(270.dp, 130.dp)
    }

    override val sizeMode: SizeMode = SizeMode.Responsive(setOf(SMALL, MEDIUM))

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val snap = YunshuWidgetState.load(context)
        provideContent {
            val size = LocalSize.current
            if (size.width >= 240.dp) {
                MediumQuickSpendContent(snap)
            } else {
                SmallQuickSpendContent(snap)
            }
        }
    }
}

@Composable
private fun SmallQuickSpendContent(snap: WidgetSnapshotV1) {
    val ctx = LocalContext.current
    val quickAddIntent = YunshuWidgetState.deepLinkIntent(ctx, "yunshu://quick-add")

    Column(
        modifier = GlanceModifier
            .fillMaxSize().appWidgetBackground()
            .background(YunshuGlanceColors.surface)
            .cornerRadius(20.dp)
            .padding(14.dp)
            .clickable(actionStartActivity(quickAddIntent)),
        verticalAlignment = Alignment.Vertical.CenterVertically
    ) {
        Text(
            text = if (snap.privacyMasked) "本月已支 · 隐私" else "本月已支",
            style = TextStyle(color = YunshuGlanceColors.secondaryText, fontSize = 11.sp)
        )
        Spacer(modifier = GlanceModifier.height(4.dp))
        Text(
            text = if (snap.today.state == "empty") "待记账" else snap.today.monthExpenseText,
            style = TextStyle(
                color = YunshuGlanceColors.primaryText,
                fontSize = 20.sp,
                fontWeight = FontWeight.Bold
            ),
            maxLines = 1
        )
        Spacer(modifier = GlanceModifier.height(6.dp))
        Text(
            text = "可支配 ${snap.today.safeToSpendText}",
            style = TextStyle(color = YunshuGlanceColors.secondaryText, fontSize = 11.sp),
            maxLines = 1
        )
        if (snap.today.pendingCount > 0) {
            Spacer(modifier = GlanceModifier.height(2.dp))
            Text(
                text = "${snap.today.pendingCount} 笔待核对",
                style = TextStyle(color = YunshuGlanceColors.warning, fontSize = 11.sp, fontWeight = FontWeight.Medium),
                maxLines = 1
            )
        }
        Spacer(modifier = GlanceModifier.defaultWeight())
        Text(
            text = "+ 快记一笔",
            style = TextStyle(color = YunshuGlanceColors.accent, fontSize = 12.sp, fontWeight = FontWeight.Bold)
        )
    }
}

@Composable
private fun MediumQuickSpendContent(snap: WidgetSnapshotV1) {
    val ctx = LocalContext.current
    val presets = snap.quickPresets.take(3)

    Row(
        modifier = GlanceModifier
            .fillMaxSize().appWidgetBackground()
            .background(YunshuGlanceColors.surface)
            .cornerRadius(20.dp)
            .padding(14.dp),
        verticalAlignment = Alignment.Vertical.CenterVertically
    ) {
        Column(
            modifier = GlanceModifier
                .defaultWeight()
                .clickable(actionStartActivity(YunshuWidgetState.deepLinkIntent(ctx, "yunshu://today")))
        ) {
            Text(
                text = if (snap.privacyMasked) "本月已支 · 隐私模式" else "本月已支",
                style = TextStyle(color = YunshuGlanceColors.secondaryText, fontSize = 11.sp)
            )
            Spacer(modifier = GlanceModifier.height(4.dp))
            Text(
                text = if (snap.today.state == "empty") "待记账" else snap.today.monthExpenseText,
                style = TextStyle(
                    color = YunshuGlanceColors.primaryText,
                    fontSize = 22.sp,
                    fontWeight = FontWeight.Bold
                ),
                maxLines = 1
            )
            Spacer(modifier = GlanceModifier.height(6.dp))
            Text(
                text = "今日 ${snap.today.todayExpenseText} · 可支配 ${snap.today.safeToSpendText}",
                style = TextStyle(color = YunshuGlanceColors.secondaryText, fontSize = 11.sp),
                maxLines = 1
            )
            if (snap.today.pendingCount > 0) {
                Spacer(modifier = GlanceModifier.height(3.dp))
                Text(
                    text = "${snap.today.pendingCount} 笔待核对",
                    style = TextStyle(color = YunshuGlanceColors.warning, fontSize = 11.sp, fontWeight = FontWeight.Medium)
                )
            }
        }

        Spacer(modifier = GlanceModifier.width(12.dp))

        Column(modifier = GlanceModifier.width(116.dp)) {
            presets.forEachIndexed { idx, preset ->
                if (idx > 0) {
                    Spacer(modifier = GlanceModifier.height(6.dp))
                }
                val intent = YunshuWidgetState.deepLinkIntent(ctx, preset.deepLink)
                Row(
                    modifier = GlanceModifier
                        .fillMaxWidth()
                        .background(YunshuGlanceColors.well)
                        .cornerRadius(10.dp)
                        .padding(horizontal = 10.dp, vertical = 7.dp)
                        .clickable(actionStartActivity(intent)),
                    verticalAlignment = Alignment.Vertical.CenterVertically
                ) {
                    Text(
                        text = "+ ${preset.label}",
                        style = TextStyle(
                            color = if (preset.direction == "income") YunshuGlanceColors.positive else YunshuGlanceColors.primaryText,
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
