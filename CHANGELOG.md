# 更新日誌（CHANGELOG）

本專案採用語意化版本規範，記錄 Gravity Station 重力航站的主要演進與功能更新。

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
