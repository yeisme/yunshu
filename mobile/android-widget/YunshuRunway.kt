package app.yunshu.widgets
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.glance.GlanceModifier
import androidx.glance.background
import androidx.glance.appwidget.cornerRadius
import androidx.glance.layout.*
@Composable fun YunshuRunway(usedBp:Int,monthElapsedBp:Int,tone:String,empty:Boolean,masked:Boolean,trackHeightDp:Int=8,availableWidthDp:Float=120f){
 val width=availableWidthDp.coerceAtLeast(120f); val fill=if(empty)0f else usedBp.coerceIn(0,10000)/10000f*width; val cursorX=monthElapsedBp.coerceIn(0,10000)/10000f*width
 Box(modifier=GlanceModifier.width(width.dp).height((trackHeightDp+8).dp)){
  Box(modifier=GlanceModifier.fillMaxWidth().height(trackHeightDp.dp).cornerRadius(trackHeightDp.dp).background(YunshuGlanceTheme.track))
  if(fill>0) Box(modifier=GlanceModifier.width(fill.coerceAtLeast(trackHeightDp.toFloat()).dp).height(trackHeightDp.dp).cornerRadius(trackHeightDp.dp).background(if(masked) YunshuGlanceTheme.track else when(tone){"over"->YunshuGlanceTheme.negative;"warning"->YunshuGlanceTheme.warning;"accent"->YunshuGlanceTheme.accent;else->YunshuGlanceTheme.track}))
  if(monthElapsedBp in 1..9999) Row(modifier=GlanceModifier.fillMaxWidth().height((trackHeightDp+8).dp)){ Spacer(modifier=GlanceModifier.width((cursorX-2.5f).coerceAtLeast(0f).dp)); Box(modifier=GlanceModifier.width(5.dp).height((trackHeightDp+8).dp).background(YunshuGlanceTheme.cursorHalo)){ Box(modifier=GlanceModifier.width(2.dp).height((trackHeightDp+8).dp).background(YunshuGlanceTheme.cursor)) } }
 }
}
