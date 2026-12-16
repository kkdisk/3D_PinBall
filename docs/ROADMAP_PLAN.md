# Gravity Station 重力航站 — 後續改版計畫書（Roadmap Plan）

- **原始基準版本**：`v0.7.2`（Commit `779dc60`，Tag `v0.7.2-review-fixes`）
- **原始測試基準**：`npm run typecheck` 通過、`vitest` 7 個測試檔 / 105 項測試全數通過、`vite build` 通過
- **任務追蹤清單**：詳見 [TODO.md](./TODO.md)
- **最後更新**：2026-12-16

## v0.9.1 後的開發順序

以 8d8a0cc（118 項測試）為起點。下表取代原 Phase 3 的開發順序，後文保留設計及驗收細節。新增分數與機構規則留在無頭核心，渲染只接收結果。

| 版本 | 範圍 | 驗收重點 |
|---|---|---|
| v0.9.2 | 倒靶、浮動分數、多球 HUD 與風暴規則（已完成） | 真正扣輪才重置靶組。顯示採用計分當下的分數。任務固定 3,000 分。 |
| v0.9.3 | Jackpot、動態引導燈（已完成） | 多球時依序完成一側高架、另一側、整組目標。試用 5,000／10,000／30,000 分，每輪加 20% 待測。結束多球清除進度，引導燈支援減少動態效果。 |
| v0.9.4 | 休閒、標準、專家難度及平衡測試（已完成） | 沿用現有物理，實作 5／3／3 球、15／10／5 秒保護，專家開輪無護盾且只靠全倒回充，分模式最高分與 URL 參數；`npm run test:balance` 完成 200 球輪四模式對照（嚴重違規全數為 0）。 |
| v0.9.5 | Top 5、成就、結算報告（已完成） | 依檯面及難度分榜保存 Top 5 與 3 字簽名、舊版 `'OLD'` 紀錄遷移；8 項成就徽章牆與新解鎖通知；結算列出遊玩時間 `MM:SS`、連擊、救球、任務、多球及 Jackpot 次數。 |
| v1.0.0 | 待機、鏡頭、畫質、離線 PWA、CI E2E | 完成桌機與手機驗收，確認離線重載及存檔相容。 |
| v1.1.0 | 候選擴充 | 依平衡數據評估新檯面、特殊任務與挑戰模式。 |

---

## 一、架構核心原則（不可違背的工程底線）

1. **單一真理來源（SSOT）**：所有尺寸、物理、物件座標、計分與規則參數集中於 `src/tableConfig.ts`，由 `src/tableGeometry.ts` 與 `src/ramps.ts` 推導純資料幾何，物理層（`src/sim/`）與渲染層（`src/render/`）共用同一份定義。
2. **無頭核心與渲染分離**：`Simulation`、`PhysicsWorld`、`GameRules`、`Game` 不依賴 DOM 或 Three.js，確保所有遊戲邏輯與物理判定可在 Node 環境透過 Vitest 高速重現與驗證。
3. **物理零違規紀律**：任何新檯面機構（牆體、彈射器、目標、通道）皆須通過全場格點卡球搜尋（0 卡死）、高架上下層分離測試（0 `layerHits`）與高速發球批次驗證（0 穿透／0 嵌入／0 出界）。
4. **熱迴圈零配置意識**：120Hz 模擬步進與 60–144Hz 渲染迴圈維持既有物件池化與原地寫入策略，避免不必要 GC 壓力。

---

## 二、`v0.7.2` Code Review 殘留問題與工程債盤點

### A. 待修缺陷（納入 `v0.8.0` 優先處理）

