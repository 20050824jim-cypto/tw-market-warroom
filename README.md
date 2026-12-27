# TW Market War Room｜台股量化籌碼與左側抄底戰情室

整合四大核心模組的免費深色金融戰情網站，每日盤後由 **GitHub Actions** 自動抓取官方公開數據並自動觸發 **Vercel** 重新部署：

1. **左側抄底與底部概率模型**：短線／中線底部概率評分、5 大大底確認硬指標 Checklist、週線 `EMA 20/50/100/200` 階梯、`32,000 / 30,500 / 29,000` 倒金字塔 DCA 區間與 TradingView 歷史深度回測基準。
2. **台股現貨三大法人買賣超 × 加權指數**：證交所 `BFI82U` + FinMind，支援日／週／月粒度、1M～全部區間、累計買賣超曲線與紅漲綠跌／綠漲紅跌切換。
3. **台指期外資未平倉 × 散戶多空比反向儀表**：期交所大台外資淨空單、小台／微台散戶多空比反向溫度計、選擇權 P/C Ratio、上市融資餘額與維持率警戒線。
4. **美國總經與全球風險燈號**：VIX（同步海龜綠／黃／紅燈）、10Y 美債殖利率、核心 PCE、EFFR、高收益債利差、美元指數、USD/TWD、費半、台積電 ADR、黃金。

---

## 三步驟免費上線到 Vercel（每日自動更新）

### 步驟 1：推上 GitHub
在 GitHub 建立一個新 Repository（例如 `tw-market-warroom`，Public 或 Private 皆可），然後在本資料夾執行：
```powershell
git init
git add .
git commit -m "feat: initial TW Market War Room"
git branch -M main
git remote add origin https://github.com/<你的帳號>/tw-market-warroom.git
git push -u origin main
```

### 步驟 2：開啟 GitHub Actions 寫入權限
在 GitHub Repo 頁面 → **Settings → Actions → General → Workflow permissions** → 勾選 **Read and write permissions** → Save。
（之後每週一～五台灣時間 `15:30` 與 `20:30` 會自動更新 `data/market_data.json`；你也可以在 Actions 頁手動按 `Run workflow` 立即同步。）

### 步驟 3：一鍵部署到 Vercel
1. 前往 [vercel.com](https://vercel.com/) → **Add New Project** → 選擇剛才的 `tw-market-warroom` Repo。
2. Framework Preset 保持 **Other（靜態網站）**，直接按 **Deploy**（約 10 秒完成）。
3. 之後只要 GitHub Actions 每天自動 commit 新數據，Vercel 就會自動秒級更新網站！

---

## 本機預覽與手動更新
- 手動更新數據：雙擊 `更新資料.bat` 或執行 `node scripts/fetch-data.mjs`。
- 本機開網頁：`npx --yes serve .` 後打開 `http://localhost:3000`。
