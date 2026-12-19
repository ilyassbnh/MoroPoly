// ============================================================================
// Dar El Mal — Monetization & Store Configuration (AdMob + Google Play Billing)
// ============================================================================
// IMPORTANT:
// 1. Keep `testingMode: true` during development & Play Console Closed Testing
//    so AdMob serves official Google Test Ads (prevents account suspension).
// 2. Before releasing to Google Play Production:
//    - Replace the `admob.android.*` IDs below with your real AdMob IDs.
//    - Also update `android/app/src/main/AndroidManifest.xml` with your real
//      AdMob App ID (`com.google.android.gms.ads.APPLICATION_ID`).
//    - Create the one-time in-app product `darelmal_remove_ads` in Google Play Console.
//    - Flip `testingMode: false`.
window.DARELMAL_MONETIZATION_CONFIG = {
  testingMode: true,
  testingDevices: ['B4BA681E3C6D4A1BAF87A533B72FADB6'],
  admob: {
    android: {
      // Official Google AdMob Android Test IDs (replace with your real IDs for Production)
      appId: 'ca-app-pub-3940256099942544~3347511713',
      bannerId: 'ca-app-pub-3940256099942544/6300978111',
      interstitialId: 'ca-app-pub-3940256099942544/1033173712',
      rewardedId: 'ca-app-pub-3940256099942544/5224354917'
    },
    ios: {
      // Official Google AdMob iOS Test IDs
      appId: 'ca-app-pub-3940256099942544~1458002511',
      bannerId: 'ca-app-pub-3940256099942544/2934735716',
      interstitialId: 'ca-app-pub-3940256099942544/4411468910',
      rewardedId: 'ca-app-pub-3940256099942544/1712485313'
    }
  },
  billing: {
    removeAdsProductId: 'darelmal_remove_ads',
    displayPriceFallback: '$2.99'
  },
  rules: {
    // Minimum 3 minutes between interstitials; shown ONLY on match end / lobby return
    interstitialCooldownMs: 180000,
    // Rewarded video perks (strictly optional, max 1 use each per match per player)
    debtRescueBonusCash: 150,
    maxDebtRescueAdsPerMatch: 1,
    maxJailEscapeAdsPerMatch: 1
  }
};
