// أنماط مشتركة للوحتي المجموعة والإعلانات داخل نافذة «شبكتي».
export const linksPanelStyles = {
  stack: 'space-y-3',
  card: 'rounded-xl border border-white/10 bg-[#0B0F19] p-3 space-y-2',
  title: 'text-xs font-bold text-slate-200',
  hint: 'text-[11px] text-slate-400 leading-relaxed',
  row: 'flex items-center justify-between gap-2',
  grow: 'min-w-0 flex-1 truncate text-xs font-bold',
  input: 'w-full rounded-lg border border-white/10 bg-black/30 px-2 py-2 text-xs text-white outline-none focus:border-teal-400',
  primaryBtn: 'shrink-0 rounded-lg bg-[#14B8A6] px-3 py-1.5 text-[11px] font-bold text-[#0B0F19] transition hover:bg-[#14F5D5] disabled:opacity-40 cursor-pointer',
  ghostBtn: 'shrink-0 rounded-lg border border-white/15 px-3 py-1.5 text-[11px] font-bold text-slate-200 transition hover:bg-white/5 disabled:opacity-40 cursor-pointer',
  errorBox: 'text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3 py-2',
  badge: 'shrink-0 rounded-full border border-teal-500/30 px-2 py-0.5 text-[10px] text-teal-200',
  loading: 'py-6 text-center text-xs text-slate-400',
} as const;
