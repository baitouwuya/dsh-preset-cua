import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const BIN_DIR = join(__dirname, '..', 'bin')
const STROKE_BIN = join(BIN_DIR, 'cua-stroke-macos')
const COLOR_BIN = join(BIN_DIR, 'cua-color-macos')
const OCR_BIN = join(BIN_DIR, 'cua-ocr-macos')
const ACT_BIN = join(BIN_DIR, 'cua-act-macos')
const SETTLE_BIN = join(BIN_DIR, 'cua-settle-macos')

export const name = 'cua-helper-tools'
export const inject = ['tools']

export const NAMED_COLORS = {
  red: [255, 38, 0],
  orange: [255, 148, 0],
  yellow: [255, 251, 0],
  green: [0, 249, 0],
  cyan: [0, 253, 255],
  blue: [4, 51, 255],
  purple: [148, 33, 146],
  magenta: [255, 64, 255],
  pink: [255, 138, 216],
  brown: [170, 121, 66],
  black: [0, 0, 0],
  white: [255, 255, 255],
  gray: [146, 146, 146],
  grey: [146, 146, 146],
}

export function lossless(value) {
  if (value === undefined) return ''
  try {
    const projected = JSON.parse(JSON.stringify(value))
    return projected === undefined ? '' : projected
  } catch {
    return String(value)
  }
}

function jsonOutput(toolName) {
  return {
    schema: { description: `Result of ${toolName}: a JSON value.` },
    render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
  }
}

export function parseColorSpec(target) {
  if (Array.isArray(target) && target.length === 3 && target.every(n => Number.isFinite(Number(n)))) {
    return target.map(n => Math.max(0, Math.min(255, Math.round(Number(n)))))
  }
  if (typeof target === 'string') {
    const clean = target.trim().toLowerCase()
    if (NAMED_COLORS[clean]) return [...NAMED_COLORS[clean]]
    const hex = clean.startsWith('#') ? clean.slice(1) : clean
    if (/^[0-9a-f]{6}$/.test(hex)) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
      ]
    }
    if (/^[0-9a-f]{3}$/.test(hex)) {
      return [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16),
      ]
    }
  }
  return undefined
}

export function mapPointToGlobal(point, windowBounds, imageSize) {
  const x = Number(point[0])
  const y = Number(point[1])
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error(`Invalid coordinate pair: ${JSON.stringify(point)}`)
  }
  if (windowBounds && Number.isFinite(windowBounds.x) && Number.isFinite(windowBounds.y) &&
      Number.isFinite(windowBounds.width) && Number.isFinite(windowBounds.height)) {
    if (imageSize && Number(imageSize.width) > 0 && Number(imageSize.height) > 0) {
      return [
        windowBounds.x + (x * windowBounds.width) / Number(imageSize.width),
        windowBounds.y + (y * windowBounds.height) / Number(imageSize.height),
      ]
    }
    return [windowBounds.x + x, windowBounds.y + y]
  }
  return [x, y]
}

