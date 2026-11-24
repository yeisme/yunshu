import { EntryFormDialog, type EntryFormDialogProps } from "./EntryFormDialog";

/**
 * 兼容层导出：历史代码引用 `EntryFormSheet` / `EntryFormSheetProps` 时，
 * 自动指向新版居中弹窗 `EntryFormDialog`。
 */
export const EntryFormSheet = EntryFormDialog;
export type EntryFormSheetProps = EntryFormDialogProps;
