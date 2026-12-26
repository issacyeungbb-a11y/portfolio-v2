# 投資組合系統 portfolio-v2：交接文件

交接日期：2026-12-26（香港時間）。接手者：ChatGPT Codex。

本程式庫是**公開**的。本文件不載任何密碼、金鑰、存取碼或持倉資料；接手者往後的提交、測試、日誌及文件亦須遵守。

## 先看這裏

1. 正式網站運行主分支 `8412459`。《投資月報2.0》只在開發分支，**未合併、未上線**。
2. 合併主分支會**自動部署正式網站**，部分改動合併後即時生效，不受開關控制（見第九節）。
3. 使用者原已批准 2027 年 1 至 3 月時間表，但自動任務已全部停用，**沒有任何步驟會自行執行**。接手者應先向使用者確認日期及授權。
4. 新版月報從未以真實模型測試，正文深度亦未證實達到使用者要求。
5. 絕不可停用系統本身兩個每日排程。

### 使用者定下、仍然有效的規則

- 月報只由使用者手動生成，不得自動產生收費報告。「免費」只指開發及測試過程；正式月報可使用收費模型，不得為節省費用而降低分析質素。
- 收費搜尋保持關閉；`AI_PRICE_FALLBACK_ENABLED` 保持 `0`。
- 第二個獨立市場報價來源繼續押後。不得擅自更換正式模型或供應商，或升級服務計劃。
- 不得刪除歷史月報；新版不可覆蓋舊版。
- 不得假設政策組合權重；缺總回報數據時不得以價格指數代替；證據不足時不得推測換倉原因。
- 外部搜尋只可使用公開代號及名稱，不得傳送金額、數量、成本、帳戶、交易、完整持倉或私人備註。後備報價只可傳送伺服器已核實的公開代號及固定指令。
- 正式月報核對一律要求明文收市證明。零時估值不得採用截止後價格，亦未獲准接入正式排程。
- 七份獨立驗收原檔不得修改、刪除或放寬；不得為個別示例句特判。
- 未核實或略過的項目，不得列為通過。

## 一、系統架構及主要資料流程

| 部分 | 技術 |
| --- | --- |
| 畫面 | TypeScript、React 18、Vite 5、react-router 7 |
| 接口 | Vercel Functions（免費計劃，`fluid: true`），`api/` 共 12 個入口 |
| 資料庫及登入 | Firestore、Firebase Authentication；伺服器用 Firebase Admin 14.5.0 |
| 報價 | Yahoo Finance（股票、基金、匯率）、CoinGecko（加密貨幣） |
| 模型 | Google 及 Anthropic；選用邏輯在 `server/analysisModels.ts` |
| 執行版本 | Node 24（`package.json` 的 `engines`） |

- **接口數目：** 免費計劃上限為 12 個函數，現已用盡。新增功能須沿用現有入口。`api/health.ts` 因此兼負登入授權、MCP、公開讀取及加密貨幣管理，路由見 `vercel.json`。
- **登入：** 使用者輸入共享存取碼，伺服器驗證後發出帶存取權限的登入憑證；規則見 `firebase/firestore.rules`。本次開發沒有改動規則。
- **資料位置：** 全部在 `portfolio/app` 之下，主要集合如下。

| 集合 | 內容 |
| --- | --- |
| `assets`（含 `priceHistory`）、`assetTransactions` | 資產、價格歷史、交易 |
| `accountCashFlows`、`accountPrincipals` | 資金流水、本金 |
| `priceUpdateReviews` | 待核對價格 |
| `dailyJobs` | 每日工作狀態及鎖 |
| `portfolioSnapshots` | 每日快照 `daily-YYYY-MM-DD` |
| `analysisSessions`、`quarterlyReports` | 月報、季報 |
| `monthlyAnalysisJobs`、`quarterlyAnalysisJobs` | 背景生成工作 |
| `analysisSettings` | 提示詞設定；新版另存 `report-v2-risk`、`-research`、`-review-<月份>`、`-evidence-<月份>`、`-market-<月份>`、`-revisions-<月份>` |

**主要流程：** 報價來源 → 每日更新 → 資產價格或待核對 → 每日快照 → 月報計算 → 模型正文 → 保存及顯示。

**程式位置：**

