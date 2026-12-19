# Google Play Store, AdMob, Payouts & Social Media Launch Guide — دار المال (Dar El Mal)

Everything in this repository is wired and ready to build your signed Android App Bundle (`.aab`) for Google Play.

---

## 1. Local Android Build (Android Studio)

1. **Install Android Studio** (includes JDK 17+ and Android SDK).
2. **Sync the offline mobile build & Android project** (whenever you edit `index.html`):
   ```bash
   cd mobile
   npm install
   npm run sync
   npm run android:open
   ```
   - `npm run build:web` compiles an offline `tailwind-offline.css` (removing the Tailwind CDN dependency) and bundles `index.html`, `monetization-config.js`, `manifest.json`, `privacy.html`, `sw.js`, and `icons/` into `mobile/www/`.
3. **Test on a real Android phone or emulator** using Android Studio (`Run ▶`). Verify that Google Test Ads load cleanly on:
   - Setup/Lobby bottom banner
   - Optional Rewarded Ad buttons (`+150 د.م` Debt Rescue & Free Jail Escape)
   - Post-match Interstitial (after closing the Winner dialog)
4. **Build the signed release `.aab`**:
   - In Android Studio: **Build → Generate Signed Bundle / APK → Android App Bundle (`.aab`)**.
   - Create and **back up your keystore (`.jks`) + password** in a safe place (losing it prevents future updates to the same app!).

---

## 2. Switch From Test Ads to Live AdMob Ads (Before Production)

1. Create an account at [admob.google.com](https://admob.google.com), register **Dar El Mal (Android)**, and create 3 Ad Units:
   - **Banner** (Lobby only)
   - **Interstitial** (Post-match only, 3-minute cooldown built in)
   - **Rewarded** (Optional Debt Rescue `+150 د.م` & Free Jail Exit)
2. Replace the test IDs in **two places**:
   - [monetization-config.js](../monetization-config.js): update `admob.android.appId`, `bannerId`, `interstitialId`, `rewardedId`, and set `testingMode: false`.
   - `mobile/android/app/src/main/AndroidManifest.xml`: replace the `com.google.android.gms.ads.APPLICATION_ID` test value with your real AdMob App ID.
3. Also update `mobile/capacitor.config.json` → `"initializeForTesting": false`.
4. Run `npm --prefix mobile run sync` before building the production `.aab`.

---

## 3. Enable "Remove Ads" In-App Purchase & Get Paid

### Google Play Billing (`darelmal_remove_ads`)
1. In **Google Play Console → Monetize → Products → In-app products**, create a **One-time product**:
   - **Product ID:** `darelmal_remove_ads` (must match `monetization-config.js`)
   - **Price:** e.g., `29 MAD` / `$2.99`
   - **Status:** Active
2. The Settings modal (`⚙️ → Store & Privacy`) is already wired to purchase and restore `darelmal_remove_ads` via `cordova-plugin-purchase`.

### Getting Paid (AdMob + Google Play Merchant)
1. **AdMob Payouts:**
   - In AdMob → **Payments → Payments info**, add your bank account (RIB / IBAN / SWIFT for wire transfer).
   - Complete **Identity Verification**, **Address PIN verification**, and submit your **Tax Info** (Form **W-8BEN** if outside the US to minimize tax withholding).
   - Payouts trigger automatically each month once balance ≥ `$100` (or `€70`).
2. **Play Console Merchant Payouts:**
   - In Play Console → **Setup → Payments profile**, link your merchant bank account to receive 85% of "Remove Ads" IAP revenue (Google takes 15% on the first `$1M/year`).

---

## 4. Google Play Console Store Listing & Compliance

- **App Icon (512×512):** `icons/icon-512.png`
- **Feature Graphic (1024×500):** `store-assets/feature-graphic-1024x500.png`
- **Privacy Policy URL:** `https://moropoly-3d.vercel.app/privacy.html` *(edit the placeholder email `support@darelmal.app` in [privacy.html](../privacy.html) to your real support email first!)*
- **Data Safety Form:** Declare `Device or other IDs` (Advertising ID via AdMob), `Purchase history` (Google Play Billing), and `Messages / In-app chat` (temporary online room chat, not stored permanently).
- **Ads Declaration:** Select **"Yes, my app contains ads"**.
- **Closed Testing (New Personal Accounts):** Upload `.aab` to **Closed Testing**, invite at least **12 testers** (friends/family Android emails) to opt in and keep it installed for **14 consecutive days**, then apply for Production access.

---

## 5. Social Media Launch Playbook (TikTok / Reels / YouTube Shorts / Facebook)

1. **Record 3 vertical (9:16) 15–30s gameplay hooks:**
   - *Hook 1 (Visual Wow):* Toggle 2D → 3D view, roll the floating 3D dice, zoom into Marrakech / Casablanca with Al-Boraq trains (`"Moroccan Monopoly in 3D?! 🇲🇦🎲"`).
   - *Hook 2 (Drama):* Tornado card destroying an opponent's hotel or surviving bankruptcy with a trade slider counter-offer.
   - *Hook 3 (Multiplayer Viral Loop):* Show creating a Private Room code and playing live with friends (`"Tag the friend who always goes bankrupt first 😭"`).
2. **Caption & CTA:** Link both Google Play (Android) and `https://moropoly-3d.vercel.app` (instant play for iOS/PC friends), post in **Darija/Arabic** + **French/English** hashtags (`#دار_المال #المغرب #ألعاب_مغربية #MoroccanGame #BoardGame`).
