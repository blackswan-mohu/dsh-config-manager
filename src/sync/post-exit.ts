/**
 * 退出后同步（post-exit）的待办与 watcher。
 *
 * DSH 的同步引擎运行在 host 进程内（见 docs/architecture/sync.md）。这里不复制引擎，
 * 而是登记一条一次性待办：生成一个 detached watcher，等当前 host 与 Electron 主进程都
 * 退出后重新拉起应用；新进程启动并完成启动分类后，由 src/index.ts 消费待办并调用现有
 * AutoSyncScheduler.runOnce() 跑一轮同步。
 */
import { spawn } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SYNC_CHANNELS } from '../utils/shared-constants.ts'
import type { SyncTransportType } from './sync-config.ts'

export const POST_EXIT_JOB_FILE = 'post-exit.json'
export const POST_EXIT_WATCHER_FILE = 'post-exit-watch.mjs'
export const POST_EXIT_LOG_FILE = 'post-exit-watch.log'

export interface PostExitJob {
  readonly version: 1
  readonly action: 'sync'
  readonly channel: SyncTransportType
  readonly createdAt: string
  readonly sourcePid: number
}

export function isPostExitChannel(value: unknown): value is SyncTransportType {
  return typeof value === 'string' && (SYNC_CHANNELS as readonly string[]).includes(value)
}

export function postExitJobPath(syncDir: string): string {
  return join(syncDir, POST_EXIT_JOB_FILE)
}

/** 读取待办；文件缺失 / 损坏 / 形状不对一律当没有（不猜、不抛）。 */
export function readPostExitJob(syncDir: string): PostExitJob | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(postExitJobPath(syncDir), 'utf8'))
    if (raw === null || typeof raw !== 'object') return null
    const rec = raw as Record<string, unknown>
    if (rec['version'] !== 1 || rec['action'] !== 'sync' || !isPostExitChannel(rec['channel'])) return null
    if (typeof rec['createdAt'] !== 'string' || typeof rec['sourcePid'] !== 'number') return null
    return {
      version: 1,
      action: 'sync',
      channel: rec['channel'],
      createdAt: rec['createdAt'],
      sourcePid: rec['sourcePid'],
    }
  } catch {
    return null
  }
}

export function writePostExitJob(syncDir: string, job: PostExitJob): void {
  writeFileSync(postExitJobPath(syncDir), JSON.stringify(job), 'utf8')
}

export function clearPostExitJob(syncDir: string): void {
  try {
    rmSync(postExitJobPath(syncDir), { force: true })
  } catch {
    // 清不掉待办不应让同步本身失败；下次启动会再次读到它。
  }
}

/** 登记待办。channel 由调用方先校验（isPostExitChannel）。 */
export function queuePostExitJob(
  syncDir: string,
  channel: SyncTransportType,
  opts: { now?: Date; pid?: number } = {},
): PostExitJob {
  const job: PostExitJob = {
    version: 1,
    action: 'sync',
    channel,
    createdAt: (opts.now ?? new Date()).toISOString(),
    sourcePid: opts.pid ?? process.pid,
  }
  writePostExitJob(syncDir, job)
  return job
}

/** 一次性认领：只返回不是当前进程登记的待办，并在认领时删除。 */
export function claimPostExitJob(syncDir: string, currentPid: number): PostExitJob | null {
  const job = readPostExitJob(syncDir)
  if (job === null || job.sourcePid === currentPid) return null
  clearPostExitJob(syncDir)
  return job
}

/**
 * watcher 脚本（Node ESM）。它不访问 DSH 内部模块，只用 process.kill 等 pid 消失，
 * 再以正常应用进程重新启动（不能继承 ELECTRON_RUN_AS_NODE，否则 Electron 会当 Node 跑）。
 */
export function buildPostExitWatcherScript(): string {
  return [
    "import { spawn } from 'node:child_process'",
    "import { appendFileSync } from 'node:fs'",
    '',
    "const [pidsArg = '', appPath = '', logPath = ''] = process.argv.slice(2)",
    "const pids = pidsArg.split(',').map((v) => Number(v)).filter((v) => Number.isInteger(v) && v > 0)",
    "const log = (line) => { try { appendFileSync(logPath, new Date().toISOString() + ' ' + line + '\\n') } catch {} }",
    "const alive = (pid) => { try { process.kill(pid, 0); return true } catch (error) { return error && error.code === 'EPERM' } }",
    'const tick = () => {',
    '  if (pids.some(alive)) { setTimeout(tick, 1000); return }',
    "  log('DSH exited; relaunching app')",
    '  setTimeout(() => {',
    '    try {',
    '      const env = { ...process.env }',
    '      delete env.ELECTRON_RUN_AS_NODE',
    '      const child = spawn(appPath, [], { detached: true, stdio: "ignore", env })',
    '      child.unref()',
    "      log('app launched: ' + appPath)",
    "    } catch (error) { log('app launch failed: ' + (error && error.message ? error.message : String(error))) }",
    '    process.exit(0)',
    '  }, 1500)',
    '}',
    'tick()',
    '',
  ].join('\n')
}

