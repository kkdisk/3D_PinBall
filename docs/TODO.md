# Gravity Station 重力航站 — 改版待辦任務清單（TODO）

- **關聯計畫書**：[ROADMAP_PLAN.md](./ROADMAP_PLAN.md)
- **目前基準版本**：`v0.9.5`（本機驗證完成）
- **最後更新**：2026-12-16

## 進度總覽

| 版本階段 | 目標摘要 | 狀態 | 進度 |
|---|---|---|---|
| `v0.7.2` | Code Review P0 修復、步長內插、`RuleEvent`、空間立體聲 | 已完成 | `100%` |
| **Phase 1：`v0.8.0`** | 殘留 Bug 修復、`render/` 與 `ui/` 拆檔、Biome & CI、文件同步 | 已完成 | `10 / 10` |
| **Phase 2：`v0.9.0`** | 雙檯面熱切換、Slingshots + 分道、Drop Targets / Rollover、Auto-Plunger、3D 浮動分、BGM、震動 | 已完成 | `9 / 9` |
| v0.9.1 | 外側導角與雙側護盾 | 已完成 | 100% |
| v0.9.2 | 球輪與計分一致性 | 已完成 | 5 / 5 |
| v0.9.3 | Jackpot 系統與動態引導燈 | 已完成 | 2 / 2 |
| v0.9.4 | 三種難度分級與 200 球輪平衡測試 | 已完成 | 2 / 2 |
| v0.9.5 | 排行榜、成就、結算統計 | 已完成 | 1 / 1 |
| **Phase 3：`v1.0.0`** | Attract Mode、鏡頭／畫質檔位、離線 PWA、CI E2E | 待開始 | `0 / 6` |

### 狀態與優先級圖例
- `[ ]` 待辦　`[/]` 進行中　`[x]` 已完成　`[-]` 取消／延後
- **P0**：阻斷或正確性缺陷（優先處理）｜**P1**：效能、架構與核心玩法｜**P2**：產品打磨與體驗升級

---

## Phase 1：`v0.8.0` — 模組化重構與工程底座升級

### 1A. `v0.7.2` 遺留缺陷修復
- [x] **T08-01 [P0] 修復高速批次測試超過 400 筆事件時的違規漏檢**
  - 檔案：`src/sim/simulation.ts`、`src/sim/highSpeedBatch.ts`、`tests/modern-web.test.ts`
  - 內容：為 `Simulation` 補上單調遞增事件序號或獨立不受 400 筆上限截斷的 `violationLog`，改寫 `violations(since)` 與 `runHighSpeedBatch()`，確保 50+ 輪批次測試仍精準回報每一筆違規。
  - 驗收：已新增超過 400 筆事件後的違規偵測單元測試並通過。
- [x] **T08-02 [P1] 實作 `BannerQueue` 解決同幀重大橫幅覆蓋，並補齊 `lockLit` 音效**
  - 檔案：`src/ui/BannerQueue.ts`、`src/platform/audio.ts`、`tests/modern-web.test.ts`
  - 內容：將橫幅改為佇列依序播放（同幀觸發 `mission` + `extraBall` 或 `mission` + `wizardStart` 時不互相覆蓋），並為 `lockLit` 加入專屬提示音。
  - 驗收：已新增 `BannerQueue` 依序排隊與 `clear()` 單元測試並通過。
- [x] **T08-03 [P1] 修正鋼珠光軌取樣與固定步長內插位置同步**
  - 檔案：`src/render/TableRenderer.ts`、`src/render/VfxSystem.ts`
  - 內容：將 `ballTrails` 寫入的座標改為內插後的球心位置 `(rx, ry, rz)`，消除高更新率螢幕上光軌前端超前鋼珠的微相位差。
  - 驗收：`TableRenderer` 已傳入內插座標至 `VfxSystem.recordTrail()`。
- [x] **T08-04 [P2] 消除每幀 `toLocaleString()` 熱字串配置與除錯 VBO 重建**
  - 檔案：`src/ui/ScoreboardUi.ts`、`src/render/TableRenderer.ts`
  - 內容：快取 `lastRenderedScore` 與 `lastRenderedBest`，僅於整數改變時呼叫 `toLocaleString()`；`debugLines` 幾何緩衝區改為容量足夠時就地寫入（`set()` + `needsUpdate = true` + `setDrawRange`）。
  - 驗收：`npm run typecheck && npm test` 全數通過。
