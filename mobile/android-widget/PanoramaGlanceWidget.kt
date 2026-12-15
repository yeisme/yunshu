package app.yunshu.widgets
import android.content.Context
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.glance.*
import androidx.glance.appwidget.*
import androidx.glance.layout.*
import androidx.glance.text.*

class PanoramaGlanceWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Responsive(setOf(DpSize(270.dp, 270.dp)))
    override suspend fun provideGlance(context: Context, id: GlanceId) { val s=YunshuWidgetState.load(context); provideContent { Column(GlanceModifier.fillMaxSize().background(YunshuGlanceColors.surface).padding(16.dp)) { Text("云枢 · 全景",style=TextStyle(color=YunshuGlanceColors.inkPrimary,fontSize=16.sp,fontWeight=FontWeight.Bold)); Text(if(s.privacyMasked) "本月已支 · 隐私" else "本月已支 ${s.today.monthExpenseText}",style=TextStyle(color=YunshuGlanceColors.inkPrimary,fontSize=22.sp)); YunshuRunway(s.budget.usedBp,s.budget.monthElapsedBp,WidgetDisplayLogic.computeDisplayState(YunshuWidgetState.displayInput(s,"2026-12-15T10:00:00+08:00")).runwayTone,s.budget.state!="complete",s.privacyMasked); Spacer(GlanceModifier.height(10.dp)); Text("近期账单",style=TextStyle(color=YunshuGlanceColors.inkSecondary,fontSize=12.sp)); s.upcomingBills.take(4).forEach { Text("${it.title} · ${it.daysLeft}天",style=TextStyle(color=YunshuGlanceColors.inkPrimary,fontSize=12.sp)) } } } }
}
