/**
 * tableConfig — 所有尺寸、物理、鏡頭、擋板、發射、高架、計分、測試參數集中在這裡。
 *
 * 座標系（桌面座標 / table frame，物理與畫面共用）：
 *   單位：公分 (cm)；時間：秒；質量：公克（由密度推算）。
 *   +X 往右、+Y 垂直桌面向上、+Z 朝玩家（桌面下方 / 擋板那端）。
 *   原點在桌面中心、桌面表面 (y = 0)。
 *
 * 物理世界不旋轉幾何體，而是把重力依坡度拆成「垂直桌面」與「沿桌面往 +Z」兩個分量；
 * 畫面則把整個桌面群組繞 X 軸傾斜同一角度。兩邊讀同一份參數，不會各自硬編碼。
 */

export type MissionKind = 'ramps' | 'bumper' | 'combo' | 'spin' | 'target' | 'ramp:left' | 'ramp:right' | 'skill';

export type TablePreset = 'modern' | 'classic';

export type Difficulty = 'casual' | 'standard' | 'expert';

export interface DifficultySpec {
  readonly id: Difficulty;
  readonly label: string;
  readonly summary: string;
  readonly ballsPerGame: number;
  readonly ballSaveSeconds: number;
  readonly kickbackStartArmed: boolean;
  readonly kickbackRechargeOnRollover: boolean;
}

export const DIFFICULTIES: Record<Difficulty, DifficultySpec> = {
  casual: {
    id: 'casual',
    label: '休閒',
    summary: '5 球・15 秒保護・雙側護盾',
    ballsPerGame: 5,
    ballSaveSeconds: 15,
    kickbackStartArmed: true,
    kickbackRechargeOnRollover: true,
  },
  standard: {
    id: 'standard',
    label: '標準',
    summary: '3 球・10 秒保護・雙側護盾',
    ballsPerGame: 3,
    ballSaveSeconds: 10,
    kickbackStartArmed: true,
    kickbackRechargeOnRollover: true,
  },
  expert: {
    id: 'expert',
    label: '專家',
    summary: '3 球・5 秒保護・開輪無護盾（僅全倒回充）',
    ballsPerGame: 3,
    ballSaveSeconds: 5,
    kickbackStartArmed: false,
    kickbackRechargeOnRollover: false,
  },
};

export function parseDifficulty(v: string | null | undefined): Difficulty | null {
  return v === 'casual' || v === 'standard' || v === 'expert' ? v : null;
}

export interface MissionSpec {
  readonly id: string;
  readonly kind: MissionKind;
  readonly n: number;
  readonly label: string;
}

export type Vec2 = readonly [x: number, z: number];
/**
 * 高架控制點：x, z, 桌面上高度 y（路面頂面）。
 * 兩端要埋到桌面下約 2 cm：Rapier 的預測接觸會把快速滾過的球「提早」推離附近的網格稜線，
 * 稜線太靠近桌面時球會在入口被彈飛。
 */
export type RampPoint = readonly [x: number, z: number, y: number];

