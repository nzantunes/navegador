#!/usr/bin/env python3
"""
Worker persistente de reconhecimento de voz local (100% gratuito, offline, sem chave de API)
para Papaléguas (BaixaTube, Filmes, Música/IA DJ e Navegador).
Recebe requisições JSON por linha em stdin e responde JSON por linha em stdout.
"""
import json
import os
import sys
import threading

MODEL_NAME = os.environ.get("PPL_STT_MODEL", "base")
COMPUTE_TYPE = os.environ.get("PPL_STT_COMPUTE", "int8")
IDLE_TIMEOUT_SEC = int(os.environ.get("PPL_STT_IDLE_SEC", "1200"))

CONTEXT_PROMPTS = {
    "baixatube": "Pesquisa de vídeo no BaixaTube e YouTube: notícias hoje, futebol, música, podcast, canal, ao vivo.",
    "filmes": "Pesquisa de filme online dublado em HD: ação, comédia, terror, suspense, ficção científica, animação, romance.",
    "musica": "Pesquisa de música, cantor, cantora, banda ou pedido para o DJ Papaléguas: sertanejo, funk, pagode, gospel, rock, pop, eletrônica.",
    "navegador": "Comando de voz ou pesquisa na internet no navegador Papaléguas: abrir youtube, tocar música, filmes online, pesquisar."
}

def main():
    try:
        from faster_whisper import WhisperModel
    except Exception as e:
        sys.stdout.write(json.dumps({"ready": False, "error": f"faster_whisper indisponível: {e}"}) + "\n")
        sys.stdout.flush()
        sys.exit(1)

    try:
        model = WhisperModel(MODEL_NAME, device="cpu", compute_type=COMPUTE_TYPE, cpu_threads=4)
    except Exception as e:
        sys.stdout.write(json.dumps({"ready": False, "error": f"Falha ao carregar modelo {MODEL_NAME}: {e}"}) + "\n")
        sys.stdout.flush()
        sys.exit(1)

    sys.stdout.write(json.dumps({"ready": True, "model": MODEL_NAME}) + "\n")
    sys.stdout.flush()

    idle_timer = [None]

    def schedule_idle_exit():
        if idle_timer[0] is not None:
            idle_timer[0].cancel()
        if IDLE_TIMEOUT_SEC > 0:
            t = threading.Timer(IDLE_TIMEOUT_SEC, lambda: os._exit(0))
            t.daemon = True
            t.start()
            idle_timer[0] = t

    schedule_idle_exit()

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        schedule_idle_exit()
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            audio_path = req.get("path", "")
            ctx = str(req.get("context", "navegador") or "navegador").lower()
            prompt = CONTEXT_PROMPTS.get(ctx, CONTEXT_PROMPTS["navegador"])
            if not audio_path or not os.path.exists(audio_path):
                raise FileNotFoundError("Arquivo de áudio temporário não encontrado.")

            segments, _info = model.transcribe(
                audio_path,
                language="pt",
                beam_size=1,
                best_of=1,
                temperature=0.0,
                vad_filter=True,
                vad_parameters={"min_silence_duration_ms": 350},
                condition_on_previous_text=False,
                initial_prompt=prompt,
            )
            text = " ".join((seg.text or "").strip() for seg in segments).strip()
            # Remove artefatos comuns de silêncio/pontuação solta
            cleaned = text.strip(" \t\r\n.,!?;:\"'“”")
            if cleaned.lower() in ("obrigado", "obrigado.", "obrigada", "legendas pela comunidade amara.org", "amara.org"):
                cleaned = ""
            sys.stdout.write(json.dumps({"id": req_id, "ok": True, "text": cleaned}, ensure_ascii=False) + "\n")
            sys.stdout.flush()
        except Exception as e:
            sys.stdout.write(json.dumps({"id": req_id, "ok": False, "error": str(e)}, ensure_ascii=False) + "\n")
            sys.stdout.flush()

if __name__ == "__main__":
    main()
