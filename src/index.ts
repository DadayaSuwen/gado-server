import { createLogger, loadConfig, type ServerConfig } from './config.js';
import { GameDatabase } from './db/database.js';
import { SqliteBattleRecordRepository } from './db/repositories/battleRepo.js';
import { SqliteChatRepository } from './db/repositories/chatRepo.js';
import { SqliteFriendRepository } from './db/repositories/friendRepo.js';
import { SqliteMailRepository } from './db/repositories/mailRepo.js';
import { SqliteUserMetaRepository } from './db/repositories/metaRepo.js';
import { SqliteAnnouncementRepository, SqliteReportRepository } from './db/repositories/opsRepo.js';
import { SqliteRankingRepository } from './db/repositories/rankingRepo.js';
import { SqliteUserRepository } from './db/repositories/userRepo.js';
import { HttpGateway } from './http/server.js';
import { KcpBattleServer } from './kcp/server.js';
import { RoomManager } from './lobby/roomManager.js';
import { registerAllLobbyHandlers } from './lobby/router.js';
import { LobbyServer } from './lobby/session.js';

export interface GadoServerInstance {
  config: ServerConfig;
  db: GameDatabase;
  users: SqliteUserRepository;
  friends: SqliteFriendRepository;
  battles: SqliteBattleRecordRepository;
  chats: SqliteChatRepository;
  meta: SqliteUserMetaRepository;
  mails: SqliteMailRepository;
  rankings: SqliteRankingRepository;
  announcements: SqliteAnnouncementRepository;
  reports: SqliteReportRepository;
  httpGateway: HttpGateway;
  lobbyServer: LobbyServer;
  kcpServer: KcpBattleServer;
  roomManager: RoomManager;
  ports: {
    http: number;
    tcp: number;
    kcp: number;
  };
  stop(): Promise<void>;
}

export async function startServer(overrides: Partial<ServerConfig> = {}): Promise<GadoServerInstance> {
  const config = loadConfig(overrides);
  const rootLogger = createLogger(config.logLevel);

  const db = new GameDatabase(config.dbPath);
  const users = new SqliteUserRepository(db.db);
  const friends = new SqliteFriendRepository(db.db);
  const battles = new SqliteBattleRecordRepository(db.db);
  const chats = new SqliteChatRepository(db.db);
  const meta = new SqliteUserMetaRepository(db.db);
  const mails = new SqliteMailRepository(db.db);
  const rankings = new SqliteRankingRepository(db.db);
  const announcements = new SqliteAnnouncementRepository(db.db);
  const reports = new SqliteReportRepository(db.db);

  const kcpServer = new KcpBattleServer(
    config,
    createLogger(config.logLevel, 'KCP'),
    users,
    battles,
    rankings,
  );
  const kcpPort = await kcpServer.listen();
  const runtimeConfig: ServerConfig = { ...config, kcpPort };

  const lobbyServer = new LobbyServer(runtimeConfig, createLogger(config.logLevel, 'TCP'));
  const tcpPort = await lobbyServer.listen();
  runtimeConfig.tcpPort = tcpPort;

  const roomManager = new RoomManager(
    runtimeConfig,
    createLogger(config.logLevel, 'ROOM'),
    users,
    lobbyServer,
    kcpServer,
  );

  registerAllLobbyHandlers({
    config: runtimeConfig,
    lobby: lobbyServer,
    users,
    friends,
    battles,
    chats,
    meta,
    mails,
    rankings,
    announcements,
    reports,
    rooms: roomManager,
    kcpServer,
  });

  const httpGateway = new HttpGateway({
    config: runtimeConfig,
    logger: createLogger(config.logLevel, 'HTTP'),
    users,
    announcements,
    reports,
    getStats: () => ({
      onlineUsers: lobbyServer.onlineUserCount,
      activeRooms: roomManager.activeRoomCount,
      activeBattles: kcpServer.activeBattleCount,
    }),
  });
  const httpPort = await httpGateway.listen();
  runtimeConfig.httpPort = httpPort;

  rootLogger.info('Gado Fight server started', {
    publicHost: runtimeConfig.publicHost,
    httpPort,
    tcpPort,
    kcpPort,
    dbPath: runtimeConfig.dbPath,
  });

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    rootLogger.info('Shutting down Gado Fight server...');
    await httpGateway.close();
    await lobbyServer.close();
    await kcpServer.close();
    db.close();
    rootLogger.info('Server stopped cleanly');
  };

  return {
    config: runtimeConfig,
    db,
    users,
    friends,
    battles,
    chats,
    meta,
    mails,
    rankings,
    announcements,
    reports,
    httpGateway,
    lobbyServer,
    kcpServer,
    roomManager,
    ports: { http: httpPort, tcp: tcpPort, kcp: kcpPort },
    stop,
  };
}

// Run as main entrypoint
const isMain = process.argv[1]?.endsWith('index.js') || process.argv[1]?.endsWith('index.ts');
if (isMain) {
  startServer()
    .then((instance) => {
      const shutdown = (): void => {
        instance
          .stop()
          .then(() => process.exit(0))
          .catch(() => process.exit(1));
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err: unknown) => {
      console.error('Fatal startup error:', err);
      process.exit(1);
    });
}
