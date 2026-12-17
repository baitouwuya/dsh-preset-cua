// rc.3 accepts exact-one unions and closed objects. Native validates numeric
// bounds, ROI geometry and all steps before it posts the first input event.
const integer = { type: 'integer' }, number = { type: 'number' }, string = { type: 'string' }
const bool = { type: 'boolean' }
const object = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required })
const array = items => ({ type: 'array', items })
const literal = value => ({ type: 'string', const: value })
const region = object({ x: integer, y: integer, width: integer, height: integer }, ['x', 'y', 'width', 'height'])
const text = { text: string, accurate: bool, region }
const query = object(text, ['text'])
const shape = object({ kind: { type: 'string', enum: ['circle', 'heart'] }, cx: number, cy: number, radius: number },
  ['kind', 'cx', 'cy', 'radius'])
const action = (op, fields, required = []) => object({ op: literal(op), ...fields }, ['op', ...required])
const expect = (kind, fields = {}, required = []) => object({ kind: literal(kind), ...fields }, ['kind', ...required])
const wait = { region, timeoutMs: integer }
const step = object({
  before: object({ windowUnchanged: { type: 'boolean', const: true }, frontmost: { type: 'boolean', const: true }, ocr: query }),
  action: { oneOf: [
    action('click', { x: number, y: number }, ['x', 'y']), action('clickOcr', { ocr: query }, ['ocr']),
    action('key', { key: string, modifiers: array({ type: 'string', enum: ['cmd', 'ctrl', 'shift', 'option'] }),
      repeatCount: integer, intervalMs: integer }, ['key']),
    action('scroll', { x: number, y: number, dx: integer, dy: integer }, ['x', 'y']),
    action('dragPath', { shape, durationMs: integer }, ['shape']),
    action('dragPath', { points: array(array(number)), durationMs: integer }, ['points']), action('sleep', { ms: integer }, ['ms']),
  ] },
  expect: { oneOf: [expect('none'), expect('frameChanged', wait), expect('settled', { ...wait, quietMs: integer }),
    expect('ocr', { ...wait, ...text }, ['text']), expect('colorMatch', { ...wait, rgb: array(integer), tolerance: integer }, ['rgb'])] },
}, ['action'])

export const planParameters = object({
  windowId: integer, pid: integer, steps: array(step), timeoutMs: integer, saveJPEG: bool,
}, ['steps'])
