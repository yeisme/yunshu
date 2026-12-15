package app.yunshu.widgets

import java.time.Duration
import java.time.OffsetDateTime
import java.time.ZoneId

data class DisplayStateInput(
    val present: Boolean = false,
    val schemaVersion: Int = 0,
    val asOfDate: String = "",
    val generatedAt: String = "",
    val staleAfterSec: Int = 3600,
    val todayState: String = "empty",
    val budgetState: String = "empty",
    val usedBp: Int = 0,
    val pace: String = "unknown",
    val pendingCount: Int = 0,
    val privacyMasked: Boolean = false,
    val syncMode: String = "local_only",
    val syncStatus: String = "idle",
    val pendingPush: Int = 0,
    val openConflicts: Int = 0,
    val now: String = ""
)

data class DisplayStateResult(
    val base: String,
    val rolledOver: Boolean,
    val aged: Boolean,
    val stale: Boolean,
    val statusSlot: String,
    val runwayTone: String,
    val masked: Boolean,
    val showPendingBadge: Boolean
)

data class AmountTierResult(val tier: String, val androidSp: Int, val webPx: Int)

object WidgetDisplayLogic {
    fun computeDisplayState(input: DisplayStateInput): DisplayStateResult {
        val valid = input.present && input.schemaVersion == 1
        val base = when {
            !valid -> "unavailable"
            input.todayState == "empty" && input.budgetState == "empty" -> "empty"
            else -> "normal"
        }
        if (!valid) return DisplayStateResult(base, false, false, false, "none", "neutral", input.privacyMasked, input.pendingCount > 0)
        val now = parse(input.now)
        val rolled = input.asOfDate.isNotEmpty() && now != null && input.asOfDate != now.atZoneSameInstant(ZoneId.of("Asia/Shanghai")).toLocalDate().toString()
        val aged = input.syncMode == "paired" && now != null && parse(input.generatedAt)?.let { Duration.between(it, now).seconds > input.staleAfterSec } == true
        val stale = rolled || aged
        val slot = when {
            input.openConflicts > 0 -> "conflict"
            input.syncStatus == "revoked" -> "revoked"
            input.syncStatus == "error" -> "sync_error"
            stale -> "stale"
            input.pendingPush > 0 || input.syncStatus == "syncing" -> "syncing"
            input.syncMode == "paired" -> "ok"
            else -> "none"
        }
        val tone = when {
            input.budgetState != "complete" -> "neutral"
            input.usedBp >= 10000 || input.pace == "over" -> "over"
            input.pace == "ahead" -> "warning"
            else -> "accent"
        }
        return DisplayStateResult(base, rolled, aged, stale, slot, tone, input.privacyMasked, input.pendingCount > 0)
    }

    fun amountTier(text: String): AmountTierResult {
        val n = text.codePointCount(0, text.length)
        return when {
            n <= 9 -> AmountTierResult("kpi", 26, 28)
            n <= 11 -> AmountTierResult("t22", 22, 22)
            n <= 13 -> AmountTierResult("t19", 19, 19)
            else -> AmountTierResult("t16", 16, 16)
        }
    }

    fun qsTileSubtitle(usedBp: Int?, pace: String, budgetState: String, privacyMasked: Boolean): String = when {
        budgetState != "complete" || usedBp == null -> "未设预算"
        else -> "预算 ${usedBp.coerceIn(0, 10000) / 100}% · ${when (pace) { "ahead" -> "快于时间"; "over" -> "已超预算"; "on_track" -> "进度良好"; else -> "进度未知" }}"
    }
    fun qsTileSubtitle(usedBp: Int?, monthElapsedBp: Int?, budgetState: String): String = if (budgetState != "complete" || usedBp == null) "快速记一笔" else "预算 ${usedBp.coerceIn(0, 10000) / 100}% · 时间 ${(monthElapsedBp ?: 0).coerceIn(0, 10000) / 100}%"

    fun lockScreenRatioText(usedBp: Int?, monthElapsedBp: Int?, pace: String, budgetState: String): String = when {
        budgetState != "complete" || usedBp == null -> "今日速记"
        else -> "预算 ${usedBp.coerceIn(0, 10000) / 100}% · 时间 ${(monthElapsedBp ?: 0).coerceIn(0, 10000) / 100}%"
    }

    fun maskedMinorFieldsAreNull(values: Map<String, Long?>): Boolean = values.filterKeys { it.endsWith("Minor") || it.endsWith("_minor") }.values.all { it == null }
    private fun parse(value: String): OffsetDateTime? = runCatching { OffsetDateTime.parse(value) }.getOrNull()
}
