import { ImportWizardDialog } from "@/components/yunshu/import";

export interface ImportWizardProps {
  open: boolean;
  onClose: () => void;
  onImported?: () => void;
}

/** 统一复用标准 4 步 ImportWizardDialog（消除旧版手写 modal 与转圈加载器） */
export function ImportWizard({ open, onClose, onImported }: ImportWizardProps) {
  return (
    <ImportWizardDialog
      open={open}
      onClose={onClose}
      existingEntries={[]}
      onImported={() => onImported?.()}
      onGoToPending={() => {
        onClose();
        location.hash = "/ledger";
      }}
    />
  );
}
