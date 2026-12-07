# 自動發文（Instagram／Threads）

在 Google 試算表排好時間、文案和圖片，時間到就自動發到 Instagram 和 Threads，發完把貼文連結寫回試算表。

- 由 GitHub Actions 每 10 分鐘檢查一次（`.github/workflows/autopost.yml`）。GitHub 的排程常晚幾分鐘到幾十分鐘，所以**發文時間不會分秒不差**。
- 每週一自動更新 Meta 權杖（`.github/workflows/autopost-refresh.yml`），權杖才不會 60 天後過期。
- 發文失敗時，該次執行會顯示紅燈，GitHub 會寄信通知你；原因寫在試算表的「結果」欄。

> ⚠️ 這個專案是公開的。程式碼和執行紀錄任何人都看得到，但**權杖和試算表網址都存在 GitHub Secrets，不會出現在程式碼或紀錄裡**。執行紀錄只會印出列號和成功／失敗。

---

## 一、準備試算表

1. 開一份新的 Google 試算表，把下方分頁改名為 **`排程`**。
2. 第一列放這些標題（順序不拘，可以再加自己的欄位，例如「備註」）：

| 發文時間 | 平台 | 文案 | 媒體網址 | 狀態 | 結果 |
|---|---|---|---|---|---|
| 2026-12-08 21:30 | IG、Threads | 今天的毛孩日常 🐶 #寵物 | https://…/photo1.jpg | | |
| 2026-12-09 12:00 | Threads | 純文字也可以，只發 Threads | | | |
| 2026-12-10 20:00 | IG | 輪播：一格放多個網址，換行分開 | https://…/1.jpg<br>https://…/2.jpg | | |

各欄怎麼填：

- **發文時間**：台灣時間，例如 `2026-12-08 21:30`。超過預定時間 24 小時還沒發的會略過，避免發出過期內容。
- **平台**：`IG`、`Threads`，或 `IG、Threads` 兩個都發。
- **文案**：IG 最多 2200 字、30 個主題標籤；Threads 最多 500 字。
- **媒體網址**：圖片或影片的**公開網址**。一格放多個網址（換行分開）就是輪播（IG 最多 10 個、Threads 最多 20 個）。只有一支影片時，IG 會發成 Reels。
  - IG 一定要有圖片或影片，**圖片只接受 JPG**。
  - 可以用 Google 雲端硬碟的分享連結，但檔案要設成「**知道連結的任何人都能檢視**」。檔案太大（約 100MB 以上）時雲端硬碟會擋，這時請改放其他空間。
- **狀態**、**結果**：程式自己會填，你不用填。
  - 空白：等時間到就發。
  - `發布中`：正在發。如果一直停在這裡，代表上次執行中斷，請到 IG／Threads 確認有沒有發出去，再把狀態清空。
  - `已發布`：發好了，「結果」欄會有貼文連結。
  - `失敗`：原因寫在「結果」欄。改好後**把狀態清空**就會重試，已經成功的平台不會重發。
  - 自己填 `暫停`：先不要發。

---

## 二、讓程式能讀寫試算表（Google）

pm-app 已經有 Firebase 服務帳戶（GitHub Secret `FIREBASE_SERVICE_ACCOUNT`），可以直接沿用：

