# POKONUT VMS archive worker (hard-disk PC, Windows)

Moves videos from Cloudflare R2 to this PC's hard disk so R2 stays under its free 10 GB, and plays them back later.

    R2 (videos older than 24 h)  ->  copy to disk  ->  check size + SHA-256  ->  tell backend  ->  delete from R2

A video is deleted from R2 only after the file is on disk with the right size AND the backend has recorded it.
If any step fails, the video stays in R2 and is retried on the next run (every 4 hours). Nothing is ever overwritten.

## Set up (once)
1. Install Node.js 20 or newer on the PC. Copy this `archive-worker` folder to the PC (e.g. `C:\pokonut-archive-worker`).
2. In that folder run `npm install`.
3. Copy `.env.example` to `.env` and fill it in (R2 token needs read + delete on the bucket). Set `ARCHIVE_ROOT` to the big drive, e.g. `D:\POKONUT_ARCHIVE`.
4. On the backend (Render) set `ARCHIVE_API_KEY` and `ARCHIVE_PLAY_SECRET` (long random strings, same values as in this `.env`).
5. Try it by hand: `npm run archive`. Look in `ARCHIVE_ROOT\logs`.
6. In PowerShell as administrator: `powershell -ExecutionPolicy Bypass -File .\register-tasks.ps1`
   (archive every 4 hours + playback server at boot).

Where files go: `D:\POKONUT_ARCHIVE\BANGALORE\2026\12\07\RM1001_<AWB>_<time>_v1.mp4`.

## Playing archived videos
`npm run player` starts a small server on `127.0.0.1:8787` (the scheduled task does this at boot). It only answers links the backend signed
(valid 10 minutes, one video each). To reach it from the web app, put a Cloudflare Tunnel in front of it:

    cloudflared tunnel login
    cloudflared tunnel create pokonut-archive
    cloudflared tunnel route dns pokonut-archive archive.yourdomain.com
    cloudflared tunnel run --url http://127.0.0.1:8787 pokonut-archive

Then set `ARCHIVE_PLAY_BASE_URL=https://archive.yourdomain.com` on the backend. If the PC is off, only archived videos are unavailable; new ones still work from R2.

## Station cameras (Hikvision NVR, "IP cam" tab)
In the app's **IP cam** tab the packer only scans; the station camera records on the NVR all day. When a packing ends, this PC fetches
that time range from the NVR, saves it under `ARCHIVE_ROOT` (same folders as other videos) and tells the backend. There is no cloud copy,
so watching these videos needs this PC on and the playback link set up (see "Playing archived videos").

Set up on this PC (once):
1. Install **ffmpeg** (https://ffmpeg.org, add it to PATH, check with `ffmpeg -version`).
2. On the NVR create a user that may only **play back** (not the admin). Note the NVR address and which channel number each station camera is on.
3. In `.env` fill in `NVR_HOST`, `NVR_USER`, `NVR_PASSWORD`, `NVR_CHANNELS` (see `.env.example`). The station names are the ones packers choose at login.
4. Make sure the NVR clock and this PC's clock are both set automatically (NTP). A few seconds of difference is covered, minutes are not.
5. Test: `node src/clips.js test PS-01`. It saves `test_PS-01.mp4` in `ARCHIVE_ROOT` from 2 minutes ago. Play it. If it shows a different time, add `NVR_TIME_MODE=local`
   to `.env` and test again. If it will not play in the browser, add `NVR_TRANSCODE=1`.
6. Run `npm run clips` and leave it running (or register it like the other tasks).

Notes: the NVR plays a clip back at about normal speed, so a 1-minute packing takes about 1 minute to fetch. `CLIP_PARALLEL` (default 2) sets how many are fetched at once;
keep it within what the NVR allows. A clip that fails 5 times is left for a person and shows on the dashboard. The NVR only keeps video for its own number of days, so keep this running.

## 60-day clean-up
Videos older than 60 days (counted from the archive date) are NOT deleted automatically.
`npm run prune` lists them (dry run). `node src/archive.js prune --delete` removes them from disk. Do this only after you are sure you want them gone.

## Safety checks built in
- The archive drive needs `MIN_FREE_GB` (default 20 GB) free, otherwise the run stops and deletes nothing.
- File paths from the database are checked so nothing can be written outside `ARCHIVE_ROOT`.
- Only one run at a time (lock file). A crashed run is picked up again next time.

## Backups
This disk is the only long-term copy once R2 is cleared. Use a second drive or a regular copy (e.g. Windows File History, robocopy to another disk, or a cloud backup).

## Tests
`npm test` (no R2 or backend needed).
