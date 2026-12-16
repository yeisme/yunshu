import Foundation

private struct LegacySnapshotCheck: Codable {
    let schemaVersion: Int
    let privacyMasked: Bool
    let today: LegacyTodayCheck
    enum CodingKeys: String, CodingKey {
        case schemaVersion = "schema_version"
        case privacyMasked = "privacy_masked"
        case today
    }
}

private struct LegacyTodayCheck: Codable {
    let state: String
    let monthExpenseMinor: Int64?
    let todayExpenseMinor: Int64?
    let safeToSpendMinor: Int64?
    let dailySafeMinor: Int64?
    enum CodingKeys: String, CodingKey {
        case state
        case monthExpenseMinor = "month_expense_minor"
        case todayExpenseMinor = "today_expense_minor"
        case safeToSpendMinor = "safe_to_spend_minor"
        case dailySafeMinor = "daily_safe_minor"
    }
}

@main
struct DisplayLogicTests {
    static func fail(_ message: String) -> Never { fputs("FAIL: \(message)\n", stderr); exit(1) }
    static func check(_ condition: @autoclosure () -> Bool, _ message: String) { if !condition() { fail(message) } }

    static func main() {
        let isoFrac = ISO8601DateFormatter()
        isoFrac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let isoPlain = ISO8601DateFormatter()
        isoPlain.formatOptions = [.withInternetDateTime]

        for v in DisplayStateVectors.all {
            let now = isoFrac.date(from: v.now) ?? isoPlain.date(from: v.now)!
            let r = resolveDisplayState(DisplayStateInput(
                present: v.present,
                schemaVersion: v.schemaVersion,
                asOfDate: v.asOfDate,
                generatedAt: v.generatedAt,
                staleAfterSec: v.staleAfterSec,
                todayState: v.todayState,
                budgetState: v.budgetState,
                usedBp: v.usedBp,
                pace: v.pace,
                pendingCount: v.pendingCount,
                privacyMasked: v.privacyMasked,
                syncMode: v.syncMode,
                syncStatus: v.syncStatus,
                pendingPush: v.pendingPush,
                openConflicts: v.openConflicts,
                now: now
            ))
            check(r.base == v.expectBase, "\(v.id) base \(r.base) != \(v.expectBase)")
            check(r.rolledOver == v.expectRolledOver, "\(v.id) rolledOver")
            check(r.aged == v.expectAged, "\(v.id) aged")
            check(r.stale == v.expectStale, "\(v.id) stale")
            check(r.statusSlot == v.expectStatusSlot, "\(v.id) status \(r.statusSlot) != \(v.expectStatusSlot)")
            check(r.runwayTone == v.expectRunwayTone, "\(v.id) tone \(r.runwayTone) != \(v.expectRunwayTone)")
            check(r.masked == v.expectMasked, "\(v.id) masked")
            check(r.showPendingBadge == v.expectPendingBadge, "\(v.id) badge")
        }

        for v in AmountTierVectors.all {
            let r = amountTier(v.text)
            check(r.codepoints == v.codepoints && r.tier == v.tier && r.androidSp == v.androidSp && r.webPx == v.webPx, "tier \(v.text)")
        }

        // Negative: lock screen lines must never leak currency symbols or amount text when disabled or masked.
        let currencySymbols = CharacterSet(charactersIn: "¥$€£")
        for v in DisplayStateVectors.all {
            let disabled = lockScreenLines(usedBp: 5400, monthElapsedBp: 4800, budgetState: v.budgetState, pendingCount: v.pendingCount, statusSlot: v.expectStatusSlot, lockScreenAmounts: false, privacyMasked: false, dailySafeText: "¥125.44")
            let masked = lockScreenLines(usedBp: 5400, monthElapsedBp: 4800, budgetState: v.budgetState, pendingCount: v.pendingCount, statusSlot: v.expectStatusSlot, lockScreenAmounts: true, privacyMasked: true, dailySafeText: "¥125.44")
            check(disabled.sensitiveAmountLine == nil, "\(v.id) disabled must not emit sensitiveAmountLine")
            check(masked.sensitiveAmountLine == nil, "\(v.id) masked must not emit sensitiveAmountLine")
            for text in [disabled.ratioText, disabled.statusText, masked.ratioText, masked.statusText] {
                check(text.unicodeScalars.allSatisfy { !currencySymbols.contains($0) }, "lock screen leaked currency in \(text)")
                check(!text.contains("125.44"), "lock screen leaked amount digits in \(text)")
            }
            if v.budgetState == "complete" {
                check(disabled.ratioText == "预算 54% · 时间 48%", "expected ratio text, got \(disabled.ratioText)")
            }
        }

        // Regression: v1 snapshot without any v2 fields must decode cleanly.
        let v1JSON = #"{"schema_version":1,"privacy_masked":false,"today":{"state":"empty"}}"#
        let decodedV1 = try? JSONDecoder().decode(LegacySnapshotCheck.self, from: Data(v1JSON.utf8))
        check(decodedV1?.schemaVersion == 1, "v1 decode")

        // Regression: masked v2 snapshot must decode all *_minor fields as nil.
        let maskedJSON = #"{"schema_version":1,"privacy_masked":true,"today":{"state":"complete"}}"#
        let decodedMasked = try? JSONDecoder().decode(LegacySnapshotCheck.self, from: Data(maskedJSON.utf8))
        check(decodedMasked != nil && decodedMasked?.today.monthExpenseMinor == nil && decodedMasked?.today.dailySafeMinor == nil, "masked minor nil check")

        // Regression: nextShanghaiMidnight returns exact next 00:00:00+08:00.
        let beforeMidnight = isoPlain.date(from: "2026-12-15T23:59:00+08:00")!
        let expectedMidnight = isoPlain.date(from: "2026-12-16T00:00:00+08:00")!
        check(nextShanghaiMidnight(after: beforeMidnight).timeIntervalSince1970 == expectedMidnight.timeIntervalSince1970, "midnight")

        print("DisplayLogicTests: \(DisplayStateVectors.all.count) display vectors, \(AmountTierVectors.all.count) amount vectors passed")
    }
}
