import Foundation

struct DisplayStateInput {
    let present: Bool
    let schemaVersion: Int
    let asOfDate: String
    let generatedAt: String
    let staleAfterSec: Int
    let todayState: String
    let budgetState: String
    let usedBp: Int
    let pace: String
    let pendingCount: Int
    let privacyMasked: Bool
    let syncMode: String
    let syncStatus: String
    let pendingPush: Int
    let openConflicts: Int
    let now: Date
}

struct DisplayStateResult: Equatable {
    let base: String
    let rolledOver: Bool
    let aged: Bool
    let stale: Bool
    let statusSlot: String
    let runwayTone: String
    let masked: Bool
    let showPendingBadge: Bool
}

private let displayISO: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f
}()
private let displayISOPlain: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime]
    return f
}()

func resolveDisplayState(_ input: DisplayStateInput) -> DisplayStateResult {
    let unavailable = DisplayStateResult(base: "unavailable", rolledOver: false, aged: false, stale: false, statusSlot: "none", runwayTone: "neutral", masked: input.privacyMasked, showPendingBadge: false)
    guard input.present, input.schemaVersion == 1,
          let generated = displayISO.date(from: input.generatedAt) ?? displayISOPlain.date(from: input.generatedAt),
          !input.asOfDate.isEmpty else { return unavailable }
    var shanghai = Calendar(identifier: .gregorian)
    shanghai.timeZone = TimeZone(identifier: "Asia/Shanghai")!
    let today = shanghai.dateComponents([.year, .month, .day], from: input.now)
    guard let asOf = ISO8601DateFormatter().date(from: input.asOfDate + "T00:00:00+08:00") else { return unavailable }
    let asOfParts = shanghai.dateComponents([.year, .month, .day], from: asOf)
    let rolled = today != asOfParts
    let aged = input.syncMode == "paired" && input.now.timeIntervalSince(generated) > TimeInterval(input.staleAfterSec)
    let stale = rolled || aged
    let status: String
    if input.openConflicts > 0 { status = "conflict" }
    else if input.syncStatus == "revoked" { status = "revoked" }
    else if input.syncStatus == "error" { status = "sync_error" }
    else if stale { status = "stale" }
    else if input.syncStatus == "syncing" || input.pendingPush > 0 { status = "syncing" }
    else if input.syncMode == "paired" { status = "ok" }
    else { status = "none" }
    let tone: String
    if input.budgetState != "complete" { tone = "neutral" }
    else if input.usedBp >= 10000 || input.pace == "over" { tone = "over" }
    else if input.pace == "ahead" { tone = "warning" }
    else { tone = "accent" }
    let base = (input.todayState == "empty" && input.budgetState == "empty") ? "empty" : "normal"
    return DisplayStateResult(base: base, rolledOver: rolled, aged: aged, stale: stale, statusSlot: status, runwayTone: tone, masked: input.privacyMasked, showPendingBadge: input.pendingCount > 0)
}

struct AmountTierResult: Equatable {
    let codepoints: Int
    let tier: String
    let androidSp: Int
    let webPx: Int
}

func amountTier(_ text: String) -> AmountTierResult {
    let n = text.unicodeScalars.count
    if n <= 9 { return AmountTierResult(codepoints: n, tier: "kpi", androidSp: 26, webPx: 28) }
    if n <= 11 { return AmountTierResult(codepoints: n, tier: "t22", androidSp: 22, webPx: 22) }
    if n <= 13 { return AmountTierResult(codepoints: n, tier: "t19", androidSp: 19, webPx: 19) }
    return AmountTierResult(codepoints: n, tier: "t16", androidSp: 16, webPx: 16)
}

struct LockScreenLines: Equatable {
    let ratioText: String
    let statusText: String
    let sensitiveAmountLine: String?
}

func lockScreenLines(usedBp: Int?, monthElapsedBp: Int?, budgetState: String, pendingCount: Int, statusSlot: String, lockScreenAmounts: Bool, privacyMasked: Bool, dailySafeText: String) -> LockScreenLines {
    let usedPct = max(0, min(100, (usedBp ?? 0) / 100))
    let elapsedPct = max(0, min(100, (monthElapsedBp ?? 0) / 100))
    let ratio = budgetState == "complete" ? "预算 \(usedPct)% · 时间 \(elapsedPct)%" : "未设预算 · 记一笔"
    let state: String
    switch statusSlot {
    case "conflict": state = "同步冲突 · 需处理"
    case "revoked": state = "设备已撤销"
    case "sync_error": state = "同步异常"
    case "stale": state = "数据待刷新"
    case "syncing": state = "同步中"
    default: state = pendingCount > 0 ? "待确认 \(pendingCount) · 同步正常" : "同步正常"
    }
    let amount = (lockScreenAmounts && !privacyMasked && budgetState == "complete" && !dailySafeText.isEmpty) ? "今日可花 \(dailySafeText)" : nil
    return LockScreenLines(ratioText: ratio, statusText: state, sensitiveAmountLine: amount)
}

func nextShanghaiMidnight(after now: Date) -> Date {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "Asia/Shanghai")!
    let start = calendar.startOfDay(for: now)
    return calendar.date(byAdding: .day, value: 1, to: start) ?? now.addingTimeInterval(86400)
}
