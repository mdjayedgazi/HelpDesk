/**
 * Smoothing for the trend charts.
 *
 * Monotone cubic (Fritsch–Carlson) interpolation. A plain Catmull-Rom or
 * cardinal spline overshoots between points, which on a chart shows up as a
 * curve dipping below zero or above the axis maximum — a visual lie about
 * values the backend never returned. Monotone cubic Hermite interpolation
 * instead limits each tangent so every segment stays within the y-range of its
 * two endpoints: the curve is smooth, but it never invents a peak or a trough.
 * It still passes through every real data point.
 *
 * The maths lives in its own module so both the full trend chart and the tiny
 * metric-card sparkline use one implementation, and so it can be tested without
 * rendering React.
 */

export interface CurvePoint {
  x: number
  y: number
}

export interface CubicSegment {
  from: CurvePoint
  c1: CurvePoint
  c2: CurvePoint
  to: CurvePoint
}

export function monotoneCubicSegments(points: CurvePoint[]): CubicSegment[] {
  const n = points.length
  if (n < 2) return []

  const dx: number[] = []
  const slopes: number[] = []
  for (let i = 0; i < n - 1; i++) {
    const from = points[i]!
    const to = points[i + 1]!
    const h = to.x - from.x
    dx.push(h)
    slopes.push(h === 0 ? 0 : (to.y - from.y) / h)
  }

  // Initial tangents: endpoint slopes, average of adjacent slopes inside.
  const tangents: number[] = Array.from({ length: n }, () => 0)
  tangents[0] = slopes[0]!
  tangents[n - 1] = slopes[n - 2]!
  for (let i = 1; i < n - 1; i++) {
    const previous = slopes[i - 1]!
    const next = slopes[i]!
    // A local extremum must have a horizontal tangent, or the curve overshoots.
    tangents[i] = previous * next <= 0 ? 0 : (previous + next) / 2
  }

  // Fritsch–Carlson limiter: keep (alpha, beta) inside the monotonicity circle.
  for (let i = 0; i < n - 1; i++) {
    const delta = slopes[i]!
    if (delta === 0) {
      tangents[i] = 0
      tangents[i + 1] = 0
      continue
    }
    const alpha = tangents[i]! / delta
    const beta = tangents[i + 1]! / delta
    const magnitude = alpha * alpha + beta * beta
    if (magnitude > 9) {
      const scale = 3 / Math.sqrt(magnitude)
      tangents[i] = scale * alpha * delta
      tangents[i + 1] = scale * beta * delta
    }
  }

  const segments: CubicSegment[] = []
  for (let i = 0; i < n - 1; i++) {
    const from = points[i]!
    const to = points[i + 1]!
    const h = dx[i]!
    segments.push({
      from,
      // Cubic Hermite -> Bézier control points.
      c1: { x: from.x + h / 3, y: from.y + (tangents[i]! * h) / 3 },
      c2: { x: to.x - h / 3, y: to.y - (tangents[i + 1]! * h) / 3 },
      to,
    })
  }
  return segments
}

/** SVG path for a smooth line through every point, or ``''`` when empty. */
export function monotoneCubicPath(points: CurvePoint[]): string {
  if (points.length === 0) return ''
  const first = points[0]!
  if (points.length === 1) return `M${first.x},${first.y}`
  const curves = monotoneCubicSegments(points).map(
    (segment) =>
      `C${segment.c1.x},${segment.c1.y} ${segment.c2.x},${segment.c2.y} ${segment.to.x},${segment.to.y}`,
  )
  return [`M${first.x},${first.y}`, ...curves].join(' ')
}
