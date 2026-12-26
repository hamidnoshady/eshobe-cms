export type PopoverRect = { height: number; width: number }
export type PopoverAnchor = PopoverRect & { bottom: number; left: number; right: number; top: number }
export type PopoverViewport = PopoverRect & { left?: number; top?: number }

const GUTTER = 8
const GAP = 6

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))

/** Position in viewport coordinates; RTL aligns to the field's inline start (its right edge). */
export const jalaliPopoverPosition = (
  anchor: PopoverAnchor,
  popover: PopoverRect,
  viewport: PopoverViewport,
  direction: 'ltr' | 'rtl' = 'rtl',
): { left: number; top: number } => {
  const viewportLeft = viewport.left ?? 0
  const viewportTop = viewport.top ?? 0
  const viewportRight = viewportLeft + viewport.width
  const viewportBottom = viewportTop + viewport.height
  const width = Math.min(popover.width, Math.max(0, viewport.width - GUTTER * 2))
  const height = Math.min(popover.height, Math.max(0, viewport.height - GUTTER * 2))
  const minLeft = viewportLeft + GUTTER
  const maxLeft = Math.max(minLeft, viewportRight - GUTTER - width)
  const minTop = viewportTop + GUTTER
  const maxTop = Math.max(minTop, viewportBottom - GUTTER - height)
  const preferredLeft = direction === 'rtl' ? anchor.right - width : anchor.left
  const left = clamp(preferredLeft, minLeft, maxLeft)

  let top = anchor.bottom + GAP
  const spaceAbove = anchor.top - minTop - GAP
  const spaceBelow = viewportBottom - GUTTER - anchor.bottom - GAP
  if (spaceBelow < height && spaceAbove > spaceBelow) top = anchor.top - GAP - height
  return { left, top: clamp(top, minTop, maxTop) }
}
