# Go-live guide — Phone man POS

This guide takes the POS from the public demo to a real store with its own cloud database.
Budget about **45 minutes** the first time. Everything here is done once, by the provider (Alan).

The system has two modes, decided at build time by environment variables:

| Mode | When | Data lives in |
| --- | --- | --- |
| **Demo** | No `VITE_FIREBASE_*` variables (the current `phonepos-demo` site) | The browser only, 120 days of generated sample data |
| **Cloud** | `VITE_FIREBASE_*` variables set on the Netlify site | Google Firebase (Firestore), shared live by every device |

Keep the demo site as it is for showing prospects. Create a **second Netlify site** for the client's live store.

---

## 1. Create the Firebase project (10 min)

1. Go to <https://console.firebase.google.com> and sign in with the Google account that will own the client's data (use an Innovatif account, not the client's personal Gmail).
2. **Add project** → name it `phoneman-pos` (or the client's store name) → Google Analytics can stay off → **Create project**.
3. Inside the project, **Build → Firestore Database → Create database**:
   - Location: pick the region closest to the store (for example `us-east1` or `northamerica-northeast1`). This cannot be changed later.
   - Start in **production mode**.
4. **Build → Authentication → Get started → Sign-in method → Email/Password → Enable** (only the first toggle; leave "Email link" off) → Save.
5. **Authentication → Users → Add user**: this is the **store account** every device signs in with once.
   - Email: something you control, for example `pos@thephoneman.com` or `thephoneman.pos@innovatif.com`.
   - Password: a long random password (at least 16 characters). Save it in your password manager. You will type it on each device in step 5.
6. **Authentication → Settings → User actions**: untick **Enable create (sign-up)** and Save. Otherwise anyone who finds the public web key could create their own account; the rules below also restrict access to the store account's email, so this is a second lock.
7. **Project settings (gear icon) → General → Your apps → Web (`</>`)**: nickname `pos-web`, do **not** tick Firebase Hosting → **Register app**. Copy the six values shown in `firebaseConfig` (apiKey, authDomain, projectId, storageBucket, messagingSenderId, appId). You need them in step 3.

## 2. Paste the security rules (2 min)

1. **Build → Firestore Database → Rules**.
2. Replace the contents with the file `firestore.rules` from this repository. In the line `let STORE_ACCOUNTS = ['pos@thephoneman.com'];` put the store account email from step 1.5 (lower-case), then **Publish**.

The rules allow read and write only to a device signed in as the store account. Without them Firebase blocks everything (production mode) or, with the "test mode" rules, would leave the data open to the internet — never use test mode for a live store.

## 3. Create the live Netlify site (10 min)

1. Netlify → **Add new site → Import an existing project** → pick this GitHub repository and the branch you deploy from.
2. Build command `npm run build`, publish directory `dist` (already set in `netlify.toml`).
3. **Site configuration → Environment variables → Add a variable → Import from .env**: paste the six values in this form (see `.env.example`):

   ```
   VITE_FIREBASE_API_KEY=...
   VITE_FIREBASE_AUTH_DOMAIN=...firebaseapp.com
   VITE_FIREBASE_PROJECT_ID=...
   VITE_FIREBASE_STORAGE_BUCKET=...
   VITE_FIREBASE_MESSAGING_SENDER_ID=...
   VITE_FIREBASE_APP_ID=...
   VITE_STORE_ID=main
   ```

4. **Deploy site**. Because the variables are read at build time, any later change to them needs **Deploys → Trigger deploy → Clear cache and deploy site**.
5. Give the site a clear name, for example `thephoneman-pos.netlify.app`, or attach the client's own domain (`pos.thephoneman.com`) under **Domain management**.
6. Add the site's address to **Firebase → Authentication → Settings → Authorized domains** if sign-in complains about an unauthorized domain (Netlify's `*.netlify.app` domains normally work after adding `thephoneman-pos.netlify.app`).

The Firebase web keys are not secrets (they identify the project; the security rules protect the data), so it is fine that they end up in the built JavaScript.

