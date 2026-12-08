"use client"

import * as React from "react"
import { cn } from "cn"
import { Dialog as SheetPrimitive } from "radix-ui"

import { Button } from "@/components/ui/button"
import { XIcon } from "lucide-react"

function Sheet({ ...props }: React.ComponentProps<typeof SheetPrimitive.Root>) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />
}

function SheetTrigger({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Trigger>) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />
}

function SheetClose({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Close>) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />
}

function SheetPortal({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Portal>) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />
}

function SheetOverlay({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Overlay>) {
  return (
    <SheetPrimitive.Overlay
      data-slot="sheet-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className
      )}
      {...props}
    />
  )
}

export type OverlayWidthTier = "sm" | "md" | "lg"

const SHEET_WIDTH: Record<OverlayWidthTier, string> = {
  sm: "data-[side=left]:sm:max-w-[24rem] data-[side=right]:sm:max-w-[24rem]",
  md: "data-[side=left]:sm:max-w-[28rem] data-[side=right]:sm:max-w-[28rem]",
  lg: "data-[side=left]:sm:max-w-[40rem] data-[side=right]:sm:max-w-[40rem]",
}

function SheetContent({
  className,
  children,
  side = "right",
  size = "md",
  customWidthPx = null,
  floating = false,
  floatingOffset,
  hideOverlay = false,
  style,
  showCloseButton = true,
  preventOutsideClose = false,
  onPointerDownOutside,
  onInteractOutside,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Content> & {
  side?: "top" | "right" | "bottom" | "left"
  size?: OverlayWidthTier
  customWidthPx?: number | null
  floating?: boolean
  floatingOffset?: { x: number; y: number }
  hideOverlay?: boolean
  showCloseButton?: boolean
  preventOutsideClose?: boolean
}) {
  const isFloating = Boolean(floating && side === "right")
  const hasCustomWidth = !isFloating && side === "right" && customWidthPx != null

  const resolvedStyle: React.CSSProperties | undefined = isFloating
    ? {
        width: customWidthPx ?? 760,
        maxWidth: "calc(100vw - 32px)",
        left: "50%",
        top: "50%",
        transform: `translate(calc(-50% + ${floatingOffset?.x ?? 0}px), calc(-50% + ${floatingOffset?.y ?? 0}px))`,
        ...style,
      }
    : hasCustomWidth
      ? {
          width: customWidthPx ?? undefined,
          maxWidth: "calc(100vw - 32px)",
          ...style,
        }
      : style

  return (
    <SheetPortal>
      {!hideOverlay && <SheetOverlay />}
      <SheetPrimitive.Content
        data-slot="sheet-content"
        data-side={side}
        data-overlay-size={size}
        data-floating={isFloating ? "true" : undefined}
        data-detached={side === "right" && !isFloating ? "true" : undefined}
        style={resolvedStyle}
        onPointerDownOutside={(event) => {
          const isFloatingPortal =
            event.target instanceof Element &&
            Boolean(
              event.target.closest(
                '[data-slot="select-content"], [data-slot="account-select-popover"], [data-slot="dropdown-menu-content"], [data-slot="popover-content"], [data-radix-popper-content-wrapper]',
              ),
            )
          if (preventOutsideClose || hideOverlay || isFloatingPortal) event.preventDefault()
          onPointerDownOutside?.(event)
        }}
        onInteractOutside={(event) => {
          const isFloatingPortal =
            event.target instanceof Element &&
            Boolean(
              event.target.closest(
                '[data-slot="select-content"], [data-slot="account-select-popover"], [data-slot="dropdown-menu-content"], [data-slot="popover-content"], [data-radix-popper-content-wrapper]',
              ),
            )
          if (preventOutsideClose || hideOverlay || isFloatingPortal) event.preventDefault()
          onInteractOutside?.(event)
        }}
        className={cn(
          isFloating
            ? "ys-floating-inspector ys-inspector-card fixed z-[55] flex max-h-[84vh] flex-col overflow-hidden rounded-[22px] text-sm text-popover-foreground transition-opacity duration-150 ease-in-out data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95"
            : cn(
                "fixed z-[55] flex flex-col gap-4 bg-popover bg-clip-padding pb-[env(safe-area-inset-bottom)] data-[side=left]:pt-[env(safe-area-inset-top)] data-[side=left]:pl-[env(safe-area-inset-left)] data-[side=right]:pt-[env(safe-area-inset-top)] data-[side=right]:pr-[env(safe-area-inset-right)] data-[side=top]:pt-[env(safe-area-inset-top)] text-sm text-popover-foreground shadow-lg transition duration-200 ease-in-out data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:max-h-[88svh] data-[side=bottom]:overflow-hidden data-[side=bottom]:rounded-t-2xl data-[side=bottom]:border-t data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:h-full data-[side=left]:w-full data-[side=left]:border-r data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:w-full data-[side=right]:border-l sm:data-[side=right]:inset-y-3 sm:data-[side=right]:right-3 sm:data-[side=right]:h-[calc(100svh-1.5rem)] sm:data-[side=right]:overflow-hidden sm:data-[side=right]:rounded-[22px] sm:data-[side=right]:border sm:data-[side=right]:pb-0 sm:data-[side=right]:pt-0 sm:data-[side=right]:pr-0 data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:border-b data-open:animate-in data-open:fade-in-0 data-[side=bottom]:data-open:slide-in-from-bottom-10 data-[side=left]:data-open:slide-in-from-left-10 data-[side=right]:data-open:slide-in-from-right-10 data-[side=top]:data-open:slide-in-from-top-10 data-closed:animate-out data-closed:fade-out-0 data-[side=bottom]:data-closed:slide-out-to-bottom-10 data-[side=left]:data-closed:slide-out-to-left-10 data-[side=right]:data-closed:slide-out-to-right-10 data-[side=top]:data-closed:slide-out-to-top-10",
                side === "right" && "ys-inspector-card",
                !hasCustomWidth && SHEET_WIDTH[size],
              ),
          className
        )}
        {...props}
      >
        {!isFloating && side === "bottom" && (
          <div className="flex shrink-0 justify-center pt-2.5 pb-1" aria-hidden="true">
            <div className="h-1 w-10 rounded-full bg-muted-foreground/30" />
          </div>
        )}
        {children}
        {showCloseButton && (
          <SheetPrimitive.Close data-slot="sheet-close" asChild>
            {/* absolute 定位相对内边距框外沿，底抽屉与悬浮窗贴顶内边距而不额外加顶部安全区 */}
            <Button
              variant="ghost"
              className={cn(
                "absolute right-[calc(1rem+env(safe-area-inset-right))]",
                isFloating || side === "bottom"
                  ? "top-4"
                  : "top-[calc(1rem+env(safe-area-inset-top))]",
              )}
              size="icon-sm"
              aria-label="关闭抽屉"
            >
              <XIcon aria-hidden="true" />
              <span className="sr-only">关闭</span>
            </Button>
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Content>
    </SheetPortal>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn("flex flex-col gap-1.5 p-4", className)}
      {...props}
    />
  )
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex flex-col gap-2 p-4", className)}
      {...props}
    />
  )
}

function SheetTitle({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Title>) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn("font-heading font-medium text-foreground", className)}
      {...props}
    />
  )
}

function SheetDescription({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Description>) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
}
