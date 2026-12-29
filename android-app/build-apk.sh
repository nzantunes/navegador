#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
TOOLCHAIN="${ANDROID_TOOLCHAIN_DIR:-$HOME/.local/android-toolchain}"
JAVA_HOME="${JAVA_HOME:-$TOOLCHAIN/jdk}"
ANDROID_HOME="${ANDROID_HOME:-$TOOLCHAIN/sdk}"
BUILD_TOOLS="$ANDROID_HOME/build-tools/34.0.0"
ANDROID_JAR="$ANDROID_HOME/platforms/android-34/android.jar"

export PATH="$JAVA_HOME/bin:$BUILD_TOOLS:$PATH"

BUILD_DIR="$SCRIPT_DIR/build"
KEYSTORE_DIR="$SCRIPT_DIR/keystore"
KEYSTORE="$KEYSTORE_DIR/papaleguas-release.jks"
KEY_ALIAS="papaleguas"
KEY_PASS="PapaleguasApk2026!"
OUT_APK="$SCRIPT_DIR/dist/Papaleguas-Android.apk"

echo "=== [1/7] Gerando ícones Android a partir de src/icon-512.png ==="
python3 "$SCRIPT_DIR/generate-icons.py"

echo "=== [2/7] Compilando e embarcando módulos PPL WebAssembly (.ppl.wasm) no APK ==="
rm -f "$SCRIPT_DIR/assets/chat-offline.html"
ASSETS_WASM_DIR="$SCRIPT_DIR/assets/ppl-wasm"
rm -rf "$ASSETS_WASM_DIR"
mkdir -p "$ASSETS_WASM_DIR"
node -e '
const fs = require("fs");
const path = require("path");
const { compileFile, compileTarget } = require(path.join(process.argv[1], "papaleguas-lang", "compiler.js"));
const projectDir = process.argv[1];
const outAssets = process.argv[2];
const modulesDir = path.join(projectDir, "papaleguas-lang", "modules");
const activeDir = path.join(projectDir, "papaleguas-lang", "active");
const distWasmDir = path.join(projectDir, "papaleguas-lang", "dist", "wasm");

// Embarca apenas os módulos PPL WebAssembly efetivamente usados no cliente APK
const clientWasmModules = [
  "apk_engine",
  "client_guard",
  "rate_guard",
  "bm25_engine",
  "music_engine",
  "video_stream",
  "cast_engine",
  "market_engine"
];
for (const coreMod of clientWasmModules) {
  const src = path.join(modulesDir, coreMod + ".ppl");
  if (fs.existsSync(src)) {
    try {
      compileFile(src, { outDir: activeDir, name: coreMod });
    } catch (e) {
      console.warn("[PPL APK WARN]", coreMod, e.message);
    }
    try {
      compileTarget(fs.readFileSync(src, "utf8"), "wasm", { filePath: src, outDir: distWasmDir, name: coreMod });
    } catch (e) {}
  }
}

const allowedSet = new Set(clientWasmModules.map((m) => m + ".ppl.wasm"));
const copied = new Set();
for (const dir of [activeDir, distWasmDir]) {
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir)) {
    if (!allowedSet.has(f) || copied.has(f)) continue;
    fs.copyFileSync(path.join(dir, f), path.join(outAssets, f));
    copied.add(f);
  }
}
let totalBytes = 0;
for (const f of copied) totalBytes += fs.statSync(path.join(outAssets, f)).size;
console.log("PPL WASM embarcados no APK:", copied.size, "módulos (" + totalBytes + " bytes)");
' "$PROJECT_DIR" "$ASSETS_WASM_DIR"

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR/compiled_res" "$BUILD_DIR/gen" "$BUILD_DIR/classes" "$BUILD_DIR/dex" "$SCRIPT_DIR/dist" "$KEYSTORE_DIR"

echo "=== [3/7] Compilando recursos Android e assets PPL com aapt2 ==="
aapt2 compile --dir "$SCRIPT_DIR/res" -o "$BUILD_DIR/res.zip"
aapt2 link \
  -I "$ANDROID_JAR" \
  --manifest "$SCRIPT_DIR/AndroidManifest.xml" \
  -A "$SCRIPT_DIR/assets" \
  --java "$BUILD_DIR/gen" \
  --auto-add-overlay \
  -o "$BUILD_DIR/unsigned.apk" \
  "$BUILD_DIR/res.zip"

echo "=== [4/7] Compilando fontes Java ==="
JAVA_FILES=()
while IFS= read -r -d '' f; do
  JAVA_FILES+=("$f")
done < <(find "$SCRIPT_DIR/src" "$BUILD_DIR/gen" -name "*.java" -print0)

javac \
  -source 11 -target 11 \
  -encoding UTF-8 \
  -classpath "$ANDROID_JAR" \
  -d "$BUILD_DIR/classes" \
  "${JAVA_FILES[@]}"