export function generateShapePoints(shape) {
  const kind = String(shape?.kind ?? '').toLowerCase()
  const cx = Number(shape?.cx ?? 0)
  const cy = Number(shape?.cy ?? 0)
  const rotRad = (Number(shape?.rotationDeg ?? 0) * Math.PI) / 180
  const rotate = ([px, py]) => {
    if (!rotRad) return [px, py]
    const dx = px - cx
    const dy = py - cy
    return [
      cx + dx * Math.cos(rotRad) - dy * Math.sin(rotRad),
      cy + dx * Math.sin(rotRad) + dy * Math.cos(rotRad),
    ]
  }

  if (kind === 'line') {
    return [[Number(shape.x1), Number(shape.y1)], [Number(shape.x2), Number(shape.y2)]]
  }
  if (kind === 'rect') {
    const x = Number(shape.x ?? (cx - Number(shape.width ?? 100) / 2))
    const y = Number(shape.y ?? (cy - Number(shape.height ?? 100) / 2))
    const w = Number(shape.width ?? 100)
    const h = Number(shape.height ?? 100)
    return [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]].map(rotate)
  }
  if (kind === 'circle' || kind === 'ellipse') {
    const rx = Number(shape.rx ?? shape.radius ?? (Number(shape.width ?? 120) / 2))
    const ry = Number(shape.ry ?? shape.radius ?? (Number(shape.height ?? 120) / 2))
    const n = Math.max(12, Math.min(96, Math.round(Number(shape.samples ?? 40))))
    const pts = []
    for (let i = 0; i <= n; i++) {
      const a = -Math.PI / 2 + (2 * Math.PI * i) / n
      pts.push(rotate([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]))
    }
    return pts
  }
  if (kind === 'arc') {
    const r = Number(shape.radius ?? 60)
    const startDeg = Number(shape.startDeg ?? 0)
    const endDeg = Number(shape.endDeg ?? 180)
    const n = Math.max(8, Math.min(72, Math.round(Number(shape.samples ?? 24))))
    const pts = []
    for (let i = 0; i <= n; i++) {
      const deg = startDeg + ((endDeg - startDeg) * i) / n
      const a = (deg * Math.PI) / 180
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)])
    }
    return pts
  }
  if (kind === 'heart') {
    const size = Number(shape.size ?? shape.radius ?? 120)
    const scale = size / 32
    const n = Math.max(24, Math.min(96, Math.round(Number(shape.samples ?? 48))))
    const pts = []
    for (let i = 0; i <= n; i++) {
      const t = (2 * Math.PI * i) / n
      const hx = 16 * Math.pow(Math.sin(t), 3)
      const hy = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)
      pts.push(rotate([cx + scale * hx, cy - scale * hy]))
    }
    return pts
  }
  if (kind === 'star') {
    const outer = Number(shape.outerRadius ?? shape.radius ?? 80)
    const inner = Number(shape.innerRadius ?? outer * 0.42)
    const spikes = Math.max(3, Math.min(12, Math.round(Number(shape.points ?? 5))))
    const pts = []
    for (let i = 0; i <= spikes * 2; i++) {
      const r = i % 2 === 0 ? outer : inner
      const a = -Math.PI / 2 + (Math.PI * i) / spikes
      pts.push(rotate([cx + r * Math.cos(a), cy + r * Math.sin(a)]))
    }
    return pts
  }
  if (kind === 'bezier') {
    const ctrl = Array.isArray(shape.controlPoints) ? shape.controlPoints.map(p => [Number(p[0]), Number(p[1])]) : []
    if (ctrl.length < 2 || ctrl.some(p => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) {
      throw new Error('bezier shape requires controlPoints with 2-4 [x, y] pairs')
    }
    const n = Math.max(12, Math.min(120, Math.round(Number(shape.samples ?? 48))))
    const evalPoint = t => {
      // De Casteljau's algorithm supports quadratic, cubic, and higher-order Bezier curves cleanly.
      let work = ctrl
      while (work.length > 1) {
        const next = []
        for (let i = 0; i < work.length - 1; i++) {
          next.push([
            work[i][0] + (work[i + 1][0] - work[i][0]) * t,
            work[i][1] + (work[i + 1][1] - work[i][1]) * t,
          ])
        }
        work = next
      }
      return work[0]
    }
    const pts = []
    for (let i = 0; i <= n; i++) pts.push(evalPoint(i / n))
    return pts
  }
  throw new Error(`Unsupported shape kind: ${JSON.stringify(shape?.kind)}`)
}