- [x] **T08-05 [P2] 修復鍵盤操作工具列按鈕後的焦點殘留問題**
  - 檔案：`src/main.ts`
  - 內容：操作 `#mute`、`#btn-help` 後一律呼叫 `.blur()`，避免焦點停留在按鈕上干擾後續按 `Space` 發球。
  - 驗收：`npm run typecheck && npm test` 通過。

### 1B. 架構拆檔與工程化
- [x] **T08-06 [P1] 拆分 `src/render/scene.ts` 為職責單一之渲染子模組**
  - 目標檔案：`src/render/palette.ts`、`src/render/PlayfieldTextures.ts`、`src/render/TableMeshBuilder.ts`、`src/render/VfxSystem.ts`、`src/render/CameraFitter.ts`、`src/render/TableRenderer.ts`（並保留 `src/render/scene.ts` 相容轉匯出）
  - 內容：保留原有 `TableRenderer` 對外 API，確保既有瀏覽器測試與 `window.__gs.view` 不中斷。
  - 驗收：`TableRenderer.ts` 為 349 行（≤ 400 行），`npm run build` 與全數測試通過。
- [x] **T08-07 [P1] 拆分 `src/main.ts` UI 與控制邏輯至 `src/ui/`**
  - 目標檔案：`src/ui/dom.ts`、`src/ui/ScoreboardUi.ts`、`src/ui/BannerQueue.ts`、`src/ui/ModalUi.ts`、`src/ui/DevHud.ts`、`src/ui/AudioBridge.ts`、`src/ui/actionHandler.ts`、`src/ui/devBridge.ts`
  - 內容：將 DOM 建立／更新、彈窗、開發掛勾與音效橋接由 `main.ts` 抽離；保持 `#score`、`#pause`、`#over`、`#hud` 等既有 DOM ID 不變。
  - 驗收：`src/main.ts` 縮減至 333 行（≤ 350 行），無頭測試全數通過。
- [x] **T08-08 [P1] 導入 Biome Lint / Format 並整合進 GitHub Actions CI**
  - 檔案：`package.json`、`biome.json`、`.github/workflows/deploy.yml`
  - 內容：新增 `npm run lint` 與 `npm run format`，並在 CI 的 `build` job 加入 `npm run lint`。
  - 驗收：全專案執行 `npm run lint` 0 錯誤。
- [x] **T08-09 [P2] 同步更新 `README.md` 與建立 `CHANGELOG.md`**
  - 檔案：`README.md`、`CHANGELOG.md`
  - 內容：更新 `README.md` 版本標題、測試總數（107 項）、工具列說明與程式結構樹狀圖，並建立 `CHANGELOG.md`。
  - 驗收：文件與現行架構、指令及測試數完全一致。
- [x] **T08-10 [P1] `v0.8.0` 發行前完整驗證（單元 + 瀏覽器實測）**
  - 內容：依序執行 `npm run lint`、`npm run typecheck`、`npm test`、`npm run build`，並於本機開發伺服器完成 `test:browser`、`test:m2`、`test:m3`、`test:m4` 雙瀏覽器（Chrome + Edge）驗證（同步修正腳本於無頭 SwiftShader 低幀率環境之等待脆性）。
  - 驗收：`lint`（0 error）、`typecheck`、`test`（7 檔 / 107 項）、`build` 與 4 套瀏覽器實測（`test:browser` 44/44、`test:m2` 72/72、`test:m3` 28/28、`test:m4` 26/26）全數通過，0 console 錯誤。

---

## Phase 2：`v0.9.0` — 經典彈珠檯機構與視聽大躍升

### 2A. 檯面核心機構擴充
- [x] **T09-00 [P1] 支援「進化版 v0.9」⇄「經典版 v0.8」雙檯面熱切換與獨立最高分保存**
  - 檔案：`src/tableConfig.ts`、`src/platform/storage.ts`、`src/ui/ModalUi.ts`、`src/ui/ScoreboardUi.ts`、`src/ui/devBridge.ts`、`src/main.ts`
  - 內容：保留 `tableConfig` 為經典基準，新增 `modernTableConfig`；於設定彈窗即時切換檯面並先釋放 WebGL 與 Rapier WASM 再重建，獨立記錄雙檯面最高分（舊版 `best` 自動遷移至經典版）並支援 `?table=classic|modern`。
  - 驗收：`LocalPrefs` 遷移與切換測試通過，Chrome/Edge 熱切換 0 錯誤。
