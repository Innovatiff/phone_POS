# Phone man POS

A complete point-of-sale demo for a phone store, built as a static web app you can deploy to Netlify in one click.

It ships two workspaces that share one live data store:

| Workspace | URL | Purpose |
| --- | --- | --- |
| Admin Console | `/admin` | Dashboard, sales analytics, transactions, catalog, inventory, purchase orders, suppliers, promotions, customers, repairs, staff, registers & shifts, activity log, reports, settings |
| Cashier Portal | `/cashier` | Register computer set up once by an admin, 4-digit employee PIN to open a shift, lock screen for breaks, selling screen with barcode/IMEI scanning, cart, discounts, payments, returns to store credit, customer invoices and payment plans with printed invoices/receipts, close-out with denomination count and a printed end-of-day report |

Open the two screens in separate browser tabs or windows. Every change made in one is reflected in the other instantly (cross-tab sync).

## How the store works in this system

- **Register computers.** An admin sets each computer up once: open `/cashier` (or install it as an app from the browser), sign in with the admin account and choose which register that computer is. From then on the computer only asks for an employee PIN.
- **Shifts.** Any employee registered under Admin → Staff opens their shift with their 4-digit PIN. **Lock** hides the register for breaks: only the employee who is on shift can unlock it (an admin can force-close a shift from Admin → Registers & Shifts). At the end of the day the employee counts the drawer by denomination and the full report of the day prints.
- **No money back.** Returns are never paid out: the amount is added to the customer's store credit, which can be spent on a later sale or invoice.
- **Customers** have a name, a phone and either an address or a farm (one of the two).
- **Moving from Lightspeed.** Admin → Import from Lightspeed reads the item, customer and vendor exports (CSV or Excel, R-Series and X-Series), matches the columns, shows the totals to check, and imports products, stock, customers, balances owed, store credit and vendors. Files of 1,000 rows from the same export are reviewed as one list. The same page has the opening day checklist. A label on every screen says whether the data is saved to the cloud database or (demo site) in this browser only.
- **Store credit by hand.** For a return with no sale to refund, the register adds store credit to the customer after a manager or the owner approves with their PIN. Logged, printable, and listed on the end of day report.
- **Invoices and accounts.** Phones and tablets can be sold on payments (bi-weekly by default, also weekly or monthly). The Customers & Invoices screen creates the invoice, prints it, takes payments, prints a receipt for each payment and prints account statements. Payments taken at a register are counted in that register's shift and cash drawer.
- **80 mm receipt printer for everything at the register.** Sale receipts, invoices, payment receipts, store credit slips, statements, repair tickets, purchase orders and the shift / end-of-day reports are laid out for an 80 mm roll, black on white, cut once at the end. Only Admin → Reports prints on letter paper.

## Demo accounts

| Role | Login |
| --- | --- |
| Admin | `admin@phoneman.store` / `admin123` (PIN `0000`) |
| Manager | `priya@phoneman.store` / `manager123` (PIN `9999`) |
| Cashier 1 | PIN `1111` (Jordan Lee) |
| Cashier 2 | PIN `2222` (Sam Rivera) |
| Cashier 3 | PIN `3333` (Taylor Brooks) |

## Running locally

```bash
npm install
npm run dev
```

## Deploying to Netlify

The repo contains `netlify.toml` and `public/_redirects`, so all you need is:

1. Push this repository to GitHub.
2. In Netlify choose **Add new site → Import an existing project** and pick the repo.
3. Build command `npm run build`, publish directory `dist` (already set in `netlify.toml`).

## Two modes: demo and live

| Mode | Trigger | Data |
| --- | --- | --- |
| **Demo** (this public site) | No `VITE_FIREBASE_*` variables | Generated sample data in the browser's `localStorage`, synced between tabs with `BroadcastChannel`. Reset or import/export under Admin → Settings → Data. |
| **Live store** | `VITE_FIREBASE_*` variables set at build time (see `.env.example`) | Google Firebase / Firestore. Every device signs in once with the store account, then all registers and admin consoles share the same data in real time, with offline queueing. A brand-new database opens the **setup wizard** (`/setup`) to create the store, tax settings, registers and the owner account. |

Deploying a live store is a one-time, 45-minute process described step by step in **[docs/GO-LIVE-GUIDE.md](docs/GO-LIVE-GUIDE.md)**: create the Firebase project, enable Email/Password auth, paste `firestore.rules`, add the variables to a separate Netlify site, run the wizard, import the catalog, connect the devices.

Data layout in Firestore: `stores/{storeId}/{collection}/{id}` for every record (products, customers, transactions, shifts, stock movements, activity log, …) and `stores/{storeId}/meta/settings` for the store settings. The client can export the whole database as JSON at any time.

## Tech

Vite · React 18 · TypeScript · Tailwind CSS · Zustand + Immer · Recharts · Lucide icons · date-fns
