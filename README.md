# gado-server（鬼斗 / Gado Fight 自建私服）

基于 **Node.js 22 + TypeScript**（零运行时第三方依赖）实现的《鬼斗》（Gado Fight）自建服务端项目，目标支持：
- **阶段 B**：朋友开黑联机（HTTP 登录/入口 + Pomelo TCP 大厅/好友/房间/匹配 + UDP KCP 帧同步对战服）
- **阶段 C**：完整网游复刻（排行榜、聊天、邮件、商店、回放中心、PostgreSQL/Redis 扩展）——详见 [docs/ROADMAP.md](docs/ROADMAP.md)

## 架构概览

```text
游戏客户端 (Gado.exe)
  ├── HTTP  :8080/tcp  ── src/http/server.ts     (/region, /, /gameUpdate, /login, /register, /serverList, /selectServer, /health)
  ├── TCP   :3010/tcp  ── src/lobby/             (Pomelo v0.3.0 大厅、房间、匹配、好友、剧情、设置)
  └── UDP   :3020/udp  ── src/kcp/               (标准 KCP + Pomelo 锁步帧同步对战服)
                             └── src/db/         (SQLite 持久化，Repository 接口可平滑升级 PostgreSQL)
```

## 快速本地启动

环境要求：**Node.js >= 22.13**

```bash
npm install
npm run typecheck
npm test        # 编译并运行 Pomelo / KCP / 双人联机端到端 E2E 测试
npm start       # 启动服务端（默认 HTTP 8080 / TCP 3010 / UDP 3020）
```

或者使用 Docker Compose：

```bash
cp .env.example .env
docker compose up -d --build
curl http://127.0.0.1:8080/health
```

## GitHub Actions 一键部署到云服务器

### 1. 服务器一次性初始化（Ubuntu / Debian）
在你的云服务器上执行：
```bash
bash deploy/setup-server.sh
```
并在云厂商控制台的**安全组 / 防火墙**中放行：
- `8080/tcp`（HTTP 入口与更新接口）
- `3010/tcp`（Pomelo 大厅 TCP）
- `3020/udp`（KCP 帧同步战斗 UDP —— **务必是 UDP**）

### 2. 配置 GitHub Repository Secrets
打开仓库 → `Settings` → `Secrets and variables` → `Actions` → `New repository secret`：

| Secret 名称 | 必填 | 说明 |
|---|---|---|
| `SERVER_HOST` | 是 | 云服务器公网 IP |
| `SERVER_USER` | 是 | SSH 用户名（如 `root` 或 `ubuntu`） |
| `SERVER_SSH_KEY` | 是 | SSH 私钥全文 |
| `SERVER_SSH_PORT` | 否 | SSH 端口，默认 `22` |
| `PUBLIC_HOST` | 否 | 下发给客户端连接的公网 IP 或域名（默认同 `SERVER_HOST`） |
| `HTTP_PORT` | 否 | 默认 `8080` |
| `TCP_PORT` | 否 | 默认 `3010` |
| `KCP_PORT` | 否 | 默认 `3020` |
| `SERVER_NAME` | 否 | 游戏内显示的区服名（默认 `鬼斗自建服 1区`） |

### 3. 一键部署
- **推送代码自动部署**：推送到 `main` 分支后自动触发构建并推送到 GHCR，然后 SSH 拉取镜像重启并校验 `/health`。
- **手动一键部署**：进入仓库 `Actions` → `Deploy to Server` → 点击 **Run workflow**。

## 客户端连接 / 切换工具

仓库内置了 `tools/switch-server.mjs`（**不会改动** `SteamManager` 或 `steam_api64.dll`，且始终基于 `.bak` 还原切换）：

```bash
# 查看当前客户端状态
node tools/switch-server.mjs status

# 指向你的自建服（URL 长度 <= 28 字符时自动安全修改 PASSPORT_URL；更长时会自动提示 hosts 配置方式）
node tools/switch-server.mjs server --url http://127.0.0.1:8080/

# 切回直启官方单机模式
node tools/switch-server.mjs single

# 还原为 Steam 原版 Assembly-CSharp.dll
node tools/switch-server.mjs restore
```

> 说明：由于客户端首次实际联机时部分接口回包字段可能需要微调，建议联机调试时给游戏加上 `-logFile gado.log` 参数启动，结合服务端 `LOG_LEVEL=debug` 日志快速对齐字段。

## 游戏预览
<img width="642" height="392" alt="image" src="https://github.com/user-attachments/assets/9682041a-a2ab-4332-bb8e-9b7a8e7c726d" />


## 目录结构

- `src/protocol/`：Pomelo v0.3.0 编解码、标准 KCP ARQ 协议、全量 80 条路由常量
- `src/db/`：SQLite Schema 迁移与 Repository 接口实现
- `src/http/`：HTTP Gateway
- `src/lobby/`：TCP 大厅会话、房间/匹配状态机与各域 Handler
- `src/kcp/`：UDP KCP 服务与锁步帧同步房间
- `tests/`：Pomelo 单测、KCP 单测与完整双人 HTTP→TCP→KCP 联机 E2E 测试
- `deploy/` & `.github/workflows/`：VPS 初始化脚本、CI 检查与一键部署流水线
