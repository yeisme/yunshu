package app.yunshu.widgets
import android.content.Context
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.*
import androidx.glance.appwidget.*
import androidx.glance.appwidget.appWidgetBackground
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.action.clickable
import androidx.glance.layout.*
import androidx.glance.text.*

class QuickCapsuleGlanceWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Responsive(setOf(DpSize(130.dp, 48.dp), DpSize(270.dp, 48.dp)))
    override suspend fun provideGlance(context: Context, id: GlanceId) { val s=YunshuWidgetState.load(context); provideContent { Row(GlanceModifier.fillMaxSize().appWidgetBackground().background(YunshuGlanceColors.surfaceWell).padding(10.dp).clickable(actionStartActivity(YunshuWidgetState.deepLinkIntent(LocalContext.current, "yunshu://quick-add"))), verticalAlignment=Alignment.Vertical.CenterVertically) { Text("＋ 记一笔", style=TextStyle(color=YunshuGlanceColors.inkPrimary,fontSize=14.sp,fontWeight=FontWeight.Bold)); Spacer(GlanceModifier.width(10.dp)); if (LocalSize.current.width>=240.dp) s.quickPresets.take(3).forEach { p -> Text("· ${p.label}", style=TextStyle(color=YunshuGlanceColors.inkSecondary,fontSize=11.sp), modifier=GlanceModifier.padding(horizontal=4.dp).clickable(actionStartActivity(YunshuWidgetState.deepLinkIntent(LocalContext.current,p.deepLink)))) } } } }
}
