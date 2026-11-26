/** 颜色科学:sRGB <-> Lab、ΔE2000 */

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** sRGB(0~255) -> CIE XYZ(D65) */
export function srgbToXyz(r: number, g: number, b: number): [number, number, number] {
  const lr = srgbToLinear(r / 255);
  const lg = srgbToLinear(g / 255);
  const lb = srgbToLinear(b / 255);
  // sRGB D65 矩阵
  return [
    (lr * 0.4124564 + lg * 0.3575761 + lb * 0.1804375) * 100,
    (lr * 0.2126729 + lg * 0.7151522 + lb * 0.0721750) * 100,
    (lr * 0.0193339 + lg * 0.1191920 + lb * 0.9503041) * 100,
  ];
}

const D65 = [95.047, 100.0, 108.883];

function labF(t: number): number {
  const d = 6 / 29;
  return t > d * d * d ? Math.cbrt(t) : t / (3 * d * d) + 4 / 29;
}

/** sRGB(0~255) -> CIE Lab(D65) */
export function srgbToLab(r: number, g: number, b: number) {
  const [x, y, z] = srgbToXyz(r, g, b);
  const fx = labF(x / D65[0]);
  const fy = labF(y / D65[1]);
  const fz = labF(z / D65[2]);
  return {
    L: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  };
}

/** 像素缓冲区(已平均) -> Lab */
export function meanRgbToLab(meanR: number, meanG: number, meanB: number) {
  return srgbToLab(meanR, meanG, meanB);
}

/**
 * CIEDE2000 色差 ΔE00(Sharma 2005 实现)
 */
export function deltaE2000(
  lab1: { L: number; a: number; b: number },
  lab2: { L: number; a: number; b: number },
): number {
  const { L: L1, a: a1, b: b1 } = lab1;
  const { L: L2, a: a2, b: b2 } = lab2;

  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cbar = (C1 + C2) / 2;
  const Cbar7 = Math.pow(Cbar, 7);
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + Math.pow(25, 7))));
  const ap1 = (1 + G) * a1;
  const ap2 = (1 + G) * a2;
  const Cp1 = Math.hypot(ap1, b1);
  const Cp2 = Math.hypot(ap2, b2);

  const hp = (ap: number, b: number) => {
    if (ap === 0 && b === 0) return 0;
    let h = (Math.atan2(b, ap) * 180) / Math.PI;
    if (h < 0) h += 360;
    return h;
  };
  const hp1 = hp(ap1, b1);
  const hp2 = hp(ap2, b2);

  const dLp = L2 - L1;
  const dCp = Cp2 - Cp1;
  let dhp: number;
  if (Cp1 * Cp2 === 0) dhp = 0;
  else {
    dhp = hp2 - hp1;
    if (dhp > 180) dhp -= 360;
    else if (dhp < -180) dhp += 360;
  }
  const dHp = 2 * Math.sqrt(Cp1 * Cp2) * Math.sin((dhp * Math.PI) / 360);

  const Lbp = (L1 + L2) / 2;
  const Cbp = (Cp1 + Cp2) / 2;
  let hbp: number;
  if (Cp1 * Cp2 === 0) hbp = hp1 + hp2;
  else {
    hbp = (hp1 + hp2) / 2;
    if (Math.abs(hp1 - hp2) > 180) {
      if (hp1 + hp2 < 360) hbp += 180;
      else hbp -= 180;
    }
  }

  const T =
    1
    - 0.17 * Math.cos(((hbp - 30) * Math.PI) / 180)
    + 0.24 * Math.cos(((2 * hbp) * Math.PI) / 180)
    + 0.32 * Math.cos(((3 * hbp + 6) * Math.PI) / 180)
    - 0.20 * Math.cos(((4 * hbp - 63) * Math.PI) / 180);

  const dTheta = 30 * Math.exp(-Math.pow((hbp - 275) / 25, 2));
  const Cbp7 = Math.pow(Cbp, 7);
  const Rc = 2 * Math.sqrt(Cbp7 / (Cbp7 + Math.pow(25, 7)));
  const Sl = 1 + (0.015 * Math.pow(Lbp - 50, 2)) / Math.sqrt(20 + Math.pow(Lbp - 50, 2));
  const Sc = 1 + 0.045 * Cbp;
  const Sh = 1 + 0.015 * Cbp * T;
  const Rt = -Math.sin((2 * dTheta * Math.PI) / 180) * Rc;

  return Math.sqrt(
    Math.pow(dLp / Sl, 2)
      + Math.pow(dCp / Sc, 2)
      + Math.pow(dHp / Sh, 2)
      + Rt * (dCp / Sc) * (dHp / Sh),
  );
}
