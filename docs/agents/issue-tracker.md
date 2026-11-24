# 事项跟踪

- 每个功能使用 `.scratch/<feature>/`，规格写入 `spec.md`。
- 实施事项单独写入 `issues/<NN>-<slug>.md`，从 `01` 编号。
- 发布时按上述路径创建文件。读取时使用给定路径或功能内的事项编号。
- 文件顶部用 `Status:` 记录分诊标签。讨论追加到 `## Comments`。

## Wayfinder

- `map.md` 记录 Notes、Decisions-so-far 和 Fog。子事项沿用 `issues/` 编号，`Type:` 可用 `research`、`prototype`、`grilling`、`task`。
- `Blocked by: NN, NN` 列出依赖。等依赖均为 `resolved` 后，按编号挑选首个可处理且未认领的事项。
- 开工前写入 `Status: claimed`。完成时在 `## Answer` 记录结论，更新为 `Status: resolved`，并把摘要和链接加到地图的 Decisions-so-far。
