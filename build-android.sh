#!/usr/bin/env bash
set -euo pipefail

project=$(cd "$(dirname "$0")" && pwd)
sdk=${ANDROID_HOME:?Imposta ANDROID_HOME alla cartella dell’SDK Android}
tools=${ANDROID_BUILD_TOOLS:-"$sdk/build-tools/35.0.0"}
platform=${ANDROID_PLATFORM_JAR:-"$sdk/platforms/android-35/android.jar"}
work=${EDITOR_BUILD_DIR:-"$project/build"}
output=${1:-"$project/build/Editor-Mod-Android.apk"}
keystore=${EDITOR_KEYSTORE:-"$work/editor-test.jks"}

mkdir -p "$work/classes" "$work/dex"
"$tools/aapt2" compile --dir "$project/android/res" -o "$work/resources.zip"
"$tools/aapt2" link -I "$platform" --manifest "$project/android/AndroidManifest.xml" \
  -A "$project/web" -o "$work/base.apk" "$work/resources.zip"

if [[ -n ${EDITOR_ECJ_JAR:-} ]]; then
  java -jar "$EDITOR_ECJ_JAR" -nowarn -8 -proc:none -bootclasspath "$platform:$tools/core-lambda-stubs.jar" \
    -d "$work/classes" "$project/android/MainActivity.java"
else
  javac -source 8 -target 8 -encoding UTF-8 -bootclasspath "$platform:$tools/core-lambda-stubs.jar" \
    -d "$work/classes" "$project/android/MainActivity.java"
fi

mapfile -d '' classes < <(find "$work/classes" -name '*.class' -print0)
"$tools/d8" --min-api 24 --lib "$platform" --output "$work/dex" "${classes[@]}"
zip -q -j "$work/base.apk" "$work/dex/classes.dex"
"$tools/zipalign" -f -p 4 "$work/base.apk" "$work/aligned.apk"

if [[ ! -f "$keystore" ]]; then
  keytool -genkeypair -keystore "$keystore" -storepass android -keypass android \
    -alias editor-test -keyalg RSA -keysize 2048 -validity 3650 -dname "CN=Editor Mod Test" > /dev/null
fi
"$tools/apksigner" sign --ks "$keystore" --ks-pass pass:android --ks-key-alias editor-test \
  --v4-signing-enabled false --out "$output" "$work/aligned.apk"
"$tools/apksigner" verify "$output"
