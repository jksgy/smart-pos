/**
 * 纯本地离线 CODE128-B 条码黑白条宽编码器（用于生成价签与小票中的标准可扫描 SVG 条码，零外部依赖）
 */

const CODE128_PATTERNS: readonly string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312',
  '132212', '221213', '221312', '231212', '112232', '122132', '122231', '113222',
  '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131',
  '311222', '321122', '321221', '312212', '322112', '322211', '212123', '212321',
  '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121',
  '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321',
  '331121', '312113', '312311', '332111', '314111', '221411', '431111', '111224',
  '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114',
  '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112',
  '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113',
  '114311', '411113', '411311', '113141', '114131', '311141', '411131', '211412',
  '211214', '211232', '2331112',
];

const START_CODE_B = 104;
const STOP_CODE = 106;

/**
 * 将 ASCII 可打印字符串编码为 CODE128-B 条空宽度数组（奇数位为黑条，偶数位为空白）
 */
export function encodeCode128B(text: string): number[] {
  const clean = text.trim();
  if (!clean) {
    throw new Error('条码内容不能为空');
  }

  const codes: number[] = [START_CODE_B];
  let checksum = START_CODE_B;

  for (let i = 0; i < clean.length; i++) {
    const ascii = clean.charCodeAt(i);
    if (ascii < 32 || ascii > 126) {
      throw new Error(`条码包含不支持的非 ASCII 字符：${clean}`);
    }
    const val = ascii - 32;
    codes.push(val);
    checksum += val * (i + 1);
  }

  codes.push(checksum % 103);
  codes.push(STOP_CODE);

  const widths: number[] = [];
  for (const c of codes) {
    const pattern = CODE128_PATTERNS[c]!;
    for (const ch of pattern) {
      widths.push(Number(ch));
    }
  }
  return widths;
}

/**
 * 生成独立的 SVG 矢量条码字符串（可直接内嵌渲染或打印，支持任意缩放不失真）
 */
export function buildBarcodeSvg(
  barcodeText: string,
  options?: { barHeight?: number; moduleWidth?: number; showText?: boolean },
): string {
  const barHeight = options?.barHeight ?? 36;
  const moduleWidth = options?.moduleWidth ?? 1.5;
  const showText = options?.showText ?? true;

  const widths = encodeCode128B(barcodeText);
  const quietZone = 8 * moduleWidth;
  const totalUnits = widths.reduce((a, b) => a + b, 0);
  const svgWidth = Math.ceil(totalUnits * moduleWidth + quietZone * 2);
  const svgHeight = showText ? barHeight + 16 : barHeight;

  const rects: string[] = [];
  let currentX = quietZone;
  for (let i = 0; i < widths.length; i++) {
    const w = widths[i]! * moduleWidth;
    if (i % 2 === 0) {
      rects.push(
        `<rect x="${currentX}" y="0" width="${w}" height="${barHeight}" fill="#000000" />`,
      );
    }
    currentX += w;
  }

  const textNode = showText
    ? `<text x="${svgWidth / 2}" y="${barHeight + 13}" text-anchor="middle" font-family="Consolas, monospace" font-size="11" fill="#000000">${barcodeText}</text>`
    : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${svgWidth}" height="${svgHeight}" viewBox="0 0 ${svgWidth} ${svgHeight}">${rects.join('')}${textNode}</svg>`;
}
