# Portfolio V2

個人投資組合追蹤系統，支持多帳戶、多幣種資產管理，配備 AI 分析引擎。

## 其他子專案

- [email/](./email/README.md): Kenji 每日文章電郵自動分析與回寄系統。這是一個獨立的 Python 專案，適合長期排程執行，包含 Graph 讀寫、摘要生成、SQLite 狀態保存同部署文件。

## 技術棧

- 前端：React 18 + Vite + TypeScript
- 後端：Vercel Serverless Functions
- 資料庫：Firebase Firestore
- AI：Google Gemini + Claude Opus（雙引擎）
- 自動化：Vercel Cron Jobs

## 環境變數

### 前端（`VITE_` prefix）

| 變數名 | 說明 |
|--------|------|
| `VITE_FIREBASE_API_KEY` | Firebase Web API Key |
| `VITE_FIREBASE_AUTH_DOMAIN` | Firebase Auth Domain |
| `VITE_FIREBASE_PROJECT_ID` | Firebase Project ID |
| `VITE_FIREBASE_STORAGE_BUCKET` | Firebase Storage Bucket |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | Firebase Messaging Sender ID |
| `VITE_FIREBASE_APP_ID` | Firebase App ID |
| `VITE_PORTFOLIO_ACCESS_CODE` | 前端共享存取碼 |

### Server-side

| 變數名 | 說明 |
|--------|------|
| `PORTFOLIO_ACCESS_CODE` | Server 端共享存取碼 |
| `PORTFOLIO_PUBLIC_READ_TOKEN` | 公開唯讀介面憑證（`?token=`），最少 32 位，不可與存取碼相同 |
| `FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON` | Firebase Admin SDK 憑證（JSON 字串） |
| `GEMINI_API_KEY` | Google Gemini API Key |
| `ANTHROPIC_API_KEY` | Anthropic Claude API Key |
| `CRON_SECRET` | Vercel Cron 驗證密鑰 |
| `AI_CYCLE_SIGNAL_TOKEN` | 讀取人工智能週期訊號檔的權杖（只限讀取監察倉庫內容）；未設定時頁面顯示內置基準讀數 |
| `AI_CYCLE_SIGNAL_REPO` | 選填，訊號檔所在倉庫，預設 `issacyeungbb-a11y/ai-cycle-monitor` |
| `AI_CYCLE_SIGNAL_REF` | 選填，訊號檔所在分支，預設 `signal-data` |

## 本地開發

```bash
npm install
cp .env.example .env.local
# 填入環境變數
npm run dev
```

## 部署

Push 到 main branch，Vercel 自動部署。

## Cron 任務

詳見 [docs/cron-schedule.md](./docs/cron-schedule.md)

## 唯讀 MCP 連接（ChatGPT 及 Claude）

`/api/mcp` 是唯讀 MCP 伺服器（工具：`get_holdings`、`get_transactions`），以 OAuth 授權，只接受以下回調網址：

- ChatGPT：`https://chatgpt.com/connector/oauth/...` 或 `/connector_platform_oauth_redirect`
- Claude（網頁版、桌面版、手機版）：`https://claude.ai/api/mcp/auth_callback`（亦接受 `claude.com` 同一路徑）

在 Claude 連接：設定 → 連接器（Connectors）→ 新增自訂連接器，網址填 `https://portfolio-v2-ochre-chi.vercel.app/api/mcp`，進階設定的用戶端編號及密鑰留空（Claude 會自動註冊）。之後會轉到本網站 `/connections` 頁面，登入後按「允許唯讀存取」。授權有效 30 日，可在 `/connections` 隨時撤銷。

## 人工智能週期頁面

詳見 [docs/ai-cycle.md](./docs/ai-cycle.md)。此頁獨立運作，不參與每日排程、快照、月報或季報。

## Email 子專案

如果你要跑 `email/` 內嘅 Kenji 電郵系統：

```bash
cd email
cp .env.example .env
python3 -m app.cli check-config --show
python3 -m app.cli run
```

部署同認證準備請見 [email/README.md](./email/README.md)、[email/docs/deployment.md](./email/docs/deployment.md) 同 [email/docs/graph_auth_setup.md](./email/docs/graph_auth_setup.md)。
