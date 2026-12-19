import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mobileDir = path.resolve(__dirname, '..');
const manifestPath = path.join(mobileDir, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');

// 1. Ensure Google AdMob APPLICATION_ID meta-data is present in AndroidManifest.xml
if (fs.existsSync(manifestPath)) {
  const TEST_ADMOB_APP_ID = 'ca-app-pub-3940256099942544~3347511713';
  let xml = fs.readFileSync(manifestPath, 'utf8');
  if (!xml.includes('com.google.android.gms.ads.APPLICATION_ID')) {
    const metaTag =
      '\n        <!-- Google AdMob App ID (replace test ID with your real AdMob App ID for production) -->\n' +
      '        <meta-data\n' +
      '            android:name="com.google.android.gms.ads.APPLICATION_ID"\n' +
      `            android:value="${TEST_ADMOB_APP_ID}" />\n`;
    xml = xml.replace('</application>', `${metaTag}    </application>`);
    fs.writeFileSync(manifestPath, xml, 'utf8');
    console.log('[patch-android] Added AdMob APPLICATION_ID meta-data to AndroidManifest.xml');
  }
}

// 2. Patch deprecated `proguard-android.txt` -> `proguard-android-optimize.txt` for AGP 9 / JDK 25 compatibility
const gradleTargets = [
  path.join(mobileDir, 'android', 'app', 'build.gradle'),
  path.join(mobileDir, 'node_modules', '@capacitor', 'android', 'capacitor', 'build.gradle'),
  path.join(mobileDir, 'node_modules', '@capacitor-community', 'admob', 'android', 'build.gradle')
];
for (const file of gradleTargets) {
  if (!fs.existsSync(file)) continue;
  let src = fs.readFileSync(file, 'utf8');
  let changed = false;
  if (src.includes('proguard-android.txt')) {
    src = src.replaceAll('proguard-android.txt', 'proguard-android-optimize.txt');
    changed = true;
  }
  // AGP 9 ships built-in Kotlin support; remove duplicate kotlin-android plugin & legacy kotlinOptions block
  if (file.includes('admob') && src.includes("apply plugin: 'kotlin-android'")) {
    src = src.replace("apply plugin: 'kotlin-android'", "// Built-in Kotlin in AGP 9");
    src = src.replace(/kotlinOptions\s*\{[^}]*\}/m, "// Built-in Kotlin jvmTarget managed by AGP 9");
    changed = true;
  }
  if (changed) {
    fs.writeFileSync(file, src, 'utf8');
    console.log('[patch-android] Patched AGP 9 compatibility in', path.relative(mobileDir, file));
  }
}