- 伺服器：`server/cronDailyUpdate.ts`、`dailyJobs.ts`、`updatePrices.ts`、`cronCaptureSnapshot.ts`、`scheduledAnalysis.ts`（舊版月報及季報）、`monthlyAnalysisJobs.ts`（背景工作）、`monthlyReportV2*.ts` 及 `reportV2*.ts`（新版）、`searchPrivacy.ts`（外送私隱）。
- 新版計算：`src/lib/reportV2/`，全部為純計算，沒有連線。
- 新版畫面：`src/components/analysis/MonthlyReportV2View.tsx`、`src/pages/AnalysisPage.tsx`。

`/api/cron-monthly-analysis` 名稱雖有 cron，但沒有排程，只由使用者手動觸發。

## 二、版本、分支及未合併修改

| 項目 | 狀態 |
| --- | --- |
| 主分支 | `8412459cec3883faaaeb737a3a4962ee835d7021` |
| 正式部署 | `dpl_2HVYPBkDbCn9xSPPbErFuNfR6xXN`，與主分支同一提交 |
| 開發分支 | `claude/happy-rubin-n6clk2` |
| 最後一個程式提交 | `71eaeac`；其後只有文件改動 |
| 交接前最新提交 | `2686102`；其後只加入本文件及更新上線計劃的說明。以 `git log` 為準 |
| 合併請求 | 沒有開放中的合併請求 |
| 未提交工作 | 沒有。工作目錄及暫存區均已核實為空 |

交接前，開發分支較主分支多 33 個提交、落後 0 個，涉及 265 個檔案（新增 210、修改 55）。

| 提交 | 內容 |
| --- | --- |
| `3e0e768` | 停用本分支自動部署 |
| `ca7fb1b` 至 `a447f5f` | 第一階段、零時估值模擬、後備報價預設關閉 |
| `0e5db9a` 至 `cc1206a` | 第二階段及收緊收市證據 |
| `79e3644`、`d625372` | 第三階段及抵押狀態修正 |
| `b9199c6` 至 `2a3d592` | 第四階段及正文核對修正 |
| `042ab94` 至 `885fa4c` | 第五階段，`885fa4c` 為最終驗收版本 |
| `6edd047` 至 `71eaeac` | 上線計劃、上線前修正、隔離驗證工具、日誌私隱修正 |
| `e30edf0`、`e8ac8a2`、`2686102` | 只改上線計劃 |

遠端另有數個較早的 `claude/` 及 `codex/` 分支。它們的提交均已包含在主分支內，沒有未合併內容；本次沒有改動或刪除。

## 三、五個階段的狀態

五個階段均已完成，並獲使用者驗收通過；**全部未上線**。

| 階段 | 內容 | 詳情 |
| --- | --- | --- |
| 一 | 期間、快照、流水、幣別及回報計算；私隱收緊 | [phase-1.md](./phase-1.md) |
| 二 | 損益歸因、三種比較基準、交易追蹤 | [phase-2.md](./phase-2.md) |
| 三 | 穿透風險、主題重疊、壓力測試、防守及抵押 | [phase-3.md](./phase-3.md) |
| 四 | 宏觀證據、機會研究、上月追蹤、正文逐項核對 | [phase-4.md](./phase-4.md) |
| 五 | 首頁及十二區塊、手機版面、重新生成前差異預覽 | [phase-5.md](./phase-5.md) |

其他文件：[上線計劃](./launch-plan.md)、[隔離驗證](./isolated-verification.md)、[零時估值方案](./midnight-valuation-proposal.md)、[歷史後備報價核查方案](./fallback-price-audit-plan.md)。`docs/project-status.md` 較舊，與本文件不同時以本文件為準。

## 四、測試及驗收

### 指令

| 用途 | 指令 |
| --- | --- |
| 全套測試 | `npm test` |
| 正式建置（先執行全套測試及接口檢查） | `npm run build` |
| 類型檢查 | `npm run typecheck` |
| 12 個接口可否載入 | `npm run check:server-runtime` |
| 分析頁操作 | `npm run check:analysis-page` |
| 模擬預覽及瀏覽器檢查 | `npm run build:report-v2-preview`，然後 `node scripts/reportV2PreviewCheck.mjs` |
| 模擬資料庫（須先啟動本機模擬器） | `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 npm run check:report-v2-emulator`；後備報價用 `check:price-fallback-emulator` |
| 登入、規則、接口及畫面的完整隔離驗證 | `scripts/isolated/`，步驟見 [isolated-verification.md](./isolated-verification.md) |