1. 打開 [Google Sheets API 啟用頁（my-pm-e9b70 專案）](https://console.cloud.google.com/apis/library/sheets.googleapis.com?project=my-pm-e9b70)，按「**啟用**」。
2. 打開當初存下來的 Firebase 服務帳戶 `.json` 檔，找到 `client_email`（長得像 `firebase-adminsdk-xxxxx@my-pm-e9b70.iam.gserviceaccount.com`）。
3. 在試算表按「**共用**」，把這個 email 加進去，權限選「**編輯者**」，取消勾選「通知」。

> 想用另一個服務帳戶的話，把它的 `.json` 存成 GitHub Secret `GOOGLE_SERVICE_ACCOUNT`，程式就會優先用它。

---

## 三、取得 Instagram 權杖

需要：IG 帳號是**專業帳號**（商業或創作者），在 IG App 的「設定 → 帳號類型和工具」可以切換。

1. 到 [Meta for Developers](https://developers.facebook.com/apps/) →「建立應用程式」。用途選「**管理 Instagram 上的訊息和內容**」（Instagram API）。
2. 進入應用程式 →「Instagram」→「**使用 Instagram 登入設定 API**」。
3. 在「產生存取權杖」那一段按「**新增帳號**」，登入你的 IG 並同意權限（要包含 `instagram_business_content_publish`）。
4. 按「**產生權杖**」，複製權杖（有效 60 天，之後由每週的更新流程自動延長）。

應用程式保持「開發模式」就可以。只發自己的帳號不需要送 Meta 審查。

## 四、取得 Threads 權杖

1. 一樣在 [Meta for Developers](https://developers.facebook.com/apps/) 建立應用程式，用途選「**存取 Threads API**」（也可以在同一個應用程式加上這個用途）。
2. 在 Threads 用途的「權限」裡加入 `threads_basic`、`threads_content_publish`。
3. 「應用程式角色 → 角色」→ 新增「**Threads 測試人員**」，填你的 Threads 帳號。
4. 到 Threads App →「設定 → 帳號 → 網站權限 → 邀請」，接受邀請。
5. 回到 Threads 用途的「設定」，用「**User Token Generator**」產生權杖並複製。
   - 如果拿到的是 1 小時就過期的短效權杖，在瀏覽器打開下面網址（把兩個大寫的地方換掉），回傳的 `access_token` 就是 60 天的長效權杖：
     `https://graph.threads.net/access_token?grant_type=th_exchange_token&client_secret=應用程式密鑰&access_token=短效權杖`
     （應用程式密鑰在「應用程式設定 → 基本資料」。這串網址含密鑰，用完不要分享。）

---

## 五、把設定存進 GitHub

到 GitHub 的 pm-app →「**Settings → Secrets and variables → Actions → New repository secret**」，新增：

| 名稱 | 內容 |
|---|---|
| `AUTOPOST_SHEET_ID` | 試算表網址 `https://docs.google.com/spreadsheets/d/這一串/edit` 中間那串 |
| `IG_ACCESS_TOKEN` | 第三步的 Instagram 權杖 |
| `THREADS_ACCESS_TOKEN` | 第四步的 Threads 權杖 |
| `AUTOPOST_GH_TOKEN` | 讓每週更新的新權杖能存回來，做法見下方 |

**`AUTOPOST_GH_TOKEN` 怎麼做：**

1. 打開 [GitHub 新增 fine-grained token](https://github.com/settings/personal-access-tokens/new)。
2. Resource owner 選 `pawdiary-tw`，Repository access 選「**Only select repositories → pm-app**」。
3. Permissions → Repository permissions →「**Secrets**」選 **Read and write**，其他都不用。
4. 到期日可以選最長的。到期前 GitHub 會寄信提醒，到時重做一次就好。

工作表不叫「排程」的話，到同一頁的「Variables」分頁新增 `AUTOPOST_SHEET_TAB`，填你的工作表名稱。

---

## 六、測試

1. GitHub 的 pm-app →「**Actions → 自動發文 → Run workflow**」，保持勾選「只檢查」→ Run。
2. 點進這次執行查看紀錄，會看到：
   - `IG：權杖有效（@你的帳號）`、`Threads：權杖有效（@你的帳號）`
   - 到時間的每一列「會發到 …（檢查通過）」，或錯誤原因
3. 都沒問題的話，在試算表放一列時間設成現在的測試貼文，再 Run 一次並**取消勾選**「只檢查」，就會真的發出去。
4. 也可以到「Actions → 自動發文－更新權杖 → Run workflow」，確認權杖能自動更新、存回 Secrets。

之後不用再管，GitHub 每 10 分鐘會自己檢查一次。

## 常見問題

- **權杖失效或過期**：照第三、四步重新產生，貼到 GitHub Secrets 覆蓋舊的。
- **媒體網址打開是網頁不是檔案**：雲端硬碟沒開「知道連結的任何人」權限，或貼成了相簿頁面的網址。網址要直接打開就是那張圖片或那支影片。
- **處理媒體失敗**：圖片比例或影片規格不符合。IG 圖片比例要在 4:5 到 1.91:1 之間；Reels 建議 9:16、MP4、3 秒到 15 分鐘。
- **一天最多發幾篇**：IG 24 小時內最多 100 篇、Threads 250 篇（Meta 的限制）。程式每次最多發 5 列，其餘排到下一次。
