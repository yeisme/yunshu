package app.yunshu.widgets

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.ui.graphics.Color
import androidx.glance.color.ColorProvider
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
)

data class WidgetTodayCard(
    val state: String = "empty",
    val monthExpenseMinor: Long? = null,
    val monthExpenseText: String = "—",
    val todayExpenseMinor: Long? = null,
    val todayExpenseText: String = "—",
    val safeToSpendMinor: Long? = null,
    val safeToSpendText: String = "—",
    val pendingCount: Int = 0
)

data class WidgetBudgetCard(
    val state: String = "empty",
    val limitMinor: Long? = null,
    val spentMinor: Long? = null,
    val usedPercent: Int = 0,
    val remainingText: String = "未设预算",
    val topCategories: List<WidgetCategoryProgress> = emptyList()
)

data class WidgetCategoryProgress(
    val categoryId: String,
    val name: String,
    val usedPercent: Int,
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
    val currency: String
)

data class WidgetEntryItem(
    val entryId: String,
    val merchant: String,
    val categoryName: String,
    val direction: String,
    val amountMinor: Long?,
    val amountText: String,
    val status: String,
    val businessDate: String
)

data class WidgetQuickPreset(
    val id: String,
    val label: String,
    val direction: String,
    val categoryId: String,
    val deepLink: String
)

data class WidgetSyncSummary(
    val mode: String = "local_only",
    val status: String = "idle",
    val lastSyncedAt: String = "",
    val pendingPushCount: Int = 0,
    val openConflictsCount: Int = 0
)

fun defaultQuickPresets(): List<WidgetQuickPreset> = listOf(
    WidgetQuickPreset("preset_food", "餐饮", "expense", "cat_food", "yunshu://quick-add?direction=expense&category=cat_food"),
    WidgetQuickPreset("preset_transport", "交通", "expense", "cat_transport", "yunshu://quick-add?direction=expense&category=cat_transport"),
    WidgetQuickPreset("preset_shopping", "购物", "expense", "cat_shopping", "yunshu://quick-add?direction=expense&category=cat_shopping"),
    WidgetQuickPreset("preset_income", "记收入", "income", "", "yunshu://quick-add?direction=income")
)

object YunshuWidgetState {
    private const val SNAPSHOT_RELATIVE_PATH = "widgets/widget_snapshot.json"

    fun load(context: Context): WidgetSnapshotV1 {
        val file = File(context.filesDir, SNAPSHOT_RELATIVE_PATH)
        if (!file.isFile) return WidgetSnapshotV1()
        return try {
            parse(file.readText(Charsets.UTF_8))
        } catch (_: Throwable) {
            WidgetSnapshotV1()
        }
    }

    fun parse(rawJson: String): WidgetSnapshotV1 {
        val root = JSONObject(rawJson)
        val todayObj = root.optJSONObject("today") ?: JSONObject()
        val budgetObj = root.optJSONObject("budget") ?: JSONObject()
        val syncObj = root.optJSONObject("sync_summary") ?: JSONObject()

        val topCats = parseArray(budgetObj.optJSONArray("top_categories")) { o ->
            WidgetCategoryProgress(
                categoryId = o.optString("category_id"),
                name = o.optString("name"),
                usedPercent = o.optInt("used_percent", 0),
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
                amountMinor = o.optNullableLong("amount_minor"),
                amountText = o.optString("amount_text", "金额待定"),
                currency = o.optString("currency", "CNY")
            )
        }
        val entries = parseArray(root.optJSONArray("recent_entries")) { o ->
            WidgetEntryItem(
                entryId = o.optString("entry_id"),
                merchant = o.optString("merchant"),
                categoryName = o.optString("category_name"),
                direction = o.optString("direction", "expense"),
                amountMinor = o.optNullableLong("amount_minor"),
                amountText = o.optString("amount_text", "—"),
                status = o.optString("status", "confirmed"),
                businessDate = o.optString("business_date")
            )
        }
        val presets = parseArray(root.optJSONArray("quick_presets")) { o ->
            WidgetQuickPreset(
                id = o.optString("id"),
                label = o.optString("label"),
                direction = o.optString("direction", "expense"),
                categoryId = o.optString("category_id"),
                deepLink = o.optString("deep_link", "yunshu://quick-add")
            )
        }.ifEmpty { defaultQuickPresets() }

        return WidgetSnapshotV1(
            schemaVersion = root.optInt("schema_version", 1),
            generatedAt = root.optString("generated_at"),
            asOfDate = root.optString("as_of_date"),
            staleAfterSec = root.optInt("stale_after_sec", 3600),
            currency = root.optString("currency", "CNY"),
            privacyMasked = root.optBoolean("privacy_masked", false),
            today = WidgetTodayCard(
                state = todayObj.optString("state", "empty"),
                monthExpenseMinor = todayObj.optNullableLong("month_expense_minor"),
                monthExpenseText = todayObj.optString("month_expense_text", "—"),
                todayExpenseMinor = todayObj.optNullableLong("today_expense_minor"),
                todayExpenseText = todayObj.optString("today_expense_text", "—"),
                safeToSpendMinor = todayObj.optNullableLong("safe_to_spend_minor"),
                safeToSpendText = todayObj.optString("safe_to_spend_text", "—"),
                pendingCount = todayObj.optInt("pending_count", 0)
            ),
            budget = WidgetBudgetCard(
                state = budgetObj.optString("state", "empty"),
                limitMinor = budgetObj.optNullableLong("limit_minor"),
                spentMinor = budgetObj.optNullableLong("spent_minor"),
                usedPercent = budgetObj.optInt("used_percent", 0),
                remainingText = budgetObj.optString("remaining_text", "未设预算"),
                topCategories = topCats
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
            )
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
}

object YunshuGlanceColors {
    val surface = ColorProvider(day = Color(0xFFFAFBFD), night = Color(0xFF1C1E24))
    val well = ColorProvider(day = Color(0xFFF0F3F8), night = Color(0xFF282B33))
    val primaryText = ColorProvider(day = Color(0xFF111827), night = Color(0xFFF3F4F6))
    val secondaryText = ColorProvider(day = Color(0xFF6B7280), night = Color(0xFF9CA3AF))
    val accent = ColorProvider(day = Color(0xFF1E70EB), night = Color(0xFF5A9BFF))
    val positive = ColorProvider(day = Color(0xFF1E9E6B), night = Color(0xFF34D399))
    val warning = ColorProvider(day = Color(0xFFD98A1A), night = Color(0xFFFBBF24))
    val negative = ColorProvider(day = Color(0xFFD64040), night = Color(0xFFF87171))

    fun progressTint(percent: Int) = when {
        percent >= 100 -> negative
        percent >= 80 -> warning
        else -> accent
    }
}
