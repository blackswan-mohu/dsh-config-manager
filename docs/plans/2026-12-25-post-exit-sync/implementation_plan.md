# 退出后同步（implementation plan）

**Goal:** 给 `dsh-config-manager` 增加「退出后同步」：同步页登记一次同步，当前 DSH 进程退出后由独立 watcher 拉起应用；新进程启动后消费一次性待办，复用现有同步引擎完成一轮同步。

**依据：** 用户 2026-12-25 的确认（「给 fork 加退出后同步」）；`AGENTS.md`、`docs/architecture/sync-rules.md`、`docs/architecture/sync.md`。

## 0 已核实事实

- 同步引擎跑在 DSH host 进程内：`SyncEngine` 由 `src/index.ts` 的 `makeSyncEngine()` 构造；CLI 没有同步子命令（`docs/architecture/sync.md` §2.3）。
- 自动同步统一走 `AutoSyncScheduler.runOnce()`（`src/sync/autosync-scheduler.ts`），但 `runOnceInternal()` 在 `cfg.enabled === false` 时直接返回 `skipped/disabled`（同文件 940 行）。
- 调度器只在启动分类为 NORMAL 后由 `createHostLifecycle` 启动（`src/core/host-schedulers/lifecycle-hooks.ts`）。
- DSH 桌面端的 host 是 Electron 主进程的子进程；CLI 拒绝直接启动 `desktop` profile（真机命令：`profile "desktop" is managed exclusively by the Electron application`）。
- 当前代码没有退出后同步/脚本相关实现；参考插件 `dsh-profile-config-sync` 的 `runtime/post-exit.mjs` 用 detached watcher 等旧进程退出后再执行。

## 1 决策

| # | 决策 | 理由 |
|---|---|---|
| 1 | 不新写离线同步引擎；watcher 等退出后重新拉起应用，新进程启动后用现有 `AutoSyncScheduler.runOnce()` 跑一轮 | 避免复制同步/合并/冲突/插件安装语义，也避免 CLI 不能启动 desktop profile 的限制 |
| 2 | 待办文件落在当前 syncDir 的 `post-exit.json`，一次只保留一条，记录 action/channel/sourcePid/createdAt | 与 syncDir 同生命周期，随 profile 作用域隔离 |
| 3 | 给 `runOnce` 增加 `forceEnabled` 选项，仅 post-exit 入口使用 | 用户明确点「退出后同步」时应执行一次，不要求先开自动同步总开关 |
| 4 | watcher 是生成在数据目录的 Node 脚本；等待 host pid 与父 pid 都退出后，用当前可执行文件重新启动应用 | 避免旧实例尚未退出时写配置；复用 `resolveDirectCliRunner` 的 Electron-as-Node 方式 |
| 5 | 新启动进程只在 lifecycle 已启动后消费待办；失败/被 SAFE MODE 阻断时保留待办供下次启动重试 | 与「只在启动分类 NORMAL 后启动调度器」的现有安全边界一致 |

## 2 改动面

- `src/sync/post-exit.ts`：待办读写、一次性认领、watcher 脚本生成与拉起。
- `src/sync/autosync-scheduler.ts`：`AutosyncRunOptions.forceEnabled`。
- `src/routes/sync.ts`：`POST /api/dsh-config-manager/sync/post-exit`。
- `src/index.ts`：启动后消费待办。
- `src/client/sync/SyncChannelCard.tsx`、`SyncPanel.tsx`、`sync-api.ts`、`common/infra/routes.ts`、`sync-locales.ts`：按钮、接口、zh/en 文案。
- 文档面：`docs/architecture/sync.md`、`CHANGELOG.md` 的 `## [Unreleased]`。

## 3 验收标准

| AC | 判据 |
|---|---|
| AC1 | 有效通道调用 `POST /sync/post-exit` 后写入 `post-exit.json` 并返回 queued；非法通道被拒绝 |
| AC2 | 新进程在 lifecycle 启动后读取待办，调用 `runOnce(channel, { reason: 'post-exit', forceEnabled: true })`，成功后清理待办 |
| AC3 | `runOnce` 在 `forceEnabled: true` 时即使自动同步开关关闭也执行；缺省行为不变 |
| AC4 | 同步通道卡有「退出后同步」按钮，点击后 toast 提示已登记；zh/en 文案都有 |
| AC5 | 相关测试、`npm run typecheck`、`npm run build`、`npm run check:all` 通过；本地 desktop profile 已切到 fork 构建并可用 |

## 4 边界 / 风险

- 用户登记后不退出/不再启动应用：待办保留，不影响正常使用。
- 启动分类 BLOCKED：不执行、不删除待办，下一次 NORMAL 启动再试。
- watcher 与应用退出存在竞态：等 host pid 和父 pid 都消失再拉起；拉起失败只写日志，不丢待办。
- 只支持一个待办；后登记的覆盖前一条（UI 无并发场景）。
- 不在本轮实现：离线引擎、退出后立即执行（不等下次启动）、自动退出客户端。

## 5 非目标

- 不修改 `dsh-profile-config-sync`，不替换 `dsh-config-manager`。
- 不改变现有自动同步、手动推送/拉取的安全语义与确认流程。
