# Photo Culler

A web page that picks the keepers from a photo shoot. It runs entirely in the browser: photos are read from your computer and saved back to it. Nothing is uploaded.

## Put it online with GitHub Pages

1. On github.com, create a new **public** repository called `photo-culler`.
2. Choose **uploading an existing file**, drag in everything inside this folder, and commit.
3. Open **Settings > Pages**, set the branch to `main`, and save.
4. After a minute or two the page is at `https://YOUR-NAME.github.io/photo-culler/`.

Opening `index.html` by double-clicking does not work. It has to be served from a website.

## Use it

1. Choose the photo folder.
2. Tick what to cull by.
3. Click **Start culling** and choose the output folder.

A new `culled_DATE_TIME` folder appears there with `keepers`, `check` (closed eyes or unclear, when there are any) and `cull_report.csv`.

Chrome or Edge on a computer can read and write folders. Other browsers and phones let you choose photos and return a ZIP.

It reads JPG and PNG, not RAW, and does not look in subfolders.

## Files

- `core.js`: sharpness, duplicate and exposure maths, and the limits
- `eyes.js`: closed-eye check
- `worker.js`: processes photos in the background
- `app.js`, `zip.js`, `index.html`, `style.css`: the page
- `vendor/mediapipe`, `models`: Google MediaPipe face model, Apache 2.0 licence
