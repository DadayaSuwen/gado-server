#!/usr/bin/env node
/**
 * Client server switcher utility for Gado Fight (鬼斗).
 *
 * Usage:
 *   node tools/switch-server.mjs status [--game-dir "D:/Steam/steamapps/common/鬼斗"]
 *   node tools/switch-server.mjs restore [--game-dir "..."]
 *   node tools/switch-server.mjs server --url http://127.0.0.1:8080/ [--empty-ticket] [--window-size 640x360] [--game-dir "..."]
 *   node tools/switch-server.mjs single [--game-dir "..."]
 *
 * Notes:
 * - Always reads from Assembly-CSharp.dll.bak so switching is idempotent and reversible.
 * - Never touches steam_api64.dll or SteamAPI.Init() / RestartAppIfNecessary().
 * - With --empty-ticket, patches SteamManager.Login() in-place to emit an empty ticket
 *   for private servers when Steam is in Offline Mode.
 * - With --window-size WxH, replaces the hardcoded 1280x720 in ScreenResolutionManager
 *   (both startup windowed mode and F5 toggle).
 * - For URLs longer than 28 chars, prints Windows hosts instructions instead of modifying #US heap.
 */

import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_GAME_DIR = 'D:/Steam/steamapps/common/鬼斗';
const ORIG_PASSPORT_URL = 'http://passport.imxiyou.com/'; // 28 ASCII chars

// ScreenResolutionManager SetStartResolution() & SetResolution() hardcoded 1280x720 windowed call
const WINDOW_RES_ORIG_IL = Buffer.from('200005000020d002000016285505000a2a', 'hex');

// Exact original IL body of SteamManager::Login() (RVA 0x28160, hdrSize 12, codeSize 120)
const STEAM_LOGIN_ORIG_IL = Buffer.from(
  '28a10700062c2d0220000400008d3a0200017d2c05000402027b2c0500042000040000027c2d050004288c05000a' +
    '7d2e0500042a285a00000a7b800500042c23285a00000a7b8205000428c003000a725346007072c22100706ff706' +
    '00066fa2470006288d05000a726b460070729d4600706f8e05000a2a',
  'hex',
);
// Reuses OnGetAuthSessionTicketResponse()'s LocalVarSig ([0] string, [1] LitJson.JsonData)
const STEAM_LOGIN_LOCAL_SIG_TOK = Buffer.from('13010011', 'hex'); // 0x11000113 LE
// Emits {"ticket":"","accType":10,"userName": Initialized ? GetPersonaName() : ""} directly
const STEAM_LOGIN_EMPTY_TICKET_IL = Buffer.concat([
  Buffer.from(
    '739005000a' + // newobj LitJson.JsonData::.ctor()
      '0b' + // stloc.1
      '07' + // ldloc.1
      '72cb460070' + // ldstr "ticket"
      '72160c0070' + // ldstr ""
      '289105000a' + // call JsonData::op_Implicit(string)
      '6f9205000a' + // callvirt JsonData::set_Item(string, JsonData)
      '07' + // ldloc.1
      '72d9460070' + // ldstr "accType"
      '1f0a' + // ldc.i4.s 10
      '289305000a' + // call JsonData::op_Implicit(int32)
      '6f9205000a' + // callvirt JsonData::set_Item(string, JsonData)
      '07' + // ldloc.1
      '72e9460070' + // ldstr "userName"
      '28a1070006' + // call SteamManager::get_Initialized()
      '2c07' + // brfalse.s +7 (to ldstr "")
      '289405000a' + // call SteamFriends::GetPersonaName()
      '2b05' + // br.s +5 (to op_Implicit)
      '72160c0070' + // ldstr ""
      '289105000a' + // call JsonData::op_Implicit(string)
      '6f9205000a' + // callvirt JsonData::set_Item(string, JsonData)
      '288d05000a' + // call MonoSingleton<UnityMessagesUtils>::get_Instance()
      '72fb460070' + // ldstr "OnPlatformLoginCbk"
      '07' + // ldloc.1
      '6fee03000a' + // callvirt JsonData::ToJson()
      '6f8e05000a' + // callvirt Component::SendMessage(string, object)
      '2a', // ret
    'hex',
  ),
  Buffer.alloc(18, 0x00), // nop padding to keep exact 120-byte method body
]);

function parseArgs(argv) {
  const mode = argv[2] ?? 'status';
  let gameDir = DEFAULT_GAME_DIR;
  let serverUrl = '';
  let emptyTicket = false;
  let windowSize = '';

  for (let i = 3; i < argv.length; i++) {
    if (argv[i] === '--game-dir' && argv[i + 1]) {
      gameDir = argv[++i];
    } else if (argv[i] === '--url' && argv[i + 1]) {
      serverUrl = argv[++i];
    } else if (argv[i] === '--empty-ticket') {
      emptyTicket = true;
    } else if (argv[i] === '--window-size' && argv[i + 1]) {
      windowSize = argv[++i];
    }
  }
  return { mode, gameDir, serverUrl, emptyTicket, windowSize };
}

