import type { ServerConfig } from '../config.js';
import type {
  AnnouncementRepository,
  BattleRecordRepository,
  ChatRepository,
  FriendRepository,
  MailRepository,
  RankingRepository,
  ReportRepository,
  UserMetaRepository,
  UserRepository,
} from '../db/repositories/types.js';
import type { KcpBattleServer } from '../kcp/server.js';
import { registerChatHandlers } from './handlers/chatHandler.js';
import { registerEntryHandlers, type EntryContext } from './handlers/entryHandler.js';
import { notifyFriendsStatusChange, registerFriendHandlers } from './handlers/friendHandler.js';
import { registerMatchHandlers } from './handlers/matchHandler.js';
import { registerStoryHandlers } from './handlers/storyHandler.js';
import { registerStubHandlers } from './handlers/stubHandlers.js';
import { registerUserHandlers } from './handlers/userHandler.js';
import type { RoomManager } from './roomManager.js';
import type { LobbyServer } from './session.js';

export interface RouterDeps {
  config: ServerConfig;
  lobby: LobbyServer;
  users: UserRepository;
  friends: FriendRepository;
  battles: BattleRecordRepository;
  chats: ChatRepository;
  meta: UserMetaRepository;
  mails: MailRepository;
  rankings: RankingRepository;
  announcements: AnnouncementRepository;
  reports: ReportRepository;
  rooms: RoomManager;
  kcpServer: KcpBattleServer;
}

export function registerAllLobbyHandlers(deps: RouterDeps): void {
  const entryCtx: EntryContext = {
    meta: deps.meta,
    mails: deps.mails,
    rankings: deps.rankings,
    announcements: deps.announcements,
  };
  registerEntryHandlers(deps.lobby, deps.users, deps.friends, deps.rooms, deps.kcpServer, deps.config, entryCtx);
  registerMatchHandlers(
    deps.lobby,
    deps.rooms,
    deps.users,
    deps.chats,
    deps.rankings,
    deps.meta,
    deps.battles,
  );
  registerUserHandlers(deps.lobby, deps.users, deps.battles, deps.kcpServer, deps.config, {
    meta: deps.meta,
    mails: deps.mails,
    rankings: deps.rankings,
    reports: deps.reports,
    entryCtx,
  });
  registerStoryHandlers(deps.lobby, deps.users);
  registerFriendHandlers(deps.lobby, deps.users, deps.friends, deps.rooms);
  registerChatHandlers(deps.lobby, deps.users, deps.chats, deps.reports);
  registerStubHandlers(deps.lobby, deps.users, deps.meta, deps.reports, deps.config);

  deps.lobby.onDisconnect((session) => {
    if (session.userId !== null) {
      deps.rooms.handleDisconnect(session.userId);
      notifyFriendsStatusChange(deps.lobby, deps.users, deps.friends, session.userId, false);
    }
  });
}
