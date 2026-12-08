## 变更摘要

<!-- 简要说明本次 PR 解决的问题、新增能力或优化点 -->

## 关联 Issue

<!-- 如适用，请填写 Closes #123 -->

## 验证结果

- [ ] `npm run typecheck` 通过
- [ ] `npm run lint` 通过（0 warnings）
- [ ] `npm run build` 通过
- [ ] `npm test` 通过

## 开源与跨端红线自检

- [ ] `package.json` 的 `dependencies` 仍为空（保持零外部运行时依赖）
- [ ] `src/` 未引入 `BigInt`、`**` 幂运算、`instanceof ArrayBuffer`/`Uint8Array` 及裸 `URL`/`AbortController`/`queueMicrotask`/`globalThis`
- [ ] 如修改公开 API 或行为，已同步更新相关文档（`README.md` / `README.zh-CN.md` / `CHANGELOG.md`）
