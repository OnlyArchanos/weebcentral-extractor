# WeebCentral Subscription Extractor

Extract your manga subscription list from WeebCentral and verify or import it directly to **AniList**, **MyAnimeList**, **Mangafire**, or **Comix**.

---

## How to Use

### 1. Download
Click the green **Code** button on this page, then click **Download ZIP**.

### 2. Extract & Launch
Extract the ZIP folder and double-click **`start.bat`** (Windows) or run `npm install; npm start`, then open `http://localhost:6767`.

### 3. Extract & Verify Your Subscriptions
1. Set your WeebCentral profile to **Public** and paste its URL (`https://weebcentral.com/users/YOUR_ID/profiles`).
2. Click **Extract**.
3. Choose verification in Step 1:
   - **Verify with AniList**: Resolves AniList & MyAnimeList IDs (`Import Directly to AniList` or `MAL XML` for MyAnimeList & Mangafire).
   - **Verify with MangaUpdates**: Resolves MangaUpdates links (`MangaUpdates Links` `.txt` for Comix).

---

## Environment Variables (Optional)

| Variable | Description |
|---|---|
| `MONGODB_URI` | MongoDB connection string for persistent `mu_cache`, `al_cache`, and `sessions` (1h TTL). |
| `PORT` | Server port (default: `6767`). |
| `DEBUG` | Set to `true` for detailed logs. |
| `SCRAPE_DELAY_MS` | Base delay in ms between pagination pages (default: `500`). |
| `SCRAPE_CONCURRENCY` | Max concurrent profile extractions (default: `2`, range `1`–`5`). |
| `MAX_QUEUE_DEPTH` | Max queued extraction requests before returning `503` (default: `20`). |
| `ANILIST_CLIENT_ID` | Optional AniList OAuth Client ID (enables `Import Directly to AniList`). |
| `ANILIST_CLIENT_SECRET` | Optional AniList OAuth Client Secret (server-side only). |
| `ANILIST_REDIRECT_URI` | Exact callback URL registered on AniList Developer Console. |

### AniList OAuth Setup (Local vs Render)

AniList allows **only one exact Redirect URI per Client ID**. Create two Developer Apps if you deploy both locally and on Render:

- **Local App:** Redirect URI = `http://localhost:6767/api/auth/anilist/callback`
- **Render App:** Redirect URI = `https://<your-app>.onrender.com/api/auth/anilist/callback`

`Verify with AniList` and `MAL XML` export work **without** configuring any `ANILIST_*` variables.

## Deploying on Render

1. Create a **Node Web Service** pointing to this repository.
2. **Build Command:** `npm install`
3. **Start Command:** `npm start`
4. **Health Check Path:** `/health`
5. Add `MONGODB_URI` (MongoDB Atlas connection string) in Environment Variables, plus optional `ANILIST_CLIENT_ID`, `ANILIST_CLIENT_SECRET`, and `ANILIST_REDIRECT_URI` (see **AniList OAuth Setup (Local vs Render)** above).

## License

MIT
