import SwiftUI
import WidgetKit

// MARK: - Lock Screen Accessory Widgets

struct LockScreenSummaryWidget: Widget {
    let kind = "YunshuLockScreenSummaryWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: YunshuTimelineProvider()) { entry in
            LockScreenSummaryView(entry: entry)
                .containerBackground(for: .widget) { Color.clear }
        }
        .configurationDisplayName("锁屏预算与可支配")
        .description("在锁屏实时查看本月预算使用率或可支配余额。")
        .supportedFamilies([.accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

struct LockScreenSummaryView: View {
    @Environment(\.widgetFamily) private var family
    let entry: YunshuWidgetEntry

    var body: some View {
        let snap = entry.snapshot
        let pct = Double(max(0, min(100, snap.budget.usedPercent))) / 100.0

        switch family {
        case .accessoryCircular:
            Gauge(value: pct) {
                Image(systemName: "yen.circle")
            } currentValueLabel: {
                Text("\(snap.budget.usedPercent)%")
                    .font(.system(size: 12, weight: .bold, design: .rounded))
                    .monospacedDigit()
            }
            .gaugeStyle(.accessoryCircular)
            .widgetURL(URL(string: "yunshu://quick-add"))

        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 4) {
                    Image(systemName: snap.privacyMasked ? "eye.slash" : "wallet.pass")
                        .font(.caption2)
                    Text("可支配 \(snap.today.safeToSpendText)")
                        .font(.caption.weight(.semibold))
                        .monospacedDigit()
                        .lineLimit(1)
                }
                Gauge(value: pct) {
                    EmptyView()
                }
                .gaugeStyle(.accessoryLinear)
                Text("预算 \(snap.budget.usedPercent)% · \(snap.today.pendingCount) 待核")
                    .font(.caption2)
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .widgetURL(URL(string: "yunshu://quick-add"))

        case .accessoryInline:
            Label("可支配 \(snap.today.safeToSpendText) · 预算 \(snap.budget.usedPercent)%", systemImage: "wallet.pass")
                .widgetURL(URL(string: "yunshu://quick-add"))

        default:
            EmptyView()
        }
    }
}

// MARK: - iOS 18+ Control Center / Lock Screen Quick Add Control

@available(iOS 18.0, *)
struct QuickAddControlWidget: ControlWidget {
    static let kind = "YunshuQuickAddControlWidget"

    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: Self.kind) {
            ControlWidgetButton(action: QuickAddAppIntent()) {
                Label("云枢快记", systemImage: "plus.circle.fill")
            }
        }
        .displayName("云枢快记")
        .description("从控制中心或锁屏底角一键打开云枢快速记账。")
    }
}
