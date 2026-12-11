# Demo 开发说明

本目录只在 `build:demo` 时打包，正式构建不包含。页面复用原版 UI，差异由 `transport.ts` 的内存接口模拟；刷新页面即恢复初始状态。

## 数据

- 身份、请求、额度和价格均为确定性合成数据，统一按 UTC 计算，不是厂商报价或真实账号。
- 模型 ID 取自各厂商官方模型文档（2026-11-13 查阅），只用于演示，不代表任何账号可用。
- 耗时分布来自 `latency-profile.json`，只含聚合数值。替换时使用只读快照：

  ```bash
  python3 scripts/demo/extract_latency_profile.py /path/to/read-only-snapshot.db web/src/demo/latency-profile.json
  ```

- `fixture.json` 只用于 `check.py` 的白名单检查，不参与场景生成。
- 排行榜读取公开排行服务（`ranking.router-for.ai`）的只读接口，加入排行榜在 Demo 中不可用。

## 构建与检查

```bash
npm --prefix web run build:demo
python3 scripts/demo/check.py --demo web/dist-demo --production web/dist
```

发布 v2 及以上正式版后，`.github/workflows/demo.yml` 自动部署到 GitHub Pages。
