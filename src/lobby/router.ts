import type { ServerConfig } from '../config.js';
import type {
  BattleRecordRepository,
  FriendRepository,
  UserRepository,
} from '../db/repositories/types.js';
import type { KcpBattleServer } from '../kcp/server.js';
import { registerEntryHandlers } from './handlers/entryHandler.js';
import { registerFriendHandlers } from './handlers/friendHandler.js';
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
  rooms: RoomManager;
  kcpServer: KcpBattleServer;
}

export function registerAllLobbyHandlers(deps: RouterDeps): void {
  registerEntryHandlers(deps.lobby, deps.users, deps.config);
  registerMatchHandlers(deps.lobby, deps.rooms);
  registerUserHandlers(deps.lobby, deps.users, deps.battles, deps.kcpServer, deps.config);
  registerStoryHandlers(deps.lobby, deps.users);
  registerFriendHandlers(deps.lobby, deps.users, deps.friends, deps.rooms);
  registerStubHandlers(deps.lobby);

  deps.lobby.onDisconnect((session) => {
    if (session.userId !== null) {
      deps.rooms.handleDisconnect(session.userId);
    }
  });
}