## 4. Set up the store (5 min)

1. Open the live site on your laptop. You see **Connect this device**: sign in with the store account from step 1.5.
2. The database is empty, so the **setup wizard** opens automatically:
   - Store name, tagline, phone, email, address (printed on receipts).
   - Currency, receipt prefix (for example `TPM` → receipts `TPM-000001`), tax name and rate, whether shelf prices include tax, and the number of registers.
   - The **owner account**: Olu's name, login email, a password (8+ characters) and a 4–6 digit PIN. This is the administrator; it is a login *inside* the POS and is different from the store account.
3. Finish → you land in the admin console of an empty store. Everything from here is normal daily use.

## 5. Load the catalog and staff (10–20 min)

- **Staff**: Admin → Staff → add each cashier with a PIN and the permissions they should have. Add a manager (email + password) if someone other than the owner should use the admin console.
- **Registers**: Admin → Registers → rename them ("Front counter", "Repair desk") or add more.
- **Products**: Admin → Catalog → *Add product*, or **Import CSV** from the Lightspeed export (SKU, name, category, price, cost, stock, barcode). Check a few prices after import.
- **Customers**: Admin → Customers → *Import* from the Lightspeed customer export.
- **Opening stock**: if the counts in the import are right, nothing more to do; otherwise Admin → Inventory → adjust.
- Settings → Receipt: header and footer text; Settings → Customer display: welcome messages.

## 6. Connect every device (2 min each)

On each computer, tablet and customer display:

1. Open the live site in Chrome, Edge or Safari and sign in with the **store account** once. The sign-in is remembered on that device.
2. Bookmark the screen the device is for:
   - Register computer: `/cashier` (cashier signs in with PIN)
   - Customer-facing screen: `/display/reg_1` (`reg_2`… for other registers). Put the browser in full screen (F11).
   - Owner's laptop: `/admin`
3. Receipt printer: Chrome → print the first receipt → choose the thermal printer, no margins, set as default. Enable **Settings → Receipt → Auto-print** on the register computers. Cash drawers connected through the printer open on cash sales automatically with the printer's kick command enabled in the driver.

A device that is lost or stolen: Firebase → Authentication → Users → reset the store account password; every device then has to sign in again.

## 7. Day-to-day and safety

- **Offline**: if the shop's internet drops, registers keep selling; sales upload when it returns. The admin Settings → Data card shows pending uploads.
- **Backups**: Firestore keeps the data redundantly in Google's data centers. Once a week, Admin → Settings → Data → **Export JSON** and keep the file (it is also the way to move to another system later).
- **Erase everything** (Settings → Data → Danger zone → *Erase all*) wipes the cloud database and every device and reopens the setup wizard. Use it after a training run that created test sales, before the real first day. Export first if in doubt.
- **Passwords and PINs**: anyone with the owner password or a manager account can see staff PINs under Staff. Change the owner password after training and remove staff who leave.
- **Costs**: a single store sits inside Firebase's free tier most months (50k reads, 20k writes a day). Budget alerts: Firebase → Usage and billing → set a budget alert at $5.

## 8. Troubleshooting

| Symptom | Fix |
| --- | --- |
| Site still shows demo data and demo logins | The `VITE_FIREBASE_*` variables are missing or the site was not rebuilt after adding them: Netlify → Deploys → Clear cache and deploy site. |
| "Cloud read refused" / "Cloud write refused" | Rules not published (step 2), the store account email in the rules does not match the one the device signed in with, or the device is not signed in. Check Firestore → Rules. |
| "Email/password sign-in is not enabled" | Step 1.4 was skipped. |
| Connect screen says unauthorized domain | Add the site domain under Firebase → Authentication → Settings → Authorized domains. |
| Two registers printed the same receipt number | Both sold within the same second while one was offline; the system skips used numbers once it reconnects. Harmless, but tell the provider if it repeats. |
| A device shows older data | Reload the page; if it persists, Settings → Data → Disconnect, then sign in again. |
