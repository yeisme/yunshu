import Foundation
import SwiftUI
import WidgetKit

// MARK: - Shared WidgetSnapshotV1 Contract (CONTRACT.md §3)

struct WidgetSnapshotV1: Codable, Sendable {
    let schemaVersion: Int
    let generatedAt: String
    let asOfDate: String
    let staleAfterSec: Int
    let currency: String
    let privacyMasked: Bool
    let today: WidgetTodayCard
    let budget: WidgetBudgetCard
    let upcomingBills: [WidgetUpcomingItem]
    let recentEntries: [WidgetEntryItem]
    let quickPresets: [WidgetQuickPreset]
    let syncSummary: WidgetSyncSummary

    enum CodingKeys: String, CodingKey {
        case schemaVersion = "schema_version"
        case generatedAt = "generated_at"
        case asOfDate = "as_of_date"
        case staleAfterSec = "stale_after_sec"
        case currency
        case privacyMasked = "privacy_masked"
        case today
        case budget
        case upcomingBills = "upcoming_bills"
        case recentEntries = "recent_entries"
        case quickPresets = "quick_presets"
        case syncSummary = "sync_summary"
    }

    var generatedDate: Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = formatter.date(from: generatedAt) {
            return d
        }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: generatedAt)
    }

    func isStale(referenceDate: Date = Date()) -> Bool {
        guard let gen = generatedDate else { return false }
        let threshold = TimeInterval(max(60, staleAfterSec))
        return referenceDate.timeIntervalSince(gen) > threshold
    }

    static let emptyPlaceholder = WidgetSnapshotV1(
        schemaVersion: 1,
        generatedAt: "",
        asOfDate: "",
        staleAfterSec: 3600,
        currency: "CNY",
        privacyMasked: false,
        today: WidgetTodayCard(
            state: "empty",
            monthExpenseMinor: nil,
            monthExpenseText: "—",
            todayExpenseMinor: nil,
            todayExpenseText: "—",
            safeToSpendMinor: nil,
            safeToSpendText: "—",
            pendingCount: 0
        ),
        budget: WidgetBudgetCard(
            state: "empty",
            limitMinor: nil,
            spentMinor: nil,
            usedPercent: 0,
            remainingText: "未设预算",
            topCategories: []
        ),
        upcomingBills: [],
        recentEntries: [],
        quickPresets: [
            WidgetQuickPreset(id: "preset_food", label: "餐饮", direction: "expense", categoryId: "cat_food", deepLink: "yunshu://quick-add?direction=expense&category=cat_food"),
            WidgetQuickPreset(id: "preset_transport", label: "交通", direction: "expense", categoryId: "cat_transport", deepLink: "yunshu://quick-add?direction=expense&category=cat_transport"),
            WidgetQuickPreset(id: "preset_shopping", label: "购物", direction: "expense", categoryId: "cat_shopping", deepLink: "yunshu://quick-add?direction=expense&category=cat_shopping"),
            WidgetQuickPreset(id: "preset_income", label: "记收入", direction: "income", categoryId: "", deepLink: "yunshu://quick-add?direction=income")
        ],
        syncSummary: WidgetSyncSummary(
            mode: "local_only",
            status: "idle",
            lastSyncedAt: "",
            pendingPushCount: 0,
            openConflictsCount: 0
        )
    )
}

struct WidgetTodayCard: Codable, Sendable {
    let state: String
    let monthExpenseMinor: Int64?
    let monthExpenseText: String
    let todayExpenseMinor: Int64?
    let todayExpenseText: String
    let safeToSpendMinor: Int64?
    let safeToSpendText: String
    let pendingCount: Int

    enum CodingKeys: String, CodingKey {
        case state
        case monthExpenseMinor = "month_expense_minor"
        case monthExpenseText = "month_expense_text"
        case todayExpenseMinor = "today_expense_minor"
        case todayExpenseText = "today_expense_text"
        case safeToSpendMinor = "safe_to_spend_minor"
        case safeToSpendText = "safe_to_spend_text"
        case pendingCount = "pending_count"
    }
}

struct WidgetBudgetCard: Codable, Sendable {
    let state: String
    let limitMinor: Int64?
    let spentMinor: Int64?
    let usedPercent: Int
    let remainingText: String
    let topCategories: [WidgetCategoryProgress]

    enum CodingKeys: String, CodingKey {
        case state
        case limitMinor = "limit_minor"
        case spentMinor = "spent_minor"
        case usedPercent = "used_percent"
        case remainingText = "remaining_text"
        case topCategories = "top_categories"
    }
}

struct WidgetCategoryProgress: Codable, Identifiable, Sendable {
    let categoryId: String
    let name: String
    let usedPercent: Int
    let spentText: String
    let status: String

    var id: String { categoryId }

    enum CodingKeys: String, CodingKey {
        case categoryId = "category_id"
        case name
        case usedPercent = "used_percent"
        case spentText = "spent_text"
        case status
    }
}

