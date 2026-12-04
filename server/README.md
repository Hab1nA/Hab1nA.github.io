# HAB-1NA Read-only API

给页脚 LIVE 状态条与 `#activity` 贡献日历用的只读聚合接口。零依赖 Node 18+；核心逻辑在 `status-core.mjs` 与 `contributions.mjs`，不依赖 Node API，便于之后移植到别的运行时。

## 运行

```bash
# 只跑 API
node server/server.mjs --port 8787

# 同时托管静态站，接口与页面同源，便于本地预览
GITHUB_TOKEN=... node server/server.mjs --static . --port 8787
```

打开 <http://127.0.0.1:8787/>，页脚会出现状态条；滚到「提交」栏目会加载贡献日历。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `GITHUB_TOKEN` | 空 | 通用 GitHub API token；不设时走未认证公开接口（60 次/小时） |
| `PAGES_TOKEN` | 回退到 `GITHUB_TOKEN` | 只用于 Pages 构建状态；fine-grained token 只需目标仓库的 `Pages: read` |
| `GITHUB_USER` | `Hab1nA` | 取公开事件流的用户 |
| `PAGES_REPO` | `Hab1nA/Hab1nA.github.io` | 查询 Pages 构建状态的仓库 |
| `PROBE_URLS` | `site=https://hab1na.github.io/,github=https://api.github.com/` | 逗号分隔；`name=url` 或只有 `url` |
| `USAGE_FILE` | 空 | 可选 JSON：`{ "todayTokens": 0, "todayCostUsd": 0, "updatedAt": "..." }` |
| `CACHE_TTL` | `300` | 秒；`/api/status` 的进程内缓存 |
| `CONTRIB_API` | `https://github-contributions-api.jogruber.de/v4` | 贡献日历数据源 |
| `CONTRIB_CACHE_TTL` | `3600` | 秒；`/api/contributions` 的进程内缓存 |
| `STATUS_ADMIN_TOKEN` | 空 | 设置后，带 `x-status-token` 头的 `?fresh=1` 才能强制刷新 |
| `ALLOW_ORIGIN` | `*` | 逗号分隔的允许来源；生产为 `https://hab1na.github.io` 加本地预览端口 |
| `HOST` | `127.0.0.1` | 部署到容器或 VPS 时设为 `0.0.0.0` |

## 响应

```json
{
  "ok": true,
  "generatedAt": "2026-12-04T02:28:54.716Z",
  "source": "hab1na-status",
  "github": {
    "latestCommit": {
      "repo": "Hab1nA/CubeSetlistManager",
      "sha": "cacb5a39c1fe...",
      "message": "",
      "at": "2026-12-02T13:07:05Z",
      "url": "https://github.com/Hab1nA/CubeSetlistManager"
    },
    "latestRelease": {
      "repo": "Hab1nA/CubeSetlistManager",
      "tag": "v0.19.0",
      "name": "v0.19.0",
      "at": "2026-12-03T13:02:22Z",
      "url": "https://github.com/Hab1nA/CubeSetlistManager/releases/tag/v0.19.0"
    }
  },
  "site": {
    "pages": {
      "status": "built",
      "commit": "5a5c35221449...",
      "updatedAt": "2026-12-04T02:11:15Z"
    },
    "commit": null
  },
  "probes": [
    { "name": "site", "url": "https://hab1na.github.io/", "ok": true, "status": 200, "ms": 613 }
  ],
  "usage": null,
  "errors": [],
  "cache": { "age": 5, "stale": false, "ttl": 300 }
}
```

- `ok: false` 且 HTTP `503` 表示所有上游都失败，且进程里没有可用的旧快照。
- `cache.stale: true` 表示这次返回的是旧快照（GitHub 或探针暂时不可用）。
- `github` 来自 `/users/{user}/events/public`：取最近一次 PushEvent 与 ReleaseEvent，不额外消耗仓库级请求。
- `site.pages` 只在设置 `GITHUB_TOKEN` 时查询；没有 Pages 权限时为 `null`，此时用公开 commits 接口补一个 `site.commit`，页脚仍能显示正确的 HEAD。
- `errors` 只包含 `github:HTTP 403` / `timeout` 这类摘要，不含 token 或响应正文。