export function splitDashedPolyline(points, dashPx = 28, gapPx = 22) {
  if (!Array.isArray(points) || points.length < 2) return []
  const dash = Math.max(4, Number(dashPx) || 28)
  const gap = Math.max(4, Number(gapPx) || 22)
  const segments = []
  let drawing = true
  let remaining = dash
  let current = [points[0]]

  for (let i = 1; i < points.length; i++) {
    let [ax, ay] = points[i - 1]
    const [bx, by] = points[i]
    let segLen = Math.hypot(bx - ax, by - ay)
    while (segLen > 1e-6) {
      if (segLen < remaining) {
        if (drawing) current.push([bx, by])
        remaining -= segLen
        break
      }
      const ratio = remaining / segLen
      const mx = ax + (bx - ax) * ratio
      const my = ay + (by - ay) * ratio
      if (drawing) {
        current.push([mx, my])
        if (current.length >= 2) segments.push(current)
        current = []
        drawing = false
        remaining = gap
      } else {
        current = [[mx, my]]
        drawing = true
        remaining = dash
      }
      ax = mx
      ay = my
      segLen = Math.hypot(bx - ax, by - ay)
    }
  }
  if (drawing && current.length >= 2) segments.push(current)
  return segments
}

export function resolveDrawStrokes(args) {
  const out = []
  const wb = args?.windowBounds
  const img = args?.imageSize
  const defaultFps = Number.isFinite(Number(args?.fps)) ? Number(args.fps) : 90
  const defaultPause = Number.isFinite(Number(args?.pauseAfterMs)) ? Number(args.pauseAfterMs) : 50

  function emitStroke(rawPts, spec, fallbackDuration) {
    const mapped = rawPts.map(p => mapPointToGlobal(p, wb, img))
    const totalDuration = Number.isFinite(Number(spec.durationMs)) ? Number(spec.durationMs) : fallbackDuration
    const fps = Number.isFinite(Number(spec.fps)) ? Number(spec.fps) : defaultFps
    const button = spec.button ?? 'left'
    const pauseAfterMs = Number.isFinite(Number(spec.pauseAfterMs)) ? Number(spec.pauseAfterMs) : defaultPause
    if (!spec.dashed) {
      out.push({ points: mapped, durationMs: totalDuration, fps, button, pauseAfterMs })
      return
    }
    // Split in raw coordinate space when dashPx/gapPx are supplied in input pixels, then map to global.
    const rawDashes = splitDashedPolyline(rawPts, spec.dashPx, spec.gapPx)
    if (!rawDashes.length) return
    const perDashMs = Math.max(60, Math.round(totalDuration / rawDashes.length))
    rawDashes.forEach((seg, idx) => {
      out.push({
        points: seg.map(p => mapPointToGlobal(p, wb, img)),
        durationMs: perDashMs,
        fps,
        button,
        pauseAfterMs: idx === rawDashes.length - 1 ? pauseAfterMs : Math.min(pauseAfterMs, 25),
      })
    })
  }

  if (Array.isArray(args?.shapes)) {
    for (const shape of args.shapes) {
      emitStroke(generateShapePoints(shape), shape, 380)
    }
  }
  if (Array.isArray(args?.strokes)) {
    for (const stroke of args.strokes) {
      if (!Array.isArray(stroke?.points) || stroke.points.length < 2) continue
      emitStroke(stroke.points, stroke, 360)
    }
  }
  return out
}

function runNativeJson(binPath, payload, signal, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    if (!existsSync(binPath)) {
      reject(new Error(`Native helper binary missing: ${binPath}`))
      return
    }
    const child = execFile(binPath, [], { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, signal }, (err, stdout, stderr) => {
      const raw = String(stdout ?? '').trim()
      if (raw) {
        try {
          const parsed = JSON.parse(raw)
          if (!err || parsed.ok === false) return resolve(parsed)
        } catch {}
      }
      if (err) {
        reject(new Error(stderr?.trim() || err.message || String(err)))
        return
      }
      resolve({ ok: false, error: 'Empty output from native helper' })
    })
    child.stdin.end(JSON.stringify(payload))
  })
}

function inferActOp(act) {
  const explicit = String(act?.op ?? '').trim().toLowerCase()
  if (explicit) return explicit
  if (act?.key !== undefined) return 'key'
  if (act?.dx !== undefined || act?.dy !== undefined) return 'scroll'
  if (act?.x !== undefined && act?.y !== undefined) return 'click'
  if (act?.ms !== undefined) return 'sleep'
  return ''
}

