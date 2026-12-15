package app.yunshu.widgets
import androidx.compose.ui.graphics.Color
import androidx.glance.color.ColorProvider
object YunshuGlanceTheme {
 val surface=ColorProvider(day=Color(0xFFFAF9F6),night=Color(0xFF151922)); val surfaceWell=ColorProvider(day=Color(0xFFF0EFE9),night=Color(0xFF1E2431)); val well=surfaceWell
 val inkPrimary=ColorProvider(day=Color(0xFF141519),night=Color(0xFFF4F5F7)); val primaryText=inkPrimary; val inkSecondary=ColorProvider(day=Color(0xFF61646F),night=Color(0xFF969EAE)); val secondaryText=inkSecondary
 val inkTertiary=ColorProvider(day=Color(0xFF8B8E98),night=Color(0xFF737B8A)); val hairline=ColorProvider(day=Color(0xFFE6E6E3),night=Color(0xFF2A2D35)); val railTrack=ColorProvider(day=Color(0xFFE6E4DC),night=Color(0xFF2A3140)); val track=railTrack
 val accent=ColorProvider(day=Color(0xFF0066E6),night=Color(0xFF4DA3FF)); val accentText=ColorProvider(day=Color(0xFF0058C7),night=Color(0xFF4DA3FF)); val positive=ColorProvider(day=Color(0xFF127A43),night=Color(0xFF34D399)); val ok=positive
 val negative=ColorProvider(day=Color(0xFFC83232),night=Color(0xFFFB7185)); val danger=negative; val warning=ColorProvider(day=Color(0xFFB45309),night=Color(0xFFFBBF24)); val warn=warning; val warningText=ColorProvider(day=Color(0xFF9A4708),night=Color(0xFFFBBF24)); val cursor=inkPrimary; val cursorHalo=surface; val muted=inkTertiary
 fun categoryToneColor(tone:Int)=when(tone){0->ColorProvider(day=Color(0xFF6B7280),night=Color(0xFF9CA3AF));1->ColorProvider(day=Color(0xFFE06C3B),night=Color(0xFFF59E7B));2->ColorProvider(day=Color(0xFF8B5CF6),night=Color(0xFFA78BFA));3->ColorProvider(day=Color(0xFF0F766E),night=Color(0xFF5EEAD4));4->ColorProvider(day=Color(0xFFDC2626),night=Color(0xFFFCA5A5));5->ColorProvider(day=Color(0xFF2563EB),night=Color(0xFF93C5FD));6->ColorProvider(day=Color(0xFFCA8A04),night=Color(0xFFFDE047));7->ColorProvider(day=Color(0xFFDB2777),night=Color(0xFFF9A8D4));else->warning}
 fun progressTint(percent:Int)=when{percent>=100->negative;percent>=80->warning;else->accent}
}
typealias YunshuGlanceColors=YunshuGlanceTheme
