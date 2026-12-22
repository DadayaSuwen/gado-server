import type { UserRepository } from '../../db/repositories/types.js';
import { PUSH_EVENTS, ROUTES } from '../../protocol/routes.js';
import type { LobbyServer } from '../session.js';
import { buildStoryInfoArray } from '../userSummary.js';

interface ActiveStageState {
  heroId: number;
  stageId: number;
  grade: number;
}

export function registerStoryHandlers(lobby: LobbyServer, users: UserRepository): void {
  const activeStages = new Map<number, ActiveStageState>();

  lobby.registerHandler(ROUTES.stageStart, (session, msg) => {
    const heroId = Number(msg.body.heroId) || 0;
    const stageId = Number(msg.body.stageId) || 0;
    const grade = Math.max(1, Number(msg.body.grade) || 1);

    if (session.userId !== null && stageId > 0) {
      activeStages.set(session.userId, { heroId, stageId, grade });
    }
    return { code: 0, stageId };
  });

  lobby.registerHandler(ROUTES.stageClear, (session, msg) => {
    if (session.userId === null) {
      return { code: 0, rewards: [] };
    }

    const isWin = msg.body.isWin === undefined ? true : Boolean(msg.body.isWin);
    const active = activeStages.get(session.userId);
    activeStages.delete(session.userId);

    if (!isWin) {
      return { code: 0, rewards: [] };
    }

    const user = users.findById(session.userId);
    if (!user) {
      return { code: 0, rewards: [] };
    }

    const heroId = Number(msg.body.heroId) || active?.heroId || 10000;
    const stageId = Number(msg.body.stageId ?? msg.body.missionId) || active?.stageId || 0;
    const grade = Math.max(1, Number(msg.body.grade) || active?.grade || 1);

    if (stageId > 0 && heroId > 0) {
      const heroKey = String(heroId);
      const stageKey = String(stageId);
      const existingHeroRaw = user.storyProgress[heroKey];
      const existingHero: Record<string, unknown> =
        existingHeroRaw !== null && typeof existingHeroRaw === 'object' && !Array.isArray(existingHeroRaw)
          ? { ...(existingHeroRaw as Record<string, unknown>) }
          : {};
      const prevGrade = typeof existingHero[stageKey] === 'number' ? (existingHero[stageKey] as number) : 0;
      existingHero[stageKey] = Math.max(prevGrade, grade);

      const nextProgress: Record<string, unknown> = {
        ...user.storyProgress,
        [heroKey]: existingHero,
      };
      users.updateJsonField(session.userId, 'storyProgress', nextProgress);

      session.push(PUSH_EVENTS.onStoryInfo, {
        storyInfo: buildStoryInfoArray(nextProgress),
      });
    }

    return { code: 0, rewards: [] };
  });
}
