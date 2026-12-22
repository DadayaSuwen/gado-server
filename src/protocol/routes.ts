/**
 * Complete protocol route table extracted from Gado Fight's jsondata.assetbundle (protocol.json).
 * Organized by handler domain so Phase B -> Phase C features slot in cleanly.
 */
export const ROUTES = {
  // Entry & connection
  tcpEntry: 'connector.entryHandler.entry',
  getIdleUserCount: 'connector.entryHandler.getIdleUserCount',
  getUserCount: 'connector.entryHandler.getUserCount',
  kcpDisconnected: 'connector.entryHandler.kcpDisconnected',

  // User profile, settings, cosmetics, progression
  alterVideoSettings: 'connector.userHandler.alterVideoSettings',
  alterAudioSettings: 'connector.userHandler.alterAudioSettings',
  alterGeneralSettings: 'connector.userHandler.alterGeneralSettings',
  getMatchSettings: 'connector.userHandler.getMatchSettings',
  alterMatchSettings: 'connector.userHandler.alterMatchSettings',
  setUserName: 'connector.userHandler.setUserName',
  buySysAvatar: 'connector.userHandler.buySysAvatar',
  useSysAvatar: 'connector.userHandler.useSysAvatar',
  buySysAvatarFrame: 'connector.userHandler.buySysAvatarFrame',
  useSysAvatarFrame: 'connector.userHandler.useSysAvatarFrame',
  uploadCustomAvatar: 'connector.userHandler.uploadCustomAvatar',
  uploadCustomAvatarSuccess: 'connector.userHandler.uploadCustomAvatarSuccess',
  getAvatarInfo: 'connector.userHandler.getAvatarInfo',
  updateTagline: 'connector.userHandler.updateTagline',
  closeKcpConn: 'connector.userHandler.closeKcpConn',
  getUserStat: 'connector.userHandler.getUserStat',
  getFullUserInfo: 'connector.userHandler.getFullUserInfo',
  equipHeroSkin: 'connector.userHandler.equipHeroSkin',
  equipHeroAnim: 'connector.userHandler.equipHeroAnim',
  equipShowSlot: 'connector.userHandler.equipShowSlot',
  equipOrnament: 'connector.userHandler.equipOrnament',
  unlockAchieveShowSlot: 'connector.userHandler.unlockAchieveShowSlot',
  editEmojiSetting: 'connector.userHandler.editEmojiSetting',
  editUIAnimSetting: 'connector.userHandler.editUIAnimSetting',
  selectBattleServer: 'connector.userHandler.selectBattleServer',
  getGiftPackageInfo: 'connector.userHandler.getGiftPackageInfo',

  // Records & replays
  battleRecordList: 'connector.userHandler.battleRecordList',
  searchBattleRecord: 'connector.userHandler.searchBattleRecord',
  likeTopBattleRecord: 'connector.userHandler.likeTopBattleRecord',
  getTopInfo: 'connector.userHandler.getTopInfo',

  // Mail & rewards
  readMail: 'connector.userHandler.readMail',
  receiveMailAttachment: 'connector.userHandler.receiveMailAttachment',
  receiveReward: 'connector.userHandler.receiveReward',
  deleteMail: 'connector.userHandler.deleteMail',

  // Tutorials / progress
  saveGuideInfo: 'connector.userHandler.saveGuideInfo',
  saveRemindInfo: 'connector.userHandler.saveRemindInfo',
  saveComboInfo: 'connector.userHandler.saveComboInfo',
  saveTeachInfo: 'connector.userHandler.saveTeachInfo',

  // Ranking test
  rankingSettlementTest: 'connector.userHandler.rankingSettlementTest',

  // Matchmaking & rooms
  findMatch: 'connector.matchHandler.findMatch',
  cancelMatch: 'connector.matchHandler.cancelMatch',
  createRoom: 'connector.matchHandler.createRoom',
  joinRoom: 'connector.matchHandler.joinRoom',
  leaveRoom: 'connector.matchHandler.leaveRoom',
  tcpPing: 'connector.matchHandler.ping',
  chooseHero: 'connector.matchHandler.chooseHero',
  ready: 'connector.matchHandler.ready',
  sendBattleEmoji: 'connector.matchHandler.sendBattleEmoji',
  updateLoadingState: 'connector.matchHandler.updateLoadingState',
  widelyInvite: 'connector.matchHandler.widelyInvite',
  showNewSeason: 'connector.matchHandler.showNewSeason',
  initRankingInfo: 'connector.matchHandler.initRankingInfo',
  getRankingTop: 'connector.matchHandler.getRankingTop',
  matchAiEnd: 'connector.matchHandler.matchAiEnd',

  // Story
  stageStart: 'connector.storyHandler.stageStart',
  stageClear: 'connector.storyHandler.stageClear',

  // Friends & invitations
  getFriendInfo: 'connector.friendHandler.getFriendInfo',
  searchFriend: 'connector.friendHandler.searchFriend',
  applyForFriend: 'connector.friendHandler.applyForFriend',
  approveFriendApplication: 'connector.friendHandler.approveFriendApplication',
  deleteFriend: 'connector.friendHandler.deleteFriend',
  addToBlackList: 'connector.friendHandler.addToBlackList',
  removeFromBlackList: 'connector.friendHandler.removeFromBlackList',
  sendInvitation: 'connector.inviteHandler.sendInvitation',
  replyInvitation: 'connector.inviteHandler.replyInvitation',

  // Chat (Phase C)
  sendChatInfo: 'connector.chatHandler.sendChatInfo',
  getChatInfo: 'connector.chatHandler.getChatInfo',
  getLatestChatMsgId: 'connector.chatHandler.getLatestChatMsgId',
  tipOff: 'connector.chatHandler.tipOff',

  // Shop (Phase C)
  buyItem: 'connector.shopHandler.buyItem',
  buyItems: 'connector.shopHandler.buyItems',

  // Admin (Phase C)
  forbidManageAdd: 'connector.adminHandler.forbidManageAdd',

  // KCP Battle Server
  kcpEntry: 'battle.entryHandler.entry',
  ping: 'battle.entryHandler.ping',
  pingEntry: 'battle.entryHandler.pingEntry',
  frameRoleKeyData: 'battle.battleHandler.frameRoleKeyData',
  packageLoss: 'battle.battleHandler.packageLoss',
  battleEnd: 'battle.battleHandler.battleEnd',
  battleContinue: 'battle.battleHandler.battleContinue',
  battleContinueTimeout: 'battle.battleHandler.battleContinueTimeout',
} as const;