export const tableConfig = {
  preset: 'classic' as TablePreset,
  difficulty: 'standard' as Difficulty,
  units: { name: 'cm', unitsPerMeter: 100 },

  /** 桌面外框（內側淨空） */
  table: {
    width: 52, // x ∈ [-26, 26]
    length: 104, // z ∈ [-52, 52]
    slopeDeg: 7, // 坡度：越大球越快往下
    gravity: 981, // cm/s²（真實重力）
    wallThickness: 2,
    wallHeight: 6, // 分隔牆、擋塊、閘門等下層牆
    outerWallHeight: 12, // 外框與上方圓角：與玻璃同高，高架上飛出的球不會越過外框
    glassHeight: 12, // 玻璃（頂蓋碰撞體）底面高度；高於高架護欄
    /** 上方兩個圓角半徑 */
    topRightArcRadius: 14,
    topLeftArcRadius: 12,
    arcSegments: 18,
  },

  ball: {
    radius: 1.35, // 27 mm 鋼珠
    density: 7.8, // g/cm³
    friction: 0.15,
    restitution: 0.35,
    linearDamping: 0.02,
    angularDamping: 0.1,
    /** 判定「卡死」：在場上且速度低於此值超過 stuckSeconds */
    stuckSpeed: 1.0,
    stuckSeconds: 4,
    /** 球心高於此值視為在上層（高架上），用來檢查「上層球誤撞下層物件」 */
    // 高架薄板段路面 ≥ ramps.solidBelowY (5)，球心 ≥ 6.35；下層球彈跳偶爾會到 4 多，所以取 5.5
    upperLayerY: 5.5,
    /** 球與物件的接觸距離小於此值才算「真的碰到」（Rapier 的預測接觸不算） */
    touchDistance: 0.08,
  },

  /** 牆、護欄共用材質 */
  wallMaterial: { friction: 0.1, restitution: 0.45 },

  /** 右側獨立發射道 */
  launchLane: {
    innerWidth: 4.2, // 球道淨寬（球徑 2.7）
    separatorThickness: 1,
    /** 分隔牆高度：高於球徑，但低於右直坡回落段路面（避免高架上的球擦到下層牆） */
    separatorHeight: 4.5,
    separatorTopZ: -30, // 分隔牆上端（越負越靠上）
    stopperZ: 48.6, // 擋塊（柱塞頭）中心 z；待發球位置由此推算
    stopperThickness: 1.2,
    /** 單向閘：球離開發射道後啟用，從右牆 (z = gateRightZ) 斜到分隔牆頂，避免回流進發射道 */
    gateRightZ: -37,
    gateThickness: 0.8,
    /** 球中心 x 小於此值且 z 小於 exitZ 時，視為已離開發射道 */
    exitX: 20.0,
    exitZ: -28,
  },

  /** 空白鍵蓄力發射 */
  plunger: {
    chargeSeconds: 1.0, // 0 → 滿蓄力所需時間
    minSpeed: 110, // 蓄力 ~0 時出球速度 (cm/s)
    maxSpeed: 340, // 滿蓄力出球速度 (cm/s)
    /** 「回到待發」判定：在發射道底部且速度低於此值 */
    readySpeed: 4,
    pullbackVisual: 3.5, // 柱塞後拉畫面距離
  },

  /** 擋板（左擋板定義，右擋板自動鏡射） */
  flipper: {
    leftPivot: [-11.6, 40.5] as Vec2,
    length: 7.6,
    pivotRadius: 1.25,
    tipRadius: 0.65,
    height: 2.6, // 垂直桌面厚度
    baseY: 0.05,
    restAngleDeg: 30, // 靜止：往右下 30°（角度在 XZ 平面，+Z 為下）
    activeAngleDeg: -26, // 舉起：往右上 26°
    upSpeedDeg: 2000, // 舉起角速度上限 (°/s)
    downSpeedDeg: 900, // 落下角速度上限 (°/s)
    friction: 0.25,
    restitution: 0.25,
  },

  /** 左右導向護欄（從側牆斜向擋板樞軸） */
  guides: {
    left: { from: [-26, 28.5] as Vec2, to: [-13.1, 39.0] as Vec2 },
    thickness: 1.2,
  },

  /**
   * 內回球道：高架回落用的封閉球道（只能從上方的高架進入），出口接導向護欄 → 擋板。
   * cap 是球道上端的斜擋（高度低於高架底面），讓沿側牆滾下的下層球滑回主場。
   */
  inlanes: {
    wallHeight: 4,
    wallThickness: 0.8,
    /** 內牆下端離導向護欄留多少（沿 z），讓球從球道底部沿護欄滾向擋板 */
    exitGap: 5,
    left: { innerX: -20.0, capOuterZ: 7, capInnerZ: 10 },
    right: { innerX: 15.0, capOuterZ: 7, capInnerZ: 10 },
  },

  /** 彈跳柱（三顆，中央） */
  bumpers: {
    positions: [
      // 頂部、技巧球道出口下方的三角形（兩側與高架護欄的縫小於球徑，球不會卡進去）
      [-6.2, -30],
      [1.0, -30],
      [-2.6, -37],
    ] as readonly Vec2[],
    radius: 1.8,
    height: 3.2,
    restitution: 0.6,
    kickSpeed: 170, // 碰撞後徑向最低出射速度 (cm/s)
    cooldown: 0.12, // 同一顆球對同一顆柱的最短計分間隔
    /** 球一直貼著柱子（沒有新的接觸開始）超過這麼久就再踢一次，只踢不計分，避免卡在柱邊 */
    rekickAfter: 0.25,
  },

  /** 亮燈目標（三個，最上方；面朝 +Z，yaw 讓左右兩個略朝向對角擋板） */
  targets: {
    items: [
      // 兩條高架上坡段之間、彈跳柱區下方；中間兩道縫 3.6 cm 讓上方掉下來的球通過
      // guard：目標背後的斜擋，讓從上方掉下來的球滑向中間的縫（toRight / toLeft 往該側滑並封住與高架護欄的窄縫；split 兩側分流）
      { position: [-8.6, -19] as Vec2, yawDeg: 6, guard: 'toRight' },
      { position: [-2.6, -20] as Vec2, yawDeg: 0, guard: 'split' },
      { position: [3.4, -19] as Vec2, yawDeg: -6, guard: 'toLeft' },
    ] as readonly { position: Vec2; yawDeg: number; guard: 'toRight' | 'toLeft' | 'split' }[],
    /** 背後斜擋：往後延伸深度；單向斜擋往外延伸到碰到高架護欄（封住比球徑窄、會卡球的縫） */
    guardDepth: 2.4,
    guardOuterExtend: 0.8,
    width: 2.4,
    depth: 0.8,
    height: 3.0,
    /** 有效撞擊：撞擊前球速在目標法向的分量至少這麼大 */
    minImpactSpeed: 25,
    cooldown: 0.3,
    /** 是否為可擊倒目標組（Drop Targets）；全倒後延遲重置 */
    dropEnabled: false,
    resetDelay: 0.8,
    resetClearRadius: 3.2,
  },

  /** 左右三角主動彈射器（Slingshots）：classic 關閉，modern 開啟 */
  slingshots: {
    enabled: false,
    kickSpeed: 165,
    cooldown: 0.14,
    rekickAfter: 0.25,
    height: 3.0,
    restitution: 0.55,
    /** 左三角頂點（前兩點連成外側垂直邊，第一與第三點連成主動彈射斜邊；右側依 centerX 鏡射） */
    left: [
      [-18.0, 24.5],
      [-18.0, 30.8],
      [-13.2, 33.8],
    ] as readonly [Vec2, Vec2, Vec2],
  },

  /** Inlane / Outlane 分道（modern 啟用並取代舊單層 guides + inlanes） */
  outlanes: {
    enabled: false,
    dividerX: -22.2,
    dividerTopZ: 25.5,
    dividerBottomZ: 34.0,
    guideTo: [-13.1, 39.0] as Vec2,
    thickness: 1.2,
    height: 3.6,
    /** Outlane 入口彈性導角（減緩直掉 Outlane 並做為護盾回彈導向） */
    guard: {
      enabled: false,
      topZ: 22.8,
      tipX: -24.2,
      tipZ: 24.8,
      bottomZ: 26.6,
      height: 3.4,
      restitution: 0.7,
    },
    /** Outlane 電磁護盾回彈（Kickback） */
    kickback: {
      enabled: false,
      startArmed: true,
      rechargeOnRollover: true,
      triggerZ: 36.5,
      kickVz: -225,
      kickVx: 24,
      cooldown: 0.6,
    },
  },

  /** 頂部 A / B / C 通道 Rollover（支援擋板按鍵切燈） */
  rollovers: {
    enabled: false,
    z: -44.6,
    topZ: -46.2,
    bottomZ: -43.0,
    postThickness: 0.5,
    postHeight: 3.0,
    maxBallY: 3.0,
    cooldown: 0.35,
    postsX: [-13.8, -9.8, -5.8, -1.8] as readonly number[],
    labels: ['A', 'B', 'C'] as readonly string[],
  },

  /** 自動發球器（球保護重發與鎖球補球時自動發射） */
  autoPlunger: {
    enabled: false,
    delay: 0.7,
    speed: 280,
  },

  /** 中央分流塊（導向護欄）：把從彈跳柱掉下來的球分向兩側擋板，避免直落中央 */
  splitter: {
    // 關閉：會擋住擋板往上打目標的中央射線
    enabled: false,
    apex: [-2.6, 3] as Vec2,
    halfWidth: 1.8,
    depth: 3.2,
    height: 3,
  },

  /** 高架（兩條，皆為實體 3D 路面＋護欄） */
  ramps: {
    width: 4.4, // 路面淨寬（球徑 2.7）
    mouthWidth: 6.2, // 入口喇叭口寬（與內回球道牆之間要留 ≥ 3 cm，免得形成卡球的窄縫）
    mouthFlareLength: 9,
    railHeight: 3.8, // 護欄高出路面；最高處護欄頂到玻璃 (12) 的縫小於球徑，球飛不出高架
    railThickness: 0.4,
    slabThickness: 0.5,
    /**
     * 落地實心段：入口坡整段（從起點算 solidHead 公分，一直到 U 形迴轉前）與回落段（後半段路面低於 solidBelowY）。
     * 其餘是薄板，下層球可從底下通過。薄板與實心的交界放在球平穩滾動的平坦處，避免高速落坡時被交界處的底面干擾。
     */
    solidBelowY: 5.0,
    sampleStep: 1.0,
    /** 入口實心段背面的三角導流塊 */
    deflectorLength: 4.5,
    deflectorHeight: 4.0,
    friction: 0.08,
    restitution: 0.2,
    /** 判定閘：入口在路面高度到 entryY 處；出口在回落段高度降到 exitY 處；中點取路徑最高處（z 最小） */
    entryY: 1.2,
    exitY: 0.8,
    items: [
      {
        id: 'left',
        name: '左環形高架',
        returnSide: 'left',
        solidHead: 40,
        // 入口斜向對準對側擋板射線 → 直上 → 半徑 5 的 U 形迴轉（圓心 -18,-30）→ 沿左牆高架回落 → 左內回球道
        points: [
          [-8.7, 14, -2.2],
          [-10.3, 10, -0.9],
          [-12, 6, -0.1],
          [-12.9, 2, 0.25],
          [-13, -2, 0.6],
          [-13, -5, 1.1],
          [-13, -9, 2],
          [-13, -13, 3.2],
          [-13, -17, 4.3],
          [-13, -21, 5.2],
          [-13, -25, 5.7],
          [-13, -30, 5.8],
          [-14.46, -33.54, 5.8],
          [-18, -35, 5.8],
          [-21.54, -33.54, 5.8],
          [-23, -30, 5.8],
          [-23, -18, 5.6],
          [-23, -4, 5.4],
          [-23, 6, 5.2],
          [-23, 11, 5],
          [-23, 15, 3.4],
          [-23, 19, 1.4],
          [-23, 22, 0.25],
          [-23, 24, 0],
          [-23, 26, -1.6],
          [-23, 28, -4],
        ] as readonly RampPoint[],
      },
      {
        id: 'right',
        name: '右直坡',
        returnSide: 'right',
        solidHead: 40,
        // 入口斜向對準對側擋板射線 → 直上 → 半徑 5 的 U 形迴轉（圓心 13,-30）→ 沿分隔牆高架回落 → 右內回球道
        points: [
          [3.5, 14, -2.2],
          [5.1, 10, -0.9],
          [6.8, 6, -0.1],
          [7.7, 2, 0.25],
          [8, -2, 0.6],
          [8, -5, 1.1],
          [8, -9, 2],
          [8, -13, 3.2],
          [8, -17, 4.3],
          [8, -21, 5.2],
          [8, -25, 5.7],
          [8, -30, 5.8],
          [9.46, -33.54, 5.8],
          [13, -35, 5.8],
          [16.54, -33.54, 5.8],
          [18, -30, 5.8],
          [18, -18, 5.6],
          [18, -4, 5.4],
          [18, 6, 5.2],
          [18, 11, 5],
          [18, 15, 3.4],
          [18, 19, 1.4],
          [18, 22, 0.25],
          [18, 24, 0],
          [18, 26, -1.6],
          [18, 28, -4],
        ] as readonly RampPoint[],
      },
    ],
  },

  /**
   * 技巧路線：發球後第一件事就是由上往下穿過頂部的技巧球道（兩根短柱之間）才算完成。
   * 判定只看路線；speedHint 是實測能進技巧道的發球速度範圍（HUD 提示與測試用）。
   */
  skillShot: {
    lane: {
      centerX: 7.5,
      topZ: -46,
      bottomZ: -41,
      gap: 4.0,
      postRadius: 0.5,
      postHeight: 3,
      /** 喇叭口斜牆：從柱頂往外 funnelSpread、往上 funnelRise（上緣與頂牆之間仍留 > 球徑的通道） */
      funnelSpread: 3.5,
      funnelRise: 2.5,
    },
    windowSeconds: 3.0,
    speedHint: [184, 220] as readonly [number, number],
  },

  /**
   * 轉輪（spinner）：中央通道（兩條高架上坡之間、目標下方）的一片轉片。
   * 沒有碰撞體（球直接穿過，不會造成卡球）；球心在下層（y < maxBallY）穿過 z = z、x ∈ [x0, x1] 的線段即算一次通過。
   * 轉幾圈 = 穿越時沿 z 的速度 / speedPerSpin（至少 1、最多 maxSpins）；同一顆球 cooldown 秒內不重複算。
   */
  spinner: {
    z: -6,
    x0: -6.1,
    x1: 0.9,
    maxBallY: 3,
    speedPerSpin: 25,
    maxSpins: 16,
    cooldown: 0.25,
    /** 畫面：轉片高度、轉速衰減（每秒乘上此值） */
    flapHeight: 3.2,
    spinDecay: 0.25,
  },

  /** 中央落球口：球中心越過此 z 即算落球 */
  drain: {
    lineZ: 46.5,
    resetDelay: 0.8, // 落球後幾秒送出下一顆球
  },

  /** 一局的規則與分數（gameRules 讀取） */
  rules: {
    ballsPerGame: 3,
    scores: {
      bumper: 100,
      target: 500,
      ramp: 1000,
      skillShot: 500,
      spinnerPerSpin: 30,
      lock: 2000,
      slingshot: 150,
      rollover: 250,
      rolloverClear: 1500,
      dropClear: 1500,
      kickback: 300,
    },
    /** 雙球：從左內回球道（側道）放出第二顆球的位置 */
    multiballRelease: [-22.8, 27] as Vec2,
    /** 三球：另外兩顆依序從這些位置放出（左、右內回球道底） */
    multiballReleases: [
      [-22.8, 27],
      [17.8, 27],
    ] as readonly Vec2[],
    multiballMultiplier: 2,
    /**
     * 鎖球（虛擬鎖）：轉輪累積 spinsToLight 圈 → 鎖球燈亮；燈亮時完成左環形高架 → 鎖住這顆球（收走）、
     * 重新送一顆球到發射道。鎖滿 locksForMultiball 顆時不收球，直接放出被鎖的球 → 三球（3 顆在檯 ×3）。
     * 鎖住的球跨球輪保留；雙球／三球期間不能鎖；每次鎖球後要再轉滿才會再亮。
     */
    lock: { spinsToLight: 20, locksForMultiball: 2, serveDelay: 1.0, multiball3Multiplier: 3 },
    /**
     * 終極模式「重力風暴」：完成全部任務（一輪）後開始，持續 seconds 秒：擊球得分 ×multiplier（任務獎勵固定）、全程球保護；
     * 結束時依期間得分給 completionBonusRate 的獎勵。之後任務從頭再來。
     */
    wizard: { seconds: 30, multiplier: 3, completionBonusRate: 0.5, label: '重力風暴' },
    /**
     * 球保護：球從發射道進場後 seconds 秒內（模擬時間）全部落下，不扣球輪、重新送球。
     * 每個球輪只保護一次；搖檯傾斜時無效。
     */
    ballSave: { seconds: 10, serveDelay: 1.0 },
    /**
     * 傾斜（tilt）：每次搖檯讓傾斜計 +perNudge，每秒衰減 decayPerSec。
     * 搖完計量 ≥ warnAt 算一次警告；同一球輪已有 warnings 次警告後再超標 → 傾斜：
     * 擋板與搖檯失效、不再得分、沒有球輪結算，直到這個球輪的球全部落下。
     */
    tilt: { perNudge: 1, decayPerSec: 0.4, warnAt: 1.6, warnings: 2 },
    /** 高架連續：上一趟高架完成後 window 秒內再完成任一高架，連續數 +1，額外加 bonusPerStep ×（連續數 − 1） */
    combo: { window: 6, bonusPerStep: 500 },
    /**
     * 任務：一次一個、依序輪替，進度跨球輪保留。完成得 reward 分，結算倍率 +1（上限 maxBonusX）。
     * kind：ramps＝左右高架各 n 次；ramp:left / ramp:right＝指定高架 n 次；bumper / target / skill＝次數；combo＝連續高架達 n。
     */
    missions: {
      reward: 3000,
      maxBonusX: 5,
      list: [
        { id: 'both-ramps', kind: 'ramps', n: 1, label: '左右高架各一次' },
        { id: 'bumpers', kind: 'bumper', n: 10, label: '彈跳柱 10 次' },
        { id: 'combo2', kind: 'combo', n: 2, label: '連續高架 ×2' },
        { id: 'spins', kind: 'spin', n: 25, label: '轉輪 25 圈' },
        { id: 'targets', kind: 'target', n: 5, label: '打中目標 5 次' },
        { id: 'left3', kind: 'ramp:left', n: 3, label: '左環形高架 3 次' },
        { id: 'combo3', kind: 'combo', n: 3, label: '連續高架 ×3' },
      ] as readonly MissionSpec[],
    },
    /** 加球：本局完成第 atMission 個任務時多給一個球輪（每局最多 maxPerGame 次） */
    extraBall: { atMission: 2, maxPerGame: 1 },
    /**
     * 多球 Jackpot：多球期間依序完成一側高架（5,000）→ 另一側高架（10,000）→ 整組目標（30,000，Super Jackpot）。
     * 每完成一輪 Super Jackpot，後續輪次獎金加 loopBonusRate（+20%，上限 maxLoopMultiplier）。
     * 多球結束、TILT 或新局時清除進度與輪次。固定獎金不乘多球／風暴倍率，但計入風暴結束獎勵基數。
     */
    jackpot: {
      enabled: true,
      stageScores: [5000, 10000, 30000] as readonly [number, number, number],
      loopBonusRate: 0.2,
      maxLoopMultiplier: 3,
    },
    /** 球輪結算（倍率前）：每次彈跳柱 / 目標 / 高架 / 技巧路線的加分，再乘結算倍率；傾斜時歸零 */
    endBonus: { bumper: 20, target: 100, ramp: 300, skillShot: 200, spin: 5, lock: 500, slingshot: 25, rollover: 40 },
  },

  physics: {
    fixedDt: 1 / 120,
    maxSubSteps: 8, // 每幀最多補幾步（8 × 1/120 s ≈ 15 fps 仍可等速）
    maxFrameDelta: 0.1, // 單幀最長計入時間；超過（例如分頁切回）直接丟棄，不追補
    solverIterations: 8,
    ccd: true,
    /**
     * Rapier 預測接觸距離 (cm)。預設是 0.02 × lengthUnit = 2 cm，會讓快速滾動的球被前方的護欄稜線
     * 「提早」擋下（假碰撞）；太小（< 0.15）則高速擋板會壓進球。實測 0.2–0.25 兩者皆無。
     */
    predictionDistance: 0.25,
  },

  camera: {
    fovDeg: 38,
    position: [0, 132, 104] as const,
    lookAt: [0, -6, 3] as const,
  },

  /** 開發用：可重現的測試 */
  /**
   * 搖檯：一次對檯上（已離開發射道）的每顆球加一個速度變化 (cm/s)，以球受到的方向描述。
   * 冷卻期間再按無效；連續快搖會累積傾斜警告並觸發 TILT（見 rules.tilt）。
   */
  nudge: {
    up: [0, -60] as Vec2, // ↑：往上檯推
    left: [-45, -20] as Vec2, // A：往左推
    right: [45, -20] as Vec2, // D：往右推
    cooldown: 0.6,
    /** 畫面晃動（純視覺） */
    shakeCm: 0.6,
    shakeSeconds: 0.15,
  },

  dev: {
    /** T 鍵：由發射道以固定高速發球 */
    highSpeedLaunch: 560,
    /** 1/2/3 鍵：固定弱／中／滿蓄力 */
    fixedCharges: [0.05, 0.5, 1.0] as const,
    batchRuns: 20,
    batchSecondsPerRun: 20,
    /** 批次測試中自動擋板只在前幾秒出手，之後放手讓球落下（驗證落球重設） */
    botActiveSeconds: 7,
    /** 4 / 5 鍵：固定位置、速度直接射進左／右高架（重現高架路徑） */
    rampShots: {
      // 沿擋板打高架的射線（約 22°）
      left: { pos: [-7.6, 17] as Vec2, vel: [-112, -278] as Vec2 },
      right: { pos: [2.4, 17] as Vec2, vel: [112, -278] as Vec2 },
    },
    /** 6 / 7 鍵：把球放進左／右內回球道，滾到擋板上（練習瞄準） */
    feed: {
      left: [-22.8, 27] as Vec2,
      right: [17.8, 27] as Vec2,
    },
  },
} as const;