### GET /api/contributions

返回过去 12 个月的逐日 GitHub 贡献：

```json
{
  "ok": true,
  "generatedAt": "2026-12-04T03:10:00.000Z",
  "login": "Hab1nA",
  "source": "github-contributions-api",
  "range": { "from": "2025-11-30", "to": "2026-12-04" },
  "total": 1872,
  "days": [{ "date": "2026-12-04", "count": 3, "level": 1 }],
  "cache": { "age": 12, "stale": false, "ttl": 3600 }
}
```

- 数据来自 GitHub 贡献日历的公开镜像，包含 commit、PR、issue 与 review；`level` 为 0—4。
- 缓存 1 小时；上游失败时返回旧快照并标 `stale`，没有快照时返回 HTTP `503`。
- 页面只有在 `#activity` 接近视口时才发起请求；失败显示重试按钮。

## 行为

- 所有上游并行请求，单项超时默认 4.5 秒。
- `/api/status` 缓存 `CACHE_TTL` 秒，`/api/contributions` 缓存 `CONTRIB_CACHE_TTL` 秒；并发请求复用同一个 in-flight 构建。
- `?fresh=1` 只在配置了 `STATUS_ADMIN_TOKEN` 且请求头带 `x-status-token` 时生效，10 秒内只重建一次，避免被用来刷 GitHub 配额。
- 只有 GET / HEAD / OPTIONS；`Access-Control-Allow-Origin` 可控；不设 Cookie、不读请求体。
- `--static` 只用于本地预览：拒绝 `.git`、点文件、`server/`、`node_modules/` 和路径穿越。

## 部署

Node 主机：

```bash
HOST=0.0.0.0 PORT=8787 \
GITHUB_TOKEN=... \
ALLOW_ORIGIN=https://hab1na.github.io \
node server/server.mjs
```

前面放 Caddy / Nginx 终止 TLS，再设 HTTPS 域名。若要多实例，缓存需要换成共享存储（Redis/KV）；当前实现是每进程一份。

GitHub token：fine-grained token 给公开仓库的 `Contents: read` 与 `Pages: read` 即可；classic token 用 `public_repo`。

## violet 部署（Tailscale Funnel）

violet 是 Android 上的 Debian 13 chroot，没有 systemd；用 supercronic 读 `~/.crontab` 做保活。

```text
/home/xkz/hab1na-status/
├── server/            # 本目录
├── status.env         # chmod 600
├── status.log
└── status.pid
```

`status.env`：

```bash
HOST=127.0.0.1
PORT=8787
CACHE_TTL=300
ALLOW_ORIGIN=https://hab1na.github.io,http://127.0.0.1:8137,http://localhost:8137,http://127.0.0.1:8787,http://localhost:8787
STATUS_ADMIN_TOKEN=...
# PAGES_TOKEN=github_pat_...   # 可选；只给 Pages: read，用于显示 PAGES BUILT
# GITHUB_TOKEN=...             # 可选；没有时用公开 commits 接口取 HEAD
```

`~/.crontab` 加一行（supercronic 保存即重载）：

```cron
* * * * * /home/xkz/hab1na-status/server/violet/keepalive.sh >/dev/null 2>&1
```

Funnel 用 10000，因为 443/8443 已被现有 Serve 占用：

```bash
tailscale funnel --bg --https=10000 8787
tailscale funnel status
```

公网地址：`https://violet.tail4acde8.ts.net:10000/api/status` 与 `.../api/contributions`。页面 `<html>` 上的 `data-status-api` / `data-contrib-api` 已指向它们。

Funnel 依赖 violet 在线；常驻服务不要加 `--static`，只暴露 `/api/status` 与 `/api/contributions`。前端请求失败会自动隐藏或显示重试，不影响静态站。

## 接到页面

在 `index.html` 的 `<html>` 标签上设置：

```html
<html lang="zh-CN"
      data-status-api="https://status.example.com/api/status"
      data-contrib-api="https://status.example.com/api/contributions">
```

不设置时不发请求；本地预览可以用查询参数覆盖：

```text
http://127.0.0.1:8787/?status_api=/api/status
```

请求失败、超时或 `ok:false` 时，页脚状态条保持隐藏，不影响静态站。