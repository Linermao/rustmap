export const graphCanvasTw = {
  root: 'relative min-w-0 flex-1 overflow-hidden rounded-[var(--rm-radius-lg)] border border-[hsl(var(--rm-border))] bg-[hsl(var(--rm-surface))] shadow-[var(--rm-shadow-xs)]',
  emptyState:
    'absolute inset-0 z-20 grid place-items-center bg-[linear-gradient(160deg,hsl(var(--rm-surface-elevated)),hsl(var(--rm-surface)))]',
  emptyInner: 'max-w-[420px] px-6 text-center',
  emptyTitle: 'text-[1.15rem] font-semibold text-[hsl(var(--rm-text))]',
  emptyBody: 'mt-2 text-[0.85rem] leading-6 text-[hsl(var(--rm-text-secondary))]',
  edgeTooltip:
    'pointer-events-none absolute z-30 max-w-[260px] overflow-hidden rounded-[10px] border border-[hsl(var(--rm-border))] bg-[hsl(var(--rm-surface))]/95 px-2.5 py-2 shadow-[var(--rm-shadow-sm)] backdrop-blur-[8px]',
  edgeTooltipTitle:
    'overflow-hidden text-ellipsis whitespace-nowrap text-[0.66rem] font-semibold uppercase tracking-[0.08em] text-[hsl(var(--rm-text))]',
  edgeTooltipBody:
    'mt-1 overflow-hidden text-ellipsis whitespace-nowrap font-mono text-[0.68rem] text-[hsl(var(--rm-text-secondary))]',
}
