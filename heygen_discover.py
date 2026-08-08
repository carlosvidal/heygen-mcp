#!/usr/bin/env python3
"""
HeyGen - descubrimiento (ronda 2): dump completo de avatares + previews de voces candidatas.
No genera video, no gasta saldo.

Uso:
  export HEYGEN_API_KEY="tu_key_aqui"
  python3 heygen_discover2.py
"""
import json, os, sys, urllib.request

API_KEY = os.environ.get("HEYGEN_API_KEY")
if not API_KEY:
    print("ERROR: exporta primero tu key ->  export HEYGEN_API_KEY='sk_V2_...'")
    sys.exit(1)

def get(url):
    req = urllib.request.Request(url, headers={"X-Api-Key": API_KEY, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)

print("== Descargando lista COMPLETA de avatares ==")
avatars = get("https://api.heygen.com/v2/avatars")
all_avatars = avatars.get("data", {}).get("avatars", [])
with open("avatars_full.json", "w") as f:
    json.dump(avatars, f, indent=2, ensure_ascii=False)
print(f"Total: {len(all_avatars)} avatares guardados en avatars_full.json")

# busqueda ampliada: substrings parciales por si el nombre exacto varia
wanted_prefixes = ["sha", "pam", "sev", "pip"]
print()
print("== Coincidencias ampliadas (sha*, pam*, sev*, pip*) ==")
matches = []
for a in all_avatars:
    name = (a.get("avatar_name") or "").lower()
    if any(p in name for p in wanted_prefixes):
        matches.append(a)
        print(f"- {a.get('avatar_name')}  ->  avatar_id: {a.get('avatar_id')}  (gender: {a.get('gender')})  preview: {a.get('preview_image_url')}")
if not matches:
    print("Sin coincidencias incluso con busqueda ampliada.")

print()
print("== Voces en espanol - grupo con nombres neutros para escuchar ==")
voices = get("https://api.heygen.com/v2/voices")
all_voices = voices.get("data", {}).get("voices", [])
es_voices = [v for v in all_voices if "spanish" in (v.get("language") or "").lower() or (v.get("language") or "").lower() == "es"]

# candidatas: nombres sin marca regional fuerte (evitamos "Fernando Sanz" tipo España, priorizamos genericos)
neutral_candidates_names = {
    "camila vega", "diego martinez", "lucia ortega", "juan carlos",
    "narrator mateo", "daniela", "mateo placido", "amelia", "agustin", "mauricio"
}
shortlist = [v for v in es_voices if (v.get("name") or "").lower().split(" - ")[0].strip() in neutral_candidates_names]
if not shortlist:
    shortlist = es_voices[:10]

for v in shortlist:
    print(f"- {v.get('name')}  |  voice_id: {v.get('voice_id')}  |  gender: {v.get('gender')}  |  preview_audio: {v.get('preview_audio')}")

with open("voices_shortlist.json", "w") as f:
    json.dump(shortlist, f, indent=2, ensure_ascii=False)

print()
print("Listo. Revisa avatars_full.json para buscar Shaun/Pamela/Sevik a mano (Ctrl+F),")
print("y abre 2-3 de los links preview_audio de arriba en el navegador para elegir la voz.")