- [x] **T09-01 [P1] 設計並實作左右 Slingshots（三角主動彈射器）＋ Inlane / Outlane 分道**
  - 檔案：`src/tableConfig.ts`、`src/tableGeometry.ts`、`src/sim/physics.ts`、`src/sim/simulation.ts`、`src/game/rules.ts`、`src/render/`、`src/platform/audio.ts`
  - 內容：新增 Slingshot 幾何與彈性踢擊邊感應帶、Inlane/Outlane 分隔牆、高架回落收進 Inlane 與實心前緣 V 形分流斜帽、事件 `slingshot` 計分與立體聲／火花／膠條彈震特效。
  - 驗收：Slingshot 彈射與分道物理測試通過，全場 738 點卡球搜尋維持 0 卡死。
- [x] **T09-02 [P1] 升級 Drop Targets（可擊倒目標組）與頂部 ABC Rollover + 擋板切燈**
  - 檔案：`src/tableConfig.ts`、`src/tableGeometry.ts`、`src/sim/physics.ts`、`src/sim/simulation.ts`、`src/game/rules.ts`、`src/render/`
  - 內容：實作擊中下沉關閉碰撞體與球離場後安全升起重置的 Drop Targets，以及頂部 A/B/C 三通道 Rollover（支援左右擋板即時移燈、全亮結算倍率 +1）。
  - 驗收：驗證下沉後不擋球、球占據上方時不提前升起嵌入（0 `penetrations`），規則與物理測試完整覆蓋。
- [x] **T09-03 [P1] 實作 Auto-Plunger（自動發球器）**
  - 檔案：`src/sim/simulation.ts`、`src/game/game.ts`、`src/game/rules.ts`
  - 內容：球保護救球與鎖球補球時自動於 0.7 秒電磁充能後將球射入主場，維持對局節奏；玩家主動蓄力時交回控制，新球輪開局仍維持手動蓄力以挑戰技巧路線。
  - 驗收：驗證自動發球不觸發技巧路線誤判，且不影響現有 M0/M1/M3/M4 測試。
- [x] **T09-04 [P0] Phase 2 物理安全回歸驗證（卡球搜尋 ＋ 50 連高速測試）**
  - 檔案：`tests/m0.test.ts`、`tests/m1.test.ts`、`tests/m5.test.ts`（新增）
  - 內容：針對新檯面執行全場網格卡球搜尋（738 點 0 卡死）、上下層隔離測試（0 `layerHits`）及 50 連高速批次測試（475 次擋板回擊、0 穿透／嵌入／出界／卡死）。
  - 驗收：全數通過，0 違規。

### 2B. 視聽與觸覺升級
- [x] **T09-05 [P1] 實作 3D 世界座標漂浮分數（World-Space Floating Score）**
  - 檔案：`src/render/TableRenderer.ts`、`src/ui/FloatingScoreUi.ts`（新增）、`index.html`、`src/style.css`、`src/main.ts`
  - 內容：透過相機投影將彈跳柱、目標、Slingshot、ABC Rollover、高架、轉輪與技巧路線的 3D 座標投影至螢幕座標，於物件池內顯示上飄霓虹分數（遵守 `prefersReducedMotion`）。
  - 驗收：桌機與手機直向實測準確對齊撞擊點且無明顯 FPS 下降。
- [x] **T09-06 [P2] 加入程序化自適應 Synthwave BGM 與滾球底噪**
  - 檔案：`src/platform/audio.ts`、`src/platform/storage.ts`、`src/ui/ModalUi.ts`、`src/main.ts`
  - 內容：使用 WebAudio 合成太空 Synthwave 貝斯與和弦，依一般 → 多球 → 重力風暴動態疊加音軌密度，搭配依球速變化的濾波白噪滾球底噪，並提供音樂音量設定與持久化。
  - 驗收：無 AudioContext 環境安全降級；暫停與分頁隱藏正確暫停音訊、回到前景恢復。
- [x] **T09-07 [P2] 加入手機觸控微震動回饋（Haptics）**
  - 檔案：`src/platform/haptics.ts`（新增）、`src/platform/storage.ts`、`src/ui/AudioBridge.ts`、`src/ui/ModalUi.ts`
  - 內容：透過 `navigator.vibrate` 為擋板、彈跳柱、Slingshot、目標、搖檯、鎖球與重大事件提供節流短震動，設定彈窗新增震動開關（預設開啟、可關閉）。
  - 驗收：不支援 `vibrate` 的桌機或無環境 API 時安全無操作、不拋錯。
