/**
 * Electron 本地可执行文件自检与自动补装脚本
 * 防止 npm install 时跳过 postinstall 导致 electron-vite 报错 "Error: Electron uninstall"
 */

import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);

function ensureElectronInstalled() {
  let electronDir;
  try {
    electronDir = path.dirname(require.resolve('electron/package.json'));
  } catch {
    console.error('[ensure-electron] 未找到 node_modules/electron，请先运行 npm install');
    process.exit(1);
  }

  const pathTxt = path.join(electronDir, 'path.txt');
  if (fs.existsSync(pathTxt)) {
    const relExe = fs.readFileSync(pathTxt, 'utf-8').trim();
    const fullExe = path.join(electronDir, 'dist', relExe);
    if (relExe && fs.existsSync(fullExe)) {
      return;
    }
  }

  console.log('[ensure-electron] 检测到 Electron 可执行文件缺失，正在自动补装...');
  const installScript = path.join(electronDir, 'install.js');
  try {
    execFileSync(process.execPath, [installScript], {
      stdio: 'inherit',
      env: {
        ...process.env,
        ELECTRON_MIRROR:
          process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/',
      },
    });
    console.log('[ensure-electron] Electron 可执行文件安装完成！');
  } catch (err) {
    console.error('[ensure-electron] 自动补装失败:', err);
    process.exit(1);
  }
}

ensureElectronInstalled();
