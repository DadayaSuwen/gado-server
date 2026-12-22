# B → C 长期演进路线图

本项目采用 **模块化单体 + Repository 抽象层** 架构：在 B 阶段只需一台轻量云服务器（1C1G/2C2G）零外部依赖即可跑通联机，同时为未来 C 阶段完整复刻网游功能预留了平滑升级路径。

## 阶段 B（当前已完成基础骨架）
- [x] **HTTP Gateway**：`/region`、`/`（Passport）、`/gameUpdate`、`/login`、`/register`、`/serverList`、`/selectServer`、`/health`
- [x] **Pomelo v0.3.0 TCP 大厅协议**：完整握手、心跳、LEB128 变长消息 ID、JSON 载荷、分包粘包流式解码
- [x] **房间与匹配系统**：创建房间、加入房间、退出房间、快速匹配队列、选人同步、准备开战、加载进度同步、好友邀请推送
- [x] **KCP UDP 帧同步对战服**：纯 TS 标准 `ikcp` 实现（24 字节头、分片重组、ACK、快速重传、`nodelay(1,10,2,1)`），运行 Pomelo `battle.*` 协议，20Hz 锁步广播 `onFrameRolesKeyData`，支持 `packageLoss` 补帧与 `battleEnd` 战绩/帧数据落盘
- [x] **SQLite 持久化**：账号、英雄/皮肤、设置、好友关系、黑名单、剧情进度、对战录像帧数据
- [x] **CI/CD 一键部署**：Dockerfile + GitHub Actions 自动构建镜像推送 GHCR 并 SSH 部署到服务器

## 阶段 C（未来扩展方向）

### 1. 存储层升级（SQLite → PostgreSQL + Redis）
- `src/db/repositories/types.ts` 已定义 `UserRepository` / `FriendRepository` / `BattleRecordRepository` 接口。
- 未来只需新增 `src/db/pg/` 实现替换 `Sqlite*Repository`，所有业务 Handler 无需改动。
- 引入 **Redis** 存储在线 Session 映射、匹配队列、聊天频道 Pub/Sub、分布式房间锁。

### 2. 排位赛与排行榜（Ranking / Elo / 赛季结算）
- 使用 `rankings` 表按 `season_id` 维护段位、星级、Elo 分数。
- 接入 `initRankingInfo`、`getRankingTop`、`showNewSeason`、`rankingSettlementTest`。
- 补充防刷分与掉线判负逻辑（`kcpDisconnected` 宽限期重连检测）。

### 3. 完整社交与商业化闭环
- **世界/私聊聊天**：基于 `chatHandler.*` 持久化近期消息并按频道广播 `onChatInfo`。
- **邮件与奖励**：基于 `mails` 表实现 `readMail`、`receiveMailAttachment`、`receiveReward`、`deleteMail`。
- **商城与道具**：解析客户端 `jsondata.assetbundle` 内的商品表生成服务端只读目录，在 `shopHandler.*` 做货币校验与原子扣费。
- **成就 / 头像 / 表情 / 皮肤**：完善解锁条件和装配校验。

### 4. 回放中心与一致性校验（Replay & Anti-Desync）
- `battle_records.frames_json` 已保存完整逐帧输入记录；C 阶段可将其改为独立对象存储（如 MinIO / S3）并提供帧摘要校验，接入 `battleRecordList` / `searchBattleRecord` / `likeTopBattleRecord`。
- 增加定期状态哈希上报机制，定位双端不同步问题。

### 5. 多节点战斗服水平扩展
- 当在线对战房间增多时，将 `src/kcp/` 单独拆分为无状态战斗节点进程（可多机多地域部署，如华东/华南/海外）。
- 大厅服根据延迟在 `selectBattleServer` 和 `onEnterRoom` 中动态下发最近的 `kcpIp:kcpPort`。
