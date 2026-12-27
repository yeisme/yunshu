import SwiftUI
import WidgetKit

@main
struct YunshuWidgetBundle: WidgetBundle {
    var body: some Widget {
        QuickSpendWidget()
        QuickCapsuleWidget()
        BudgetRunwayWidget()
        UpcomingBillsWidget()
        LockScreenSummaryWidget()
        if #available(iOS 18.0, *) {
            QuickAddControlWidget()
        }
    }
}