export function resolveActActions(args) {
  const wb = args?.windowBounds
  const img = args?.imageSize
  const topOp = inferActOp(args)
  const rawList = Array.isArray(args?.actions) && args.actions.length > 0
    ? args.actions
    : (topOp ? [args] : [])
  return rawList.map(act => {
    const out = { op: inferActOp(act) }
    if (act.key !== undefined) out.key = String(act.key)
    if (Array.isArray(act.modifiers)) out.modifiers = act.modifiers.map(String)
    if (act.repeat !== undefined) out.repeatCount = Math.round(Number(act.repeat))
    else if (act.repeatCount !== undefined) out.repeatCount = Math.round(Number(act.repeatCount))
    if (act.intervalMs !== undefined) out.intervalMs = Number(act.intervalMs)
    if (act.button !== undefined) out.button = String(act.button)
    if (act.clicks !== undefined) out.clicks = Math.round(Number(act.clicks))
    if (act.dx !== undefined) out.dx = Math.round(Number(act.dx))
    if (act.dy !== undefined) out.dy = Math.round(Number(act.dy))
    if (act.ms !== undefined) out.ms = Number(act.ms)
    if (act.x !== undefined && act.y !== undefined) {
      const [gx, gy] = mapPointToGlobal([act.x, act.y], wb, img)
      out.x = gx
      out.y = gy
    }
    return out
  })
}