### 結果

| 項目 | 結果 | 核實版本 |
| --- | --- | --- |
| 全套測試 | 725 項通過，0 失敗 | `71eaeac`（Node 22 及 24）；交接時在 `2686102` 以 Node 22 再跑，結果相同 |
| 七份獨立驗收原檔 | 71 項通過，0 失敗、0 略過 | 同上 |
| 類型檢查、12 個接口 | 通過 | 同上 |
| 正式建置 | 通過 | `71eaeac` |
| 模擬資料庫 | 17 項及 4 項通過 | `71eaeac` |
| 分析頁／預覽 | 11 項／62 項通過 | `71eaeac` |
| 完整隔離驗收 | 47 項通過（桌面、平板、手機各 12，存取及開關 11） | `71eaeac` |
| 每日價格情況／模型邊界及容量 | 19 項／26 項通過 | `71eaeac` |

`71eaeac` 之後沒有程式改動；標示為 `71eaeac` 的項目在交接時沒有重跑。以上全部使用虛構資料及模擬模型。

### 七份獨立驗收原檔（不可改動）

均在 `test/`。接手者可用以下 SHA-256 首 16 位核對。

| 檔案 | SHA-256 首 16 位 |
| --- | --- |
| `reportV2.independent.test.mjs` | `f4b6608c77790fc5` |
| `phase1.third-review.test.mjs` | `fab8cf31ec29807c` |
| `reportV2.collateralReview.test.mjs` | `63e5870dd472d329` |
| `reportV2.phase4Independent.test.mjs` | `bd58a630e2ecc7d9` |
| `reportV2.claimReview.test.mjs` | `7a34025eec9d50a6` |
| `reportV2.ruleConflict.test.mjs` | `c5250f1f09b47a6c` |
| `reportV2.finalReview.test.mjs` | `19c4f55153bdaf86` |

## 五、正式環境及預覽環境

| | 正式網站 | 模擬預覽 |
| --- | --- | --- |
| Vercel 專案 | `portfolio-v2` | `report-v2-simulated-preview` |
| 網址 | <https://portfolio-v2-ochre-chi.vercel.app> | <https://report-v2-simulated-preview-3amplrzop-issacs-projects-e25947bc.vercel.app>（須登入 Vercel） |
| 部署方式 | 主分支更新即自動部署 | 直接上傳，不連接程式庫 |
| 資料 | 正式資料庫 | 只有虛構資料；沒有接口、環境變數或排程 |

- 預覽內容對應 `71eaeac`。重新建置用 `npm run build:report-v2-preview`，輸出在 `dist-report-preview/`。
- `vercel.json` 的 `git.deploymentEnabled` 已停用開發分支自動部署，所以推送開發分支不會觸發部署。**只在正式合併前移除**；移除後至合併前勿再推送，否則會建立帶有預覽環境憑證的部署。
- 其他分支沒有此項停用設定。接手者如另開分支並推送，會自動建立預覽部署，而預覽環境設有資料庫及模型憑證。開分支前宜先在 `vercel.json` 加入相同設定。

### 環境變數（只列名稱）

設定位置：Vercel → 專案 `portfolio-v2` → Settings → Environment Variables。本機範例見 `.env.example`。