echo "=== [5/7] Convertendo bytecode para DEX com d8 ==="
CLASS_FILES=()
while IFS= read -r -d '' f; do
  CLASS_FILES+=("$f")
done < <(find "$BUILD_DIR/classes" -name "*.class" -print0)

"$BUILD_TOOLS/d8" \
  --release \
  --min-api 24 \
  --lib "$ANDROID_JAR" \
  --output "$BUILD_DIR/dex" \
  "${CLASS_FILES[@]}"

if [ "${PPL_APK_INCLUDE_AI:-0}" = "1" ]; then
  echo "=== [5.5/7] Compilando motor nativo ARM64 NEON (libpapaleguas_ai.so) via Android NDK ==="
  NDK_CLANG=""
  for cand in "$SCRIPT_DIR"/.ndk-sdk/ndk/*/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android24-clang \
              "$ANDROID_HOME"/ndk/*/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android24-clang; do
    if [ -x "$cand" ]; then
      NDK_CLANG="$cand"
      break
    fi
  done
  if [ -n "$NDK_CLANG" ] && [ -f "$SCRIPT_DIR/jni/ppl_ai_jni.c" ]; then
    mkdir -p "$BUILD_DIR/jni_libs/lib/arm64-v8a"
    "$NDK_CLANG" -shared -fPIC -O3 -funroll-loops -fomit-frame-pointer -std=c11 -march=armv8-a -pthread -Wl,-z,max-page-size=16384 \
      -I "$PROJECT_DIR/papaleguas-lang" \
      -I "$PROJECT_DIR/niara/ppl" \
      -Wno-unused-function -Wno-unused-parameter -Wno-unused-variable \
      "$SCRIPT_DIR/jni/ppl_ai_jni.c" \
      -o "$BUILD_DIR/jni_libs/lib/arm64-v8a/libpapaleguas_ai.so" \
      -lm -llog
    ls -lh "$BUILD_DIR/jni_libs/lib/arm64-v8a/libpapaleguas_ai.so"
  else
    echo "⚠️ NDK clang não encontrado — compilando sem libpapaleguas_ai.so"
  fi
else
  echo "=== [5.5/7] APK leve (sem IA/chat embutido — PPL_APK_INCLUDE_AI=0) ==="
fi

echo "=== [6/7] Empacotando classes.dex e alinhando APK ==="
cp "$BUILD_DIR/unsigned.apk" "$BUILD_DIR/unaligned.apk"
(cd "$BUILD_DIR/dex" && zip -q -u "$BUILD_DIR/unaligned.apk" classes.dex)
if [ "${PPL_APK_INCLUDE_AI:-0}" = "1" ]; then
  if [ -f "$BUILD_DIR/jni_libs/lib/arm64-v8a/libpapaleguas_ai.so" ]; then
    (cd "$BUILD_DIR/jni_libs" && zip -q -u "$BUILD_DIR/unaligned.apk" lib/arm64-v8a/libpapaleguas_ai.so)
  fi
  BUNDLED_MODEL_SRC="${PPL_APK_BUNDLED_MODEL:-$PROJECT_DIR/papaleguas/data/models/papaleguas-lite-0.5b.pplmodel}"
  if [ -f "$BUNDLED_MODEL_SRC" ]; then
    echo "Embarcando modelo IA completo no APK (sem compressão para carga rápida): $(basename "$BUNDLED_MODEL_SRC")"
    mkdir -p "$BUILD_DIR/bundled_model/assets/models"
    ln -sf "$BUNDLED_MODEL_SRC" "$BUILD_DIR/bundled_model/assets/models/papaleguas.pplmodel"
    (cd "$BUILD_DIR/bundled_model" && zip -q -0 -u "$BUILD_DIR/unaligned.apk" assets/models/papaleguas.pplmodel)
  fi
fi
"$BUILD_TOOLS/zipalign" -f -p 4 "$BUILD_DIR/unaligned.apk" "$BUILD_DIR/aligned.apk"

echo "=== [7/7] Assinando APK (v1 + v2 + v3) com apksigner ==="
if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" \
    -alias "$KEY_ALIAS" \
    -keyalg RSA \
    -keysize 2048 \
    -validity 10000 \
    -storepass "$KEY_PASS" \
    -keypass "$KEY_PASS" \
    -dname "CN=Papaleguas Browser, OU=Mobile, O=Papaleguas, L=Sao Paulo, ST=SP, C=BR"
fi

"$BUILD_TOOLS/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias "$KEY_ALIAS" \
  --ks-pass "pass:$KEY_PASS" \
  --key-pass "pass:$KEY_PASS" \
  --v1-signing-enabled true \
  --v2-signing-enabled true \
  --v3-signing-enabled true \
  --out "$OUT_APK" \
  "$BUILD_DIR/aligned.apk"

"$BUILD_TOOLS/apksigner" verify --verbose "$OUT_APK"

echo ""
echo "✅ APK PRONTO E ASSINADO:"
ls -lh "$OUT_APK"
