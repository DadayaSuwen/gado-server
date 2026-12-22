#!/usr/bin/env node
/**
 * Client server switcher utility for Gado Fight (鬼斗).
 *
 * Usage:
 *   node tools/switch-server.mjs status [--game-dir "D:/Steam/steamapps/common/鬼斗"]
 *   node tools/switch-server.mjs restore [--game-dir "..."]
 *   node tools/switch-server.mjs server --url http://127.0.0.1:8080/ [--game-dir "..."]
 *   node tools/switch-server.mjs single [--game-dir "..."]
 *
 * Notes:
 * - Always reads from Assembly-CSharp.dll.bak so switching is idempotent and reversible.
 * - Never touches SteamManager or steam_api64.dll.
 * - For URLs longer than 28 chars, prints Windows hosts instructions instead of modifying #US heap.
 */

import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_GAME_DIR = 'D:/Steam/steamapps/common/鬼斗';
const ORIG_PASSPORT_URL = 'http://passport.imxiyou.com/'; // 28 ASCII chars

function parseArgs(argv) {
  const mode = argv[2] ?? 'status';
  let gameDir = DEFAULT_GAME_DIR;
  let serverUrl = '';

  for (let i = 3; i < argv.length; i++) {
    if (argv[i] === '--game-dir' && argv[i + 1]) {
      gameDir = argv[++i];
    } else if (argv[i] === '--url' && argv[i + 1]) {
      serverUrl = argv[++i];
    }
  }
  return { mode, gameDir, serverUrl };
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
  const { mode, gameDir, serverUrl } = parseArgs(process.argv);
  const { dll, bak } = getPaths(gameDir);

  switch (mode) {
    case 'status': {
      console.log(`游戏目录: ${gameDir}`);
      console.log(`DLL 存在: ${fs.existsSync(dll)} (${dll})`);
      console.log(`备份存在: ${fs.existsSync(bak)} (${bak})`);
      if (fs.existsSync(dll)) {
        const cur = fs.readFileSync(dll);
        const hasOrigUrl = cur.indexOf(encodeUsEntry(ORIG_PASSPORT_URL)) !== -1;
        console.log(`包含原版 PASSPORT_URL: ${hasOrigUrl}`);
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
        fs.writeFileSync(dll, patched.out);
        console.log(`已将客户端 PASSPORT_URL 指向: ${patched.normalized} (offset=0x${patched.offset.toString(16)})`);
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