| 名稱 | 用途 |
| --- | --- |
| `VITE_FIREBASE_API_KEY`、`_AUTH_DOMAIN`、`_PROJECT_ID`、`_STORAGE_BUCKET`、`_MESSAGING_SENDER_ID`、`_APP_ID` | 畫面連接 Firebase |
| `FIREBASE_ADMIN_PROJECT_ID`、`FIREBASE_ADMIN_CLIENT_EMAIL`、`FIREBASE_ADMIN_PRIVATE_KEY` | 伺服器連接資料庫 |
| `PORTFOLIO_ACCESS_CODE`、`PORTFOLIO_NEXT_ACCESS_CODE` | 共享存取碼及更換用存取碼 |
| `VITE_PORTFOLIO_ACCESS_CODE` | 舊名稱，只設於預覽及開發環境；伺服器在沒有 `PORTFOLIO_ACCESS_CODE` 時才使用。畫面程式現時沒有引用，但 `VITE_` 類變數一旦被引用便會寫入網頁檔，宜停用 |
| `PORTFOLIO_PUBLIC_READ_TOKEN` | 公開讀取接口，現只設於預覽環境 |
| `CRON_SECRET` | 每日排程驗證 |
| `GEMINI_API_KEY`、`ANTHROPIC_API_KEY`、`COINGECKO_API_KEY` | 模型及報價供應商 |
| `GEMINI_EXTRACT_MODEL`、`GEMINI_ANALYZE_MODEL` | 指定擷取及分析模型 |
| `GEMINI_PRICE_UPDATE_MODEL`、`PRICE_UPDATE_REVIEW_THRESHOLD_PCT` | 已設定，但開發分支的程式沒有讀取，更改不會有作用 |
| `AI_CYCLE_SIGNAL_TOKEN` | 讀取人工智能週期訊號，只設於正式環境 |
| `AI_PRICE_FALLBACK_ENABLED` | 後備報價開關，只設於正式環境 |

程式另支援以下可選變數，正式專案未見設定：`CLAUDE_ANALYZE_MODEL`、`DEFAULT_ANALYSIS_MODEL`、`GROUNDED_GEMINI_MODEL`、`GOOGLE_API_KEY`、`COINGECKO_PLAN`、`AI_PRICE_FALLBACK_MAX_ASSETS`、`AI_PRICE_FALLBACK_MODEL`、`FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON`、`CRYPTO_SHEET_*`、`AI_CYCLE_SIGNAL_REPO`、`AI_CYCLE_SIGNAL_REF`。

## 六、功能開關

2026-12-26 已核實：正式環境**沒有**設定任何 `REPORT_V2_*` 或 `VITE_REPORT_V2`；`AI_PRICE_FALLBACK_ENABLED` 為 `0`。

| 開關 | 作用 | 現況 | 啟用新版時 |
| --- | --- | --- | --- |
| `REPORT_V2_DATA_CAPTURE` | 快照加存報價時間及流水狀態 | 未設定（關） | 先行開啟 |
| `REPORT_V2_ENABLED` | 新版接口 | 未設定（關） | `true` |
| `VITE_REPORT_V2` | 新版畫面 | 未設定（關） | `true` |
| `REPORT_V2_MODEL_NARRATIVE` | 收費模型正文 | 未設定（關） | `true` |
| `REPORT_V2_PAID_SEARCH` | 收費備援搜尋；須同時開啟宏觀開關才有效 | 未設定（關） | 明確設為 `false` |
| `REPORT_V2_MARKET_DATA` | 免費基準數據 | 未設定（關） | 其後才開 |
| `REPORT_V2_MACRO_EVIDENCE` | 免費官方宏觀數據 | 未設定（關） | 最後才開 |
| `AI_PRICE_FALLBACK_ENABLED` | 模型後備報價 | `0`（關） | 保持 `0` |

- 首七項只接受 `true`；後備報價在新版程式只接受 `1`。
- 更改後必須重新部署才生效；`VITE_REPORT_V2` 會寫入網頁檔，必須重新**建置**，不可沿用舊建置。
- 以上七個新版開關只存在於開發分支。現行主分支未有這些程式，合併前設定沒有作用。
- 現行主分支的後備報價是預設**開啟**，全靠 `0` 關閉，不可移除該變數。

## 七、日常流程

### 每日更新、救援及快照

| 工作 | 香港時間 | 接口 |
| --- | --- | --- |
| 每日更新 | 06:00 至 06:59 | `/api/cron-daily-update`（`0 22 * * *`） |
| 救援 | 08:00 至 08:59 | `/api/cron-daily-rescue`（`0 0 * * *`） |

免費計劃會在該小時內任何一分鐘執行，並非準時。

