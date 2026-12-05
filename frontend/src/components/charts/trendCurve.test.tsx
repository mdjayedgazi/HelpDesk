import { ChakraProvider } from '@chakra-ui/react'
import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vite-plus/test'

import { system } from '../../theme/system.ts'
import {
  type CubicSegment,
  type CurvePoint,
  monotoneCubicPath,
  monotoneCubicSegments,
} from './trendCurve.ts'
import { TrendChart } from './TrendChart.tsx'
import { Sparkline } from './Sparkline.tsx'

// jsdom reports a zero-width element, which leaves the chart in its measuring
// skeleton. Pin a real width so the SVG geometry is rendered and can be read.
vi.mock('../../hooks/useElementWidth.ts', () => ({
  useElementWidth: () => ({ ref: { current: null }, width: 640 }),
}))

function pointAt(segment: CubicSegment, t: number): CurvePoint {
  const u = 1 - t
  const x =
    u * u * u * segment.from.x +
    3 * u * u * t * segment.c1.x +
    3 * u * t * t * segment.c2.x +
    t * t * t * segment.to.x
  const y =
    u * u * u * segment.from.y +
    3 * u * u * t * segment.c1.y +
    3 * u * t * t * segment.c2.y +
    t * t * t * segment.to.y
  return { x, y }
}

const SERIES: CurvePoint[] = [
  { x: 0, y: 60 },
  { x: 10, y: 60 },
  { x: 20, y: 10 },
  { x: 30, y: 10 },
  { x: 40, y: 90 },
  { x: 50, y: 90 },
  { x: 60, y: 30 },
]

describe('monotoneCubicSegments', () => {
  it('returns no segments for fewer than two points', () => {
    expect(monotoneCubicSegments([])).toEqual([])
    expect(monotoneCubicSegments([{ x: 1, y: 2 }])).toEqual([])
  })

  it('passes through every real data point', () => {
    const segments = monotoneCubicSegments(SERIES)
    expect(segments).toHaveLength(SERIES.length - 1)
    expect(segments[0]!.from).toEqual(SERIES[0])
    expect(segments.at(-1)!.to).toEqual(SERIES.at(-1))
    for (let i = 0; i < segments.length; i++) {
      expect(segments[i]!.to).toEqual(SERIES[i + 1])
    }
  })

  it('never overshoots a segment endpoint (no invented peaks or troughs)', () => {
    for (const segment of monotoneCubicSegments(SERIES)) {
      const low = Math.min(segment.from.y, segment.to.y)
      const high = Math.max(segment.from.y, segment.to.y)
      for (let step = 0; step <= 100; step++) {
        const point = pointAt(segment, step / 100)
        // Horizontal: the curve stays inside the segment's x range.
        expect(point.x).toBeGreaterThanOrEqual(segment.from.x - 1e-9)
        expect(point.x).toBeLessThanOrEqual(segment.to.x + 1e-9)
        // Vertical: no value the backend did not return. This is what keeps the
        // curve from dipping below zero or clipping above the y axis.
        expect(point.y).toBeGreaterThanOrEqual(low - 1e-9)
        expect(point.y).toBeLessThanOrEqual(high + 1e-9)
      }
    }
  })

  it('draws two points as an exact straight line', () => {
    const [segment] = monotoneCubicSegments([
      { x: 0, y: 0 },
      { x: 30, y: 30 },
    ])
    expect(segment!.c1).toEqual({ x: 10, y: 10 })
    expect(segment!.c2).toEqual({ x: 20, y: 20 })
  })
})

describe('monotoneCubicPath', () => {
  it('returns an empty path for no points and a move for one', () => {
    expect(monotoneCubicPath([])).toBe('')
    expect(monotoneCubicPath([{ x: 10, y: 20 }])).toBe('M10,20')
  })

  it('emits one cubic segment per gap and ends on the last point', () => {
    const path = monotoneCubicPath(SERIES)
    expect(path.startsWith(`M${SERIES[0]!.x},${SERIES[0]!.y}`)).toBe(true)
    expect(path.match(/C/g)).toHaveLength(SERIES.length - 1)
    expect(path.endsWith(`${SERIES.at(-1)!.x},${SERIES.at(-1)!.y}`)).toBe(true)
  })
})

describe('Sparkline smoothing', () => {
  it('uses the same smooth curve so the mini trend matches the full chart', () => {
    const { container } = render(
      <ChakraProvider value={system}>
        <Sparkline values={[1, 4, 2, 6, 3]} color='#111' />
      </ChakraProvider>,
    )
    const line = container.querySelector('svg path[stroke]')
    expect(line).not.toBeNull()
    expect(line!.getAttribute('d')).toContain('C')
  })
})

describe('TrendChart smoothing', () => {
  it('renders a smooth line and area through the real points', () => {
    const points = Array.from({ length: 14 }, (_, i) => ({
      label: `Nov ${i + 1}`,
      values: {
        created: [12, 9, 15, 18, 7, 4, 6, 21, 17, 13, 11, 9, 16, 14][i]!,
        resolved: [8, 11, 10, 16, 12, 5, 4, 18, 19, 14, 9, 12, 13, 15][i]!,
      },
    }))

    const { container } = render(
      <ChakraProvider value={system}>
        <TrendChart
          points={points}
          series={[
            { key: 'created', label: 'Created', color: '#111' },
            { key: 'resolved', label: 'Resolved', color: '#777' },
          ]}
          ariaLabel='Ticket volume'
        />
      </ChakraProvider>,
    )

    const paths = [...container.querySelectorAll('svg path')]
    const lines = paths.filter((path) => path.getAttribute('stroke'))
    expect(lines).toHaveLength(2)
    for (const line of lines) {
      const d = line.getAttribute('d') ?? ''
      expect(d).toContain('C')
      expect(d).not.toContain('L')
    }

    const areas = paths.filter((path) =>
      (path.getAttribute('fill') ?? '').startsWith('url('),
    )
    expect(areas).toHaveLength(2)
    for (const area of areas) {
      expect(area.getAttribute('d')).toContain('C')
    }

    // Smoothing never drops or invents rows: the accessible table still has
    // exactly one row per day, with the exact backend values.
    const rows = container.querySelectorAll('tbody tr')
    expect(rows).toHaveLength(points.length)
    expect(rows[0]!.textContent).toContain('Nov 1')
    expect(rows[0]!.textContent).toContain('12')
    expect(rows[0]!.textContent).toContain('8')
  })
})
