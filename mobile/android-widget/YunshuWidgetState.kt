package app.yunshu.widgets

import android.content.Context
import android.content.Intent
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

data class WidgetSnapshotV1(
    val schemaVersion: Int = 1,
    val generatedAt: String = "",
    val asOfDate: String = "",
    val staleAfterSec: Int = 3600,
    val currency: String = "CNY",
    val privacyMasked: Boolean = false,
    val today: WidgetTodayCard = WidgetTodayCard(),
    val budget: WidgetBudgetCard = WidgetBudgetCard(),
    val upcomingBills: List<WidgetUpcomingItem> = emptyList(),
    val recentEntries: List<WidgetEntryItem> = emptyList(),
    val quickPresets: List<WidgetQuickPreset> = defaultQuickPresets(),
    val syncSummary: WidgetSyncSummary = WidgetSyncSummary()
    ,val contentRev: String = ""
    ,val lockScreenAmounts: Boolean = false
    ,val snapshotPresent: Boolean = true, val timezone: String = "Asia/Shanghai", val producer: String = "", val upcomingHorizonDays: Int = 14
)

data class WidgetTodayCard(
    val state: String = "empty",
    val monthExpenseMinor: Long? = null,
    val monthExpenseText: String = "—",
    val todayExpenseMinor: Long? = null,
    val todayExpenseText: String = "—",
    val safeToSpendMinor: Long? = null,
    val safeToSpendText: String = "—",
    val pendingCount: Int = 0,
    val dailyAllowanceMinor: Long? = null,
    val dailyAllowanceText: String = "—",
    val todayDeltaPct: Int? = null, val dailySafeMinor: Long? = null, val dailySafeText: String = "—", val dailySafeState: String = "unknown", val todayEntryCount: Int = 0, val excludedCount: Int = 0, val lastAccountId: String = "", val lastAccountName: String = ""
)

data class WidgetBudgetCard(
    val state: String = "empty",
    val limitMinor: Long? = null,
    val spentMinor: Long? = null,
    val usedPercent: Int = 0,
    val remainingText: String = "未设预算",
    val topCategories: List<WidgetCategoryProgress> = emptyList(),
    val usedBp: Int = 0,
    val monthElapsedBp: Int = 0,
    val pace: String = "unknown",
    val daysLeft: Int = 0,
    val dailyAllowanceMinor: Long? = null,
    val dailyAllowanceText: String = "—", val monthElapsedPct: Int = 0, val dayOfMonth: Int = 0, val daysInMonth: Int = 0, val remainingMinor: Long? = null
)

data class WidgetCategoryProgress(
    val categoryId: String,
    val name: String,
    val usedPercent: Int,
    val usedBp: Int = 0,
    val categoryTone: Int = 0,
    val spentText: String,
    val status: String
)

data class WidgetUpcomingItem(
    val id: String,
    val kind: String,
    val title: String,
    val dueDate: String,
    val daysLeft: Int,
    val amountMinor: Long?,
    val amountText: String,
    val currency: String, val deepLink: String = "", val urgency: String = ""
)

data class WidgetEntryItem(
    val entryId: String,
    val merchant: String,
    val categoryName: String,
    val direction: String,
    val amountMinor: Long?,
    val amountText: String,
    val status: String,
    val businessDate: String, val categoryId: String = "", val categoryTone: Int = 0, val occurredAt: String = ""
)

data class WidgetQuickPreset(
    val id: String,
    val label: String,
    val direction: String,
    val categoryId: String,
    val deepLink: String
    ,val accountId: String = ""
    ,val confirm: Boolean = false
    ,val tone: Int = 0
    ,val icon: String = ""
)

data class WidgetSyncSummary(
    val mode: String = "local_only",
    val status: String = "idle",
    val lastSyncedAt: String = "",
    val pendingPushCount: Int = 0,
    val openConflictsCount: Int = 0
    ,val degraded: Boolean = false
)

fun defaultQuickPresets(): List<WidgetQuickPreset> = listOf(
    WidgetQuickPreset("preset_food", "餐饮", "expense", "cat_food", "yunshu://quick-add?direction=expense&category=cat_food"),
    WidgetQuickPreset("preset_transport", "交通", "expense", "cat_transport", "yunshu://quick-add?direction=expense&category=cat_transport"),
    WidgetQuickPreset("preset_shopping", "购物", "expense", "cat_shopping", "yunshu://quick-add?direction=expense&category=cat_shopping"),
    WidgetQuickPreset("preset_income", "记收入", "income", "", "yunshu://quick-add?direction=income")
)