| 編號 | 嚴重度 | 問題描述 | 涉及檔案 |
|---|---|---|---|
| **BUG-01** | 高 | `Simulation.log()` 超過 400 筆事件會截斷陣列，使 `runHighSpeedBatch()` 使用 `evStart = sim.events.length` 呼叫 `sim.violations(evStart)` 時，在長輪數或高事件量情況下漏判後續違規 | `src/sim/highSpeedBatch.ts`、`src/sim/simulation.ts` |
| **BUG-02** | 中 | 同一步發生多個重大規則事件（例如完成第 2 任務同時觸發 `mission` + `extraBall`，或第 7 任務觸發 `mission` + `wizardStart`）時，`showBanner()` 直接 cancel 前一個動畫並覆蓋文字；且 `lockLit` 事件尚無專屬音效 | `src/main.ts`、`src/platform/audio.ts` |
| **BUG-03** | 中 | 鋼珠已於 `TableRenderer.render()` 套用固定步長線性內插，但 `ballTrails` 仍寫入原始物理座標 `p`，高更新率螢幕（120Hz/144Hz）會出現光軌與球心的微相位差 | `src/render/scene.ts` |
| **BUG-04** | 低 | `updateScore()` 每幀仍執行 `toLocaleString()` 產生字串垃圾；開啟 `C` 鍵碰撞體線框時，每幀重建 `THREE.BufferAttribute` | `src/main.ts`、`src/render/scene.ts` |
| **BUG-05** | 低 | 滑鼠點擊工具列會呼叫 `btn.blur()`，但以鍵盤 `Tab` + `Enter` 操作靜音或說明鈕後焦點仍停留在按鈕上，後續按 `Space` 會觸發按鈕而非發球 | `src/main.ts` |

### B. 工程與架構債

1. **單檔過於龐大**：`src/render/scene.ts`（1,562 行）、`src/main.ts`（1,111 行）、`src/style.css`（947 行），直接疊加新機構、視角切換、BGM 與排行榜會大幅降低可讀性與可測性。
2. **首屏資源體積**：`vendor-rapier` 打包約 4.33 MB（gzip 1.67 MB）、`vendor-three` 約 610 kB（gzip 152 kB），目前無 Service Worker 快取與細緻載入體驗。
3. **CI 自動化防線不足**：`.github/workflows/deploy.yml` 僅執行 `typecheck`、`test`、`build`，缺乏統一 Lint / Format 與自動化瀏覽器煙霧測試。
4. **文件同步漂移**：`README.md` 仍停留在 M4 描述（測試數寫 95 項，實際已達 105 項，亦未同步新增之暫停／設定／規則導引功能）。

---

## 三、三階段改版藍圖

### Phase 1：`v0.8.0` — 模組化重構與工程底座升級

- **核心目標**：消除 `v0.7.2` 殘留缺陷、完成渲染與 UI 模組拆分、建立自動化 Lint 與文件同步機制，為新機構鋪路。
- **架構拆檔規劃**：
  - `src/render/` 拆分為：
    - `PlayfieldTextures.ts`（星雲貼圖與檯面基礎色／自發光／粗糙度程式化繪製）
    - `TableMeshBuilder.ts`（機台外框、圓角飾板、牆體、霓虹管、彈跳柱、目標、高架、擋板、柱塞、轉輪幾何建立）
    - `VfxSystem.ts`（鋼珠光軌、撞擊火花、擴散光環、動態撞擊點光源與重力風暴燈效）
    - `CameraFitter.ts`（自動取景演算法、像素範圍投影與視角管理）
    - `TableRenderer.ts`（主協調器，整合 WebGL Context Lost/Restored 與資源釋放）
  - `src/ui/` 拆分為：
    - `ScoreboardUi.ts`（計分板 DOM 骨架、數值格式化快取、dirty-checking、蓄力條與觸控邊緣回饋）
    - `BannerQueue.ts`（重大事件橫幅排程佇列與 WAAPI 動畫控制）
    - `ModalUi.ts`（暫停與設定彈窗、折疊式玩法導引、遊戲結束結算卡片）
    - `DevHud.ts`（開發面板與高速批次測試結果顯示）
    - `AudioBridge.ts`（物理事件空間定位映射與 `RuleEvent` 音效對應）
- **驗收標準（DoD）**：
  - `BUG-01` ~ `BUG-05` 全數修復並附帶 Vitest 回歸測試。
  - `src/main.ts` 與 `TableRenderer` 主檔皆縮減至 400 行以內，既有功能與測試掛勾（`window.__gs`）完全相容。
  - 導入 Biome 並於 CI 執行 `lint` / `typecheck` / `test` / `build` 全綠。
  - 同步更新 `README.md` 並建立 `CHANGELOG.md`。

---

### Phase 2：`v0.9.0` — 經典彈珠檯機構與視聽大躍升

