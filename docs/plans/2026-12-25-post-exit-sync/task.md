# 任务清单 — 退出后同步

- [x] T1 `src/sync/post-exit.ts`：待办读写/认领与 watcher 脚本生成，并加 `src/sync/post-exit.test.ts`
  - 步骤：写失败测试 → 跑失败 → 最小实现 → 跑通过
- [x] T2 `src/sync/autosync-scheduler.ts`：增加 `forceEnabled` 并补测试
  - 接口：Consumes `AutosyncRunOptions`；Produces `forceEnabled?: boolean`
  - 步骤：写失败测试 → 跑失败 → 最小实现 → 跑通过
- [x] T3 `src/routes/sync.ts`：新增 `POST /api/dsh-config-manager/sync/post-exit` 并补路由测试
  - 步骤：写失败测试 → 跑失败 → 最小实现 → 跑通过
- [x] T4 `src/client`：同步通道卡按钮 + `SyncApi.queuePostExit` + zh/en 文案 + 测试
  - 步骤：写失败测试 → 跑失败 → 最小实现 → 跑通过
- [x] T5 `src/index.ts`：启动后消费待办；更新 `docs/architecture/sync.md` 与 `CHANGELOG.md` `## [Unreleased]`
  - 步骤：基线检查 → 修改 → 复验
- [x] T6 构建、运行 `npm run check:all`、把本地 desktop profile 切到 fork 构建并验证
