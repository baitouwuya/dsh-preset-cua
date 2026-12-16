import { saveSettings } from './copilot-settings.js'

function reply(res, code, data) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(data))
}

async function body(req, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new RangeError('Payload too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export function controlRoute(ctx, copilot) {
  return { kind: 'exact', path: '/cua-copilot', auth: 'required', async handler(req, res, peer) {
    const { origin, host } = req.headers
    // Desktop's dsh-app://app forwarder checks and removes Origin before forwarding.
    if (peer?.principal.kind !== 'owner' || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
        (origin !== undefined && origin !== `http://${host}` && origin !== `https://${host}`)) {
      return reply(res, 403, { error: 'Local owner required' })
    }
    try {
      if (req.method === 'GET') return reply(res, 200, await copilot.getStatus())
      if (req.method !== 'POST') return reply(res, 405, { error: 'Expected GET or POST' })
      const type = req.headers['content-type']?.split(';')[0]
      if (type === 'audio/wav') {
        const id = req.headers['x-cua-capture']
        const { maxAudioBytes } = ctx.speechController.catalog()
        await copilot.submitAudioBuffer(id, await body(req, maxAudioBytes))
        return reply(res, 200, {})
      }
      if (type !== 'application/json') return reply(res, 415, { error: 'Expected JSON or WAV' })
      const data = JSON.parse((await body(req, 8192)).toString('utf8'))
      switch (data.action) {
        case 'pin': copilot.pin(data.sessionId); break
        case 'start': return reply(res, 200, { sessionId: await copilot.startOrFocusCua(data.fresh === true) })
        case 'listen': return reply(res, 200, { captureId: copilot.setHelperState('listening') })
        case 'discard': copilot.setHelperState('idle', data.captureId); break
        case 'send': await copilot.sendReview(); break
        case 'stop': copilot.triggerStop(); break
        case 'compact': return reply(res, 200, { compacted: await copilot.compact() })
        case 'settings':
          await saveSettings(ctx, data.settings)
          if (!copilot.settings().enabled) copilot.discard()
          break
        default: return reply(res, 400, { error: 'Unknown CUA action' })
      }
      reply(res, 200, {})
    } catch (error) {
      reply(res, error instanceof RangeError ? 413 : error instanceof SyntaxError || error instanceof TypeError ? 400 : 409,
        { error: error.message })
    }
  } }
}
