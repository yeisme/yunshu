import Foundation

private struct LegacySnapshot: Codable { let schemaVersion: Int; enum CodingKeys: String, CodingKey { case schemaVersion = "schema_version" } }

@main
struct DisplayLogicTests {
    static func fail(_ message: String) -> Never { fputs("FAIL: \(message)\n", stderr); exit(1) }
    static func check(_ condition: @autoclosure () -> Bool, _ message: String) { if !condition() { fail(message) } }
    static func main() {
        for v in DisplayStateVectors.all {
            let f = ISO8601DateFormatter()
            f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            let now = f.date(from: v.now) ?? ISO8601DateFormatter().date(from: v.now)!
            let r = resolveDisplayState(DisplayStateInput(present: v.present, schemaVersion: v.schemaVersion, asOfDate: v.asOfDate, generatedAt: v.generatedAt, staleAfterSec: v.staleAfterSec, todayState: v.todayState, budgetState: v.budgetState, usedBp: v.usedBp, pace: v.pace, pendingCount: v.pendingCount, privacyMasked: v.privacyMasked, syncMode: v.syncMode, syncStatus: v.syncStatus, pendingPush: v.pendingPush, openConflicts: v.openConflicts, now: now))
            check(r.base == v.expectBase, "\(v.id) base \(r.base) != \(v.expectBase)")
            check(r.rolledOver == v.expectRolledOver, "\(v.id) rolledOver")
            check(r.aged == v.expectAged, "\(v.id) aged")
            check(r.stale == v.expectStale, "\(v.id) stale")
            check(r.statusSlot == v.expectStatusSlot, "\(v.id) status \(r.statusSlot) != \(v.expectStatusSlot)")
            check(r.runwayTone == v.expectRunwayTone, "\(v.id) tone")
            check(r.masked == v.expectMasked, "\(v.id) masked")
            check(r.showPendingBadge == v.expectPendingBadge, "\(v.id) badge")
        }
        for v in AmountTierVectors.all {
            let r = amountTier(v.text)
            check(r.codepoints == v.codepoints && r.tier == v.tier && r.androidSp == v.androidSp && r.webPx == v.webPx, "tier \(v.text)")
        }
        let symbols = CharacterSet(charactersIn: "¥$€£0123456789")
        for v in DisplayStateVectors.all {
            let a = lockScreenLines(usedBp: 5000, monthElapsedBp: 4000, budgetState: v.budgetState, pendingCount: v.pendingCount, statusSlot: v.expectStatusSlot, lockScreenAmounts: false, privacyMasked: false, dailySafeText: "¥125.44")
            let b = lockScreenLines(usedBp: 5000, monthElapsedBp: 4000, budgetState: v.budgetState, pendingCount: v.pendingCount, statusSlot: v.expectStatusSlot, lockScreenAmounts: true, privacyMasked: true, dailySafeText: "¥125.44")
            for text in [a.ratioText, a.statusText, a.sensitiveAmountLine ?? "", b.ratioText, b.statusText, b.sensitiveAmountLine ?? ""] { check(text.unicodeScalars.allSatisfy { !symbols.contains($0) }, "lock screen leaked amount in \(text)") }
        }
        let old = "{\"schema_version\":1,\"generated_at\":\"2026-12-15T10:00:00+08:00\",\"as_of_date\":\"2026-12-15\",\"stale_after_sec\":3600,\"currency\":\"CNY\",\"privacy_masked\":false,\"today\":{\"state\":\"empty\",\"month_expense_text\":\"—\",\"today_expense_text\":\"—\",\"safe_to_spend_text\":\"—\",\"pending_count\":0},\"budget\":{\"state\":\"empty\",\"used_percent\":0,\"remaining_text\":\"未设预算\",\"top_categories\":[]},\"upcoming_bills\":[],\"recent_entries\":[],\"quick_presets\":[],\"sync_summary\":{\"mode\":\"local_only\",\"status\":\"idle\",\"last_synced_at\":\"\",\"pending_push_count\":0,\"open_conflicts_count\":0}}"
        check((try? JSONDecoder().decode(LegacySnapshot.self, from: Data(old.utf8))) != nil, "v1 decode")
        check(nextShanghaiMidnight(after: ISO8601DateFormatter().date(from: "2026-12-15T23:59:00+08:00")!).timeIntervalSince1970 == ISO8601DateFormatter().date(from: "2026-12-16T00:00:00+08:00")!.timeIntervalSince1970, "midnight")
        print("DisplayLogicTests: \(DisplayStateVectors.all.count) display vectors, \(AmountTierVectors.all.count) amount vectors passed")
    }
}
