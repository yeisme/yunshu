package app.yunshu.widgets

import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.glance.GlanceModifier
import androidx.glance.background
import androidx.glance.layout.Column
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.defaultWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.text.FontWeight
import androidx.compose.ui.unit.sp

@Composable
fun YunshuRunway(usedBp: Int, monthElapsedBp: Int, tone: String, empty: Boolean, masked: Boolean) {
    val fill = if (empty) 0 else usedBp.coerceIn(0, 10000)
    Column(modifier = GlanceModifier.fillMaxWidth()) {
        Row(modifier = GlanceModifier.fillMaxWidth().height(8.dp).background(YunshuGlanceColors.railTrack)) {
            if (fill > 0) Spacer(modifier = GlanceModifier.defaultWeight())
        }
        Text(text = if (empty) "设置预算 · 时间 ${(monthElapsedBp.coerceIn(0, 10000) / 100)}%" else "已用 ${fill / 100}% · 时间 ${monthElapsedBp.coerceIn(0, 10000) / 100}%", style = TextStyle(color = if (masked) YunshuGlanceColors.inkSecondary else when (tone) { "over" -> YunshuGlanceColors.danger; "warning" -> YunshuGlanceColors.warn; else -> YunshuGlanceColors.accent }, fontSize = 10.sp, fontWeight = FontWeight.Medium))
    }
}