struct WidgetUpcomingItem: Codable, Identifiable, Sendable {
    let id: String
    let kind: String
    let title: String
    let dueDate: String
    let daysLeft: Int
    let amountMinor: Int64?
    let amountText: String
    let currency: String

    enum CodingKeys: String, CodingKey {
        case id
        case kind
        case title
        case dueDate = "due_date"
        case daysLeft = "days_left"
        case amountMinor = "amount_minor"
        case amountText = "amount_text"
        case currency
    }
}

struct WidgetEntryItem: Codable, Identifiable, Sendable {
    let entryId: String
    let merchant: String
    let categoryName: String
    let direction: String
    let amountMinor: Int64?
    let amountText: String
    let status: String
    let businessDate: String

    var id: String { entryId }

    enum CodingKeys: String, CodingKey {
        case entryId = "entry_id"
        case merchant
        case categoryName = "category_name"
        case direction
        case amountMinor = "amount_minor"
        case amountText = "amount_text"
        case status
        case businessDate = "business_date"
    }
}

struct WidgetQuickPreset: Codable, Identifiable, Sendable {
    let id: String
    let label: String
    let direction: String
    let categoryId: String
    let deepLink: String

    enum CodingKeys: String, CodingKey {
        case id
        case label
        case direction
        case categoryId = "category_id"
        case deepLink = "deep_link"
    }
}

struct WidgetSyncSummary: Codable, Sendable {
    let mode: String
    let status: String
    let lastSyncedAt: String
    let pendingPushCount: Int
    let openConflictsCount: Int

    enum CodingKeys: String, CodingKey {
        case mode
        case status
        case lastSyncedAt = "last_synced_at"
        case pendingPushCount = "pending_push_count"
        case openConflictsCount = "open_conflicts_count"
    }
}

// MARK: - App Group Snapshot Loader

enum YunshuSnapshotLoader {
    static let candidateAppGroups = [
        "group.app.yunshu.mobile",
        "group.app.yunshu.desktop"
    ]

    static func load() -> WidgetSnapshotV1 {
        let fm = FileManager.default
        for groupID in candidateAppGroups {
            guard let dir = fm.containerURL(forSecurityApplicationGroupIdentifier: groupID) else {
                continue
            }
            let url = dir.appendingPathComponent("widget_snapshot.json")
            guard let data = try? Data(contentsOf: url),
                  let snap = try? JSONDecoder().decode(WidgetSnapshotV1.self, from: data),
                  snap.schemaVersion == 1 else {
                continue
            }
            return snap
        }
        return .emptyPlaceholder
    }
}

// MARK: - Shared Timeline Entry & Provider

struct YunshuWidgetEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshotV1
    let isStale: Bool
}

struct YunshuTimelineProvider: TimelineProvider {
    func placeholder(in context: Context) -> YunshuWidgetEntry {
        YunshuWidgetEntry(date: Date(), snapshot: .emptyPlaceholder, isStale: false)
    }

    func getSnapshot(in context: Context, completion: @escaping (YunshuWidgetEntry) -> Void) {
        let now = Date()
        let snap = YunshuSnapshotLoader.load()
        completion(YunshuWidgetEntry(date: now, snapshot: snap, isStale: snap.isStale(referenceDate: now)))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<YunshuWidgetEntry>) -> Void) {
        let now = Date()
        let snap = YunshuSnapshotLoader.load()
        let entry = YunshuWidgetEntry(date: now, snapshot: snap, isStale: snap.isStale(referenceDate: now))
        let nextRefresh = Calendar.current.date(byAdding: .minute, value: 30, to: now) ?? now.addingTimeInterval(1800)
        completion(Timeline(entries: [entry], policy: .after(nextRefresh)))
    }
}

// MARK: - Apple Spatial Calm Theme Palette (Light & Dark)

enum YunshuPalette {
    static let surface = Color("WidgetSurface", bundle: nil)
    static let accent = Color(red: 0.12, green: 0.44, blue: 0.92)
    static let positive = Color(red: 0.13, green: 0.64, blue: 0.43)
    static let warning = Color(red: 0.88, green: 0.56, blue: 0.11)
    static let negative = Color(red: 0.84, green: 0.26, blue: 0.26)

    static func progressTint(percent: Int) -> Color {
        if percent >= 100 { return negative }
        if percent >= 80 { return warning }
        return accent
    }

    static func cardBackground(for scheme: ColorScheme) -> Color {
        scheme == .dark
            ? Color(red: 0.11, green: 0.12, blue: 0.14)
            : Color(red: 0.98, green: 0.985, blue: 0.995)
    }

    static func wellBackground(for scheme: ColorScheme) -> Color {
        scheme == .dark
            ? Color.white.opacity(0.07)
            : Color.black.opacity(0.04)
    }
}
