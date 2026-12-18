# Phone man POS

A complete point-of-sale demo for a phone store, built as a static web app you can deploy to Netlify in one click.

It ships three workspaces that share one live data store:

| Workspace | URL | Purpose |
| --- | --- | --- |
| Admin Console | `/admin` | Dashboard, sales analytics, transactions, catalog, inventory, purchase orders, suppliers, promotions, customers, repairs, staff, registers & shifts, activity log, reports, settings |
| Cashier Portal | `/cashier` | PIN login per cashier, register selection, shift open/close, selling screen with barcode/IMEI scanning, cart, discounts, payments, refunds, holds, cash drawer |
| Customer Display | `/display/:registerId` | Second screen facing the customer: scanned items, running total, payment status, thank-you screen |

Open the three screens in separate browser tabs or windows. Every change made in one is reflected in the others instantly (cross-tab sync).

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
| **Live store** | `VITE_FIREBASE_*` variables set at build time (see `.env.example`) | Google Firebase / Firestore. Every device signs in once with the store account, then all registers, admin consoles and customer displays share the same data in real time, with offline queueing. A brand-new database opens the **setup wizard** (`/setup`) to create the store, tax settings, registers and the owner account. |

Deploying a live store is a one-time, 45-minute process described step by step in **[docs/GO-LIVE-GUIDE.md](docs/GO-LIVE-GUIDE.md)**: create the Firebase project, enable Email/Password auth, paste `firestore.rules`, add the variables to a separate Netlify site, run the wizard, import the catalog, connect the devices.

Data layout in Firestore: `stores/{storeId}/{collection}/{id}` for every record (products, customers, transactions, shifts, stock movements, activity log, …) and `stores/{storeId}/meta/settings` for the store settings. The client can export the whole database as JSON at any time.

## Tech

Vite · React 18 · TypeScript · Tailwind CSS · Zustand + Immer · Recharts · Lucide icons · date-fns
