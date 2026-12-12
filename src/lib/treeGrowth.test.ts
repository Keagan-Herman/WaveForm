import { describe, it, expect } from 'vitest'
import { SONG_SLOTS, createSongRecord, recordFrame, type SongRecord } from './songRecord'
import { createTreeGrower, growUpTo, type TreeGrower } from './treeGrowth'

const LIMITS = { segments: 1600, blossoms: 2400 }

/** A song with a beat every few slots and a louder second half */
function playedSong(trackId: string): SongRecord {
  const record = createSongRecord(trackId)
  for (let i = 0; i < SONG_SLOTS; i++) {
    const p = (i + 0.5) / SONG_SLOTS
    const loud = i > SONG_SLOTS / 2 ? 0.8 : 0.4
    recordFrame(
      record,
      p,
      {
        bass: loud,
        mid: loud * 0.8,
        treble: 0.3 + 0.3 * Math.sin(i * 0.3),
        flux: i % 4 === 0 ? 0.6 : 0.1,
        centroid: 0.4,
      },
      i % 4 === 0
    )
  }
  return record
}

function grownTree(record: SongRecord, seed = 7): TreeGrower {
  const g = createTreeGrower(seed, LIMITS)
  growUpTo(g, record, SONG_SLOTS)
  return g
}

describe('treeGrowth', () => {
  it('grows the same tree from the same song', () => {
    const a = grownTree(playedSong('x'))
    const b = grownTree(playedSong('x'))
    expect(a.buffers.segCount).toBe(b.buffers.segCount)
    expect(Array.from(a.buffers.segStart)).toEqual(Array.from(b.buffers.segStart))
    expect(Array.from(a.buffers.blossomPos)).toEqual(Array.from(b.buffers.blossomPos))
  })

  it('never goes past its buffers and uses most of them by the end', () => {
    const g = grownTree(playedSong('y'))
    expect(g.buffers.segCount).toBeLessThanOrEqual(LIMITS.segments)
    expect(g.buffers.blossomCount).toBeLessThanOrEqual(LIMITS.blossoms)
    expect(g.buffers.segCount).toBeGreaterThan(LIMITS.segments * 0.7)
    expect(g.buffers.blossomCount).toBeGreaterThan(LIMITS.blossoms * 0.5)
  })

  it('gives new growth birth times that never go backwards and stay inside the song', () => {
    const b = grownTree(playedSong('z')).buffers
    for (let i = 1; i < b.segCount; i++) {
      expect(b.segBirth[i]).toBeGreaterThanOrEqual(b.segBirth[i - 1])
    }
    expect(b.segBirth[0]).toBeGreaterThan(0)
    expect(b.segBirth[b.segCount - 1]).toBeLessThanOrEqual((SONG_SLOTS + 1) / SONG_SLOTS)
  })

  it('stays a sensible size and grows upward', () => {
    const b = grownTree(playedSong('w')).buffers
    const height = b.max[1] - b.min[1]
    const width = Math.max(b.max[0] - b.min[0], b.max[2] - b.min[2])
    expect(height).toBeGreaterThan(2)
    expect(height).toBeLessThan(40)
    expect(width).toBeLessThan(40)
    expect(b.min[1]).toBeGreaterThan(-3)
    for (let i = 0; i < b.segCount * 3; i++) expect(Number.isFinite(b.segStart[i])).toBe(true)
  })

  it('still builds through a song that was never heard (skipped to the end)', () => {
    const g = grownTree(createSongRecord('skipped'))
    expect(g.buffers.segCount).toBeGreaterThan(LIMITS.segments * 0.3)
  })

  it('grows in steps that add up to growing in one go', () => {
    const record = playedSong('steps')
    const whole = grownTree(record)
    const stepped = createTreeGrower(7, LIMITS)
    for (let s = 0; s <= SONG_SLOTS; s += 17) growUpTo(stepped, record, s)
    growUpTo(stepped, record, SONG_SLOTS)
    expect(stepped.buffers.segCount).toBe(whole.buffers.segCount)
    expect(Array.from(stepped.buffers.segDir)).toEqual(Array.from(whole.buffers.segDir))
  })

  it('forks more for a song with more beats', () => {
    const count = (beatEvery: number) => {
      const r = createSongRecord('beats')
      for (let i = 0; i < SONG_SLOTS; i++) {
        const live = { bass: 0.5, mid: 0.5, treble: 0.3, flux: 0.2, centroid: 0.5 }
        recordFrame(r, (i + 0.5) / SONG_SLOTS, live, i % beatEvery === 0)
      }
      const g = grownTree(r)
      let maxDepth = 0
      for (let i = 0; i < g.buffers.segCount; i++) {
        maxDepth = Math.max(maxDepth, g.buffers.segDepth[i])
      }
      return { depthSum: g.buffers.segDepth.reduce((a, v) => a + v, 0), maxDepth }
    }
    expect(count(2).depthSum).toBeGreaterThan(count(12).depthSum)
  })
})
