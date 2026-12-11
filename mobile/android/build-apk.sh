#!/usr/bin/env bash
# Build the CQST Portal Android WebView app.
#
#   bash build-apk.sh /path/to/project /path/to/output.apk
#
# Requires android-sdk, android-sdk-build-tools, android-sdk-platform-23 and a
# JDK. The signing key is created once and kept root-only; every later build
# must use the same key or Android will refuse the update.
set -euo pipefail

PROJECT=${1:-$(cd "$(dirname "$0")" && pwd)}
OUTPUT=${2:-/opt/cqst-mobile/CQST_Portal.apk}
SDK=/usr/lib/android-sdk
BT="$SDK/build-tools/29.0.3"
ANDROID_JAR="$SDK/platforms/android-23/android.jar"
D8="$BT/d8"
[ -x "$D8" ] || D8=/usr/bin/d8
DX="$SDK/build-tools/debian/dx"
[ -x "$DX" ] || DX=/usr/bin/dx

[ -f "$ANDROID_JAR" ] || { echo "missing $ANDROID_JAR" >&2; exit 1; }
[ -x "$BT/aapt" ] || { echo "missing aapt" >&2; exit 1; }

KEYDIR=/opt/cqst-mobile
KEYSTORE="$KEYDIR/cqst.keystore"
PASSFILE="$KEYDIR/keystore.pass"
install -d -m 0700 "$KEYDIR"

if [ ! -f "$PASSFILE" ]; then
  openssl rand -hex 24 > "$PASSFILE"
  chmod 0600 "$PASSFILE"
fi
PASS=$(cat "$PASSFILE")

if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -noprompt \
    -keystore "$KEYSTORE" -storepass "$PASS" -keypass "$PASS" \
    -alias cqst -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=CQST IIT Mandi, OU=Portal, O=IIT Mandi, L=Mandi, ST=Himachal Pradesh, C=IN" \
    >/dev/null 2>&1
  chmod 0600 "$KEYSTORE"
fi

BUILD=$(mktemp -d)
trap 'rm -rf "$BUILD"' EXIT
mkdir -p "$BUILD/gen" "$BUILD/obj" "$BUILD/dex"

cd "$PROJECT"
"$BT/aapt" package -f -m -J "$BUILD/gen" -M AndroidManifest.xml \
  -S "$PROJECT/res" \
  -I "$ANDROID_JAR" -F "$BUILD/unsigned.apk"

javac -source 8 -target 8 -Xlint:-options \
  -bootclasspath "$ANDROID_JAR" -classpath "$ANDROID_JAR" \
  -d "$BUILD/obj" \
  $(find src "$BUILD/gen" -name '*.java')

if [ -x "$D8" ]; then
  "$D8" --lib "$ANDROID_JAR" --min-api 23 --output "$BUILD/dex" \
    $(find "$BUILD/obj" -name '*.class')
else
  [ -x "$DX" ] || { echo "missing d8/dx" >&2; exit 1; }
  (
    cd "$BUILD/obj"
    "$DX" --dex --min-sdk-version=23 \
      --output="$BUILD/dex/classes.dex" $(find . -name '*.class')
  )
fi

(
  cd "$BUILD/dex"
  "$BT/aapt" add "$BUILD/unsigned.apk" classes.dex >/dev/null
)

"$BT/zipalign" -f 4 "$BUILD/unsigned.apk" "$BUILD/aligned.apk"
"$BT/apksigner" sign \
  --ks "$KEYSTORE" --ks-key-alias cqst \
  --ks-pass "pass:$PASS" --key-pass "pass:$PASS" \
  --out "$BUILD/CQST_Portal.apk" "$BUILD/aligned.apk"

"$BT/apksigner" verify --verbose "$BUILD/CQST_Portal.apk" | head -6

install -d -m 0755 "$(dirname "$OUTPUT")"
install -m 0644 "$BUILD/CQST_Portal.apk" "$OUTPUT"
install -m 0644 "$BUILD/CQST_Portal.apk" \
  /opt/cqst-services/cqst-portal/public/downloads/CQST_Portal.apk 2>/dev/null || true
chown root:root "$OUTPUT" 2>/dev/null || true

echo "APK: $OUTPUT"
ls -lh "$OUTPUT"
