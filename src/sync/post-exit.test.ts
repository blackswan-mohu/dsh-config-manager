import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  buildPostExitWatcherScript, claimPostExitJob, clearPostExitJob, isPostExitChannel,
  launchPostExitWatcher, postExitJobPath, queuePostExitJob, readPostExitJob, startPostExitConsumption,
  writePostExitJob, POST_EXIT_WATCHER_FILE,
} from './post-exit.ts'

test('post-exit job: roundtrip, invalid shape ignored, claim is one-shot', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dcm-post-exit-'))
  try {
    assert.equal(readPostExitJob(dir), null)
    const job = queuePostExitJob(dir, 'git', { now: new Date('2026-12-25T00:00:00.000Z'), pid: 123 })
    assert.deepEqual(readPostExitJob(dir), job)
    assert.equal(job.sourcePid, 123)
    assert.equal(claimPostExitJob(dir, 123), null, 'same process must not consume its own job')
    assert.ok(readPostExitJob(dir) !== null, 'same-process read must not clear the job')
    assert.equal(claimPostExitJob(dir, 456)?.channel, 'git')
    assert.equal(readPostExitJob(dir), null, 'claim must delete the job')
    assert.equal(claimPostExitJob(dir, 456), null)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('post-exit job: invalid channel and corrupt file are ignored', async () => {
  assert.equal(isPostExitChannel('git'), true)
  assert.equal(isPostExitChannel('ftp'), false)
  assert.equal(isPostExitChannel(null), false)
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dcm-post-exit-bad-'))
  try {
    writePostExitJob(dir, { version: 1, action: 'sync', channel: 'git', createdAt: 'x', sourcePid: 1 })
    await fs.writeFile(postExitJobPath(dir), '{"version":1,"action":"sync","channel":"ftp","createdAt":"x","sourcePid":1}')
    assert.equal(readPostExitJob(dir), null)
    clearPostExitJob(dir)
    assert.equal(readPostExitJob(dir), null)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('post-exit watcher: script removes ELECTRON_RUN_AS_NODE before launching the app', () => {
  const script = buildPostExitWatcherScript()
  assert.match(script, /delete env\.ELECTRON_RUN_AS_NODE/)
  assert.match(script, /process\.kill\(pid, 0\)/)
  assert.match(script, /setTimeout\(tick, 1000\)/)
})

test('post-exit watcher: launches detached node watcher with both pids', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dcm-post-exit-watch-'))
  try {
    const calls: Array<{ command: string; args: string[]; options: unknown }> = []
    const launch = launchPostExitWatcher(dir, {
      pids: [111, 222], appPath: '/tmp/DeepSeek Harness', execPath: '/tmp/node', electron: true,
      env: { PATH: '/bin' },
      spawnImpl: (command, args, options) => {
        calls.push({ command, args, options })
        return { pid: 999, unref: () => undefined }
      },
    })
    assert.equal(launch.pid, 999)
    assert.equal(launch.watcherPath, path.join(dir, POST_EXIT_WATCHER_FILE))
    assert.equal(calls.length, 1)
    assert.equal(calls[0]!.command, '/tmp/node')
    assert.equal(calls[0]!.args[0], launch.watcherPath)
    assert.equal(calls[0]!.args[1], '111,222')
    assert.equal(calls[0]!.args[2], '/tmp/DeepSeek Harness')
    assert.equal((calls[0]!.options as { detached: boolean }).detached, true)
    assert.equal((calls[0]!.options as { env: NodeJS.ProcessEnv }).env['ELECTRON_RUN_AS_NODE'], '1')
    assert.equal(await fs.readFile(launch.watcherPath, 'utf8'), buildPostExitWatcherScript())
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('post-exit startup consumption: runs once after startup and clears the job', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dcm-post-exit-consume-'))
  try {
    queuePostExitJob(dir, 'git', { pid: 123 })
    let called = 0
    let logged = ''
    startPostExitConsumption({
      syncDir: dir,
      isStarted: () => true,
      runOnce: async (channel) => { called += 1; assert.equal(channel, 'git'); return { status: 'success' } },
      log: (line) => { logged = line },
    })
    for (let i = 0; i < 100 && readPostExitJob(dir) !== null; i++) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(called, 1)
    assert.equal(readPostExitJob(dir), null)
    assert.match(logged, /post-exit sync finished/)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
