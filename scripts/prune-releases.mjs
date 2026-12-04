/**
 * 安装包版本保留策略自动清理脚本
 *
 * 规则：
 * - 扫描 release/ 目录下的所有正式安装包（智慧收银-Setup-<version>.exe）；
 * - 按语义化版本号从高到低排序，仅保留【最新新版本】与【上一个版本】（共 2 份），
 *   自动删除更老的历史 .exe 及其对应的 .exe.blockmap 文件。
 */

import fs from 'fs';
import path from 'path';

const RELEASE_DIR = path.resolve(process.cwd(), 'release');
const INSTALLER_REGEX = /^智慧收银-Setup-(\d+\.\d+\.\d+)\.exe$/;

function compareSemverDesc(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) {
      return pb[i] - pa[i];
    }
  }
  return 0;
}

function pruneOldReleases(keepCount = 2) {
  if (!fs.existsSync(RELEASE_DIR)) {
    return;
  }

  const entries = fs.readdirSync(RELEASE_DIR);
  const installers = [];

  for (const name of entries) {
    const match = INSTALLER_REGEX.exec(name);
    if (match) {
      installers.push({
        fileName: name,
        version: match[1],
        fullPath: path.join(RELEASE_DIR, name),
      });
    }
  }

  installers.sort((x, y) => compareSemverDesc(x.version, y.version));

  const kept = installers.slice(0, keepCount);
  const toRemove = installers.slice(keepCount);

  for (const item of toRemove) {
    try {
      if (fs.existsSync(item.fullPath)) {
        fs.unlinkSync(item.fullPath);
      }
      const blockmapPath = `${item.fullPath}.blockmap`;
      if (fs.existsSync(blockmapPath)) {
        fs.unlinkSync(blockmapPath);
      }
      console.log(`[prune-releases] 已清理历史旧安装包: ${item.fileName}`);
    } catch (err) {
      console.warn(`[prune-releases] 清理 ${item.fileName} 失败:`, err);
    }
  }

  console.log(
    `[prune-releases] 当前保留安装包 (${kept.length} 个): ${kept.map((k) => k.fileName).join(', ')}`,
  );
}

pruneOldReleases(2);
