import type { UserRepository } from '../../db/repositories/types.js';
import { ROUTES } from '../../protocol/routes.js';
import type { LobbyServer } from '../session.js';

export function registerStoryHandlers(lobby: LobbyServer, users: UserRepository): void {
  lobby.registerHandler(ROUTES.stageStart, (_session, msg) => ({
    code: 0,
    stageId: msg.body.stageId ?? 0,
  }));

  lobby.registerHandler(ROUTES.stageClear, (session, msg) => {
    if (session.userId !== null) {
      const user = users.findById(session.userId);
      if (user) {
        const stageId = String(msg.body.stageId ?? msg.body.missionId ?? '0');
        const nextProgress = {
          ...user.storyProgress,
          [stageId]: { cleared: true, clearedAt: Date.now() },
        };
        users.updateJsonField(session.userId, 'storyProgress', nextProgress);
      }
    }
    return { code: 0, rewards: [] };
  });
}
