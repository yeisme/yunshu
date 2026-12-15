package app.yunshu.widgets

import androidx.compose.ui.graphics.Color
import androidx.glance.color.ColorProvider

object YunshuGlanceColors {
    val surface = ColorProvider(day = Color(0xFFF8F5EE), night = Color(0xFF24221E))
    val surfaceWell = ColorProvider(day = Color(0xFFEDE8DE), night = Color(0xFF302D27))
    val well = surfaceWell
    val inkPrimary = ColorProvider(day = Color(0xFF292722), night = Color(0xFFF2EEE5))
    val inkSecondary = ColorProvider(day = Color(0xFF6D675E), night = Color(0xFFBDB5A7))
    val inkTertiary = ColorProvider(day = Color(0xFF979084), night = Color(0xFF8F887C))
    val hairline = ColorProvider(day = Color(0xFFD8D1C4), night = Color(0xFF4B463D))
    val railTrack = ColorProvider(day = Color(0xFFDCD6CB), night = Color(0xFF454139))
    val accent = ColorProvider(day = Color(0xFF246B57), night = Color(0xFF65C6A2))
    val ok = ColorProvider(day = Color(0xFF2D8A67), night = Color(0xFF62C99C))
    val positive = ok
    val warn = ColorProvider(day = Color(0xFFB46A17), night = Color(0xFFF2B24C))
    val warning = warn
    val danger = ColorProvider(day = Color(0xFFB43C32), night = Color(0xFFF07E6E))
    val negative = danger
    val muted = inkTertiary
    val primaryText = inkPrimary
    val secondaryText = inkSecondary
    fun progressTint(percent: Int) = when { percent >= 100 -> danger; percent >= 80 -> warn; else -> accent }
}
