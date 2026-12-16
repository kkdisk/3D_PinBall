# 更新日誌（CHANGELOG）

本專案採用語意化版本規範，記錄 Gravity Station 重力航站的主要演進與功能更新。

---

## [v0.9.5] - 2026-12-16（本機 Top 5 街機排行榜、3 字簽名、成就徽章與結算戰報）

### 新增功能
- **8 項街機成就系統（[achievements.ts](src/game/achievements.ts)）**：內建 `高架初航`、`技巧大師`、`連擊節奏`、`雙星齊發`、`三球制霸`、`大獎獵人`、`風暴倖存者`、`五萬俱樂部`，以純函式 `evaluateAchievements(score, stats)` 於每局結束時評估並持久化不重複解鎖進度。
- **單局遊玩時間與延伸結算戰報**：`RulesStats` 新增 `playSeconds`（僅於 `playing` 狀態依固定步長累加、開新局歸零）；遊戲結束結算卡片新增顯示 `遊玩時間 MM:SS`、`救球`（含護盾救援次數）與 `多球` 總次數。
- **分模式 Top 5 街機排行榜與 3 字簽名（[storage.ts](src/platform/storage.ts)、[ArcadePanels.ts](src/ui/ArcadePanels.ts)）**：依「檯面 × 難度」分開保存前 5 名成績（含 3 字代號、分數、日期、最高連續、任務數與時長），入榜時於結算卡片提供 3 字街機簽名輸入表單（支援點擊儲存或按 `Enter` 儲存後把焦點移回「再玩一局」，並自動沿用 `lastInitials`）；舊版 `bestByMode` 無榜單資料時自動遷移為 `'OLD'` 第 1 筆紀錄。
- **暫停面板「排行榜與成就」牆**：於暫停／設定彈窗新增可折疊「排行榜與成就（已解鎖 X/8）」區塊，即時顯示當前模式 Top 5 與 8 項成就徽章的解鎖／未解鎖狀態，支援手機直向安全捲動與無水平溢出。

### 驗證與品質
- `npm run lint`（0 errors，21 warnings / 15 infos）、`npm run typecheck`（0 errors）與 `npm run build`（0 errors）全數通過。
- 新增 6 項成就、遊玩時間、Top 5 排行榜與壞資料容錯單元測試（[tests/v095.test.ts](tests/v095.test.ts)），`npm test` 9 檔 **139／139** 全部通過。
- 通過無頭 Chrome 與 Edge 全套瀏覽器實測（`npm run test:m5` 52／52 含桌機與 Pixel 7 直向結算無溢出、`npm run test:browser` 44／44、`npm run test:m3` 28／28、`npm run test:m4` 26／26 全數通過，0 console 錯誤）。

---

## [v0.9.4] - 2026-12-16（三種難度分級與遊戲平衡測試系統）

### 新增功能
- **三種難度分級（`休閒`／`標準`／`專家`）**：沿用原有物理與檯面幾何參數，集中於 `src/tableConfig.ts` 定義 `DIFFICULTIES`：
  - **休閒（`casual`）**：每局 `5` 球、開局 `15` 秒球保護、開輪雙側護盾充能，ABC 全亮與 Drop Targets 全倒皆可回充。
  - **標準（`standard`，預設）**：完整保留現行規格（`3` 球、`10` 秒球保護、開輪雙側護盾、ABC 與全倒皆回充）。
  - **專家（`expert`）**：每局 `3` 球、`5` 秒球保護、開輪無護盾（`[false, false]`），ABC 全亮仍計分並提升結算倍率但不回充護盾，須擊倒全部 Drop Targets 才補滿雙側護盾；動態引導燈同步改為只導引 `targets`，避免誤導玩家。
