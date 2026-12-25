import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'

import { syncRoutes } from '../../src/routes/sync.ts'
import { routeSpecOf, type WebRoute } from '../../src/routes/kit.ts'
import { readPostExitJob } from '../../src/sync/post-exit.ts'

const PATH = '/api/dsh-config-manager/sync/post-exit'

function routeByPath(routes: WebRoute[], p: string): WebRoute {
  const found = routes.find((r) => routeSpecOf(r)?.path === p)
  assert.ok(found !== undefined, '路由缺失: ' + p)
  return found
}

function fakeRequest(body: string): IncomingMessage {
  const req = {
    method: 'POST',
    url: '/',
    socket: { remoteAddress: '127.0.0.1' },
    headers: { host: '127.0.0.1:3080' },
    async *[Symbol.asyncIterator](): AsyncGenerator<Buffer> { yield Buffer.from(body, 'utf8') },
  }
  return req as unknown as IncomingMessage
}

function fakeResponse(): { res: ServerResponse; status: () => number; json: () => unknown } {
  const state = { status: 0, body: '' }
  const res = {
    headersSent: false,
    writeHead(status: number) { state.status = status; this.headersSent = true; return this },
    end(payload?: string) { state.body = payload ?? ''; return this },
  }
  return {
    res: res as unknown as ServerResponse,
    status: () => state.status,
    json: () => JSON.parse(state.body) as unknown,
  }
}

test('POST /sync/post-exit: queues a job for a valid channel and starts a watcher', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dcm-post-exit-route-'))
  try {
    let spawned = 0
    const route = routeByPath(syncRoutes({
      syncDir: dir,
      withMutationGate: (_op: string, handler: unknown) => handler,
      spawnPostExitWatcher: () => { spawned += 1; return { watcherPath: path.join(dir, 'watch.mjs'), pid: 4242 } },
    } as never), PATH)
    const res = fakeResponse()
    await route.handler(fakeRequest('{"channel":"git"}'), res.res)
    assert.equal(res.status(), 200)
    assert.deepEqual(res.json(), {
      ok: true, queued: true, action: 'sync', channel: 'git',
      createdAt: readPostExitJob(dir)?.createdAt, watcherPid: 4242, watcherPath: path.join(dir, 'watch.mjs'),
    })
    assert.equal(spawned, 1)
    assert.equal(readPostExitJob(dir)?.channel, 'git')
    assert.equal(readPostExitJob(dir)?.sourcePid, process.pid)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('POST /sync/post-exit: invalid channel is rejected without spawning a watcher', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dcm-post-exit-route-bad-'))
  try {
    let spawned = 0
    const route = routeByPath(syncRoutes({
      syncDir: dir,
      withMutationGate: (_op: string, handler: unknown) => handler,
      spawnPostExitWatcher: () => { spawned += 1; return { watcherPath: '', pid: null } },
    } as never), PATH)
    const res = fakeResponse()
    await route.handler(fakeRequest('{"channel":"ftp"}'), res.res)
    assert.equal(res.status(), 400)
    assert.equal(spawned, 0)
    assert.equal(readPostExitJob(dir), null)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('POST /sync/post-exit: watcher spawn failure clears the queued job', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dcm-post-exit-route-fail-'))
  try {
    const route = routeByPath(syncRoutes({
      syncDir: dir,
      withMutationGate: (_op: string, handler: unknown) => handler,
      spawnPostExitWatcher: () => { throw new Error('spawn failed') },
    } as never), PATH)
    const res = fakeResponse()
    await route.handler(fakeRequest('{"channel":"git"}'), res.res)
    assert.equal(res.status(), 500)
    assert.equal(readPostExitJob(dir), null)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
