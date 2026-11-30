package main

// IconSemantic is the cross-surface vocabulary shared by native and webview.
// The native shell resolves these keys to local monochrome vector paths.
type IconSemantic string

const (
	IconBrandUnknown IconSemantic = "brand.unknown"

	IconStatusComplete IconSemantic = "status.complete"
	IconStatusEmpty    IconSemantic = "status.empty"
	IconStatusPartial  IconSemantic = "status.partial"
	IconStatusError    IconSemantic = "status.error"

	IconCategoryHousing       IconSemantic = "cat.housing"
	IconCategoryFood          IconSemantic = "cat.food"
	IconCategoryTransport     IconSemantic = "cat.transport"
	IconCategorySubscription  IconSemantic = "cat.subscription"
	IconCategoryCloud         IconSemantic = "cat.cloud"
	IconCategorySoftware      IconSemantic = "cat.software"
	IconCategoryShopping      IconSemantic = "cat.shopping"
	IconCategoryHealth        IconSemantic = "cat.health"
	IconCategoryFamily        IconSemantic = "cat.family"
	IconCategoryTravel        IconSemantic = "cat.travel"
	IconCategoryEducation     IconSemantic = "cat.education"
	IconCategoryOther         IconSemantic = "cat.other"
	IconCategoryUncategorized IconSemantic = "cat.uncategorized"

	IconSourceCSV     IconSemantic = "source.csv"
	IconSourceBank    IconSemantic = "source.bank"
	IconSourceWallet  IconSemantic = "source.wallet"
	IconSourceManual  IconSemantic = "source.manual"
	IconSourceImport  IconSemantic = "source.import"
	IconSourceUnknown IconSemantic = "source.unknown"

	IconActionSearch    IconSemantic = "action.search"
	IconActionRefresh   IconSemantic = "action.refresh"
	IconActionCSVImport IconSemantic = "action.csv_import"
	IconActionCSVExport IconSemantic = "action.csv_export"
	IconActionClassify  IconSemantic = "action.classify"
	IconActionConfirm   IconSemantic = "action.confirm"
	IconActionRetry     IconSemantic = "action.retry"
	IconActionClose     IconSemantic = "action.close"
	IconActionMore      IconSemantic = "action.more"
	IconActionAdd       IconSemantic = "action.add"
	IconActionUndo      IconSemantic = "action.undo"

	IconGoalEmergency  IconSemantic = "goal.emergency"
	IconGoalTravel     IconSemantic = "goal.travel"
	IconGoalHome       IconSemantic = "goal.home"
	IconGoalEducation  IconSemantic = "goal.education"
	IconGoalRetirement IconSemantic = "goal.retirement"
	IconGoalGadget     IconSemantic = "goal.gadget"
	IconGoalCar        IconSemantic = "goal.car"
	IconGoalHealth     IconSemantic = "goal.health"
	IconGoalWedding    IconSemantic = "goal.wedding"
	IconGoalInvestment IconSemantic = "goal.investment"
	IconGoalCareer     IconSemantic = "goal.career"
	IconGoalCustom     IconSemantic = "goal.custom"

	IconVentureContent IconSemantic = "venture.content"
	IconVentureService IconSemantic = "venture.service"
	IconVentureProduct IconSemantic = "venture.product"
	IconVentureOther   IconSemantic = "venture.other"

	IconLiabilityMortgage    IconSemantic = "liability.mortgage"
	IconLiabilityCreditCard  IconSemantic = "liability.credit_card"
	IconLiabilityCarLoan     IconSemantic = "liability.car_loan"
	IconLiabilityStudentLoan IconSemantic = "liability.student_loan"
	IconLiabilityInstallment IconSemantic = "liability.installment"
	IconLiabilityOther       IconSemantic = "liability.other"

	IconLogDebug       IconSemantic = "log.debug"
	IconLogInfo        IconSemantic = "log.info"
	IconLogWarn        IconSemantic = "log.warn"
	IconLogError       IconSemantic = "log.error"
	IconLogAudit       IconSemantic = "log.audit"
	IconLogChainOK     IconSemantic = "log.chain_ok"
	IconLogChainBroken IconSemantic = "log.chain_broken"
)

// StatusIconSpec keeps native shape, color and copy aligned with webview.
type StatusIconSpec struct {
	Key       IconSemantic
	Shape     string
	Color     string
	ShortCopy string
}

var StatusIconSemantics = map[IconSemantic]StatusIconSpec{
	IconStatusComplete: {Key: IconStatusComplete, Shape: "circle-check", Color: "#16A34A", ShortCopy: "数据完整"},
	IconStatusEmpty:    {Key: IconStatusEmpty, Shape: "circle-dashed", Color: "#71717A", ShortCopy: "暂无记录"},
	IconStatusPartial:  {Key: IconStatusPartial, Shape: "clock-alert", Color: "#D97706", ShortCopy: "部分数据"},
	IconStatusError:    {Key: IconStatusError, Shape: "circle-x", Color: "#DC2626", ShortCopy: "读取失败"},
}

// BrandIconSemantic returns a stable semantic key for a known or unknown brand.
func BrandIconSemantic(brandKey string) IconSemantic {
	if brandKey == "" {
		return IconBrandUnknown
	}
	return IconSemantic("brand." + brandKey)
}
