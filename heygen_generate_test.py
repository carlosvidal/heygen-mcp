#!/usr/bin/env python3
"""
HeyGen - genera el video de PRUEBA (esto SI gasta saldo, ~$0.50-0.75 con avatar estandar).

Uso:
  export HEYGEN_API_KEY="tu_key_aqui"
  python3 heygen_generate_test.py
"""
import json, os, sys, time, urllib.request

API_KEY = os.environ.get("HEYGEN_API_KEY")
if not API_KEY:
    print("ERROR: exporta primero tu key ->  export HEYGEN_API_KEY='sk_V2_...'")
    sys.exit(1)

# ---- Cambia estos 3 valores si quieres otro avatar / voz / guion ----
AVATAR_ID = "Shawn_Business_Front_public"
VOICE_ID = "747e5085c2ed4546bd79934c440d8854"  # Diego Martinez (neutro)
SCRIPT_TEXT = (
    "¿Sabías que la mayoría de los compradores online agrega productos al carrito "
    "y se va sin pagar? No es una venta perdida, es una oportunidad. Simplifica tu "
    "checkout: permite comprar como invitado, muestra el costo de envío desde el "
    "inicio, y que funcione perfecto en el celular. Agrega los medios de pago con "
    "sus logos y reseñas reales, eso genera confianza. En MiTienda, el proceso de "
    "pago está diseñado para reducir esa fricción. Lee la guía completa en el link "
    "de esta historia."
)
# -----------------------------------------------------------------

def post(url, body):
    data = json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method="POST", headers={
        "X-Api-Key": API_KEY, "Content-Type": "application/json", "Accept": "application/json"
    })
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)

def get(url):
    req = urllib.request.Request(url, headers={"X-Api-Key": API_KEY, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)

print(f"Palabras en el guion: {len(SCRIPT_TEXT.split())} (~{len(SCRIPT_TEXT.split())/2.5:.0f} seg aprox)")
print("== Generando video (esto llama a la API y empieza a gastar saldo) ==")

body = {
    "video_inputs": [{
        "character": {"type": "avatar", "avatar_id": AVATAR_ID, "avatar_style": "normal"},
        "voice": {"type": "text", "input_text": SCRIPT_TEXT, "voice_id": VOICE_ID}
    }],
    "dimension": {"width": 720, "height": 1280}
}

try:
    resp = post("https://api.heygen.com/v2/video/generate", body)
except urllib.error.HTTPError as e:
    print(f"ERROR HTTP {e.code}: {e.read().decode()}")
    sys.exit(1)

video_id = resp.get("data", {}).get("video_id")
if not video_id:
    print("No se recibio video_id. Respuesta completa:")
    print(json.dumps(resp, indent=2, ensure_ascii=False))
    sys.exit(1)

print(f"video_id: {video_id}")
print("Esperando a que termine de renderizar (puede tardar 30seg - 3min)...")

status_url = f"https://api.heygen.com/v1/video_status.get?video_id={video_id}"
video_url = None
for i in range(60):
    time.sleep(5)
    st = get(status_url)
    data = st.get("data", {})
    status = data.get("status")
    print(f"  [{i*5}s] status: {status}")
    if status == "completed":
        video_url = data.get("video_url")
        break
    if status == "failed":
        print("FALLO la generacion:", json.dumps(data, indent=2, ensure_ascii=False))
        sys.exit(1)

if not video_url:
    print("Se agoto el tiempo de espera. Vuelve a consultar mas tarde con este video_id:", video_id)
    sys.exit(1)

print()
print(f"LISTO. URL del video: {video_url}")

local_path = "mitienda_video_prueba.mp4"
urllib.request.urlretrieve(video_url, local_path)
print(f"Descargado en: {os.path.abspath(local_path)}")
print("Abrelo con QuickTime / Finder para verlo.")