import SwiftUI
import WidgetKit

struct BudgetRunwayWidget: Widget {
    let kind = "YunshuBudgetRunwayWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: YunshuTimelineProvider()) { entry in
            BudgetRunwayWidgetView(entry: entry)
                .containerBackground(for: .widget) {
                    BudgetRunwayBackground()
                }
        }
        .configurationDisplayName("预算与现金流跑道")
        .description("实时追踪总预算进度、Top 3 分类消耗与最近流水。")
        .supportedFamilies([.systemMedium, .systemLarge])
    }
}

private struct BudgetRunwayBackground: View {
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        YunshuPalette.cardBackground(for: scheme)
    }
}

struct BudgetRunwayWidgetView: View {
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme
    let entry: YunshuWidgetEntry

    var body: some View {
        let snap = entry.snapshot
        let budget = snap.budget
        let display = snap.displayState(referenceDate: entry.date)
        let tint: Color = {
            switch display.runwayTone {
            case "over": return YunshuPalette.negative
            case "warning": return YunshuPalette.warningText
            case "accent": return YunshuPalette.accentText
            default: return YunshuPalette.ink2
            }
        }()

        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("预算跑道", systemImage: "chart.bar.doc.horizontal")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.primary)
                Spacer()
                Text(budget.state == "empty" ? "未设预算" : "已用 \(budget.usedPercent)%")
                    .font(.caption.weight(.bold))
                    .monospacedDigit()
                    .foregroundStyle(budget.state == "empty" ? .secondary : tint)
            }

            VStack(alignment: .leading, spacing: 4) {
                YunshuRunwayView(
                    usedBp: budget.usedBp ?? budget.usedPercent * 100,
                    monthElapsedBp: budget.monthElapsedBp ?? 0,
                    height: family == .systemLarge ? 10 : 8,
                    tone: display.runwayTone,
                    empty: budget.state != "complete",
                    masked: display.masked
                )

                HStack {
                    Text(budget.remainingText)
                        .font(.caption2.weight(.medium))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                    Spacer()
                    if let dailySafe = snap.today.dailySafeText, !dailySafe.isEmpty, dailySafe != "—" {
                        Text("今日可花 \(dailySafe)")
                            .font(.caption2.weight(.medium))
                            .monospacedDigit()
                            .foregroundStyle(YunshuPalette.ink)
                    }
                    if snap.privacyMasked {
                        Image(systemName: "lock.fill")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                }
                if let excluded = snap.today.excludedCount, excluded > 0 {
                    Text("另有 \(excluded) 笔外币未计入")
                        .font(.system(size: 11))
                        .foregroundStyle(YunshuPalette.ink2)
                }
            }

            if !budget.topCategories.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(budget.topCategories.prefix(3))) { cat in
                        HStack(spacing: 8) {
                            Text(cat.name)
                                .font(.caption2.weight(.medium))
                                .lineLimit(1)
                                .frame(width: 56, alignment: .leading)
                            GeometryReader { geo in
                                let pct = max(0, min(100, cat.usedPercent))
                                ZStack(alignment: .leading) {
                                    Capsule().fill(YunshuPalette.wellBackground(for: scheme))
                                    Capsule()
                                        .fill(YunshuPalette.progressTint(percent: cat.usedPercent))
                                        .frame(width: geo.size.width * CGFloat(pct) / 100.0)
                                }
                            }
                            .frame(height: 5)
                            Text("\(cat.spentText) · \(cat.usedPercent)%")
                                .font(.system(size: 10))
                                .monospacedDigit()
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                    }
                }
            } else {
                Text("在云枢「预算」页面配置分类预算后将展示 Top 3 进度。")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }

            if family == .systemLarge {
                Divider()
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("最近流水")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.secondary)
                        Spacer()
                        if let quickAddURL = URL(string: "yunshu://quick-add") {
                            Link(destination: quickAddURL) {
                                Label("快记", systemImage: "plus")
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(YunshuPalette.accent)
                            }
                        }
                    }

                    if snap.recentEntries.isEmpty {
                        Text("暂无近期流水记录")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                            .padding(.vertical, 6)
                    } else {
                        ForEach(Array(snap.recentEntries.prefix(3))) { item in
                            HStack(spacing: 8) {
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(item.merchant)
                                        .font(.caption.weight(.medium))
                                        .lineLimit(1)
                                    Text("\(item.categoryName) · \(item.businessDate)")
                                        .font(.system(size: 10))
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                                Spacer()
                                Text(item.amountText)
                                    .font(.caption.weight(.semibold))
                                    .monospacedDigit()
                                    .foregroundStyle(item.direction == "income" ? YunshuPalette.positive : .primary)
                            }
                        }
                    }
                }
            }
            Spacer(minLength: 0)
        }
        .padding(2)
        .widgetURL(URL(string: "yunshu://budgets"))
    }
}
