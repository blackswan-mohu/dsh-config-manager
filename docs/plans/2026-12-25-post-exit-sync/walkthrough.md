# Walkthrough — 退出后同步

> 状态：done

## 1 改动

- `src/sync/post-exit.ts`：`post-exit.json` 待办读写/认领、detached watcher 脚本生成与拉起、`startPostExitConsumption()` 启动消费。watcher 等当前 host pid 与父 pid 都退出后，重新拉起应用（不继承 `ELECTRON_RUN_AS_NODE`）。
- `src/sync/autosync-scheduler.ts` 与 `src/sync/v2/coordinator/host-autosync.ts`：`AutosyncRunOptions.forceEnabled` / `includeManualOptIns`，仅 post-exit 入口使用（显式勾选的 sessions 等手动分区与手动同步同口径放行；普通自动同步过滤不变）。
- `src/routes/sync.ts`：新增 `POST /api/dsh-config-manager/sync/post-exit`；`src/routes/context.ts` 增加测试用 `spawnPostExitWatcher` seam。
- `src/index.ts`：lifecycle 启动后调用 `startPostExitConsumption()`，复用 `scheduler.runOnce(..., { reason: 'post-exit', forceEnabled: true })`。
- `src/client/sync/SyncChannelCard.tsx`、`SyncPanel.tsx`、`sync-api.ts`、`common/infra/routes.ts`、`sync-locales.ts`：通道卡新增「退出后同步」按钮、请求方法、zh/en 文案与 toast。
- 测试：`src/sync/post-exit.test.ts`、`src/sync/autosync-scheduler.test.ts`、`tests/route/sync-post-exit-route.test.ts`；同步更新路由计数快照与围栏测试。
- 文档：`docs/architecture/sync.md`、`CHANGELOG.md` 的 `## [Unreleased]`；`scripts/check-layout.mjs` 的 sync 平铺计数登记与 `docs/audits/agent-context-inventory.generated.md`。

## 2 验证证据

| 项 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `npm run typecheck` | PASS（exit 0） |
| 相关测试 | `node --test src/sync/post-exit.test.ts src/sync/autosync-scheduler.test.ts tests/route/sync-post-exit-route.test.ts tests/route/route-parity.test.ts tests/route/route-fence.test.ts` | PASS（119 pass / 0 fail） |
| 构建 | `npm run build` | PASS（host tsc + client tsdown，exit 0） |
| 仓库总门 | `npm run check:all` | PASS（exit 0） |
| 本地安装 | `plugin_manager` remove + install 本 fork 目录；`config_list_snapshots` 可调用 | PASS；profile 依赖为 `link:/Users/bytedance/Documents/deepseek-harness/default-workspace/dsh-config-manager` |
| 全量测试 | `npm test` | 本轮 FAIL，非本改动：并发运行 check:all 时 consult-source 因本机可用内存不足失败（单独重跑通过）；`rollback-*` 出现 Node 26 `FileHandle ... closed during garbage collection`；foreign 真机取样依赖本机 `~/.gemini`/`~/.cursor`/Hermes 数据；均与 post-exit 代码无关 |

## 3 验收判定

| AC | 判定 | 证据 |
|---|---|---|
| AC1 | PASS | 路由测试：合法通道 200 + 写待办；非法通道 400；spawn 失败清待办 |
| AC2 | PASS | `startPostExitConsumption` 测试：启动后调用 `runOnce('git')` 一次并清待办；调度器 `forceEnabled` 测试通过 |
| AC3 | PASS | 调度器测试：`forceEnabled: true` 绕过 `disabled`；缺省仍 `disabled` |
| AC4 | PASS（构建/类型）；点击未验证 | `lib/client.js` 含 `post-exit` 路由与「退出后同步」文案，typecheck/build 通过；未在浏览器实际点击 |
| AC5 | PASS | 相关测试、typecheck、build、check:all 全过；本地 desktop profile 已 link 到 fork 构建并 application applied |

## 4 决策 / 偏差（Ruling）

- Ruling: 用「重启后由现有调度器消费待办」代替「完全离线同步引擎」 — 当前同步引擎依赖 DSH host 服务且 CLI 不能启动 desktop profile，复制引擎风险高 — 代价是同步发生在下次应用启动后而不是退出后的纯脚本里；watcher 会自动重新拉起应用。

## 5 未验证 / 遗留

- 全量测试中的环境类失败（内存预算、Node 26 FileHandle GC、本机取样）未在本轮修复。
- 真实退出→自动重开→执行同步的端到端流程尚未在用户会话中点击验证（会关闭当前 DSH 会话，留待用户使用时触发）；已用单测覆盖待办/启动消费/forceEnabled。
- UI 按钮点击未在浏览器中实际操作。