object YunshuWidgetState {
    fun nowShanghaiIso(): String = java.time.OffsetDateTime.now(java.time.ZoneId.of("Asia/Shanghai")).toString()
    private const val SNAPSHOT_RELATIVE_PATH = "widgets/widget_snapshot.json"

    fun load(context: Context): WidgetSnapshotV1 {
        val file = File(context.filesDir, SNAPSHOT_RELATIVE_PATH)
        if (!file.isFile) return WidgetSnapshotV1(snapshotPresent = false)
        return try {
            parse(file.readText(Charsets.UTF_8))
        } catch (_: Throwable) {
            WidgetSnapshotV1(snapshotPresent = false)
        }
    }

    fun parse(rawJson: String): WidgetSnapshotV1 {
        val root = JSONObject(rawJson)
        val privacyMasked = root.optBoolean("privacy_masked", false)
        val todayObj = root.optJSONObject("today") ?: JSONObject()
        val budgetObj = root.optJSONObject("budget") ?: JSONObject()
        val syncObj = root.optJSONObject("sync_summary") ?: JSONObject()

        val topCats = parseArray(budgetObj.optJSONArray("top_categories")) { o ->
            WidgetCategoryProgress(
                categoryId = o.optString("category_id"),
                name = o.optString("name"),
                usedPercent = o.optInt("used_percent", 0),
                usedBp = o.optInt("used_bp", o.optInt("used_percent", 0) * 100),
                categoryTone = o.optInt("category_tone", 0),
                spentText = o.optString("spent_text", "—"),
                status = o.optString("status", "ok")
            )
        }
        val bills = parseArray(root.optJSONArray("upcoming_bills")) { o ->
            WidgetUpcomingItem(
                id = o.optString("id"),
                kind = o.optString("kind", "subscription"),
                title = o.optString("title"),
                dueDate = o.optString("due_date"),
                daysLeft = o.optInt("days_left", 0),
                amountMinor = if (privacyMasked) null else o.optNullableLong("amount_minor"),
                amountText = o.optString("amount_text", "金额待定"),
                currency = o.optString("currency", "CNY"), deepLink = o.optString("deep_link", "yunshu://subscriptions"), urgency = o.optString("urgency", "")
            )
        }
        val entries = parseArray(root.optJSONArray("recent_entries")) { o ->
            WidgetEntryItem(
                entryId = o.optString("entry_id"),
                merchant = o.optString("merchant"),
                categoryName = o.optString("category_name"),
                direction = o.optString("direction", "expense"),
                amountMinor = if (privacyMasked) null else o.optNullableLong("amount_minor"),
                amountText = o.optString("amount_text", "—"),
                status = o.optString("status", "confirmed"),
                businessDate = o.optString("business_date"), categoryId = o.optString("category_id"), categoryTone = o.optInt("category_tone", 0), occurredAt = o.optString("occurred_at")
            )
        }
        val presets = parseArray(root.optJSONArray("quick_presets")) { o ->
            WidgetQuickPreset(
                id = o.optString("id"),
                label = o.optString("label"),
                direction = o.optString("direction", "expense"),
                categoryId = o.optString("category_id"),
                deepLink = o.optString("deep_link", "yunshu://quick-add")
                ,accountId = o.optString("account_id"), confirm = o.optBoolean("confirm", false), tone = o.optInt("tone", o.optInt("category_tone", 0)), icon = o.optString("icon")
            )
        }.ifEmpty { defaultQuickPresets() }

        return WidgetSnapshotV1(
            schemaVersion = root.optInt("schema_version", 1),
            generatedAt = root.optString("generated_at"),
            asOfDate = root.optString("as_of_date"),
            staleAfterSec = root.optInt("stale_after_sec", 3600),
            currency = root.optString("currency", "CNY"),
                privacyMasked = privacyMasked,
            today = WidgetTodayCard(
                state = todayObj.optString("state", "empty"),
                monthExpenseMinor = if (privacyMasked) null else todayObj.optNullableLong("month_expense_minor"),
                monthExpenseText = todayObj.optString("month_expense_text", "—"),
                todayExpenseMinor = if (privacyMasked) null else todayObj.optNullableLong("today_expense_minor"),
                todayExpenseText = todayObj.optString("today_expense_text", "—"),
                safeToSpendMinor = if (privacyMasked) null else todayObj.optNullableLong("safe_to_spend_minor"),
                safeToSpendText = todayObj.optString("safe_to_spend_text", "—"),
                pendingCount = todayObj.optInt("pending_count", 0),
                dailyAllowanceMinor = if (privacyMasked) null else todayObj.optNullableLong("daily_allowance_minor"),
                dailyAllowanceText = todayObj.optString("daily_allowance_text", "—"),
                todayDeltaPct = if (todayObj.has("today_delta_pct") && !todayObj.isNull("today_delta_pct")) todayObj.optInt("today_delta_pct") else null,
                dailySafeMinor = if (privacyMasked) null else todayObj.optNullableLong("daily_safe_minor"),
                dailySafeText = todayObj.optString("daily_safe_text", "—"),
                dailySafeState = todayObj.optString("daily_safe_state", "unknown"),
                todayEntryCount = todayObj.optInt("today_entry_count", 0),
                excludedCount = todayObj.optInt("excluded_count", 0),
                lastAccountId = todayObj.optString("last_account_id"),
                lastAccountName = todayObj.optString("last_account_name")
            ),
            budget = WidgetBudgetCard(
                state = budgetObj.optString("state", "empty"),
                limitMinor = if (privacyMasked) null else budgetObj.optNullableLong("limit_minor"),
                spentMinor = if (privacyMasked) null else budgetObj.optNullableLong("spent_minor"),
                usedPercent = budgetObj.optInt("used_percent", 0),
                remainingText = budgetObj.optString("remaining_text", "未设预算"),
                topCategories = topCats,
                usedBp = budgetObj.optInt("used_bp", budgetObj.optInt("used_percent", 0) * 100),
                monthElapsedBp = budgetObj.optInt("month_elapsed_bp", 0),
                pace = budgetObj.optString("pace", "unknown"),
                daysLeft = budgetObj.optInt("days_left", 0),
                dailyAllowanceMinor = if (privacyMasked) null else budgetObj.optNullableLong("daily_allowance_minor"),
                dailyAllowanceText = budgetObj.optString("daily_allowance_text", "—"),
                monthElapsedPct = budgetObj.optInt("month_elapsed_pct", 0),
                dayOfMonth = budgetObj.optInt("day_of_month", 0),
                daysInMonth = budgetObj.optInt("days_in_month", 0),
                remainingMinor = if (privacyMasked) null else budgetObj.optNullableLong("remaining_minor")
            ),
            upcomingBills = bills,
            recentEntries = entries,
            quickPresets = presets,
            syncSummary = WidgetSyncSummary(
                mode = syncObj.optString("mode", "local_only"),
                status = syncObj.optString("status", "idle"),
                lastSyncedAt = syncObj.optString("last_synced_at"),
                pendingPushCount = syncObj.optInt("pending_push_count", 0),
                openConflictsCount = syncObj.optInt("open_conflicts_count", 0)
                ,degraded = syncObj.optBoolean("degraded", false)
            ), contentRev = root.optString("content_rev", ""), lockScreenAmounts = root.optBoolean("lock_screen_amounts", false), snapshotPresent = true, timezone = root.optString("timezone", "Asia/Shanghai"), producer = root.optString("producer", ""), upcomingHorizonDays = root.optInt("upcoming_horizon_days", 14)
        )
    }

    fun deepLinkIntent(context: Context, uriString: String): Intent {
        return Intent(Intent.ACTION_VIEW, Uri.parse(uriString)).apply {
            `package` = context.packageName
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
    }

    private fun JSONObject.optNullableLong(key: String): Long? {
        return if (!has(key) || isNull(key)) null else optLong(key)
    }

    private fun <T> parseArray(arr: JSONArray?, mapper: (JSONObject) -> T): List<T> {
        if (arr == null || arr.length() == 0) return emptyList()
        val out = ArrayList<T>(arr.length())
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            out.add(mapper(item))
        }
        return out
    }
    fun displayInput(snapshot: WidgetSnapshotV1, now: String): DisplayStateInput = DisplayStateInput(snapshot.snapshotPresent, snapshot.schemaVersion, snapshot.asOfDate, snapshot.generatedAt, snapshot.staleAfterSec, snapshot.today.state, snapshot.budget.state, snapshot.budget.usedBp, snapshot.budget.pace, snapshot.today.pendingCount, snapshot.privacyMasked, snapshot.syncSummary.mode, snapshot.syncSummary.status, snapshot.syncSummary.pendingPushCount, snapshot.syncSummary.openConflictsCount, now)
}