function patchWindowSize(sourceBuf, sizeSpec) {
  const m = /^(\d+)x(\d+)$/i.exec(sizeSpec.trim());
  if (!m) {
    throw new Error(`--window-size 格式不正确（需要 WxH，例如 640x360）: ${sizeSpec}`);
  }
  const width = Number.parseInt(m[1], 10);
  const height = Number.parseInt(m[2], 10);
  if (width < 320 || height < 200 || width > 7680 || height > 4320) {
    throw new Error(`窗口尺寸超出合理范围: ${width}x${height}`);
  }
  const i1 = sourceBuf.indexOf(WINDOW_RES_ORIG_IL);
  const i2 = i1 >= 0 ? sourceBuf.indexOf(WINDOW_RES_ORIG_IL, i1 + 1) : -1;
  const i3 = i2 >= 0 ? sourceBuf.indexOf(WINDOW_RES_ORIG_IL, i2 + 1) : -1;
  if (i1 === -1 || i2 === -1 || i3 !== -1) {
    throw new Error(`无法唯一定位 ScreenResolutionManager 的 1280x720 指令 (i1=${i1}, i2=${i2}, i3=${i3})`);
  }
  const out = Buffer.from(sourceBuf);
  const replacement = Buffer.from(WINDOW_RES_ORIG_IL);
  replacement.writeInt32LE(width, 1);
  replacement.writeInt32LE(height, 6);
  replacement.copy(out, i1);
  replacement.copy(out, i2);
  return { out, width, height, offsets: [i1, i2] };
}

function patchEmptyTicket(sourceBuf) {
  const idx = sourceBuf.indexOf(STEAM_LOGIN_ORIG_IL);
  const second = idx >= 0 ? sourceBuf.indexOf(STEAM_LOGIN_ORIG_IL, idx + 1) : -1;
  if (idx === -1 || second !== -1 || idx < 12) {
    throw new Error(`无法唯一定位原版 SteamManager.Login() IL (idx=${idx}, second=${second})`);
  }
  const out = Buffer.from(sourceBuf);
  STEAM_LOGIN_LOCAL_SIG_TOK.copy(out, idx - 4); // fat header LocalVarSigTok offset
  STEAM_LOGIN_EMPTY_TICKET_IL.copy(out, idx);
  return { out, offset: idx };
}

function getPaths(gameDir) {
  const dll = path.join(gameDir, 'Gado_Data', 'Managed', 'Assembly-CSharp.dll');
  const bak = `${dll}.bak`;
  return { dll, bak };
}

function ensureBackup(dll, bak) {
  if (!fs.existsSync(dll)) {
    throw new Error(`找不到游戏文件: ${dll}`);
  }
  if (!fs.existsSync(bak)) {
    fs.copyFileSync(dll, bak);
    console.log(`已创建原始备份: ${bak}`);
  }
}

function encodeUsEntry(str) {
  const byteLen = str.length * 2 + 1;
  if (byteLen > 127) {
    throw new Error('URL too long for single-byte #US length prefix');
  }
  const strBuf = Buffer.from(str, 'utf16le');
  return Buffer.concat([Buffer.from([byteLen]), strBuf, Buffer.from([0x00])]);
}

function patchPassportUrl(sourceBuf, newUrl) {
  const normalized = newUrl.endsWith('/') ? newUrl : `${newUrl}/`;
  if (!/^http:\/\/[A-Za-z0-9.:-]+\/$/.test(normalized)) {
    throw new Error(`URL 格式不正确（需要 http://host:port/）: ${normalized}`);
  }
  if (normalized.length > ORIG_PASSPORT_URL.length) {
    console.log('');
    console.log(`[提示] 目标地址 "${normalized}" 长度 (${normalized.length}) 超过原版长度 (${ORIG_PASSPORT_URL.length})，无法安全原地替换。`);
    console.log('请改用 hosts 方案（推荐搭配域名 + 80 端口反向代理）:');
    console.log('  1. 先运行: node tools/switch-server.mjs restore');
    console.log('  2. 用管理员权限编辑 C:\\Windows\\System32\\drivers\\etc\\hosts，添加:');
    console.log('       <你的服务器IP> passport.imxiyou.com');
    console.log('  3. 将服务器 HTTP_PORT 设为 80（或用 Nginx/Caddy 反代 80 -> 8080）。');
    return null;
  }

  const origEntry = encodeUsEntry(ORIG_PASSPORT_URL);
  const idx = sourceBuf.indexOf(origEntry);
  const second = idx >= 0 ? sourceBuf.indexOf(origEntry, idx + 1) : -1;
  if (idx === -1 || second !== -1) {
    throw new Error(`无法唯一定位原版 PASSPORT_URL 字符串 (idx=${idx}, second=${second})`);
  }

  const out = Buffer.from(sourceBuf);
  const newEntry = encodeUsEntry(normalized);
  // Clear original #US slot and write shorter replacement in-place without shifting offsets
  out.fill(0x00, idx, idx + origEntry.length);
  newEntry.copy(out, idx);
  return { out, normalized, offset: idx };
}