export interface PostExitSpawnChild {
  readonly pid?: number
  unref?: () => void
}

export type PostExitSpawn = (
  command: string,
  args: string[],
  options: { detached: boolean; stdio: 'ignore'; env: NodeJS.ProcessEnv },
) => PostExitSpawnChild

export interface LaunchPostExitWatcherOptions {
  pids?: readonly number[]
  appPath?: string
  execPath?: string
  electron?: boolean
  env?: NodeJS.ProcessEnv
  spawnImpl?: PostExitSpawn
}

export interface PostExitWatcherLaunch {
  readonly watcherPath: string
  readonly pid: number | null
}

/** 写 watcher 脚本并以 detached 子进程拉起。失败会抛出，让路由如实报错。 */
export function launchPostExitWatcher(
  syncDir: string,
  opts: LaunchPostExitWatcherOptions = {},
): PostExitWatcherLaunch {
  const watcherPath = join(syncDir, POST_EXIT_WATCHER_FILE)
  writeFileSync(watcherPath, buildPostExitWatcherScript(), { encoding: 'utf8', mode: 0o700 })
  const pids = (opts.pids ?? [process.pid, process.ppid]).filter((pid) => Number.isInteger(pid) && pid > 0)
  const appPath = opts.appPath ?? process.execPath
  const env: NodeJS.ProcessEnv = { ...(opts.env ?? process.env) }
  if (opts.electron ?? process.versions.electron !== undefined) env['ELECTRON_RUN_AS_NODE'] = '1'
  const spawnImpl: PostExitSpawn = opts.spawnImpl ?? spawn
  const child = spawnImpl(opts.execPath ?? process.execPath, [
    watcherPath,
    pids.join(','),
    appPath,
    join(syncDir, POST_EXIT_LOG_FILE),
  ], { detached: true, stdio: 'ignore', env })
  child.unref?.()
  return { watcherPath, pid: child.pid ?? null }
}

export interface PostExitConsumptionDeps {
  readonly syncDir: string
  /** 当前 lifecycle 是否已经真正启动（启动分类 NORMAL）。 */
  readonly isStarted: () => boolean
  /** 复用 AutoSyncScheduler.runOnce；由宿主绑定 forceEnabled/reason。 */
  readonly runOnce: (channel: SyncTransportType) => Promise<{ readonly status: string; readonly skipReason?: string }>
  readonly log: (line: string, level: 'info' | 'warn') => void
}

/**
 * 新进程启动后消费上一进程登记的待办。只等待 lifecycle 启动（最多 60 s），不阻塞 apply()；
 * 如果启动自动同步正在跑，短暂重试；其他 skipped 也清待办（本次显式请求已经得到答复）。
 * 启动分类一直不通过时保留待办，下次启动再试。
 */
export function startPostExitConsumption(deps: PostExitConsumptionDeps): void {
  if (readPostExitJob(deps.syncDir) === null) return
  const sleep = (ms: number): Promise<void> => new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
  void (async () => {
    for (let i = 0; i < 120 && !deps.isStarted(); i++) await sleep(500)
    if (!deps.isStarted()) return
    for (let attempt = 0; attempt < 10; attempt++) {
      const job = readPostExitJob(deps.syncDir)
      if (job === null || job.sourcePid === process.pid) return
      try {
        const result = await deps.runOnce(job.channel)
        if (result.status === 'skipped' && result.skipReason === 'running') {
          await sleep(2000)
          continue
        }
        clearPostExitJob(deps.syncDir)
        deps.log(`post-exit sync finished: ${result.status}${result.skipReason === undefined ? '' : ` (${result.skipReason})`}`, 'info')
        return
      } catch (error) {
        deps.log(`post-exit sync failed: ${error instanceof Error ? error.message : String(error)}`, 'warn')
        return
      }
    }
  })()
}
