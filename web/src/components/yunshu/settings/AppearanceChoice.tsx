import type { KeyboardEvent, ReactNode } from "react";
import { Check } from "@/lib/ink-icons";
import { cn } from "@/lib/utils";

export const appearanceGrid = "grid w-full min-w-0 max-w-[520px] gap-3 max-md:gap-2";

export function moveRadio<T>(
  event: KeyboardEvent<HTMLButtonElement>, options: readonly T[], index: number, select: (option: T) => void,
) {
  if (event.currentTarget.disabled) return;
  const next = event.key === "ArrowRight" || event.key === "ArrowDown" ? (index + 1) % options.length
    : event.key === "ArrowLeft" || event.key === "ArrowUp" ? (index - 1 + options.length) % options.length
    : event.key === "Home" ? 0
    : event.key === "End" ? options.length - 1
    : -1;
  const option = options[next];
  if (!option) return;
  event.preventDefault();
  const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
  buttons?.[next]?.focus();
  select(option);
}

export function AppearanceChoice({
  selected, testId, label, preview, leading, fontFamily, disabled, onSelect, onKeyDown,
}: {
  selected: boolean;
  testId: string;
  label: string;
  preview?: ReactNode;
  leading?: ReactNode;
  fontFamily?: string;
  disabled?: boolean;
  onSelect: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      tabIndex={selected ? 0 : -1}
      aria-checked={selected}
      aria-label={label}
      disabled={disabled}
      data-testid={testId}
      data-selected={selected}
      onClick={onSelect}
      onKeyDown={onKeyDown}
      className="settings-choice flex min-h-11 min-w-0 flex-col justify-center gap-2 border p-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-70 max-sm:p-1.5"
      style={{
        fontFamily,
        backgroundColor: selected ? "var(--ledger-selected)" : undefined,
        color: selected ? "var(--ledger-ink)" : undefined,
      }}
    >
      {preview}
      <span className="flex w-full min-w-0 items-center gap-1.5 px-0.5 text-xs font-medium max-sm:gap-1">
        {leading}
        <span className={cn("min-w-0", fontFamily && "text-sm")}>{label}</span>
        <span
          className={cn("settings-choice-check ml-auto grid size-4 shrink-0 place-items-center rounded-full", !selected && "invisible")}
          aria-hidden="true"
        >
          {selected && <Check className="size-3" strokeWidth={2.5} aria-hidden="true" />}
        </span>
      </span>
    </button>
  );
}