1. 取得 `dailyJobs/{日期}` 的鎖（有效 8 分鐘），避免重複執行；已完成者直接跳過。
2. 讀取非現金資產，同步 CoinGecko 編號，取得匯率。匯率失敗時不覆蓋已存匯率。
3. 每批 10 項更新價格。整批失敗會逐項重試；遇次數限制則記入失敗清單，留待救援。
4. 變動過大、過時或來源不足的價格列入待核對，不直接寫入。
5. 建立當日快照。單項過時價格佔總值超過 15%，或合計超過 20%，便不會建立降級快照。
6. 救援清空失敗清單後重試，並為仍未建立快照的日子補做。

「每日更新」同時檢查加密貨幣月結資料。每次執行時限 120 秒。

**最近核實：** 2026-12-26 香港時間約 06:21，每日更新成功，覆蓋率 100%，沒有待核對項目，並已建立當日快照。同日救援的結果見第九節。

### 月報及季報

- **舊版月報（現行）：** 使用者按「生成」→ 建立背景工作 → 讀取快照及設定 → 模型分析 → 保存。只可生成上一個月份；同月重新生成會**覆蓋**該月舊版月報。
- **新版月報（未上線）：** 使用者先核對資金流水 → 計算全部數字 → 取得已啟用的證據 → 模型撰寫正文 → 逐項核對數字、來源及用語 → 保存為 `monthly-<月份>-r0001` 起的版本。
  - 正文不合格最多重試一次，仍不合格便保存只有數據的版本。
  - 保存前重讀全部資料；期間有改動便重做一次，仍有改動則停止而不保存。
  - 各版本並存，編號永久遞增，刪除後亦不重用。
- **季報：** 沿用現有程式及收費模型，不在新版範圍。

## 八、2027 年 1 至 3 月上線時間表

使用者於 2026-12-26 批准此安排，其後決定交接。以下**全部未執行，亦不會自動執行**，須由接手者重新安排。時間為香港時間，詳細條件見[上線計劃](./launch-plan.md)第九及第十節。

| 日期 | 工作 | 前提 |
| --- | --- | --- |
| 1 月 1 日 | 請使用者以舊版生成 12 月月報 | — |
| 1 月 4 日 | 重跑回歸；移除分支停用設定；開合併請求並合併；核實部署。新版開關全部不設定 | 當日更新及救援正常；使用者授權 |
| 1 月 5、6 日 | 檢查每日更新、快照及救援 | — |
| 1 月 15 日 | 開啟 `REPORT_V2_DATA_CAPTURE` | 合併後兩日正常 |
| 1 月 16 至 22 日 | 每日檢查；23 日總結 | — |
| 2 月 1 日 | 請使用者先以**舊版**生成 1 月月報 | 七日快照正常 |
| 使用者確認已保存後 | 開啟 `REPORT_V2_ENABLED`、`REPORT_V2_MODEL_NARRATIVE`、`VITE_REPORT_V2`；`REPORT_V2_PAID_SEARCH=false`；重新建置 | 使用者本人回覆 |
| 其後 | 使用者核對流水，生成新版 1 月月報，比較兩份正文 | — |
| 2 月 2 至 8 日 | 每日檢查 | — |
| 2 月 16 日 | 開啟 `REPORT_V2_MARKET_DATA` | 使用者接受新版，而且運作正常 |
| 2 月 17 至 22 日 | 每日檢查 | — |
| 2 月 19 日 | 開啟 `REPORT_V2_MACRO_EVIDENCE` | 上一項正常三日 |
| 3 月 1 日 | 請使用者核對流水，生成 2 月月報 | — |
| 3 月 3 日 | 首月總結 | — |

合併宜避開每月最後兩日及首兩日。遇重大異常（定義見上線計劃第十節）便停止其後部署、回退並通知使用者。

## 九、已知問題、未完成工作、風險及回退

### 需要先處理

1. **正文深度未獲證實。** 使用者要求正式月報有完整深度分析，不低於現時舊版。新版目標只有 600 至 900 字，並限於可核對句式。曾建議擴充篇幅及句式，但**未獲批准、未開始**。須由使用者決定先改善，還是先比較。
2. **真實模型從未測試。** 拒收率、文字質素及實際費用均未知。估算每次請求 0.11 至 0.21 美元，每份最多兩次；被拒收的請求仍會收費。
3. **合併後即時生效的改動**（不受開關控制）：
   - 缺少報價時間、幣別或時間在未來的價格，改列待核對。
   - 後備報價改為預設關閉，結果不再自動寫入。
   - 外部搜尋私隱收緊，可引用的消息會減少。
   - 月報及季報改用報告自身的匯率換算。
   - 無價格的新持倉以成本估算比重；已移除資產的待核對紀錄不再阻礙快照。
   - 日誌不再寫出資產總值及代號。
