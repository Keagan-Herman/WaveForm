/**
 * ModeMenu.tsx
 *
 * One header button that shows the current visual mode and opens a short,
 * grouped list of every mode. Replaces the row of mode tabs, which had grown
 * too long to scan.
 *
 * Groups are matched by name, so a mode added to VISUAL_LAYERS without a group
 * still shows up, under "More".
 */

import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useVisualiserStore, VISUAL_LAYERS, type VisualLayer } from '@/stores/visualiserStore'
import type { AlbumColour } from '@/hooks/useAlbumColour'

const MODE_GROUPS: { label: string; modes: readonly string[] }[] = [
  { label: 'Classic', modes: ['Ambient', 'Energy', 'Minimal', 'Presets'] },
  {
    label: 'Scenes',
    modes: ['Ember', 'Ridgelines', 'Flyover', 'Tunnel', 'Fluid', 'Album', 'Attractor'],
  },
  { label: 'Builds over the song', modes: ['Tree', 'Landscape', 'Skyline'] },
]

export interface ModeGroup {
  label: string
  modes: VisualLayer[]
}

/** Every mode in VISUAL_LAYERS, sorted into its group; unknown modes land in "More". */
export function groupModes(): ModeGroup[] {
  const grouped = new Set<string>()
  const groups: ModeGroup[] = []
  for (const group of MODE_GROUPS) {
    const modes = VISUAL_LAYERS.filter(layer => group.modes.includes(layer))
    modes.forEach(m => grouped.add(m))
    if (modes.length > 0) groups.push({ label: group.label, modes })
  }
  const rest = VISUAL_LAYERS.filter(layer => !grouped.has(layer))
  if (rest.length > 0) groups.push({ label: 'More', modes: rest })
  return groups
}

const GROUPS = groupModes()

interface ModeMenuProps {
  accent: AlbumColour
  visualLayer: string
  compact?: boolean
}

export function ModeMenu({ accent, visualLayer, compact = false }: ModeMenuProps) {
  const setVisualLayer = useVisualiserStore(state => state.setVisualLayer)
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const menuId = useId()

  const close = useCallback((refocus: boolean) => {
    setOpen(false)
    if (refocus) buttonRef.current?.focus()
  }, [])

  // Close on a click outside or on Escape.
  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) close(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        close(true)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, close])

  // Put focus on the current mode when the menu opens, so arrows and Enter work at once.
  useEffect(() => {
    if (!open) return
    const items = listRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')
    const current = Array.from(items ?? []).find(el => el.getAttribute('aria-checked') === 'true')
    ;(current ?? items?.[0])?.focus()
  }, [open])

  const onListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Keep Space, Enter and the arrows inside the menu, away from the app's play and track shortcuts.
    if (e.key === ' ' || e.key === 'Enter' || e.key.startsWith('Arrow')) e.stopPropagation()
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return
    e.preventDefault()
    const items = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? []
    )
    if (items.length === 0) return
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    let next = index
    if (e.key === 'ArrowDown') next = (index + 1) % items.length
    else if (e.key === 'ArrowUp') next = (index - 1 + items.length) % items.length
    else if (e.key === 'Home') next = 0
    else next = items.length - 1
    items[next].focus()
  }

  const choose = (layer: VisualLayer) => {
    setVisualLayer(layer)
    close(true)
  }

  return (
    <div ref={wrapRef} style={styles.wrap}>
      <button
        ref={buttonRef}
        onClick={() => setOpen(o => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title="Choose a visual mode"
        style={{
          ...styles.trigger,
          borderColor: open ? `${accent.hex}60` : 'var(--border-color)',
          padding: compact ? '0.35rem 0.6rem' : styles.trigger.padding,
        }}
      >
        {!compact && <span style={styles.triggerLabel}>Mode</span>}
        <span style={{ color: accent.hex }}>{visualLayer}</span>
        <span aria-hidden="true" style={styles.caret}>
          {open ? '▴' : '▾'}
        </span>
      </button>

      {open && (
        <div
          ref={listRef}
          id={menuId}
          role="menu"
          aria-label="Visual mode"
          onKeyDown={onListKeyDown}
          style={compact ? { ...styles.menu, ...styles.menuRight } : styles.menu}
        >
          {GROUPS.map(group => (
            <div key={group.label} role="group" aria-label={group.label} style={styles.group}>
              <div style={styles.groupLabel} aria-hidden="true">
                {group.label}
              </div>
              {group.modes.map(layer => {
                const selected = layer === visualLayer
                return (
                  <button
                    key={layer}
                    role="menuitemradio"
                    aria-checked={selected}
                    onClick={() => choose(layer)}
                    style={{
                      ...styles.item,
                      color: selected ? accent.hex : 'inherit',
                      background: selected ? `${accent.hex}14` : 'transparent',
                    }}
                  >
                    {layer}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const styles: Record<string, React.CSSProperties> = {
  wrap: {
    position: 'relative',
  },
  trigger: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.5rem',
    fontSize: '0.65rem',
    textTransform: 'uppercase',
    letterSpacing: '0.1em',
    padding: '0.35rem 0.75rem',
    border: '1px solid var(--border-color)',
    borderRadius: '2px',
    backgroundColor: 'rgba(255,255,255,0.03)',
    fontFamily: 'inherit',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    transition: 'border-color 0.2s ease',
  },
  triggerLabel: {
    opacity: 0.45,
  },
  caret: {
    opacity: 0.5,
    fontSize: '0.6rem',
  },
  menu: {
    position: 'absolute',
    top: 'calc(100% + 6px)',
    left: '50%',
    transform: 'translateX(-50%)',
    minWidth: 220,
    maxHeight: '70vh',
    overflowY: 'auto',
    padding: '0.4rem',
    background: 'rgba(12,12,14,0.96)',
    border: '1px solid var(--border-color)',
    borderRadius: '4px',
    boxShadow: '0 12px 32px rgba(0,0,0,0.45)',
    backdropFilter: 'blur(12px)',
    zIndex: 200,
  },
  // On a narrow screen the button sits at the right edge, so the list opens leftwards.
  menuRight: {
    left: 'auto',
    right: 0,
    transform: 'none',
  },
  group: {
    display: 'flex',
    flexDirection: 'column',
    padding: '0.25rem 0',
  },
  groupLabel: {
    fontSize: '0.55rem',
    textTransform: 'uppercase',
    letterSpacing: '0.2em',
    opacity: 0.4,
    fontWeight: 700,
    padding: '0.35rem 0.6rem 0.25rem',
  },
  item: {
    textAlign: 'left',
    fontSize: '0.7rem',
    textTransform: 'uppercase',
    letterSpacing: '0.12em',
    padding: '0.4rem 0.6rem',
    border: 'none',
    borderRadius: '2px',
    fontFamily: 'inherit',
    cursor: 'pointer',
  },
}
