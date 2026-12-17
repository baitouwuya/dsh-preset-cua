import test from 'node:test'
import assert from 'node:assert/strict'
import { createHelperTools, generateShapePoints, mapPointToGlobal, parseColorSpec, resolveActActions, resolveDrawStrokes } from '../lib/helpers-tools.js'
import { findAx } from '../lib/kit.js'

import { planParameters } from '../lib/plan-schema.js'

const DSH_ALLOWED_SCHEMA_KEYS = new Set([
  'type', 'description', 'title', 'default', 'examples', 'enum', 'const',
  'required', 'properties', 'additionalProperties', 'items', 'oneOf',
])

function assertDshSchema(schema, path = '$') {
  for (const [k, v] of Object.entries(schema)) {
    assert.ok(DSH_ALLOWED_SCHEMA_KEYS.has(k), `Unsupported DSH JSON Schema keyword "${k}" at ${path}`)
    if (k === 'properties' && v && typeof v === 'object') {
      for (const [prop, sub] of Object.entries(v)) assertDshSchema(sub, `${path}.${prop}`)
    } else if (k === 'oneOf') {
      for (const sub of v) assertDshSchema(sub, path)
    } else if (k === 'items' && v && typeof v === 'object') {
      assertDshSchema(v, `${path}[]`)
    }
  }
}

test('helper tools expose strictly valid DSH JSON schemas', () => {
  assertDshSchema(planParameters, 'cua_run_plan')
  const tools = createHelperTools()
  assert.deepEqual(tools.map(t => t.name), ['cua_draw_path', 'cua_find_color', 'cua_ocr', 'cua_act', 'cua_wait_settle'])
  for (const tool of tools) {
    assertDshSchema(tool.parameters, tool.name)
    assert.equal(typeof tool.execute, 'function')
    assert.equal(typeof tool.output?.render, 'function')
  }
})

test('resolveActActions maps screenshot click coords and normalizes key bursts', () => {
  const single = resolveActActions({ op: 'key', key: 'right', repeat: 4, intervalMs: 25 })
  assert.deepEqual(single, [{ op: 'key', key: 'right', repeatCount: 4, intervalMs: 25 }])
  const burst = resolveActActions({
    windowBounds: { x: 100, y: 50, width: 1000, height: 500 },
    imageSize: { width: 2000, height: 1000 },
    actions: [
      { op: 'click', x: 500, y: 250, button: 'left' },
      { op: 'key', key: 'enter', modifiers: ['command'] },
    ],
  })
  assert.equal(burst.length, 2)
  assert.deepEqual(burst[0], { op: 'click', button: 'left', x: 350, y: 175 })
  assert.deepEqual(burst[1], { op: 'key', key: 'enter', modifiers: ['command'] })
})

test('parseColorSpec parses named colors, hex, and RGB arrays', () => {
  assert.deepEqual(parseColorSpec('red'), [255, 38, 0])
  assert.deepEqual(parseColorSpec('#00ff88'), [0, 255, 136])
  assert.deepEqual(parseColorSpec('#f0a'), [255, 0, 170])
  assert.deepEqual(parseColorSpec([10, 300, -5]), [10, 255, 0])
  assert.equal(parseColorSpec('unknown-color'), undefined)
})

test('mapPointToGlobal maps screenshot pixels into windowBounds accurately', () => {
  const bounds = { x: 200, y: 100, width: 1000, height: 700 }
  const imageSize = { width: 2000, height: 1400 }
  assert.deepEqual(mapPointToGlobal([1000, 700], bounds, imageSize), [700, 450])
  assert.deepEqual(mapPointToGlobal([50, 25], bounds, undefined), [250, 125])
  assert.deepEqual(mapPointToGlobal([50, 25], undefined, undefined), [50, 25])
})

test('generateShapePoints and resolveDrawStrokes produce closed shapes mapped to global coords', () => {
  const heart = generateShapePoints({ kind: 'heart', cx: 500, cy: 400, size: 160, samples: 40 })
  assert.equal(heart.length, 41)
  const star = generateShapePoints({ kind: 'star', cx: 500, cy: 400, outerRadius: 80, points: 5 })
  assert.equal(star.length, 11)
  const strokes = resolveDrawStrokes({
    windowBounds: { x: 100, y: 50, width: 1000, height: 700 },
    imageSize: { width: 2000, height: 1400 },
    shapes: [{ kind: 'circle', cx: 1000, cy: 700, radius: 200, samples: 20, durationMs: 300 }],
    strokes: [{ points: [[0, 0], [2000, 1400]], durationMs: 200 }],
  })
  assert.equal(strokes.length, 2)
  assert.deepEqual(strokes[1].points[0], [100, 50])
  assert.deepEqual(strokes[1].points[1], [1100, 750])
})

test('kit.findAx extracts matching element IDs cleanly', () => {
  const sample = '- [12] AXButton "绘图工具"\n- [18] AXButton "插入形状"\n- [22] AXCheckBox "颜色"'
  assert.deepEqual(findAx(sample, /绘图|形状/).map(m => m.id), ['12', '18'])
})

test('cua_draw_path supports cubic bezier curves and automatic dashed stroke splitting', () => {
  const solid = resolveDrawStrokes({
    shapes: [{ kind: 'bezier', controlPoints: [[0, 0], [50, 100], [150, 100], [200, 0]], samples: 20 }],
  })
  assert.equal(solid.length, 1)
  assert.equal(solid[0].points.length, 21)
  assert.deepEqual(solid[0].points[0], [0, 0])
  assert.deepEqual(solid[0].points[20], [200, 0])

  const dashed = resolveDrawStrokes({
    windowBounds: { x: 100, y: 50, width: 500, height: 400 },
    imageSize: { width: 1000, height: 800 },
    shapes: [{ kind: 'bezier', controlPoints: [[0, 0], [100, 50], [200, 0]], dashed: true, dashPx: 30, gapPx: 20, durationMs: 600 }],
  })
  assert.ok(dashed.length >= 3, `expected >= 3 dashes, got ${dashed.length}`)
  assert.deepEqual(dashed[0].points[0], [100, 50])
  assert.ok(dashed.every(s => s.points.length >= 2 && s.durationMs >= 60))
})

test('cua_act infers op when key/click/scroll/sleep fields are provided without explicit op', () => {
  assert.deepEqual(resolveActActions({ key: 'escape' }), [{ op: 'key', key: 'escape' }])
  assert.deepEqual(resolveActActions({ x: 50, y: 80 }), [{ op: 'click', x: 50, y: 80 }])
  assert.deepEqual(resolveActActions({ dy: -5 }), [{ op: 'scroll', dy: -5 }])
  assert.deepEqual(resolveActActions({ ms: 120 }), [{ op: 'sleep', ms: 120 }])
  assert.deepEqual(resolveActActions({ actions: [{ key: 'z', modifiers: ['command'] }] }), [
    { op: 'key', key: 'z', modifiers: ['command'] },
  ])
})
