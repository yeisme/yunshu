package app.yunshu.widgets.test

import app.yunshu.widgets.*
import app.yunshu.widgets.logic.*
import kotlin.system.exitProcess

fun main() {
    fun fail(message: String): Nothing { println("FAIL: $message"); exitProcess(1) }
    DisplayStateVectors.all.forEach { v ->
        val r = WidgetDisplayLogic.computeDisplayState(DisplayStateInput(v.present, v.schemaVersion, v.asOfDate, v.generatedAt, v.staleAfterSec, v.todayState, v.budgetState, v.usedBp, v.pace, v.pendingCount, v.privacyMasked, v.syncMode, v.syncStatus, v.pendingPush, v.openConflicts, v.now))
        val actual = listOf(r.base, r.rolledOver, r.aged, r.stale, r.statusSlot, r.runwayTone, r.masked, r.showPendingBadge)
        val expected = listOf(v.expectBase, v.expectRolledOver, v.expectAged, v.expectStale, v.expectStatusSlot, v.expectRunwayTone, v.expectMasked, v.expectPendingBadge)
        if (actual != expected) fail("${v.id}: expected=$expected actual=$actual")
        listOf(WidgetDisplayLogic.qsTileSubtitle(v.usedBp, v.pace, v.budgetState, v.privacyMasked), WidgetDisplayLogic.lockScreenRatioText(v.usedBp, 4838, v.pace, v.budgetState)).forEach { text ->
            if (Regex("[¥\\$€£]|\\d+\\.\\d+").containsMatchIn(text)) fail("money leaked in ${v.id}: $text")
        }
    }
    AmountTierVectors.all.forEach { v ->
        val r = WidgetDisplayLogic.amountTier(v.text)
        if (r != AmountTierResult(v.tier, v.androidSp, v.webPx)) fail("tier ${v.text}: $r")
    }
    if (!WidgetDisplayLogic.maskedMinorFieldsAreNull(mapOf("monthExpenseMinor" to null, "spentMinor" to null, "amountMinor" to null))) fail("masked null check")
    println("DisplayLogicTest OK: ${DisplayStateVectors.all.size} states, ${AmountTierVectors.all.size} tiers")
}