- **設定 UI、URL 參數與分榜持久化**：暫停／設定彈窗新增「難度模式」三鍵切換與即時規則導引；HUD 狀態標籤於非標準難度附加 `· 休閒`／`· 專家`；支援網址 `?difficulty=casual|standard|expert`；`LocalPrefs` 依「檯面 × 難度」分開保存最高分，並自動將舊版 `bestByTable` 遷移至 `standard` 榜。
- **無頭平衡測試系統（`npm run test:balance`）**：新增 `src/sim/balance.ts` 與 `scripts/balance-report.mjs`，以確定性 PRNG（預設種子 `20261216`）平行模擬 200 球輪對照 `modern (casual/standard/expert)` 與 `classic (standard)`，輸出左右 Outlane 落球率、中央落球率、球保護救球率、護盾觸發與成功率、存活時間、擋板擊球數、得分及物理違規統計至 `test-results/balance-report.{md,json}`。

### 驗證與品質
- 新增 4 項難度與確定性平衡測試（[tests/m5.test.ts](tests/m5.test.ts)），`npm test` 8 檔 **133／133** 全部通過。
- 執行 `npm run test:balance` 4 組各 200 球輪（平行耗時 `79.1s`）：靜態穿牆／靜態嵌入／出界／卡死／上下層誤撞等嚴重違規四組皆為 **0**；平均存活依序為休閒 `20.0s`（球保護 `45.5%`）、標準 `19.6s`（Outlane `11.1%`、護盾 `112/112`）、專家 `15.6s`（Outlane `38.0%`、護盾 `0`）、經典 `19.7s`。
- 通過 Chrome 158 與 Edge 159 無頭 4 套瀏覽器實測（`test:m5` 含設定切換、專家無護盾驗證與 Pixel 7 直向含難度標籤無溢位、`test:browser`、`test:m3`、`test:m4` 全數通過，0 console 錯誤）。

---

## [v0.9.3] - 2026-12-14（多球 Jackpot 系統與全檯面動態引導燈）

### 新增功能
- **多球三階段 Jackpot 系統**：雙球／三球啟動後依序完成「任一高架（`5,000`）→ 另一側高架（`10,000`，並安全升起 Drop Targets）→ 全組 3 顆目標（`30,000`，Super Jackpot）」；完成一整輪 Super Jackpot 後迴圈累計獎金每次 `+20%`（上限 `×3`），多球結束、TILT 或新局重置進度。固定獎金不乘多球／風暴倍率，但計入重力風暴 50% 結束獎勵基數。
- **全檯面動態引導燈（支援簡化動態效果）**：依優先權即時標示 `Jackpot（金）> 鎖球／多球就緒 > 護盾待充能（青綠）> 當前任務（冰青／琥珀／萊姆綠）` 指向箭頭與彈跳柱基座光環；開啟「簡化動態特效」或系統 `prefers-reduced-motion` 時自動改為穩定靜態高亮不閃爍。
- **視聽與 UI 整合**：新增 `'jackpot'` / `'superJackpot'` 合成音效、3D 金色漂浮字、HUD 狀態列 `JP` / `SUPER` 金色膠囊，以及遊戲結束統計卡的 Jackpot／Super 達成次數顯示。

### 驗證與品質
- 新增 5 項 Jackpot 與引導燈單元／物理整合測試（[tests/m5.test.ts](tests/m5.test.ts)），`npm test` 8 檔 **129／129** 全部通過（742 點卡球搜尋 0 卡死、50 連高速 0 違規、多球安全升靶 0 穿透）。
- 通過 Chrome 158 與 Edge 159 無頭 4 套瀏覽器實測（`test:m5` 34／34 含 Pixel 7 直向雙球＋Jackpot HUD、`test:browser`、`test:m3`、`test:m4` 全數通過，0 console 錯誤）。

---

## [v0.9.2] - 2026-12-14（球輪與分數顯示修正）

- 進化版在扣輪時同步重置目標燈與實體靶，保留同輪救球、鎖球與多球續玩進度。
- 漂浮分數改用擊球時的入帳值，修正右坡開啟雙球時顯示兩倍分數的問題。
- 三球落下一顆後，計分板依在場球數顯示「雙球 ×2」。
- 遊戲說明明列任務固定加 3,000 分，仍計入重力風暴結束獎勵的基數。

## [v0.9.1] - 2026-12-14（進化版 Outlane 平衡與雙側 Kickback 電磁護盾救球）