- [x] **T09-08 [P1] `v0.9.0` 完整測試與瀏覽器實測紀錄**
  - 檔案：`docs/M5_實測紀錄.md`（新增）、`scripts/m5-browser.mjs`（新增）、`tests/m5.test.ts`（新增）
  - 內容：跑完 Vitest 全套（118/118）與 5 套瀏覽器雙端測試（`test:browser` 44/44、`test:m2` 72/72、`test:m3` 28/28、`test:m4` 26/26、`test:m5` 24/24，合計 194 項全部通過），並修復 `m4-browser.mjs` 軟體渲染幀同步等待。
  - 驗收：全數通過且記錄於實測文件。

---

## v0.9.2 穩定性

- [x] T092-01 扣輪重置倒靶，救球、鎖球與多球續玩保留進度。
- [x] T092-02 漂浮分數使用規則層結算事件，驗證啟動雙球的右坡仍為原分。
- [x] T092-03 三球掉一球後同步多球狀態、HUD 名稱與倍率。
- [x] T092-04 明列任務獎勵固定，驗證風暴期間得分與獎勵基數。
- [x] T092-05 執行型別、Lint、單元與物理回歸、建置及瀏覽器檢查。

2026-12-14 本機驗證通過型別檢查、124 項 Vitest、正式建置及 M5 瀏覽器 28 項檢查（無頭 Chrome、Edge，含 Pixel 7 直向模擬）。Lint 為 0 錯誤、19 警告、15 提示。建置仍提示 Rapier 分塊偏大。未做手機實機、遠端 CI 或發行驗收。

## v0.9.3 至 v0.9.5

- [x] v0.9.3 實作 Jackpot 進度與多球結束重置（已完成三階段推進、+20% 迴圈上限、安全升靶、音效／3D 漂浮字／HUD／統計與 5 項單元／物理測試）。
- [x] v0.9.3 依目標顯示高架、鎖球、護盾及任務引導燈（支援 `reducedMotion` 靜態高亮切換，Chrome / Edge `test:m5` 34/34 通過）。
- [x] v0.9.4 增加三種難度（休閒 5 球 15 秒／標準 3 球 10 秒／專家 3 球 5 秒且開輪無護盾只靠全倒回充），保持標準模式與所有物理／幾何參數，支援分模式最高分、UI 切換與 `?difficulty=` 參數。
- [x] v0.9.4 建立 `npm run test:balance`，以固定種子 `20261216` 平行跑完 4 組 200 球輪（嚴重違規全數 0，Chrome / Edge `test:m5` 48/48 與 Vitest 133/133 全部通過）。
- [x] **v0.9.5（原 T10-04） [P2] 實作結算統計與本機 Top 5 街機排行榜（3 字簽名）與成就徽章**
  - 檔案：`src/game/achievements.ts`、`src/game/rules.ts`、`src/platform/storage.ts`、`src/ui/ArcadePanels.ts`、`src/ui/ModalUi.ts`、`src/main.ts`、`src/style.css`、`tests/v095.test.ts`
  - 內容：破紀錄或進入前 5 名時於結束畫面提供 3 字代號輸入與即時儲存；新增 8 項可檢視的成就徽章清單與單局 `遊玩時間 MM:SS`、`救球`、`多球` 戰報，舊版 `localStorage` 資料自動相容遷移；暫停／設定彈窗提供「排行榜與成就」折疊牆。
  - 驗收：新增 `tests/v095.test.ts`（排行榜排序、容量上限、簽名清洗、壞資料容錯、舊版遷移與 8 項成就評估），並擴充 `scripts/m5-browser.mjs` 桌機與 Pixel 7 直向驗證。

## Phase 3：`v1.0.0` — 正式發行版：街機儀式感與離線 PWA

- [ ] **T10-01 [P1] 實作 Attract Mode（待機燈光秀）與開局覆蓋介面**
  - 檔案：`src/render/`、`src/ui/`、`src/main.ts`、`src/style.css`
  - 內容：載入完成後進入霓虹波浪待機燈光秀與標題覆蓋層，顯示「開始遊戲」與最高分；點擊開局同時自然解鎖 WebAudio 音訊。
  - 驗收：首球發射與擋板即有完整音效，且不影響自動化測試快速開局掛勾。
- [ ] **T10-02 [P2] 實作鏡頭視角切換（固定俯視／低角沉浸／柔和微追隨）**
  - 檔案：`src/render/CameraFitter.ts`、`src/platform/storage.ts`、`src/ui/ModalUi.ts`
  - 內容：提供三種鏡頭模式並持久化至 `LocalPrefs`，確保直向手機在任何模式仍看清整張檯面或關鍵發球／擋板區。
  - 驗收：各視角於桌機 16:9 與手機直向皆無裁切錯誤，且遵循 `prefersReducedMotion`。
