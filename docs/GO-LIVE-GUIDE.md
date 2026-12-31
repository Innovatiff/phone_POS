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

**How to tell the site is connected.** Every admin and register screen shows a small label at the top:

| Label | Meaning |
|---|---|
| **Saved to cloud** (green) | Connected. Everything is saved in the Firebase database and shared by all registers. |
| **Saving…** (blue) | Uploading the last changes. Wait for green before closing the page after a big import. |
| **Offline** (amber) | No internet. Work continues and uploads when the connection is back. |
| **Demo: this browser only** (amber) | The site was built without the `VITE_FIREBASE_*` variables. Nothing reaches the database. Do not enter real data here: add the variables and redeploy (step 3). |

The live site also asks to *Connect this device* with the store account the first time it opens on a computer; the demo site never does.

## 4. Set up the store (5 min)

1. Open the live site on your laptop. You see **Connect this device**: sign in with the store account from step 1.5.
2. The database is empty, so the **setup wizard** opens automatically:
   - Store name, tagline, phone, email, address (printed on receipts).
   - Currency, receipt prefix (for example `TPM` → receipts `TPM-000001`), tax name and rate, whether shelf prices include tax, and the number of registers.
   - The **owner account**: Olu's name, login email, a password (8+ characters) and a 4-digit PIN. This is the administrator; it is a login *inside* the POS and is different from the store account.
3. Finish → you land in the admin console of an empty store. Everything from here is normal daily use.

## 5. Bring the data over from Lightspeed and add the staff (20–30 min)

**Before a large import:** Firebase's free (Spark) plan allows 20,000 saved records and 50,000 reads a day. A catalog of several thousand items plus customers uses most of that in one go, and when the limit is reached the registers stop saving until the next day. Switch the project to the **Blaze (pay as you go)** plan first: Firebase console → gear icon → *Usage and billing* → *Details & settings* → *Modify plan*. For one store the bill is normally a few cents to a couple of dollars a month. Set a budget alert at $5.

1. **Export from Lightspeed** (keep the files; they are also the archive of the old system):
   - Items and stock. R-Series: Inventory → Item Search → search with no filter → *Export*. X-Series: Catalog → Products → *Export list*.
   - Customers. R-Series: Customers → Customers → *Export*. X-Series: Customers → *Export list*.
   - Vendors (optional). R-Series: Inventory → Vendors → *Export*.
2. **Admin → Import from Lightspeed.** Check that the top of the page says **Connected to the store database** (a red box means this is the demo site: stop). Drop the files on the page (CSV or Excel). Lightspeed X-Series exports long lists as several files of 1,000 rows: drop them all at once, they are reviewed together as one list and a file added twice is counted once. For each file the page shows what it thinks the file is, which column feeds which field, and what will happen: how many records are new, updated or skipped, the total stock units and value, and the total owed by customers. **Compare those totals with Lightspeed**, fix a column with the drop-downs if one was matched wrongly, then press *Import*. Nothing is saved before that.
   - Stock counts below zero start at 0. Archived items are left out unless you turn them on.
   - If the customer file has a balance column, each customer who owes money gets an open invoice "Balance carried over from Lightspeed" with the payment amount, frequency and first due date you choose on the page. Store credit is carried over too.
   - A customer has an address or a farm. When the store wrote the farm in Lightspeed's *City* field (the usual case for The Phone Man), the page turns on **The city column holds the farm** by itself: the customer gets the farm name followed by the house or bunk ("GREEN ACRES, HOUSE 3"). If the farm is in another column (for example *Company*), choose that column for **Farm**.
   - In X-Series files a negative *balance* means the customer owes; the page detects it. Custom fields are added to the customer's notes.
   - Read the warnings: "No customer name starts with F" means one of the export files was not added.
   - Importing the same file again updates the records; it does not duplicate them.
3. **Opening day checklist** (same page, on the right): it must show no open items. Turn on **Sell items that show 0 in stock** for the first weeks: counts from another system are rarely exact, and a wrong count would otherwise block a sale.
4. **Staff**: Admin → Staff → add each employee with their own **4-digit PIN** and the permissions they should have. The PIN is what they use to open their shift on any register. Add a manager (email + password) if someone other than the owner should use the admin console.
5. **Registers**: Admin → Registers → rename them ("Front counter", "Repair desk") or add more.
6. **Phones already being paid off** that are not in the Lightspeed balance column: Admin → Invoices & Accounts → *New invoice*, pick the customer and the device, enter what they have already paid as the down payment and the amount of each bi-weekly payment.
7. Settings → Receipt: header and footer text. Settings → Invoices: the terms printed at the bottom of every invoice.

**Returns of things sold before the switch.** A refund needs the original sale, and Lightspeed's sales are not brought over. For those returns the employee opens the customer under *Customers & Invoices* and presses **Add store credit**: amount, reason, then a manager or the owner types their own PIN (an employee's PIN is refused, whatever permissions it has). It is written to the activity log with both names, can print a slip for the customer, and is listed on the end of day report under *Store credit added by hand*. A wrong amount is corrected in Admin → Customers → the customer → *Deduct*.

What is not brought over: past sales and reports. They stay in Lightspeed; export its sales reports before the subscription ends.

## 6. Connect every device (2 min each)

**Owner's laptop:** open the live site, sign in with the **store account** once, bookmark `/admin`.

**Each register computer** (done once by the admin):

