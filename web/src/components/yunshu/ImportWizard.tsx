import { lazy, Suspense } from "react";

export const ImportWizardDialog = lazy(() => import("@/components/yunshu/import/ImportWizardDialog")
  .then(module => ({ default: module.ImportWizardDialog })));

export interface ImportWizardProps {
  open: boolean;
  onClose: () => void;
  onImported?: () => void;
}

/** 统一复用标准 4 步 ImportWizardDialog（消除旧版手写 modal 与转圈加载器） */
export function ImportWizard({ open, onClose, onImported }: ImportWizardProps) {
  if (!open) return null;
  return (
    <Suspense fallback={null}>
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
    </Suspense>
  );
}