- **核心目標**：補足實體彈珠檯核心的彈射、風險回報分道與目標回饋，並升級空間音場與視覺資訊呈現。
- **檯面與規則擴充**：
  1. **左右 Slingshots（三角主動彈射器）＋ Inlane / Outlane 分道**：
     - 取代擋板上方單調的直線斜導板，於左右擋板前外側建置經典三角彈性踢擊邊；球觸發斜邊時立即施加法向踢擊脈衝、閃燈、加分並產生彈簧音效。
     - 同步設計外側 Outlane（需靠搖檯 Nudge 救回的高風險落球道）與內側 Inlane（安全導回擋板球道），讓搖檯系統具備真實戰術價值。
  2. **Drop Targets（可擊倒式目標組）與頂部 Rollover 通道**：
     - 將 3 顆固定目標升級（或擴充）為擊中後實體下沉、全組倒下觸發額外結算倍率與全組重置的 Drop Target；或於頂部增設 3 條支援左右擋板切燈（Lane Change）的 ABC Rollover 通道，深化射擊策略。
  3. **Auto-Plunger（自動發球器）**：
     - 球保護（Ball Save）與鎖球補球改由自動彈射進場，維持對局節奏不中斷；每局與換球開局仍保留手動蓄力挑戰技巧路線。
- **視聽與觸覺升級**：
  1. **3D 世界座標漂浮分數（World-Space Floating Score）**：
     - 一般碰撞加分（彈跳柱、目標、Slingshot、轉輪）直接將 3D 撞擊座標投影至螢幕覆蓋層上飄顯示，玩家視線無需離開下方擋板；重大規則事件則由中央 `BannerQueue` 顯示。
  2. **程序化自適應 Synthwave BGM 與滾球底噪**：
     - 完全由 WebAudio 即時合成低負擔太空節拍與貝斯線，隨狀態（一般／雙三球／重力風暴）平滑疊加音軌層，並於設定彈窗新增 BGM / SFX 獨立音量滑桿。
  3. **手機觸控微震動（Haptics）**：
     - 於支援 `navigator.vibrate` 的行動瀏覽器中，針對擋板、彈跳柱、Slingshot、搖檯與鎖球提供短促震動回饋，並於設定提供開關（持久化至 `LocalPrefs`）。
- **驗收標準（DoD）**：
  - Slingshot、Inlane/Outlane、Drop Target／Rollover 與 Auto-Plunger 皆具專屬單元與物理測試。
  - 全場格點卡球搜尋維持 0 卡死；20 連（含 50 連壓力）高速測試維持 0 穿透、0 嵌入、0 出界、0 上下層誤撞。
  - 擴充並通過 Playwright 瀏覽器測試（桌機＋手機直向）。

---

### Phase 3：`v1.0.0` — 正式發行版：街機儀式感、排行榜與離線 PWA

- **核心目標**：打造完整的街機產品體驗，支援離線安裝、自訂視角與長期留存動機。
- **產品級功能**：
  1. **Attract Mode（待機燈光秀）與開局覆蓋層**：
     - 載入完成後先呈現檯面霓虹燈波浪巡迴展示與輕量標題覆蓋層，玩家點擊「開始遊戲」後自然解鎖 WebAudio 並進入第 1 球，徹底解決瀏覽器自動播放限制造成的首局無聲問題。
  2. **鏡頭模式與三段畫質檔位**：
     - 提供「經典固定俯視／低角沉浸／柔和微追隨」三種鏡頭切換（皆自動適配直橫屏安全區）。
     - 以「畫質：低／中／高」整合控制 Bloom、MSAA 取樣、陰影解析度與粒子數量上限，取代單一 Bloom 開關。
  3. **回歸驗收 v0.9.5 本機 Top 5 街機排行榜與成就徽章**：
     - 進入前 5 名時於結束畫面提供 3 字街機代號輸入（預設沿用上次代號），記錄分數、最高連續、完成任務與日期於 `localStorage`。
     - 內建輕量成就系統（例如：技巧大師、三球制霸、風暴倖存者、無傷任務輪），可於設定／結束卡片檢視解鎖進度。
  4. **完整離線 PWA 與載入體驗**：
     - 實作 Service Worker 預快取應用殼與 Rapier WASM（斷網可玩、二次開啟秒進），並補齊 PNG 格式 `apple-touch-icon` 與多尺寸 manifest 圖示。
     - 優化 `#loading` 畫面為階段式進度提示（載入物理引擎 → 建立 3D 檯面）。
- **驗收標準（DoD）**：
  - CI 整合無頭 Chrome Playwright 煙霧測試（桌機＋手機直向）並通過所有檢查。
  - 離線狀態（Offline simulation）可正常載入、遊玩並保存排行榜與設定。
  - 通過 Lighthouse PWA 與無障礙核心指標檢核。
