import AppIntents
import Foundation
import WidgetKit

/// Opens Yunshu directly on the quick-entry sheet (supports Siri, Shortcuts, Control Center & Action Button).
struct QuickAddAppIntent: AppIntent {
    static var title: LocalizedStringResource = "用云枢记一笔"
    static var description = IntentDescription("快速打开云枢记账抽屉，支持指定收支方向与分类。")
    static var openAppWhenRun: Bool = true

    @Parameter(title: "方向", default: "expense")
    var direction: String

    @Parameter(title: "分类 ID")
    var categoryId: String?

    @Parameter(title: "金额或描述")
    var note: String?

    init() {
        self.direction = "expense"
    }

    init(direction: String = "expense", categoryId: String? = nil, note: String? = nil) {
        self.direction = direction
        self.categoryId = categoryId
        self.note = note
    }

    @MainActor
    func perform() async throws -> some IntentResult & OpensIntent {
        var components = URLComponents()
        components.scheme = "yunshu"
        components.host = "quick-add"
        var items: [URLQueryItem] = [
            URLQueryItem(name: "direction", value: direction.isEmpty ? "expense" : direction)
        ]
        if let cat = categoryId, !cat.isEmpty {
            items.append(URLQueryItem(name: "category", value: cat))
        }
        if let text = note, !text.isEmpty {
            items.append(URLQueryItem(name: "note", value: text))
        }
        components.queryItems = items
        let targetURL = components.url ?? URL(string: "yunshu://quick-add")!
        return .result(opensIntent: OpenURLIntent(targetURL))
    }
}

/// Refreshes all Yunshu WidgetKit timelines on demand from Shortcuts automations.
struct RefreshWidgetsIntent: AppIntent {
    static var title: LocalizedStringResource = "刷新云枢桌面组件"
    static var description = IntentDescription("从共享 App Group 重新读取 widget_snapshot.json 并刷新小组件。")
    static var openAppWhenRun: Bool = false

    func perform() async throws -> some IntentResult {
        WidgetCenter.shared.reloadAllTimelines()
        return .result()
    }
}

/// Registers built-in Siri phrases ("用云枢记一笔") without manual Shortcuts setup.
struct YunshuAppShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: QuickAddAppIntent(),
            phrases: [
                "用 \(.applicationName) 记一笔",
                "\(.applicationName) 快速记账",
                "打开 \(.applicationName) 快记"
            ],
            shortTitle: "用云枢记一笔",
            systemImageName: "plus.circle.fill"
        )
    }
}
