import SwiftUI
import WidgetKit

struct UpcomingBillsWidget: Widget {
    let kind = "YunshuUpcomingBillsWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: YunshuTimelineProvider()) { entry in
            UpcomingBillsWidgetView(entry: entry)
                .containerBackground(for: .widget) {
                    UpcomingBillsBackground()
                }
        }
        .configurationDisplayName("近期订阅与账单倒计时")
        .description("提前 14 天提醒即将续费的订阅与周期账单。")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

private struct UpcomingBillsBackground: View {
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        YunshuPalette.cardBackground(for: scheme)
    }
}

struct UpcomingBillsWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: YunshuWidgetEntry

    var body: some View {
        let bills = Array(entry.snapshot.upcomingBills.prefix(family == .systemSmall ? 2 : 3))

        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label("近期账单", systemImage: "calendar.badge.clock")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.primary)
                Spacer()
                Text("14 天内")
                    .font(.system(size: 10, weight: .medium))
                    .foregroundStyle(.secondary)
            }

            if bills.isEmpty {
                Spacer(minLength: 4)
                VStack(alignment: .leading, spacing: 4) {
                    Text("暂无到期账单")
                        .font(.caption.weight(.semibold))
                    Text("未来 14 天内无订阅或周期扣款")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 4)
            } else {
                VStack(spacing: 7) {
                    ForEach(bills) { bill in
                        let row = HStack(alignment: .center, spacing: 6) {
                            VStack(alignment: .leading, spacing: 1) {
                                Text(bill.title)
                                    .font(.caption.weight(.semibold))
                                    .lineLimit(1)
                                Text(bill.daysLeft == 0 ? "今日到期" : "\(bill.daysLeft) 天后 · \(bill.dueDate)")
                                    .font(.system(size: 10))
                                    .monospacedDigit()
                                    .foregroundStyle(bill.daysLeft <= 2 ? YunshuPalette.warning : .secondary)
                                    .lineLimit(1)
                            }
                            Spacer(minLength: 4)
                            Text(bill.amountText)
                                .font(.caption.weight(.bold))
                                .monospacedDigit()
                                .lineLimit(1)
                        }
                        if let deepLink = bill.deepLink, let url = URL(string: deepLink) { Link(destination: url) { row } } else { row }
                    }
                }
                Spacer(minLength: 0)
            }
        }
        .padding(2)
        .widgetURL(URL(string: "yunshu://subscriptions"))
    }
}