### 平衡與新增機制
- **幾何與軌道平衡（僅限 `modern` 進化版、`classic` 經典版維持不變）**：於高架起點上方配置偏心 V 形內導分流帽（`[-21.0, 8.2] → [-22.2, 11.4]`／`[-17.5, 11.4]`）、左右外牆中上段對稱三角導塊（`depth = 0.9 cm`），縮窄 Outlane 並拓寬 Inlane（`dividerX: -22.4`），搭配 `solverIterations = 12` 確保高速斜角不穿透。
- **雙側 Outlane 電磁護盾回彈（Kickback）**：每球輪開局雙側充能（青綠能量光閘），球向下落入 Outlane 自動以高速（`kickVz: -390`、`kickVx: 12`）穿過外圈跑道彈回主場中上方（+300 分、`SAVE +300` 漂浮字與專屬音效／震動）；完成頂部 ABC 三燈全亮或 Drop Targets 全倒可重新補滿雙側護盾。

### 實測對照與驗證
- 200 球輪對局 Outlane 掉球率由 43.0% 降至 **4.0%**（自然落球由 21.72% 降至 **3.75%**）。
- 通過全套 118 項單元／物理測試（742 點卡球搜尋 0 卡死、50 連高速 0 違規）及 Chrome／Edge `test:m5`（26／26）與 `test:browser`（44／44）全部通過。

---

## [v0.9.0] - 2026-12-11（Phase 2：經典彈珠檯機構、雙檯面切換與視聽升級）

### 新增功能與雙檯面切換
- **雙檯面熱切換（進化版 v0.9 ⇄ 經典版 v0.8）**：保留原有 `v0.8` 經典配置（`tableConfig`）並新增 `modernTableConfig`；玩家可於暫停／設定彈窗即時切換檯面（不重整頁面、自動釋放重建 3D 與物理世界），或透過 `?table=classic`／`?table=modern` 指定；雙檯面各自保存獨立最高分，舊版紀錄自動遷移至經典版。
- **左右三角 Slingshots ＋ Inlane / Outlane 分道**：新增發光三角彈性彈射斜邊（+150 分、膠條彈震與火花特效），升級側邊 Inlane／Outlane 雙軌分道並微調高架回落路徑安全匯入 Inlane。
- **Drop Targets 可擊倒目標組 ＋ 頂部 ABC Rollover**：中段立靶升級為擊倒下沉並全倒獎勵 1,500 分的可擊倒目標組（等待上方無球占據才安全重置升起）；頂部新增 A/B/C 三通道感應（+250 分），支援左右擋板即時移燈，全亮獎勵 1,500 分與結算倍率 +1。
- **Auto-Plunger 自動發球器**：於球保護救球與鎖球補球後，自動進行 0.7 秒青綠電磁充能並擊發進場（玩家主動蓄力時交回手控，不干擾開局技巧路線）。

### 視聽與觸覺升級
- **3D 世界座標漂浮分數（[FloatingScoreUi.ts](src/ui/FloatingScoreUi.ts)）**：撞擊事件即時透過相機投影於 3D 位置顯示上飄霓虹分數（14 槽固定物件池，遵守 `prefersReducedMotion`）。
- **程序化自適應 Synthwave BGM ＋ 滾球底噪**：[audio.ts](src/platform/audio.ts) 依一般／多球／重力風暴動態疊加 Synthwave 節拍與琶音，並隨下層球速即時調變濾波白噪滾球底噪，新增音樂音量控制與暫停／分頁隱藏自動靜音。
- **行動端 Haptics 微震動（[haptics.ts](src/platform/haptics.ts)）**：支援裝置於擋板、彈跳柱、Slingshot、目標、搖檯及重大事件觸發短脈衝震動，設定彈窗提供開關。

### 驗證與品質
- 新增 [tests/m5.test.ts](tests/m5.test.ts) 與 [scripts/m5-browser.mjs](scripts/m5-browser.mjs)，完成 `modern` 全場 738 點卡球搜尋（0 卡死）、50 連高速批次（0 違規），以及 Chrome / Edge 5 套瀏覽器自動化實測（194/194 全數通過，0 console 錯誤）。

---

