/** 全局数据模型 —— IndexedDB 中持久化的实体 */

export type FiberKind = '竹' | '楮' | '桑' | '麻' | '稻秆' | '混合';

export const FIBER_KINDS: FiberKind[] = ['竹', '楮', '桑', '麻', '稻秆', '混合'];

/** CIE Lab 颜色 */
export interface LabColor {
  L: number;
  a: number;
  b: number;
}

/** 帘纹参数(间距单位 mm,角度单位度) */
export interface LaidParams {
  /** 帘纹(细纹)间距 mm */
  spacingMm: number;
  /** 条纹方向(度,0=竖直,顺时针) */
  angleDeg: number;
  /** 条纹对比度 0~1 */
  contrast: number;
  /** 柱纹(粗纹/编帘痕)间距 mm,无则为 null */
  chainSpacingMm: number | null;
}

/** 厚度估计(相对指标 + 校准后的 g/m² 估计) */
export interface ThicknessEstimate {
  /** 透射光平均亮度 0~255 */
  transBrightness: number;
  /** 光学密度,越厚越大 */
  opticalDensity: number;
  /** 估计克重 g/m²(按设置中的标定换算) */
  gsmEstimate: number;
}

/** 书页分析结果 */
export interface AnalysisReport {
  laid: LaidParams;
  thickness: ThicknessEstimate;
  /** 反射光平均 Lab */
  colorLab: LabColor;
  /** 各瓦片测量的帘纹间距(mm),用于稳健性统计 */
  tileSpacings: number[];
  /** 测量耗时 ms */
  elapsedMs: number;
}

export type DamageType = 'hole' | 'loss' | 'thin';

export interface DamageRegion {
  id: string;
  type: DamageType;
  /** 多边形/掩膜质心,像素坐标(全分辨率) */
  cx: number;
  cy: number;
  /** 面积 mm² */
  areaMm2: number;
  /** 外接框 px */
  bbox: [number, number, number, number];
}

export interface DamageReport {
  /** 掩膜 PNG dataURL:R=hole G=loss B=thin(255=属于该类) */
  maskDataUrl: string;
  regions: DamageRegion[];
  elapsedMs: number;
}

export interface BookRecord {
  id: string;
  title: string;
  juan: string;
  ye: string;
  leafDpi: number;
  widthPx: number;
  heightPx: number;
  widthMm: number;
  heightMm: number;
  reflectionImageId: string;
  transmissionImageId: string;
  analysis: AnalysisReport | null;
  damage: DamageReport | null;
  createdAt: number;
  note: string;
}

export interface PaperRecord {
  id: string;
  name: string;
  fiber: FiberKind;
  /** 登记克重 g/m²(已知真值,用于校准) */
  gsm: number;
  dpi: number;
  widthPx: number;
  heightPx: number;
  widthMm: number;
  heightMm: number;
  reflectionImageId: string;
  transmissionImageId: string;
  analysis: AnalysisReport | null;
  /** 生成/录入时的帘纹真值(mm),实测数据为 null */
  groundTruthSpacingMm: number | null;
  groundTruthAngleDeg: number | null;
  createdAt: number;
  note: string;
}

export interface StoredImage {
  id: string;
  blob: Blob;
  width: number;
  height: number;
  dpi: number;
  createdAt: number;
}

export interface RepairRecord {
  id: string;
  bookId: string;
  paperId: string;
  /** 补在哪个损伤区(id 列表) */
  damageIds: string[];
  /** 染色配方 */
  dyeRecipe: string;
  /** 染色目标 Lab */
  targetLab: LabColor;
  /** 平均色差 ΔE2000 */
  deltaE: number;
  beforeImageId: string | null;
  afterImageId: string | null;
  createdAt: number;
  note: string;
}

export interface MatchCandidate {
  paper: PaperRecord;
  totalScore: number;
  spacingScore: number;
  thicknessScore: number;
  colorScore: number;
  spacingDiffMm: number;
  thicknessDiffGsm: number;
  colorDeltaE: number;
  angleDiffDeg: number;
}

export interface AppSettings {
  id: 'singleton';
  targetDpi: number;
  /** 光学密度 -> 克重 的线性标定:gsm = a * OD + b */
  odToGsmA: number;
  odToGsmB: number;
  /** 配纸权重 */
  weightSpacing: number;
  weightThickness: number;
  weightColor: number;
  /** 各项满分阈值(差距小于该值给满分) */
  spacingTolMm: number;
  thicknessTolGsm: number;
  colorTolDE: number;
}

export const DEFAULT_SETTINGS: AppSettings = {
  id: 'singleton',
  targetDpi: 600,
  odToGsmA: 500,
  odToGsmB: -12,
  weightSpacing: 0.4,
  weightThickness: 0.25,
  weightColor: 0.35,
  spacingTolMm: 0.15,
  thicknessTolGsm: 12,
  colorTolDE: 3,
};
