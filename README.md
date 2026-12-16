# POKONUT VMS - Warehouse Video Management System

Mobile web app. The packer scans the AWB: the order's SKUs (from our OMS) appear and the camera records.
Scanning the same AWB again stops the recording, and the video uploads to Cloudflare R2.

> **This project now has a backend.** Read these instead of the older sections below:
> - [backend/README.md](backend/README.md): the API (Node + PostgreSQL), login, OMS lookup, R2 upload, search, dashboard, Render deploy.
> - [archive-worker/README.md](archive-worker/README.md): the Windows hard-disk PC that moves videos out of R2 after 24 hours.
>
> Pages: **Pack** (record), **Find video** (search by Order ID / AWB, play), **Dashboard** (admin and viewer).
> The sections below were written for the first, phone-only version. The camera, scanner and phone-storage notes still apply;
> "No server" and "Netlify only" no longer do.

## 1. Run the web files only (old phone-only mode)

You need Node.js only to serve the files. (Any static web server works.) Login and recording need the backend, so use the backend's own server instead (`cd backend && npm start`).

```powershell
cd POKONUT-VMS
node server.js
```

Open `http://localhost:8080` on the same computer to try it.

## 2. Open it on an Android phone (Chrome)

**The camera only works on HTTPS or `localhost`.** Plain `http://192.168.x.x` will NOT get camera access.
Pick one:

**A. Host on HTTPS (recommended for the warehouse).** Upload the folder to any static host
(Vercel, Netlify, GitHub Pages, Cloudflare Pages). Open the https link in Chrome on every phone.
No code changes needed. Phones need internet only the first time the page loads.

**B. USB cable, no internet (good for a first test).**
1. Phone: Settings > Developer options > turn on USB debugging. Connect to the PC.
2. PC: `adb reverse tcp:8080 tcp:8080` (needs Android platform-tools).
3. Phone Chrome: open `http://localhost:8080`.

**C. Same Wi-Fi, no cable.** On the phone open `chrome://flags`, search
"Insecure origins treated as secure", add `http://YOUR-PC-IP:8080`, enable, relaunch Chrome,
then open `http://YOUR-PC-IP:8080`. Test use only.

When Chrome asks for **Camera**, tap Allow. Add to Home screen from the Chrome menu for a full-screen app feel.

## 3. Using it

1. **Login** with Employee ID, Name, Warehouse, Station. (Admins choose "Admin" and enter the PIN, default `1234`, change it in `js/config.js`.)
2. **Upload Order File** on the Pack screen. Upload your shipment report (CSV or Excel). Columns used:
   `AWB`, `Order Code`, `Items`, `SKU Code`, `Total Quantity Of Items` (plus Shipper, City, Status, Payment Mode for display).
   Upload formats: `.xlsx`/`.xls`, or `.csv`/`.txt` that is comma-, tab- or semicolon-separated (auto-detected).
   **Warehouse check:** the `Invoice No` column (`HCCPL/BLR/...` = Bangalore, `HCCPL/PNJ/...` = Pinjore; edit in `js/config.js`)
   decides which warehouse ships the order. A packer logged in to Bangalore who scans a Pinjore order gets a "Wrong warehouse"
   message and nothing is recorded. If the invoice is blank, the pickup address is tried; if still unknown the order is allowed.
   Several SKUs in one cell can be separated by `;` `|` or `,`. Several rows with the same AWB are merged.
   `assets/sample_orders.csv` is an example. The **Sample** button loads 3 test orders (AWB `12345678901234` etc.).
3. **Scan the AWB or Order ID.** The scanner reads from the live camera preview. A Bluetooth/USB scanner or typing into the box also works.
4. Recording starts automatically. A red border, REC badge and timer show. Pack the order.
5. **Scan PACKING COMPLETE** (print it from `barcodes.html` or `assets/packing-complete.svg`) or tap the red button.
6. The video is joined, kept in the app, and saved. Check the result card, then confirm.

File name: `POKONUT_BANGALORE_ORD102456_12345678901234_20261206_103000.mp4`

## 4. Where videos go (important)

| Browser | Result |
|---|---|
| Android Chrome | File goes to the phone's **Downloads** folder. Chrome cannot create a `POKONUT_VMS` folder or write into a chosen folder. |
| Desktop Chrome / Edge | Admin Dashboard > "Choose save folder". Videos are written to `POKONUT_VMS/` inside it and verified by size. |

A copy is also kept inside the app (IndexedDB) so History can play/re-download it. Nothing is deleted automatically.
Delete from History when the phone is running low. This doubles the space used until you delete the in-app copy.