1. Open the live site in Chrome or Edge and sign in with the **store account**. The sign-in is remembered on that computer.
2. Go to `/cashier`. Optional: click **Install the app** (or the install icon in the address bar) so the register opens in its own window from the desktop.
3. The screen says **Set up this register**: sign in with the **admin** email and password, then choose which register this computer is (Register 1, Register 2, …). That choice stays on the computer.
4. From now on the computer shows the PIN pad. To move a computer to another register later: *Change register (admin only)* at the bottom of the PIN screen.
5. **Receipt printer (80 mm).** Everything the register prints is made for the 80 mm receipt printer: sale receipts, invoices, payment receipts, store credit slips, account statements, repair tickets and the shift and end-of-day reports. Nothing at the register uses letter paper. Set it up once per computer: print the first receipt, and in the print window choose the receipt printer as **Destination**, open **More settings**, set **Margins: None**, **Scale: 100** and turn **Headers and footers** off. Chrome remembers these. In the printer's own settings (Windows: Printers & scanners → the printer → Printing preferences) choose the **80 mm roll** paper (often named "80 x 297 mm" or "80mm Receipt") and make this printer the computer's default. Allow pop-ups for the site so the print window can open, and enable **Settings → Receipt → Auto-print** on the register computers. Cash drawers connected through the printer open on cash sales automatically with the printer's kick command enabled in the driver.
6. **Print without the print window (optional).** Do step 5 first so Chrome knows the receipt printer and the margins. Then make a desktop shortcut for the register: right-click the desktop → New → Shortcut, and paste this as the location (one line, with the store's own address in place of `YOUR-SITE`):

   ```
   "C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk-printing --user-data-dir="C:\PhoneManPOS" --app=https://YOUR-SITE.netlify.app/cashier
   ```

   Name it "Phone Man Register" and always open the register with it. Everything then prints straight to the receipt printer and the print window closes by itself. The shortcut keeps its own Chrome profile (`C:\PhoneManPOS`), so the first time it opens, sign in with the store account, set up the register and print one receipt the normal way (step 5) once more. Use the normal Chrome for Admin → Reports: inside this shortcut every print goes to the receipt printer without asking.
7. **Letter paper** is used in one place only: **Admin → Reports → Print**, for the owner's reports on the office printer.

### The employee's day

1. **Open**: type the 4-digit PIN, confirm the cash in the drawer, *Open shift*.
2. **Break or bathroom**: press **Lock** (top right). The register shows "Register locked" and only that employee's PIN opens it again. If they cannot come back, an admin closes the shift from Admin → Registers & Shifts.
3. **Returns**: Transactions → open the sale → *Refund*. The amount goes to the customer's store credit; the system asks which customer if the sale had none. No money leaves the drawer.
4. **Phones on payments**: Customers & Invoices → *New customer* (name, phone, address or farm) → *New invoice* → device, down payment, bi-weekly plan → *Save & print invoice*. When the customer comes to pay: *Receive payment* → the receipt prints with the remaining balance and the next due date.
5. **Close**: Shift → *Close shift* → count every note and coin → *Close shift & print report*. The report of the day prints (sales, money by method, account payments, returns, cash count, difference) and the register goes back to the PIN pad for the next employee.

A device that is lost or stolen: Firebase → Authentication → Users → reset the store account password; every device then has to sign in again.

## 7. Day-to-day and safety

- **Offline**: if the shop's internet drops, registers keep selling; sales upload when it returns. The admin Settings → Data card shows pending uploads.
- **Backups**: Firestore keeps the data redundantly in Google's data centers. Once a week, Admin → Settings → Data → **Export JSON** and keep the file (it is also the way to move to another system later).
- **Erase everything** (Settings → Data → Danger zone → *Erase all*) wipes the cloud database and every device and reopens the setup wizard. Use it after a training run that created test sales, before the real first day. Export first if in doubt.
- **Passwords and PINs**: anyone with the owner password or a manager account can see staff PINs under Staff. Change the owner password after training and remove staff who leave.
- **Costs**: use the Blaze (pay as you go) plan so a busy day or a large import can never stop the registers (see step 5). A single store normally costs from a few cents to a couple of dollars a month. Budget alerts: Firebase → Usage and billing → set a budget alert at $5.

## 8. Troubleshooting

| Symptom | Fix |
| --- | --- |
| Deploy fails with "Secrets scanning found secrets in build" | The variables were saved with *Contains secret values* ticked. `netlify.toml` already tells the scan to skip the seven `VITE_` settings; if it still fails, edit each variable in Netlify and untick *Contains secret values* (they are public settings, not passwords), or delete `VITE_STORE_ID` (it is optional and defaults to `main`), then deploy again. |
| Site still shows demo data and demo logins | The `VITE_FIREBASE_*` variables are missing or the site was not rebuilt after adding them: Netlify → Deploys → Clear cache and deploy site. |
| "Cloud read refused" / "Cloud write refused" | Rules not published (step 2), the store account email in the rules does not match the one the device signed in with, or the device is not signed in. Check Firestore → Rules. |
| "Email/password sign-in is not enabled" | Step 1.4 was skipped. |
| Connect screen says unauthorized domain | Add the site domain under Firebase → Authentication → Settings → Authorized domains. |
| Two registers printed the same receipt number | Both sold within the same second while one was offline; the system skips used numbers once it reconnects. Harmless, but tell the provider if it repeats. |
| Invoice or report does not print | The browser blocked the pop-up. Click the blocked pop-up icon in the address bar → *Always allow* for the site, then use the Print button again. |
| "Locked. Only … can open this register" | Another employee's shift is still open on that computer. They unlock with their PIN, or an admin force-closes it in Admin → Registers & Shifts. |
| "Quota exceeded" / changes stop saving during the day | The free Firebase plan's daily limit was reached. Switch the project to the Blaze plan (step 5); saving resumes at once and nothing entered on the registers is lost while the page stays open. |
| An import file is not read | Save it from Excel as CSV or .xlsx (not the old .xls) and drop it again, or copy the rows and use *Paste rows instead*. |
| A device shows older data | Reload the page; if it persists, Settings → Data → Disconnect, then sign in again. |