4. **現行正式網站的日誌會寫出資產總值及部分代號。** 開發分支 `71eaeac` 已修正，合併後才生效。
5. **公開程式庫存有舊有的個人財務歷史匯入資料**，早於本次開發已在主分支，本次沒有改動。詳情已直接告知使用者，須由使用者決定處理方法。單純刪檔不會清除提交歷史。
6. **憑證設定宜檢視。** 部分憑證由正式、預覽及開發環境共用。建議分開環境並採用平台的敏感類別；更換前須確認每日排程不受影響。

### 功能限制

- 正式自然月回報會留空：零時估值未接入，股票亦沒有免費而附明文收市證明的來源。
- 開啟資料擷取（原定 2027 年 1 月 15 日）之前的快照，沒有報價時間及流水狀態；首份資料較完整的新版月報為 2 月。
- 政策組合、警戒線、防守政策、基金成分及抵押資料均須使用者輸入。
- 股息、公司財報及加密市場宏觀數據沒有自動來源。
- 買賣結算沿用固定美元匯率，差額列為未分配。
- 沒有自動警報；如每日工作失敗，須主動查看。
- 歷史後備報價的核查只有方案，沒有執行，不知道有多少筆。

### 未能核實

- 2026-12-26 救援：交接時（香港時間 08:04）仍在執行時段內，日誌未見紀錄，因此**未核實**。接手者可在應用程式的系統狀態或 `dailyJobs` 查看。當日更新及快照已成功，救援按設計只會跳過。
- 託管平台帳單接口沒有回傳資料，未能以帳單證明零費用。
- 備援搜尋供應商的模型轉換及日期限制未能核實；收費搜尋因此應保持關閉。
- 新版查詢未見需要新增資料庫複合索引，但模擬器不檢查此項，啟用後首次讀取須確認。
- Yahoo 等免費來源沒有服務保證，可能改變限制。

### 回退

| 情況 | 做法 |
| --- | --- |
| 宏觀或基準數據有問題 | 移除該開關並重新部署 |
| 新版畫面或正文不獲接受 | 移除 `VITE_REPORT_V2` 並重新建置，即恢復舊版畫面及生成流程 |
| 只停收費正文 | 移除 `REPORT_V2_MODEL_NARRATIVE` 並重新部署，仍可生成數據版 |
| 停用全部新版接口 | 再移除 `REPORT_V2_ENABLED` |
| 快照擷取有問題 | 移除 `REPORT_V2_DATA_CAPTURE` 並重新部署 |
| 合併後系統異常 | 還原合併提交並重新部署，恢復 `8412459` 的程式 |

- 任何回退均須保留 `AI_PRICE_FALLBACK_ENABLED=0`，並保留兩版月報及紀錄。
- 免費計劃的即時回退只可返回**上一個**正式部署，其餘以還原提交處理。
- 現時上一個正式部署 `dpl_FXisPHeTnZa1npfArGvGuRNw9C3E` 與現行版本程式相同，但建立於後備報價設為 `0` 之前。回退至該部署可能令後備報價恢復開啟，**不建議使用**。

## 十、第二個獨立市場報價來源

**狀態：押後，沒有開發任何程式。** 只有以下研究：

- 加密貨幣：曾以 Crypto.com 與 CoinGecko 比較個別零時價格，相差約 0.10% 及 0.06%。只屬少量抽樣，不足以證明可長期使用。
- 股票及匯率：未找到可在開發環境連線的免費第二來源。
- 收費來源：EODHD 約每月 29.99 美元、Twelve Data 約每月 29 至 229 美元。數字只來自搜尋摘要，**沒有核實供應商頁面**；港股及日股的覆蓋範圍亦未核實。

重新啟動須先取得使用者批准；涉及費用者須另行批准。

## 十一、自動任務

### 已停用（14 項，保留紀錄，沒有刪除，全部從未執行）

