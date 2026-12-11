import SwiftUI
import WidgetKit

struct QuickSpendWidget: Widget {
    let kind = "YunshuQuickSpendWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: YunshuTimelineProvider()) { entry in
            QuickSpendWidgetView(entry: entry)
                .containerBackground(for: .widget) {
                    QuickSpendBackground()
                }
        }
        .configurationDisplayName("今日速记与月度概览")
        .description("查看本月支出、可支配余额，并一键直达快捷记账。")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

private struct QuickSpendBackground: View {
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        YunshuPalette.cardBackground(for: scheme)
    }
}

struct QuickSpendWidgetView: View {
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme
    let entry: YunshuWidgetEntry

    var body: some View {
        let snap = entry.snapshot
        switch family {
        case .systemSmall:
            smallView(snap: snap)
                .widgetURL(URL(string: "yunshu://quick-add"))
        default:
            mediumView(snap: snap)
        }
    }

    private func smallView(snap: WidgetSnapshotV1) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 4) {
                Image(systemName: snap.privacyMasked ? "eye.slash.fill" : "wallet.pass.fill")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(YunshuPalette.accent)
                Text("本月已支")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(.secondary)
                Spacer()
                if snap.today.pendingCount > 0 {
                    Text("\(snap.today.pendingCount) 待核")
                        .font(.system(size: 10, weight: .semibold, design: .rounded))
                        .padding(.horizontal, 5)
                        .padding(.vertical, 2)
                        .background(YunshuPalette.warning.opacity(0.16), in: Capsule())
                        .foregroundStyle(YunshuPalette.warning)
                }
            }

            Text(snap.today.state == "empty" ? "待记账" : snap.today.monthExpenseText)
                .font(.system(size: 22, weight: .bold, design: .rounded))
                .monospacedDigit()
                .lineLimit(1)
                .minimumScaleFactor(0.72)

            Spacer(minLength: 2)

            VStack(alignment: .leading, spacing: 2) {
                Text("可支配 \(snap.today.safeToSpendText)")
                    .font(.caption2)
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                if entry.isStale {
                    Text("数据待刷新")
                        .font(.system(size: 10))
                        .foregroundStyle(YunshuPalette.warning)
                }
            }

            HStack {
                Image(systemName: "plus.circle.fill")
                    .font(.caption)
                Text("快记一笔")
                    .font(.caption2.weight(.semibold))
            }
            .foregroundStyle(YunshuPalette.accent)
        }
        .padding(2)
    }

    private func mediumView(snap: WidgetSnapshotV1) -> some View {
        let presets = Array(snap.quickPresets.prefix(3))
        return HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 5) {
                    Image(systemName: snap.privacyMasked ? "eye.slash.fill" : "wallet.pass.fill")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(YunshuPalette.accent)
                    Text("本月已支")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.secondary)
                }

                Text(snap.today.state == "empty" ? "待记账" : snap.today.monthExpenseText)
                    .font(.system(size: 24, weight: .bold, design: .rounded))
                    .monospacedDigit()
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)

                Spacer(minLength: 2)

                HStack(spacing: 6) {
                    Text("今日 \(snap.today.todayExpenseText)")
                        .font(.caption2)
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                }
                HStack(spacing: 6) {
                    Text("可支配 \(snap.today.safeToSpendText)")
                        .font(.caption2)
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    if snap.today.pendingCount > 0 {
                        Text("\(snap.today.pendingCount) 待核")
                            .font(.system(size: 10, weight: .semibold))
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1.5)
                            .background(YunshuPalette.warning.opacity(0.16), in: Capsule())
                            .foregroundStyle(YunshuPalette.warning)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            VStack(alignment: .leading, spacing: 6) {
                Text("快捷记账")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(.secondary)

                ForEach(presets) { preset in
                    if let url = URL(string: preset.deepLink) {
                        Link(destination: url) {
                            HStack(spacing: 5) {
                                Image(systemName: preset.direction == "income" ? "arrow.down.circle.fill" : "plus.circle.fill")
                                    .font(.caption2)
                                    .foregroundStyle(preset.direction == "income" ? YunshuPalette.positive : YunshuPalette.accent)
                                Text(preset.label)
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(YunshuPalette.wellBackground(for: scheme), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        }
                    }
                }
            }
            .frame(width: 118)
        }
        .padding(2)
    }
}