export function createHelperTools({
  strokeBin = STROKE_BIN,
  colorBin = COLOR_BIN,
  ocrBin = OCR_BIN,
  actBin = ACT_BIN,
  settleBin = SETTLE_BIN,
} = {}) {
  const drawPathTool = {
    name: 'cua_draw_path',
    description: [
      'Draw one or more silky-smooth continuous mouse strokes (60-120Hz native macOS CGEvent) in a single call.',
      'Use this instead of looping win.drag() or win.mouseMove() for curves, shapes, or freehand drawing.',
      'Ensure the target window is foreground/visible first (e.g. via app.activate() in cua_run_code).',
      'Pass `windowBounds` (win.bounds) and `imageSize` ({ width: shot.width, height: shot.height }) to supply coordinates directly in screenshot pixels; omit both to pass macOS global screen points.',
      'Supports parametric `shapes` (heart, circle, ellipse, star, rect, line, arc, bezier) and/or custom `strokes` polylines, with optional `dashed: true` (automatic dash/gap splitting).',
    ].join(' '),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        windowBounds: {
          type: 'object',
          description: 'Optional target window bounds in macOS global points ({ x, y, width, height }).',
          additionalProperties: false,
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' },
          },
          required: ['x', 'y', 'width', 'height'],
        },
        imageSize: {
          type: 'object',
          description: 'Optional screenshot pixel dimensions ({ width, height }) so input coordinates are mapped from screenshot pixels into windowBounds.',
          additionalProperties: false,
          properties: {
            width: { type: 'number' },
            height: { type: 'number' },
          },
          required: ['width', 'height'],
        },
        shapes: {
          type: 'array',
          description: 'Optional parametric shapes to draw smoothly in one call.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              kind: { type: 'string', enum: ['heart', 'circle', 'ellipse', 'star', 'rect', 'line', 'arc', 'bezier'] },
              controlPoints: {
                type: 'array',
                description: 'For kind="bezier": 2-4 [x, y] control points (quadratic or cubic Bezier).',
                items: { type: 'array', items: { type: 'number' } },
              },
              dashed: { type: 'boolean', description: 'Automatically split this shape into dashed segments.' },
              dashPx: { type: 'number', description: 'Dash length in input units when dashed=true (default 28).' },
              gapPx: { type: 'number', description: 'Gap length in input units when dashed=true (default 22).' },
              cx: { type: 'number' },
              cy: { type: 'number' },
              radius: { type: 'number' },
              rx: { type: 'number' },
              ry: { type: 'number' },
              size: { type: 'number' },
              outerRadius: { type: 'number' },
              innerRadius: { type: 'number' },
              points: { type: 'integer' },
              x: { type: 'number' },
              y: { type: 'number' },
              width: { type: 'number' },
              height: { type: 'number' },
              x1: { type: 'number' },
              y1: { type: 'number' },
              x2: { type: 'number' },
              y2: { type: 'number' },
              startDeg: { type: 'number' },
              endDeg: { type: 'number' },
              rotationDeg: { type: 'number' },
              samples: { type: 'integer' },
              durationMs: { type: 'number' },
              pauseAfterMs: { type: 'number' },
            },
            required: ['kind'],
          },
        },
        strokes: {
          type: 'array',
          description: 'Optional custom polylines; each stroke is drawn smoothly without lifting the mouse button.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              points: {
                type: 'array',
                items: { type: 'array', items: { type: 'number' } },
              },
              dashed: { type: 'boolean', description: 'Automatically split this polyline into dashed segments.' },
              dashPx: { type: 'number', description: 'Dash length in input units when dashed=true (default 28).' },
              gapPx: { type: 'number', description: 'Gap length in input units when dashed=true (default 22).' },
              durationMs: { type: 'number' },
              fps: { type: 'number' },
              button: { type: 'string', enum: ['left', 'right'] },
              pauseAfterMs: { type: 'number' },
            },
            required: ['points'],
          },
        },
        fps: { type: 'number', description: 'Event rate in Hz (default 90, range 20-120).' },
        abortOnEscape: { type: 'boolean', description: 'Abort immediately if Escape is pressed (default true).' },
      },
    },
    output: jsonOutput('cua_draw_path'),
    async execute(args, exec) {
      if (process.platform !== 'darwin') {
        return lossless({ ok: false, error: 'cua_draw_path currently supports macOS only' })
      }
      const strokes = resolveDrawStrokes(args)
      if (strokes.length === 0) {
        return lossless({ ok: false, error: 'Provide at least one shape or stroke with >= 2 points' })
      }
      const result = await runNativeJson(
        strokeBin,
        { strokes, abortOnEscape: args?.abortOnEscape !== false },
        exec?.signal,
        30000,
      )
      return lossless(result)
    },
  }

  const findColorTool = {
    name: 'cua_find_color',
    description: [
      'Instantly locate a color swatch or sample an RGB strip in a screenshot image (PNG/JPEG/WebP) using native macOS ImageIO (<30ms).',
      'Use this instead of spawning Python/PIL scripts to find palette swatch coordinates.',
      'Pass `target` (color name like "red", "orange", "yellow", "green", "cyan", "blue", "purple", "pink", "black", "white", or hex "#ff2501") to get the swatch center `(x, y)` in screenshot pixels, or pass `scanLine` to sample RGB along a horizontal strip.',
    ].join(' '),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        imagePath: { type: 'string', description: 'Absolute file path of the screenshot (e.g. shot.path).' },
        target: { type: 'string', description: 'Color name (red/orange/yellow/green/cyan/blue/purple/magenta/pink/brown/black/white/gray) or hex "#rrggbb".' },
        tolerance: { type: 'integer', description: 'Euclidean RGB distance tolerance (default 65).' },
        region: {
          type: 'object',
          description: 'Optional pixel search box { x, y, width, height }.',
          additionalProperties: false,
          properties: {
            x: { type: 'integer' },
            y: { type: 'integer' },
            width: { type: 'integer' },
            height: { type: 'integer' },
          },
          required: ['x', 'y', 'width', 'height'],
        },
        scanLine: {
          type: 'object',
          description: 'Optional horizontal strip sampler { y, xStart, xEnd, step }.',
          additionalProperties: false,
          properties: {
            y: { type: 'integer' },
            xStart: { type: 'integer' },
            xEnd: { type: 'integer' },
            step: { type: 'integer' },
          },
          required: ['y'],
        },
      },
      required: ['imagePath'],
    },
    output: jsonOutput('cua_find_color'),
    async execute(args, exec) {
      if (process.platform !== 'darwin') {
        return lossless({ ok: false, error: 'cua_find_color currently supports macOS only' })
      }
      const payload = { imagePath: String(args.imagePath) }
      if (args.scanLine) {
        payload.scanLine = args.scanLine
      } else {
        const rgb = parseColorSpec(args.target)
        if (!rgb) {
          return lossless({ ok: false, error: `Unknown target color: ${JSON.stringify(args.target)}. Use a named color or #rrggbb hex.` })
        }
        payload.targetRgb = rgb
        if (args.tolerance !== undefined) payload.tolerance = Math.round(Number(args.tolerance))
        if (args.region) payload.region = args.region
      }
      const result = await runNativeJson(colorBin, payload, exec?.signal, 10000)
      return lossless(result)
    },
  }

  const ocrTool = {
    name: 'cua_ocr',
    description: [
      'Fast local macOS Vision OCR (Apple Silicon ANE) on a screenshot image (PNG/JPEG/WebP).',
      'Returns recognized text items with exact pixel center `(cx, cy)` and bounding boxes.',
      'Ideal for reading canvas/game numbers (e.g. 2048 grid), custom buttons without AX nodes, or finding text coordinates to click.',
      'Set `accurate: false` for faster ASCII/digit-only reads, or `accurate: true` (default) for Chinese/mixed UI labels.',
    ].join(' '),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        imagePath: { type: 'string', description: 'Absolute file path of the screenshot (e.g. shot.path).' },
        query: { type: 'string', description: 'Optional case-insensitive substring filter.' },
        accurate: { type: 'boolean', description: 'Use accurate recognition (default true; false is faster for pure digits/English).' },
        region: {
          type: 'object',
          description: 'Optional pixel crop box { x, y, width, height }.',
          additionalProperties: false,
          properties: {
            x: { type: 'integer' },
            y: { type: 'integer' },
            width: { type: 'integer' },
            height: { type: 'integer' },
          },
          required: ['x', 'y', 'width', 'height'],
        },
      },
      required: ['imagePath'],
    },
    output: jsonOutput('cua_ocr'),
    async execute(args, exec) {
      if (process.platform !== 'darwin') {
        return lossless({ ok: false, error: 'cua_ocr currently supports macOS only' })
      }
      const payload = {
        imagePath: String(args.imagePath),
        accurate: args.accurate !== false,
        ...(typeof args.query === 'string' && args.query ? { query: args.query } : {}),
        ...(args.region ? { region: args.region } : {}),
      }
      const result = await runNativeJson(ocrBin, payload, exec?.signal, 15000)
      return lossless(result)
    },
  }

  const actTool = {
    name: 'cua_act',
    description: [
      'Ultra-fast native macOS CGEvent input tool bypassing cua_run_code sandbox overhead.',
      'Use for rapid single or burst keyboard/mouse/scroll actions (e.g. arrow keys, hotkeys, clicks, scroll) once the target window is foreground.',
      'Accepts either a single top-level action (`op`, `key`/`x`/`y`...) or an `actions` array executed sequentially at native speed.',
      'Pass `windowBounds` and `imageSize` to supply click/scroll coordinates in screenshot pixels.',
    ].join(' '),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        op: { type: 'string', enum: ['key', 'click', 'scroll', 'sleep'], description: 'Single action kind (or pass `actions` array).' },
        key: { type: 'string', description: 'Key name: up/down/left/right/enter/escape/tab/space/backspace/a-z/0-9/f1-f12.' },
        modifiers: { type: 'array', items: { type: 'string', enum: ['command', 'shift', 'option', 'control'] } },
        repeat: { type: 'integer', description: 'Repeat count for key action (default 1).' },
        intervalMs: { type: 'number', description: 'Delay in ms between repeated key presses (default 30).' },
        x: { type: 'number' },
        y: { type: 'number' },
        button: { type: 'string', enum: ['left', 'right'] },
        clicks: { type: 'integer' },
        dx: { type: 'integer' },
        dy: { type: 'integer' },
        ms: { type: 'number' },
        windowBounds: {
          type: 'object',
          additionalProperties: false,
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' },
          },
          required: ['x', 'y', 'width', 'height'],
        },
        imageSize: {
          type: 'object',
          additionalProperties: false,
          properties: {
            width: { type: 'number' },
            height: { type: 'number' },
          },
          required: ['width', 'height'],
        },
        actions: {
          type: 'array',
          description: 'Optional sequence of fast native actions executed in one call.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              op: { type: 'string', enum: ['key', 'click', 'scroll', 'sleep'] },
              key: { type: 'string' },
              modifiers: { type: 'array', items: { type: 'string', enum: ['command', 'shift', 'option', 'control'] } },
              repeat: { type: 'integer' },
              intervalMs: { type: 'number' },
              x: { type: 'number' },
              y: { type: 'number' },
              button: { type: 'string', enum: ['left', 'right'] },
              clicks: { type: 'integer' },
              dx: { type: 'integer' },
              dy: { type: 'integer' },
              ms: { type: 'number' },
            },
            required: ['op'],
          },
        },
        abortOnEscape: { type: 'boolean' },
      },
    },
    output: jsonOutput('cua_act'),
    async execute(args, exec) {
      if (process.platform !== 'darwin') {
        return lossless({ ok: false, error: 'cua_act currently supports macOS only' })
      }
      const actions = resolveActActions(args)
      if (actions.length === 0) {
        return lossless({ ok: false, error: 'Provide `op` or a non-empty `actions` array' })
      }
      const result = await runNativeJson(
        actBin,
        { actions, abortOnEscape: args?.abortOnEscape !== false },
        exec?.signal,
        20000,
      )
      return lossless(result)
    },
  }

  const settleTool = {
    name: 'cua_wait_settle',
    description: [
      'Wait until a target window finishes animating/updating using native macOS ScreenCaptureKit in-memory frame differencing.',
      'Replaces blind setTimeout waits; returns immediately once the window stays visually quiet for `quietMs`, plus the changed `dirtyRect` in window points.',
    ].join(' '),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        windowId: { type: 'integer', description: 'Numeric macOS windowId (from app.getWindows()).' },
        quietMs: { type: 'integer', description: 'Quiet duration in ms required to consider settled (default 200).' },
        timeoutMs: { type: 'integer', description: 'Maximum wait in ms (default 4000).' },
        pollMs: { type: 'integer', description: 'Frame check interval in ms (default 60).' },
        diffThreshold: { type: 'number', description: 'Changed-pixel ratio threshold (default 0.002).' },
        waitForChange: { type: 'boolean', description: 'Wait for a visual change before checking quietMs (default false).' },
      },
      required: ['windowId'],
    },
    output: jsonOutput('cua_wait_settle'),
    async execute(args, exec) {
      if (process.platform !== 'darwin') {
        return lossless({ ok: false, error: 'cua_wait_settle currently supports macOS only' })
      }
      const wid = Math.round(Number(args.windowId))
      if (!Number.isFinite(wid) || wid <= 0) {
        return lossless({ ok: false, error: `Invalid windowId: ${JSON.stringify(args.windowId)}` })
      }
      const payload = {
        windowId: wid,
        ...(args.quietMs !== undefined ? { quietMs: Math.round(Number(args.quietMs)) } : {}),
        ...(args.timeoutMs !== undefined ? { timeoutMs: Math.round(Number(args.timeoutMs)) } : {}),
        ...(args.pollMs !== undefined ? { pollMs: Math.round(Number(args.pollMs)) } : {}),
        ...(args.diffThreshold !== undefined ? { diffThreshold: Number(args.diffThreshold) } : {}),
        ...(args.waitForChange !== undefined ? { waitForChange: Boolean(args.waitForChange) } : {}),
      }
      const result = await runNativeJson(settleBin, payload, exec?.signal, 20000)
      return lossless(result)
    },
  }

  return [drawPathTool, findColorTool, ocrTool, actTool, settleTool]
}

export function apply(ctx) {
  ctx.inject(['cuaPlans'], scope => { scope.tools.register(scope.cuaPlans.tool) })
  const tools = createHelperTools()
  ctx.effect(() => {
    const disposers = tools.map(tool => ctx.tools.register(tool))
    return () => {
      for (const dispose of disposers) dispose()
    }
  }, 'cua-helper-tools')
}