Status meanings: **Saved** (green, file verified or user confirmed), **Confirm download** (orange, download started;
the browser cannot tell the app whether it finished, so the packer taps "I can see the file"),
**Pending** (orange), **Failed / Unfinished** (red).

## 5. Business rules and how they are handled

1. One recording per order: a second recording for the same order asks for confirmation (re-pack); the old one is kept.
2. Duplicate active recordings are blocked.
3. Nothing is deleted automatically. Delete is manual with a warning if not confirmed as saved.
4. Leaving during recording: browser "leave page?" warning, and in-app links ask first.
5. Crash recovery: video is written to IndexedDB every second. After a crash, an "Unfinished recording found" banner appears on the Pack screen (also in History) with a Recover button.
6. Camera denied: red message with the fix steps.
7. Never marked Saved until verified (folder) or confirmed by the packer (download).
8. Low storage: refuses to start below 300 MB free; if storage fills mid-recording it stops and saves what it has.
9. No overwriting: unique timestamped names; folder saves add `_2` if a name exists.
10. Manual recovery: Recover button as above.

## 6. Files

```
index.html  login.html  packing.html  recordings.html  dashboard.html  barcodes.html
css/style.css
js/config.js      settings (PIN, video quality, OMS API, warehouses)
js/auth.js        login session
js/database.js    IndexedDB
js/orders.js      file upload, order lookup, OMS-ready provider
js/camera.js      camera + MediaRecorder (chunked)
js/scanner.js     barcode scanning (BarcodeDetector, ZXing fallback)
js/storage.js     saving, free space, recovery
js/packing.js recordings.js dashboard.js common.js code128.js
js/lib/           zxing.min.js, xlsx.full.min.js (bundled, work offline)
assets/           sample_orders.csv, packing-complete.svg
server.js         tiny local server
```

## 7. Future integration points

- **OMS / Unicommerce:** set `VMS_CONFIG.oms` in `js/config.js`; lookup is in `Orders.find()` (`js/orders.js`).
- **Pinjore / multiple stations:** already in the login lists and the file name.
- **Central local server:** add an upload step in `Storage.deliver()` (`js/storage.js`).
- **Employee reports:** the dashboard CSV export has all metadata.

## 8. Known limitations

- **Tested here:** the full workflow (scan, validate, auto-record MP4, complete-barcode stop, save, history search and confirm, dashboard, duplicate guard, unfinished-recording banner and the "no data captured" recovery result). Recovering a crashed recording that already had video chunks was not exercised was run in a desktop Chromium browser with a simulated camera. **It has not been tested on a real Android phone.** Please run the checklist below on your phones before rollout.
- Android Chrome cannot save into a named folder, so `POKONUT_VMS` is a desktop-only feature.
- Chrome may ask "Allow multiple downloads?" once. Tap Allow, or later downloads can be blocked because scan-triggered downloads have no tap. Use "Download again" in the result card if blocked.
- Recording is MP4 only on Chrome 126+. Older Chrome records WebM and the file ends in `.webm`.
- Recording stops or pauses if Android hides Chrome (screen off, another app). The app keeps the screen awake and saves what was captured, but the packer must keep it open.
- No audio is recorded.
- Admin PIN is client-side only. It is a convenience lock, not security.
- Data lives in the browser. Clearing Chrome site data erases the app copy and history (not files already in Downloads).
- Orders with several SKUs in one row show the total quantity only; per-SKU quantity needs one row per SKU.

## 9. Android test checklist

- [ ] Camera permission prompt; deny it and see the message; allow it
- [ ] Scan a real AWB label in warehouse light (try the torch button)
- [ ] Record 2 min, scan PACKING COMPLETE, file appears in Downloads and plays in Gallery
- [ ] Force-close Chrome mid-recording, reopen: Recover works
- [ ] Lock the screen mid-recording: see what is saved
- [ ] Two orders back to back: second download is not blocked

## Frontend on Netlify, backend on Render

The website (HTML/CSS/JS) can be hosted on Netlify while the API stays on Render. `netlify.toml` runs
`scripts/build-frontend.mjs`, which copies only the public files into `dist/` and points them at the API.

1. Netlify > Add new site > Import from GitHub > this repository. Netlify reads `netlify.toml` (nothing to type).
2. Netlify > Site settings > Environment variables: `API_BASE_URL` = `https://pokonut-vms.onrender.com`.
3. Render > Environment: `CORS_ORIGIN` = the Netlify address (e.g. `https://pokonut-vms.netlify.app`) and
   `VMS_PUBLIC_URL` = the same Netlify address (the video link given to the OMS opens the website).
4. Cloudflare R2 > bucket > Settings > CORS: add the Netlify address to the allowed origins (GET, PUT, HEAD).
5. Deploy. Cameras need https, which Netlify provides.
