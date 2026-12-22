import type { ServerConfig } from '../../config.js';
import type {
  ReportRepository,
  UserMetaRepository,
  UserRepository,
} from '../../db/repositories/types.js';
import { PUSH_EVENTS, ROUTES } from '../../protocol/routes.js';
import { formatOwnedCosmetics } from '../payloads.js';
import { findItemPrice } from '../shopCatalog.js';
import type { LobbyServer } from '../session.js';

export function registerStubHandlers(
  lobby: LobbyServer,
  users: UserRepository,
  meta: UserMetaRepository,
  reports: ReportRepository,
  config: ServerConfig,
): void {
  const pushCosmeticUpdates = (
    userId: number,
    boughtIds: number[],
    cosmetics: ReturnType<typeof formatOwnedCosmetics>,
  ): void => {
    const heroBought = boughtIds.filter((id) => id >= 10000 && id < 20000 && id % 100 === 0);
    const skinBought = boughtIds.some((id) => id >= 10000 && id < 20000 && id % 100 !== 0);
    const animBought = boughtIds.some((id) => id >= 70000 && id < 80000);
    if (heroBought.length > 0 || skinBought || animBought) {
      // Only include the specific sub-fields that actually changed:
      // HeroSkinManager:OnHeroInfoUpdate checks `~= nil`, so sending `heroAnimInfo: []`
      // on a skin/hero purchase crashes UIHeroSkinView.lua:114 (nil self.AnimWrap).
      const payload: Record<string, unknown> = {};
      if (heroBought.length > 0) {
        // Omit `equipedAnim` here: HeroSkinManager:OnHeroInfoUpdate (line 253) sets
        // `isUpdateAnimUI = true` whenever `equipedAnim ~= nil`, crashing UIHeroSkinView.lua:114.
        payload.heroInfo = heroBought.map((heroId) => ({
          heroId,
          isUnlock: true,
          isPublish: true,
          equipedSkin: heroId,
          inningCount: 0,
          inningWinCount: 0,
        }));
      }
      if (skinBought) {
        payload.heroSkinInfo = cosmetics.heroSkinInfo;
      }
      if (animBought) {
        payload.heroAnimInfo = cosmetics.heroAnimInfo;
      }
      lobby.pushToUser(userId, PUSH_EVENTS.onHeroInfoUpdate, payload);
    }
    if (boughtIds.some((id) => id >= 60000 && id < 70000)) {
      lobby.pushToUser(userId, PUSH_EVENTS.onEmojiInfo, {
        emojiInfo: cosmetics.emojiInfo,
      });
    }
    if (boughtIds.some((id) => id >= 100000)) {
      lobby.pushToUser(userId, PUSH_EVENTS.onOrnamentsInfoUpdate, {
        ornamentsInfo: cosmetics.ornamentsInfo,
      });
    }
  };

  // Shop: persist owned items and deduct currency using server catalog price when omitted by client
  lobby.registerHandler(ROUTES.buyItem, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const itemId = Number(msg.body.itemId) || 0;
    const currencyId = Number(msg.body.currencyId) || 50002;
    const clientPrice = msg.body.price ?? msg.body.count;
    const rawPrice =
      clientPrice !== undefined ? Number(clientPrice) : (findItemPrice(itemId, currencyId) ?? 0);
    const price = Math.max(0, Number.isFinite(rawPrice) ? rawPrice : 0);
    if (itemId <= 0) return { code: 1, errMsg: '无效商品' };
    if (price > 0) {
      const currency = users.spendCurrency(session.userId, currencyId, price);
      if (!currency) return { code: 2, errMsg: '货币不足' };
      session.push(PUSH_EVENTS.onCurrencyUpdate, { currency, isShow: true });
    }
    const updated = meta.addOwnedItem(session.userId, itemId);
    const cosmetics = formatOwnedCosmetics(updated);
    pushCosmeticUpdates(session.userId, [itemId], cosmetics);
    return {
      code: 0,
      itemId,
      ...cosmetics,
    };
  });

  lobby.registerHandler(ROUTES.buyItems, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const items = Array.isArray(msg.body.items) ? msg.body.items : [];
    const boughtIds: number[] = [];
    for (const raw of items) {
      const obj = raw as Record<string, unknown>;
      const itemId = Number(obj.itemId ?? obj.id) || 0;
      const currencyId = Number(obj.currencyId) || 50002;
      const clientPrice = obj.price ?? obj.currencyCount;
      const rawPrice =
        clientPrice !== undefined ? Number(clientPrice) : (findItemPrice(itemId, currencyId) ?? 0);
      const price = Math.max(0, Number.isFinite(rawPrice) ? rawPrice : 0);
      if (itemId <= 0) continue;
      if (price > 0) {
        const currency = users.spendCurrency(session.userId, currencyId, price);
        if (!currency) return { code: 2, errMsg: '货币不足' };
        session.push(PUSH_EVENTS.onCurrencyUpdate, { currency, isShow: true });
      }
      meta.addOwnedItem(session.userId, itemId);
      boughtIds.push(itemId);
    }
    const updated = meta.getOrCreate(session.userId);
    const cosmetics = formatOwnedCosmetics(updated);
    pushCosmeticUpdates(session.userId, boughtIds, cosmetics);
    return {
      code: 0,
      ...cosmetics,
    };
  });

  // Admin: strictly gated by ADMIN_TOKEN env var
  lobby.registerHandler(ROUTES.forbidManageAdd, (_session, msg) => {
    const token = String(msg.body.adminToken ?? msg.body.token ?? '');
    if (!config.adminToken || token !== config.adminToken) {
      return { code: 403, errMsg: 'Admin API disabled' };
    }
    const targetId = Number(msg.body.userId ?? msg.body.targetUserId) || 0;
    const action = String(msg.body.action ?? 'ban');
    const reason = String(msg.body.reason ?? 'moderation');
    const durationSec = Math.max(0, Number(msg.body.durationSec) || 0);
    if (targetId <= 0) return { code: 1, errMsg: 'Invalid userId' };
    if (action === 'unban') {
      reports.unbanUser(targetId);
    } else {
      reports.banUser(targetId, reason, durationSec);
      const peer = lobby.getSessionByUserId(targetId);
      peer?.close();
    }
    return { code: 0 };
  });
}
