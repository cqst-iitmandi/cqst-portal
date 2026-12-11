# CQST Portal Android app

A minimal WebView shell around `http://172.18.72.31:3000`. It exists because the centre keeps the
portal on plain HTTP, so Chrome cannot offer a real PWA install; the APK installs the same portal
over HTTP without an app store.

## Build

On the server (Android SDK packages are already installed):

```bash
sudo bash /opt/cqst-mobile/src/mobile/android/build-apk.sh \
  /opt/cqst-mobile/src/mobile/android /opt/cqst-mobile/CQST_Portal.apk
```

The script also copies the APK to
`/opt/cqst-services/cqst-portal/public/downloads/CQST_Portal.apk`, which is served at
`/downloads/CQST_Portal.apk`.

The signing key is created once at `/opt/cqst-mobile/cqst.keystore` (root 0600). **Keep it**: Android
refuses an update signed with a different key. The keystore password is in
`/opt/cqst-mobile/keystore.pass`.

## What the app does

- Loads only the portal origin; all other links open in the system browser.
- Enables JavaScript, DOM storage and file uploads for forms.
- Handles the Android back button inside the WebView.
- Declares cleartext traffic, required for the campus HTTP address.
- No background services, camera, location or contacts permissions.

A new build is needed only for URL, icon, permission or WebView behaviour changes; content updates
ship with the portal itself.

## Updating

1. Change `MainActivity.java` or the manifest.
2. Bump `android:versionCode` (and `versionName`) in `AndroidManifest.xml`.
3. Rebuild with the same keystore; copy the APK to the host and let users download it from
   `/install`.