- [ ] **T10-03 [P1] 以三段畫質檔位（低／中／高）取代單一 Bloom 開關**
  - 檔案：`src/render/`、`src/platform/storage.ts`、`src/ui/ModalUi.ts`
  - 內容：統一控管 Bloom、MSAA 取樣、陰影貼圖尺寸與最大粒子／火花數，保留低 FPS 自動降檔與 `?fx=low|high` 相容性。
  - 驗收：低階手機模式顯著降低 GPU 負載，切換檔位無記憶體洩漏。
- [ ] **T10-05 [P1] 實作離線 PWA（Service Worker + PNG 圖示 + 階段載入進度）**
  - 檔案：`public/sw.js`（或 Vite PWA 外掛）、`public/manifest.webmanifest`、`public/icon-*.png`、`index.html`
  - 內容：預快取應用殼與 Rapier WASM 模組支援斷網遊玩與二次開啟秒進，補齊 `apple-touch-icon` 與資源載入進度顯示。
  - 驗收：瀏覽器 Offline 模擬下可正常載入與遊玩，Lighthouse PWA 檢查無阻塞項。
- [ ] **T10-06 [P1] 將 Playwright 瀏覽器冒煙測試整合進 GitHub Actions CI**
  - 檔案：`.github/workflows/deploy.yml`、`scripts/browser-smoke.mjs`
  - 內容：於 PR 與 `main` push 時自動啟動預覽伺服器執行無頭 Chromium 冒煙測試（含手機直向驗證）並上傳失敗截圖 Artifact。
  - 驗收：GitHub Actions 完整跑通 `lint` → `typecheck` → `test` → `build` → `browser-smoke`。
- [ ] **T10-07 [P0] `v1.0.0` 正式發行驗收與標籤發布**
  - 內容：全面回歸測試、Lighthouse 無障礙／效能／PWA 檢核、更新 `README.md` 與 `CHANGELOG.md`，建立 `v1.0.0` 發行標籤。

---

## 歷史基準紀錄（已完成）

- [x] **`v0.9.0`（Phase 2）**：實作雙檯面即時熱切換（進化版 v0.9 ⇄ 經典版 v0.8）與獨立最高分保存、左右三角 Slingshots ＋ Inlane/Outlane 分道、Drop Targets 可擊倒目標組（含球離場安全重置）、頂部 ABC Rollover（含擋板切燈與倍率加成）、Auto-Plunger 自動發球器、3D 世界座標漂浮分數（`FloatingScoreUi`）、程序化自適應 Synthwave BGM 與滾球底噪、行動端 Haptics 震動；通過 Vitest 118/118 與 Chrome/Edge 5 套瀏覽器實測（194 項全部通過，0 console 錯誤）。
- [x] **`v0.8.0`（Phase 1）**：完成 `render/`（`TableRenderer` 349 行）與 `ui/`（`main.ts` 333 行）模組化拆分、導入 Biome Lint 並整合至 CI、實作 `BannerQueue` 與 `lockLit` 音效、修正超過 400 筆事件違規漏檢、同步光軌內插位置與重用除錯 VBO、工具列按鍵 `blur()`、更新 `README.md` 與建立 `CHANGELOG.md`；通過 Vitest 107/107 與 Chrome/Edge 4 套瀏覽器自動化實測（170 項全部通過）。
- [x] **`v0.7.2`（`779dc60`）**：鍵盤無障礙與暫停攔截修復、固定步長內插（`FixedStepper.alpha` + `Simulation.renderPrevPos`）、移除未使用 `EventQueue`、強型別 `RuleEvent`、WebAudio 空間立體聲、WebGL Context Restored 重建與 `UnrealBloomPass` 釋放、雙側多球地標、去硬編碼座標、無強制回流橫幅與 DOM dirty-checking、暫停彈窗折疊規則導引（7 測試檔 / 105 項測試全數通過）。

---

## 追蹤與更新規範
1. 每開始一項任務時，將 `[ ]` 改為 `[/]`；完成並通過驗證後改為 `[x]`，同步更新頂部「進度總覽」表格的完成數與「最後更新」日期。
2. 若實作過程發現新問題或需調整範圍，直接於對應 Phase 新增編號（如 `T08-11`）並標註優先級，不在程式碼內留下未追蹤的零散 `TODO` 註解。
