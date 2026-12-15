import SwiftUI
import WidgetKit

struct QuickCapsuleWidget: Widget {
    let kind = "YunshuQuickCapsuleWidget"
    var body: some WidgetConfiguration { StaticConfiguration(kind: kind, provider: YunshuTimelineProvider()) { entry in
        VStack(alignment: .leading, spacing: 8) {
            Button(intent: QuickAddAppIntent()) { Label("记一笔", systemImage: "plus.circle.fill").font(.headline) }
            HStack { ForEach(entry.snapshot.quickPresets.prefix(3)) { preset in Button(intent: QuickAddAppIntent(direction: preset.direction, categoryId: preset.categoryId)) { Text(preset.label).font(.caption).lineLimit(1) } } }
        }.padding().containerBackground(for: .widget) { YunshuPalette.surface }
    }.configurationDisplayName("快捷胶囊").description("一键打开云枢快记").supportedFamilies([.systemSmall]) }
}