| 名稱 | 編號 |
| --- | --- |
| 月報提醒：生成 12 月舊版月報 | `trig_018QxPuHaPq6ZZSthT83pDg5` |
| 月報上線：合併及部署（開關全關） | `trig_01DRs23JuuC691rEnowaVueC` |
| 月報檢查：一月每日更新及救援 | `trig_01VZZ87xLFY7EMNBHf27Z6Lt` |
| 月報上線：開啟資料擷取 | `trig_01TfM6SuAQEgVHUR3D8dqFHw` |
| 月報檢查：七日快照總結 | `trig_01F96DHUSWH7YBgtMEuCStgv` |
| 月報提醒：先生成 1 月舊版月報 | `trig_01H7yi3YeySJMZU7DgngMZGq` |
| 月報提醒：新版啟用跟進 | `trig_01H7NTLrHkxahxmF5NCG9mtk` |
| 月報檢查：二月每日更新及救援 | `trig_011zan3DaWx989jnW6NnsJrG` |
| 月報上線：開啟免費基準數據 | `trig_01HCPkhM3NGBrLzBziy5pkqG` |
| 月報上線：開啟免費官方宏觀數據 | `trig_01NeBT2m1feTjQ3vA6L4kWnh` |
| 月報提醒：生成 2 月月報 | `trig_01PmwQwMz2ymD96DE1T1MhfM` |
| 月報檢查：首月總結 | `trig_01LZha77DQQgsQRfeKgbRybR` |
| 核實正式環境救援排程 | `trig_01SgMC5wjgqr6Sz6dEWdpLdu` |
| 再核實每日救援執行結果並交最終報告 | `trig_01CqJFRKxYsKAqzP1FMVfwnF` |

另已取消第 7 號合併請求的活動通知。

### 仍然運作

- 系統本身的每日更新（連同快照）及救援。**不可停用。**
- 使用者在其他對話設立的投資資訊工作：「持倉重大消息追蹤（每日）」、「持倉每周顧問意見」及「Hello Aether 投資重點」。按其設定只讀取持倉，不改動本系統；不屬本次開發，因此沒有停用。

### 尚未執行

第八節全部步驟。

## 十二、未寫入程式庫的技術細節

- **隔離環境不會保留。** 模擬器、Java 25、firebase-tools 16.0.1、建置檔及測試記錄均在一次性容器內，沒有正式資料或未提交程式。重建步驟見 [isolated-verification.md](./isolated-verification.md)。
- **隔離驗證的連結陷阱。** 接口建置寫入 `node_modules/.isolated-<名稱>`。若以連結共用 `node_modules`，清理時會連同舊版程式的建置刪去，令開關組出現假失敗；重新建置舊版即可。
- **時間相關測試。** `scripts/isolated/clock.c` 為整個模擬環境改日期，須有 `gcc`。
- **生成檔。** 測試及接口實際載入由 `.ts` 生成的 `.js`。改動後執行 `npm run gen:shared-js`。`.gitignore` 雖忽略這類檔案，但不少早已納入版本管理，須連同 `.ts` 提交；新的生成檔要用 `git add -f`。
- **依賴覆寫。** `package.json` 的 `overrides` 把 `jwks-rsa` 內的 `jose` 固定在 5.10.0，避免正式環境載入失敗，不可隨意移除。說明見 [server-runtime-compatibility.md](../server-runtime-compatibility.md)。
- **日誌。** 免費計劃只保留約一小時。查詢範圍須少於一小時（例如 55 分鐘），所以檢查每日工作要在完成後即時進行；錯誤摘要可查較長時間。
- **Yahoo 測試界限。** 正式程式的報價接口須先向 Yahoo 取得憑證，開發環境網絡不開放該網址。零時價格研究只用同一供應商的走勢接口，不等於已測試正式程式的真實連線。
- **後備報價設定經過。** 主分支的舊程式預設開啟；2026-12-25 經使用者批准設為 `0`，再以同一提交重新部署，因此有兩個程式相同的正式部署。
- **預覽部署方法。** 以靜態檔直接上傳，並核對雜湊與本機建置相同；網頁政策禁止對外連線。
- **只看日誌不能證明擷取正確。** 新增快照欄位不寫入日誌；如要核對正式資料，須先取得使用者批准作一次只讀檢查。
- **費用估算。** 按提示字元數及公開單價推算，未經供應商的字數計算接口核實。