function main() {
  const { mode, gameDir, serverUrl, emptyTicket, windowSize } = parseArgs(process.argv);
  const { dll, bak } = getPaths(gameDir);

  switch (mode) {
    case 'status': {
      console.log(`游戏目录: ${gameDir}`);
      console.log(`DLL 存在: ${fs.existsSync(dll)} (${dll})`);
      console.log(`备份存在: ${fs.existsSync(bak)} (${bak})`);
      if (fs.existsSync(dll)) {
        const cur = fs.readFileSync(dll);
        const hasOrigUrl = cur.indexOf(encodeUsEntry(ORIG_PASSPORT_URL)) !== -1;
        const hasEmptyTicket = cur.indexOf(STEAM_LOGIN_EMPTY_TICKET_IL) !== -1;
        console.log(`包含原版 PASSPORT_URL: ${hasOrigUrl}`);
        console.log(`已启用离线空票据补丁: ${hasEmptyTicket}`);
        if (fs.existsSync(bak)) {
          const orig = fs.readFileSync(bak);
          const resOff = orig.indexOf(WINDOW_RES_ORIG_IL);
          if (resOff !== -1) {
            const w = cur.readInt32LE(resOff + 1);
            const h = cur.readInt32LE(resOff + 6);
            console.log(`默认窗口分辨率: ${w}x${h}`);
          }
        }
      }
      return;
    }

    case 'restore': {
      if (!fs.existsSync(bak)) {
        throw new Error(`未找到备份文件: ${bak}`);
      }
      fs.copyFileSync(bak, dll);
      console.log(`已还原原版 Assembly-CSharp.dll <- ${bak}`);
      return;
    }

    case 'server': {
      if (!serverUrl) {
        throw new Error('请指定 --url，例如: node tools/switch-server.mjs server --url http://127.0.0.1:8080/');
      }
      ensureBackup(dll, bak);
      const source = fs.readFileSync(bak);
      const patched = patchPassportUrl(source, serverUrl);
      if (patched) {
        let finalBuf = patched.out;
        let extraMsg = '';
        if (emptyTicket) {
          const tp = patchEmptyTicket(finalBuf);
          finalBuf = tp.out;
          extraMsg += `，已启用空票据登录补丁 (offset=0x${tp.offset.toString(16)})`;
        }
        if (windowSize) {
          const wp = patchWindowSize(finalBuf, windowSize);
          finalBuf = wp.out;
          extraMsg += `，窗口分辨率已设为 ${wp.width}x${wp.height} (offsets=0x${wp.offsets[0].toString(16)},0x${wp.offsets[1].toString(16)})`;
        }
        fs.writeFileSync(dll, finalBuf);
        console.log(`已将客户端 PASSPORT_URL 指向: ${patched.normalized} (offset=0x${patched.offset.toString(16)})${extraMsg}`);
        console.log('注意: 请确保目标服务器 HTTP/TCP/KCP 端口已放行。');
      }
      return;
    }

    case 'single': {
      ensureBackup(dll, bak);
      const source = Buffer.from(fs.readFileSync(bak));
      const p1Orig = Buffer.from(
        '28E60500062D3A729410067028E6050006280105000A28E805000628E7050006' +
          '2D29020728660600067D62160004021F0E7D61160004172A02157D611600042B' +
          '0A28E605000628E8050006020728670600067D62160004021F0F7D6116000417' +
          '2A02157D6116000472D6100670287C01000A281301000A077B69030004142894' +
          '00000A2C1728E4050006281901000A2D0B077B690300046F48060006162A',
        'hex',
      );
      const p2Orig = Buffer.from(
        '28E605000628E805000628E60500062D14729410067028E6050006280105000A' +
          '28E805000628E70500062D1C020728760600067D96160004021A7D9516000417' +
          '2A02157D95160004020728770600067D96160004021B7D95160004172A02157D' +
          '95160004077B7103000414289400000A2C0B077B710300046F48060006162A',
        'hex',
      );
      const i1 = source.indexOf(p1Orig);
      const i2 = source.indexOf(p2Orig);
      if (i1 === -1 || i2 === -1) {
        throw new Error('DLL 版本不匹配，无法应用单机直启补丁');
      }
      const p1New = Buffer.alloc(p1Orig.length, 0x00);
      Buffer.from('72D6100670287C01000A281301000A072874060006162A', 'hex').copy(p1New, 0);
      Buffer.from('162A', 'hex').copy(p1New, p1New.length - 2);
      const p2New = Buffer.alloc(p2Orig.length, 0x00);
      Buffer.from('072882060006162A', 'hex').copy(p2New, 0);
      Buffer.from('162A', 'hex').copy(p2New, p2New.length - 2);
      p1New.copy(source, i1);
      p2New.copy(source, i2);
      fs.writeFileSync(dll, source);
      console.log('已切换为直启官方单机模式。');
      return;
    }

    default:
      throw new Error(`未知模式: ${mode} (可选: status | restore | server | single)`);
  }
}

try {
  main();
} catch (err) {
  console.error(`[ERROR] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
