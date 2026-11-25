"use client"

import * as React from "react"
import { type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { ToggleGroup as ToggleGroupPrimitive } from "radix-ui"

import { toggleVariants } from "@/components/ui/toggle"

const ToggleGroupContext = React.createContext<
  VariantProps<typeof toggleVariants> & {
    spacing?: number
    orientation?: "horizontal" | "vertical"
  }
>({
  size: "default",
  variant: "default",
  spacing: 2,
  orientation: "horizontal",
})

function ToggleGroup({
  className,
  variant,
  size,
  spacing = 2,
  orientation = "horizontal",
  children,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Root> &
  VariantProps<typeof toggleVariants> & {
    spacing?: number
    orientation?: "horizontal" | "vertical"
  }) {
  return (
    <ToggleGroupPrimitive.Root
      data-slot="toggle-group"
      data-variant={variant}
      data-size={size}
      data-spacing={spacing}
      data-orientation={orientation}
      style={{ "--gap": spacing } as React.CSSProperties}
      className={cn(
        "group/toggle-group flex w-fit flex-row items-center gap-[--spacing(var(--gap))] rounded-md data-[spacing=0]:data-[variant=outline]:shadow-xs data-vertical:flex-col data-vertical:items-stretch",
        // segmented：灰阶轨道 + 2px 内衬（外 8px / 内 6px 圆角同心），选中项为凸起白片
        "data-[variant=segmented]:gap-0.5 data-[variant=segmented]:bg-muted data-[variant=segmented]:p-0.5",
        className
      )}
      {...props}
    >
      <ToggleGroupContext.Provider
        value={{ variant, size, spacing, orientation }}
      >
        {children}
      </ToggleGroupContext.Provider>
    </ToggleGroupPrimitive.Root>
  )
}

function ToggleGroupItem({
  className,
  children,
  variant = "default",
  size = "default",
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Item> &
  VariantProps<typeof toggleVariants>) {
  const context = React.useContext(ToggleGroupContext)

  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      data-variant={context.variant || variant}
      data-size={context.size || size}
      data-spacing={context.spacing}
      className={cn(
        "shrink-0 group-data-[spacing=0]/toggle-group:rounded-none group-data-[spacing=0]/toggle-group:px-2 group-data-[spacing=0]/toggle-group:shadow-none focus:z-10 focus-visible:z-10 group-data-[spacing=0]/toggle-group:has-data-[icon=inline-end]:pr-1.5 group-data-[spacing=0]/toggle-group:has-data-[icon=inline-start]:pl-1.5 group-data-horizontal/toggle-group:data-[spacing=0]:first:rounded-l-md group-data-vertical/toggle-group:data-[spacing=0]:first:rounded-t-md group-data-horizontal/toggle-group:data-[spacing=0]:last:rounded-r-md group-data-vertical/toggle-group:data-[spacing=0]:last:rounded-b-md data-[state=on]:bg-muted group-data-horizontal/toggle-group:data-[spacing=0]:data-[variant=outline]:border-l-0 group-data-vertical/toggle-group:data-[spacing=0]:data-[variant=outline]:border-t-0 group-data-horizontal/toggle-group:data-[spacing=0]:data-[variant=outline]:first:border-l group-data-vertical/toggle-group:data-[spacing=0]:data-[variant=outline]:first:border-t",
        // outline（筛选胶囊）：选中态用系统蓝淡底 + 蓝描边，与趋势对比胶囊、主题卡片选中态一致。
        // 同时认 aria-checked：外层再套 Radix Trigger（如 Tooltip asChild）时 data-state 会被改写成 closed/open。
        "data-[variant=outline]:data-[state=on]:border-primary/50 data-[variant=outline]:data-[state=on]:bg-primary/10 data-[variant=outline]:data-[state=on]:text-foreground data-[variant=outline]:aria-checked:border-primary/50 data-[variant=outline]:aria-checked:bg-primary/10 data-[variant=outline]:aria-checked:text-foreground",
        // segmented：28px 片高落在 32px 轨道内；未选中只走灰阶文字，选中为凸起白片（深色为提亮片），字重不变避免宽度跳动。
        // 选中态同时认 data-state=on 与 aria-checked（理由同上：顶栏数据集切换外套了 TooltipTrigger）。
        "data-[variant=segmented]:h-7 data-[variant=segmented]:min-w-7 data-[variant=segmented]:rounded-sm data-[variant=segmented]:text-xs data-[variant=segmented]:text-muted-foreground data-[variant=segmented]:shadow-none data-[variant=segmented]:hover:text-foreground data-[variant=segmented]:not-aria-checked:not-data-[state=on]:hover:bg-foreground/5",
        "data-[variant=segmented]:data-[state=on]:bg-background data-[variant=segmented]:data-[state=on]:text-foreground data-[variant=segmented]:data-[state=on]:shadow-sm dark:data-[variant=segmented]:data-[state=on]:bg-foreground/15",
        "data-[variant=segmented]:aria-checked:bg-background data-[variant=segmented]:aria-checked:text-foreground data-[variant=segmented]:aria-checked:shadow-sm dark:data-[variant=segmented]:aria-checked:bg-foreground/15",
        toggleVariants({
          variant: context.variant || variant,
          size: context.size || size,
        }),
        className
      )}
      {...props}
    >
      {children}
    </ToggleGroupPrimitive.Item>
  )
}

export { ToggleGroup, ToggleGroupItem }
