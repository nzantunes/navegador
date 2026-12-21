/*
 * Papaléguas AI — Ponte JNI C11 (ARM64 NEON) para o APK Android
 * Inclui diretamente o motor oficial niara/ppl/ppl-ai-engine.h (KV-Cache FP16 + Q8_0/Q8_4/Q4_0 + SpecDec + QuantumLM)
 * Retorna bytes UTF-8 brutos no streaming para evitar qualquer crash do Modified UTF-8 do JNI em emojis/BPE parcial!
 */
#include <jni.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
#include "../../niara/ppl/ppl-ai-engine.h"

static jbyteArray ppl_cstr_to_jbytes(JNIEnv* env, const char* s) {
  if (!s) s = "";
  jsize len = (jsize)strlen(s);
  jbyteArray arr = (*env)->NewByteArray(env, len);
  if (arr && len > 0) {
    (*env)->SetByteArrayRegion(env, arr, 0, len, (const jbyte*)s);
  }
  return arr;
}

JNIEXPORT jboolean JNICALL
Java_app_papaleguas_browser_LocalAiEngine_nativeLoadModel(JNIEnv* env, jclass cls, jstring jpath) {
  (void)cls;
  if (!jpath) return JNI_FALSE;
  const char* path = (*env)->GetStringUTFChars(env, jpath, NULL);
  if (!path) return JNI_FALSE;
  bool ok = ppl_ai_load_model(path);
  if (ok) {
    ppl_ai_set_profile("turbo");
  }
  (*env)->ReleaseStringUTFChars(env, jpath, path);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL
Java_app_papaleguas_browser_LocalAiEngine_nativeUnloadModel(JNIEnv* env, jclass cls) {
  (void)env; (void)cls;
  ppl_ai_unload_model();
}

JNIEXPORT jboolean JNICALL
Java_app_papaleguas_browser_LocalAiEngine_nativeIsReady(JNIEnv* env, jclass cls) {
  (void)env; (void)cls;
  return ppl_ai_is_loaded() ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jbyteArray JNICALL
Java_app_papaleguas_browser_LocalAiEngine_nativeGetModelInfoBytes(JNIEnv* env, jclass cls) {
  (void)cls;
  return ppl_cstr_to_jbytes(env, ppl_ai_model_info());
}

JNIEXPORT jbyteArray JNICALL
Java_app_papaleguas_browser_LocalAiEngine_nativeSetProfileBytes(JNIEnv* env, jclass cls, jstring jmode) {
  (void)cls;
  const char* mode = jmode ? (*env)->GetStringUTFChars(env, jmode, NULL) : "balanced";
  const char* res = ppl_ai_set_profile(mode ? mode : "balanced");
  if (jmode && mode) (*env)->ReleaseStringUTFChars(env, jmode, mode);
  return ppl_cstr_to_jbytes(env, res);
}

JNIEXPORT jboolean JNICALL
Java_app_papaleguas_browser_LocalAiEngine_nativeStreamStart(
    JNIEnv* env, jclass cls, jbyteArray jpromptBytes, jlong maxTokens, jdouble temperature, jdouble topP) {
  (void)cls;
  if (!jpromptBytes) return JNI_FALSE;
  jsize len = (*env)->GetArrayLength(env, jpromptBytes);
  char* buf = (char*)malloc((size_t)len + 1);
  if (!buf) return JNI_FALSE;
  if (len > 0) {
    (*env)->GetByteArrayRegion(env, jpromptBytes, 0, len, (jbyte*)buf);
  }
  buf[len] = '\0';
  bool ok = ppl_ai_gen_start(buf, (uint64_t)(maxTokens > 0 ? maxTokens : 160), (double)temperature, (double)topP);
  free(buf);
  return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jbyteArray JNICALL
Java_app_papaleguas_browser_LocalAiEngine_nativeStreamNextBytes(JNIEnv* env, jclass cls) {
  (void)cls;
  const char* tok = ppl_ai_gen_next();
  return ppl_cstr_to_jbytes(env, tok);
}

JNIEXPORT jdouble JNICALL
Java_app_papaleguas_browser_LocalAiEngine_nativeLastSpeedTps(JNIEnv* env, jclass cls) {
  (void)env; (void)cls;
  return (jdouble)ppl_ai_last_tps();
}

JNIEXPORT void JNICALL
Java_app_papaleguas_browser_LocalAiEngine_nativeSetSampling(
    JNIEnv* env, jclass cls, jdouble repeatPenalty, jdouble freqPenalty, jdouble presencePenalty, jdouble minP, jlong topK) {
  (void)env; (void)cls;
  ppl_ai_set_sampling((double)repeatPenalty, (double)freqPenalty, (double)presencePenalty, (double)minP, (uint64_t)(topK > 0 ? topK : 40));
}