/** 放寬成一般 number / boolean，方便測試或調參時覆寫部分欄位 */
type Widen<T> = T extends number
  ? number
  : T extends boolean
    ? boolean
    : T extends TablePreset
      ? TablePreset
      : T extends Difficulty
        ? Difficulty
        : T extends string
          ? string
          : T extends MissionSpec
            ? MissionSpec
            : { readonly [K in keyof T]: Widen<T[K]> };
export type TableConfig = Widen<typeof tableConfig>;

/** Phase 2（v0.9.0）進化版檯面配置：含 Slingshots、Inlane/Outlane 分道、Drop Targets、ABC Rollover 與 Auto-Plunger */
export const modernTableConfig: TableConfig = {
  ...tableConfig,
  preset: 'modern',
  targets: {
    ...tableConfig.targets,
    dropEnabled: true,
  },
  slingshots: {
    ...tableConfig.slingshots,
    enabled: true,
    kickSpeed: 155,
    left: [
      [-18.0, 25.5],
      [-18.0, 31.2],
      [-13.2, 34.0],
    ] as readonly [Vec2, Vec2, Vec2],
  },
  physics: {
    ...tableConfig.physics,
    solverIterations: 12,
  },
  outlanes: {
    ...tableConfig.outlanes,
    enabled: true,
    dividerX: -22.4,
    dividerTopZ: 28.0,
    dividerBottomZ: 34.5,
    guideTo: [-13.1, 39.0] as Vec2,
    thickness: 1.0,
    guard: {
      ...tableConfig.outlanes.guard,
      enabled: false,
    },
    kickback: {
      ...tableConfig.outlanes.kickback,
      enabled: true,
      kickVz: -390,
      kickVx: 12,
    },
  },
  rollovers: {
    ...tableConfig.rollovers,
    enabled: true,
  },
  autoPlunger: {
    ...tableConfig.autoPlunger,
    enabled: true,
  },
  ramps: {
    ...tableConfig.ramps,
    items: [
      {
        ...tableConfig.ramps.items[0],
        // 回落段由 U 形彎收進 x = -20.1，外牆保留 3.3 cm 全程開放通道，下端安全匯入左 Inlane
        points: [
          ...tableConfig.ramps.items[0].points.slice(0, 12),
          [-14.04, -32.51, 5.8],
          [-16.55, -33.55, 5.8],
          [-19.06, -32.51, 5.8],
          [-20.1, -30, 5.8],
          [-20.1, -18, 5.6],
          [-20.1, -4, 5.4],
          [-20.1, 6, 5.2],
          [-20.1, 11, 5],
          [-20.1, 15, 3.4],
          [-20.1, 19, 1.4],
          [-20.1, 22, 0.25],
          [-20.1, 24, 0],
          [-20.1, 26, -1.6],
          [-20.1, 28, -4],
        ] as readonly RampPoint[],
      },
      {
        ...tableConfig.ramps.items[1],
        // 回落段由 U 形彎收進 x = 14.9，分隔牆保留 3.3 cm 全程開放通道，下端安全匯入右 Inlane
        points: [
          ...tableConfig.ramps.items[1].points.slice(0, 12),
          [9.01, -32.44, 5.8],
          [11.45, -33.45, 5.8],
          [13.89, -32.44, 5.8],
          [14.9, -30, 5.8],
          [14.9, -18, 5.6],
          [14.9, -4, 5.4],
          [14.9, 6, 5.2],
          [14.9, 11, 5],
          [14.9, 15, 3.4],
          [14.9, 19, 1.4],
          [14.9, 22, 0.25],
          [14.9, 24, 0],
          [14.9, 26, -1.6],
          [14.9, 28, -4],
        ] as readonly RampPoint[],
      },
    ],
  },
  rules: {
    ...tableConfig.rules,
    multiballRelease: [-20.1, 27] as Vec2,
    multiballReleases: [
      [-20.1, 27],
      [14.9, 27],
    ] as readonly Vec2[],
  },
  dev: {
    ...tableConfig.dev,
    feed: {
      left: [-20.1, 27] as Vec2,
      right: [14.9, 27] as Vec2,
    },
  },
};

export function getTableConfig(preset: TablePreset, difficulty: Difficulty = 'standard'): TableConfig {
  const base = preset === 'classic' ? tableConfig : modernTableConfig;
  if (difficulty === 'standard') return base;
  const spec = DIFFICULTIES[difficulty];
  return {
    ...base,
    difficulty,
    outlanes: {
      ...base.outlanes,
      kickback: {
        ...base.outlanes.kickback,
        startArmed: spec.kickbackStartArmed,
        rechargeOnRollover: spec.kickbackRechargeOnRollover,
      },
    },
    rules: {
      ...base.rules,
      ballsPerGame: spec.ballsPerGame,
      ballSave: {
        ...base.rules.ballSave,
        seconds: spec.ballSaveSeconds,
      },
    },
  };
}

export const deg = (d: number): number => (d * Math.PI) / 180;
