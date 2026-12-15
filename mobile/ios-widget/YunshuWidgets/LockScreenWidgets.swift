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
        let elapsed = Double(max(0, min(10000, snap.budget.monthElapsedBp ?? 0))) / 10000.0
        let lines = lockScreenLines(usedBp: snap.budget.usedBp, monthElapsedBp: snap.budget.monthElapsedBp, budgetState: snap.budget.state, pendingCount: snap.today.pendingCount, statusSlot: entry.isStale ? "stale" : "none", lockScreenAmounts: snap.lockScreenAmounts ?? false, privacyMasked: snap.privacyMasked, dailySafeText: snap.today.dailySafeText ?? snap.today.safeToSpendText)

        switch family {
        case .accessoryCircular:
            ZStack { Circle().stroke(.secondary.opacity(0.3), lineWidth: 4); Circle().trim(from: 0, to: pct).stroke(.tint, style: StrokeStyle(lineWidth: 4, lineCap: .round)).rotationEffect(.degrees(-90)); Text(snap.budget.state == "complete" ? "\(snap.budget.usedPercent)%" : "—").font(.caption2).monospacedDigit() }.widgetAccentable().widgetURL(URL(string: "yunshu://quick-add?source=lock"))

        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 3) {
                Text(snap.budget.state == "complete" ? "预算 \(snap.budget.usedPercent)% · 时间 \(Int(elapsed * 100))%" : "未设预算 · 记一笔").font(.caption.weight(.semibold)).monospacedDigit().lineLimit(1)
                GeometryReader { geo in ZStack(alignment: .leading) { Capsule().fill(.secondary.opacity(0.25)); Capsule().fill(.tint).frame(width: geo.size.width * pct); Rectangle().fill(.primary).frame(width: 2, height: 12).offset(x: geo.size.width * elapsed) } }.frame(height: 6).widgetAccentable()
                if let amount = lines.sensitiveAmountLine { Text(amount).font(.caption2).privacySensitive() }
                Text(lines.statusText)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .widgetURL(URL(string: "yunshu://quick-add?source=lock"))

        case .accessoryInline:
            Text("云枢 预算 \(snap.budget.state == "complete" ? "\(snap.budget.usedPercent)%" : "—")｜时间 \(Int(elapsed * 100))%").monospacedDigit().widgetURL(URL(string: "yunshu://quick-add?source=lock"))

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
