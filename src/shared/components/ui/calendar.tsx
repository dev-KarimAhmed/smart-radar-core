"use client"

import * as React from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { DayPicker } from "react-day-picker"

import { cn } from "@/lib/utils"
import { buttonVariants } from "@/components/ui/button"

export type CalendarProps = React.ComponentProps<typeof DayPicker>

function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  ...props
}: CalendarProps) {
  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      className={cn("p-3 bg-[#0B1220] text-white rounded-xl select-none", className)}
      classNames={{
        months: "flex flex-col sm:flex-row gap-4",
        month: "space-y-3 w-full",
        month_caption: "flex justify-center pt-1 relative items-center h-8",
        caption_label: "text-xs font-black text-[#14F5D5]",
        nav: "flex items-center justify-between absolute inset-x-1 top-1 z-10",
        button_previous: cn(
          buttonVariants({ variant: "outline" }),
          "h-7 w-7 border-white/15 bg-black/40 p-0 text-slate-200 hover:border-[#14B8A6] hover:bg-[#14B8A6]/15 hover:text-[#14F5D5] cursor-pointer"
        ),
        button_next: cn(
          buttonVariants({ variant: "outline" }),
          "h-7 w-7 border-white/15 bg-black/40 p-0 text-slate-200 hover:border-[#14B8A6] hover:bg-[#14B8A6]/15 hover:text-[#14F5D5] cursor-pointer"
        ),
        month_grid: "w-full border-collapse",
        weekdays: "grid grid-cols-7 gap-1 mb-1",
        weekday: "text-center text-[11px] font-bold text-slate-400 h-7 flex items-center justify-center",
        weeks: "space-y-1",
        week: "grid grid-cols-7 gap-1",
        day: "h-8 w-8 p-0 text-center text-xs flex items-center justify-center rounded-lg",
        day_button: cn(
          "h-8 w-8 rounded-lg p-0 text-xs font-bold text-slate-100 transition hover:bg-[#14B8A6]/20 hover:text-[#14F5D5] flex items-center justify-center cursor-pointer"
        ),
        selected:
          "!bg-[#14B8A6] !text-[#041315] font-black rounded-lg shadow-[0_0_12px_rgba(20,184,166,0.45)] hover:!bg-[#2DD4BF]",
        today: "border border-[#14F5D5]/50 text-[#14F5D5]",
        outside: "text-slate-600 opacity-40",
        disabled: "!text-slate-600 !opacity-25 line-through !pointer-events-none !cursor-not-allowed",
        hidden: "invisible",
        ...classNames,
      }}
      components={{
        Chevron: ({ orientation }) =>
          orientation === "left" ? (
            <ChevronLeft className="h-4 w-4" />
          ) : (
            <ChevronRight className="h-4 w-4" />
          ),
      }}
      {...props}
    />
  )
}
Calendar.displayName = "Calendar"

export { Calendar }