export type RouteName = keyof typeof ROUTES;
export type RouteString = (typeof ROUTES)[RouteName];

/** Server -> Client push event names expected by Gado Fight Lua client. */
export const PUSH_EVENTS = {
  onEnterRoom: 'onEnterRoom',
  onRoomInfoUpdate: 'onRoomInfoUpdate',
  onStartLoading: 'onStartLoading',
  onLeaveBattle: 'onLeaveBattle',
  onLeaveMatch: 'onLeaveMatch',
  onBattlePrepare: 'onBattlePrepare',
  onBattleContinueState: 'onBattleContinueState',
  onBattleEnd: 'onBattleEnd',
  onFrameRolesKeyData: 'onFrameRolesKeyData',
  onErrMsg: 'onErrMsg',
  onUserInfoUpdate: 'onUserInfoUpdate',
  onFriendInfo: 'onFriendInfo',
  onRemoveFriendInfo: 'onRemoveFriendInfo',
  onFriendApply: 'onFriendApply',
  onInviteFriend: 'onInviteFriend',
  onInvitation: 'onInvitation',
  onRemoveInvitation: 'onRemoveInvitation',
  onChatInfo: 'onChatInfo',
  onChatInfoDelete: 'onChatInfoDelete',
  onStoryInfo: 'onStoryInfo',
  onRankingInfoUpdate: 'onRankingInfoUpdate',
  onMailUpdate: 'onMailUpdate',
  onMailDelete: 'onMailDelete',
  onAchievementUpdate: 'onAchievementUpdate',
  onCurrencyUpdate: 'onCurrencyUpdate',
  onGiftPackageInfoUpdate: 'onGiftPackageInfoUpdate',
  onHeroInfoUpdate: 'onHeroInfoUpdate',
  onEmojiInfo: 'onEmojiInfo',
  onOrnamentsInfoUpdate: 'onOrnamentsInfoUpdate',
} as const;
