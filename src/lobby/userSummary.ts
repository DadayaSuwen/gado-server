import type { UserRecord } from '../db/repositories/types.js';

export interface ClientUserSummary {
  userId: number;
  userInfo: {
    userId: number;
    userName: string;
    tagline: string;
    level: number;
    exp: number;
    vipGrade: number;
    changeNameTimes: number;
  };
  avatarInfo: UserRecord['avatarInfo'];
  arenaInfo: UserRecord['arenaInfo'];
  offlineTimestamp: number;
}

export interface StoryHeroProgress {
  heroId: number;
  stageInfo: Array<{
    stageId: number;
    grade: number;
  }>;
}

export function buildClientUserSummary(user: UserRecord, isOnline: boolean): ClientUserSummary {
  return {
    userId: user.userId,
    userInfo: {
      userId: user.userId,
      userName: user.userName,
      tagline: user.tagline,
      level: user.level,
      exp: user.exp,
      vipGrade: user.vipGrade,
      changeNameTimes: user.changeNameTimes,
    },
    avatarInfo: user.avatarInfo,
    arenaInfo: user.arenaInfo,
    offlineTimestamp: isOnline ? -1 : Math.floor((user.lastLoginAt || Date.now()) / 1000),
  };
}

/**
 * Converts persisted storyProgress (`{ [heroId]: { [stageId]: maxGrade } }`)
 * into Gado Fight's StoryManager.lua `storyInfo` array format.
 */
export function buildStoryInfoArray(storyProgress: Record<string, unknown>): StoryHeroProgress[] {
  const result: StoryHeroProgress[] = [];
  for (const [heroKey, stagesVal] of Object.entries(storyProgress)) {
    const heroId = Number.parseInt(heroKey, 10);
    if (!Number.isFinite(heroId) || heroId <= 0) continue;
    if (stagesVal === null || typeof stagesVal !== 'object' || Array.isArray(stagesVal)) continue;

    const stageInfo: Array<{ stageId: number; grade: number }> = [];
    for (const [stageKey, gradeVal] of Object.entries(stagesVal as Record<string, unknown>)) {
      const stageId = Number.parseInt(stageKey, 10);
      if (!Number.isFinite(stageId) || stageId <= 0) continue;
      if (typeof gradeVal !== 'number' || !Number.isFinite(gradeVal) || gradeVal <= 0) continue;
      stageInfo.push({ stageId, grade: Math.floor(gradeVal) });
    }

    if (stageInfo.length > 0) {
      result.push({ heroId, stageInfo });
    }
  }
  return result;
}
