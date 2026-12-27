# Keep Yunshu Jetpack Glance widgets, BroadcastReceivers, Quick Settings Tile,
# reflection-invoked YunshuWidgetUpdater, and shared WidgetDisplayLogic across R8.
-keep class app.yunshu.widgets.** { *; }
-keep class dev.mygo.YunshuUpdateFileProvider { *; }
