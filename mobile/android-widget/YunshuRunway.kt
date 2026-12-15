package app.yunshu.widgets

import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceModifier
import androidx.glance.appwidget.cornerRadius
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle

@Composable
fun YunshuRunway(
    usedBp: Int,
    monthElapsedBp: Int,
    tone: String,
    empty: Boolean,
    masked: Boolean,
    trackHeightDp: Int = 8,
    availableWidthDp: Float = 200f
) {
    val width = availableWidthDp.coerceAtLeast(120f)
    val clampedUsedBp = if (empty) 0 else usedBp.coerceIn(0, 10000)
    val fillWidth = if (clampedUsedBp == 0) {
        0f
    } else {
        (clampedUsedBp / 10000f * width).coerceAtLeast(trackHeightDp.toFloat())
    }
    val cursorX = (monthElapsedBp.coerceIn(0, 10000) / 10000f * width)
    val fillColor = when {
        masked -> YunshuGlanceTheme.track
        tone == "over" -> YunshuGlanceTheme.negative
        tone == "warning" -> YunshuGlanceTheme.warning
        tone == "accent" -> YunshuGlanceTheme.accent
        else -> YunshuGlanceTheme.track
    }
    val containerHeight = (trackHeightDp + 8).dp
    val tickHeight = (trackHeightDp / 2).coerceAtLeast(4).dp

    Box(
        modifier = GlanceModifier.width(width.dp).height(containerHeight),
        contentAlignment = Alignment.CenterStart
    ) {
        Spacer(
            modifier = GlanceModifier
                .fillMaxWidth()
                .height(trackHeightDp.dp)
                .cornerRadius(trackHeightDp.dp)
                .background(YunshuGlanceTheme.track)
        )

        // Quarter tick marks at 25%, 50%, 75% (design §5.2.4).
        Row(
            modifier = GlanceModifier.width(width.dp).height(tickHeight),
            verticalAlignment = Alignment.Vertical.CenterVertically
        ) {
            val quarter = (width / 4f - 0.5f).coerceAtLeast(1f)
            Spacer(modifier = GlanceModifier.width(quarter.dp))
            Spacer(modifier = GlanceModifier.width(1.dp).height(tickHeight).background(YunshuGlanceTheme.hairline))
            Spacer(modifier = GlanceModifier.width((width / 4f - 1f).coerceAtLeast(1f).dp))
            Spacer(modifier = GlanceModifier.width(1.dp).height(tickHeight).background(YunshuGlanceTheme.hairline))
            Spacer(modifier = GlanceModifier.width((width / 4f - 1f).coerceAtLeast(1f).dp))
            Spacer(modifier = GlanceModifier.width(1.dp).height(tickHeight).background(YunshuGlanceTheme.hairline))
        }

        if (fillWidth > 0f) {
            Spacer(
                modifier = GlanceModifier
                    .width(fillWidth.dp)
                    .height(trackHeightDp.dp)
                    .cornerRadius(trackHeightDp.dp)
                    .background(fillColor)
            )
        }

        if (monthElapsedBp in 1..9999) {
            Row(
                modifier = GlanceModifier.width(width.dp).height(containerHeight),
                verticalAlignment = Alignment.Vertical.CenterVertically
            ) {
                val lead = (cursorX - 2.5f).coerceIn(0f, (width - 5f).coerceAtLeast(0f))
                if (lead > 0f) {
                    Spacer(modifier = GlanceModifier.width(lead.dp))
                }
                Box(
                    modifier = GlanceModifier
                        .width(5.dp)
                        .height(containerHeight)
                        .background(YunshuGlanceTheme.cursorHalo),
                    contentAlignment = Alignment.Center
                ) {
                    Spacer(
                        modifier = GlanceModifier
                            .width(2.dp)
                            .height(containerHeight)
                            .background(YunshuGlanceTheme.cursor)
                    )
                }
            }
        }
    }
}

@Composable
internal fun WidgetStatusBadge(
    state: DisplayStateResult,
    asOfDate: String,
    openConflicts: Int
) {
    val label = when (state.statusSlot) {
        "conflict" -> "▲ 冲突 $openConflicts"
        "revoked" -> "▲ 已撤销"
        "sync_error" -> "▲ 同步异常"
        "stale" -> if (asOfDate.length >= 10) "○ 截至 ${asOfDate.substring(5)}" else "○ 待刷新"
        "syncing" -> "◌ 同步中"
        "ok" -> "● 已同步"
        else -> ""
    }
    if (label.isEmpty()) return
    val color = when (state.statusSlot) {
        "conflict", "revoked", "sync_error" -> YunshuGlanceTheme.negative
        "stale" -> YunshuGlanceTheme.warningText
        "ok" -> YunshuGlanceTheme.positive
        else -> YunshuGlanceTheme.inkSecondary
    }
    Text(
        text = label,
        style = TextStyle(color = color, fontSize = 11.sp, fontWeight = FontWeight.Medium),
        maxLines = 1
    )
}