## [v0.8.0] - 2026-12-11（Phase 1：模組化重構與工程底座升級）

### 新增與工程化
- 導入 **Biome**（`@biomejs/biome`），新增 `npm run lint` 與 `npm run format` 指令，並將 `npm run lint` 整合至 GitHub Actions CI 工作流程。
- 新增重大事件橫幅排程佇列 `BannerQueue`（[BannerQueue.ts](src/ui/BannerQueue.ts)），確保同幀觸發多項規則事件（如「任務完成」+「重力風暴」）時依序完整呈現。
- 補齊鎖球燈亮專屬提示音 `'lockLit'`。
- 建立後續改版規劃與持續追蹤文件：[ROADMAP_PLAN.md](docs/ROADMAP_PLAN.md) 與 [TODO.md](docs/TODO.md)。

### 架構拆分
- 將原 `src/render/scene.ts` 拆分為職責單一之渲染子模組：`palette.ts`、`PlayfieldTextures.ts`、`TableMeshBuilder.ts`、`VfxSystem.ts`、`CameraFitter.ts` 與主協調器 `TableRenderer.ts`（保留 `scene.ts` 相容轉匯出）。
- 將原 `src/main.ts` 拆分為 `src/ui/` 模組群：`dom.ts`、`AudioBridge.ts`、`ScoreboardUi.ts`、`BannerQueue.ts`、`ModalUi.ts`、`DevHud.ts`、`actionHandler.ts` 與 `devBridge.ts`。

### 修復與效能優化
- 修復 `Simulation` 超過 400 筆事件截斷後導致 `runHighSpeedBatch()` 漏判後續違規的問題（改採獨立 `violationLog` 與全域遞增序號 `totalEvents`）。
- 鋼珠光軌取樣改為使用固定步長內插後球心座標，消除高更新率螢幕上的微相位差。
- `ScoreboardUi` 加入分數與最高分快取，減少每幀 `toLocaleString()` 配置；`TableRenderer` 除錯碰撞體線框改為重用既有 GPU 緩衝區。
- 工具列按鈕（靜音、說明）操作後主動 `blur()`，避免鍵盤 `Tab` / `Enter` 操作後殘留焦點影響 `Space` 發球。

---

## [v0.7.2] - 2026-12-07

- 修復暫停彈窗開啟與焦點位於表單控制項時遊戲鍵攔截的無障礙衝突。
- 實作固定時間步長渲染內插（`FixedStepper.alpha` + `Simulation.renderPrevPos` + 擋板角度內插）。
- 建立強型別 `RuleEvent` 系統取代 stats 輪詢與中文前綴橫幅比對，並移除物理熱迴圈未使用的 `EventQueue`。
- 實作 WebAudio `StereoPannerNode` 空間立體聲定位。
- 修復 WebGL Context Restored 環境貼圖與 CanvasTexture 重建、顯式釋放 `UnrealBloomPass`，補齊雙側多球地標與暫停彈窗折疊規則導引。

---

## [v0.7.1] - 2026-12-06（`v0.7.1-polish`）

- 啟用 MSAA 離屏 RenderTarget 改善 Bloom 鋸齒。
- 升級全彩航站檯面貼圖、對齊高架入口指示箭頭、補齊頂部圓角飾板與精簡 HUD 排版。

---

## [v0.7.0] - 2026-12-06（`v0.7.0-phase3-lighting`）

- 實作牆體與高架頂緣立體實心發光霓虹管、機台金屬外框與動態撞擊點光源池。
- 實作「重力風暴」專屬洋紅穹頂光與星場加速燈光秀。

---

## [v0.6.0] - 2026-12-06（`v0.6.0-phase2-3d`）

- 加入程式化科幻航站檯面彩繪與粗糙度紋理、鋼珠光軌、物件池化撞擊火花與擴散光環、柱塞壓縮彈簧視覺。

---

## [v0.5.0] - 2026-12-06（`v0.5.0-phase1-ui`）

- 現代化毛玻璃（Glassmorphism）計分板與狀態膠囊、暫停與設定彈窗、動態音效壓縮器、PWA manifest 與 SVG 圖示。
