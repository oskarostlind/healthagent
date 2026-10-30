#!/usr/bin/env python3
"""
Distributionssignering för CI via App Store Connect API — utan filer i repot och utan manuella steg.

1. Hämtar sparat certifikat (krypterad .p12 på grenen `ci-signing`, nyckel härledd ur ASC_KEY_P8).
   Saknas det eller är det återkallat/utgånget skapas ett nytt Apple Distribution-certifikat via API:t.
2. Skapar en färsk App Store-profil för bundle-id:t (den gamla med samma namn tas bort först),
   så att profilen alltid har appens aktuella capabilities.
3. Skriver ut värden som workflowet läser: P12_PATH, P12_PASS, PROFILE_PATH, PROFILE_NAME.

Miljö: ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH, ASC_KEY_P8, BUNDLE_ID, OUT_DIR, SIGNING_DIR
(SIGNING_DIR = klon av grenen ci-signing, eller tom mapp).
"""
import base64
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

import jwt  # PyJWT

API = "https://api.appstoreconnect.apple.com/v1"
KEY_ID = os.environ["ASC_KEY_ID"]
ISSUER = os.environ["ASC_ISSUER_ID"]
KEY = open(os.environ["ASC_KEY_PATH"]).read()
BUNDLE_ID = os.environ.get("BUNDLE_ID", "se.oskarostlind.healthagent")
OUT = os.environ["OUT_DIR"]
SIGNING_DIR = os.environ["SIGNING_DIR"]
PROFILE_NAME = "Healthagent CI App Store"
# Lösenordet för den krypterade blobben härleds ur API-nyckeln (som bara finns som GitHub-secret).
SECRET = hashlib.sha256(("healthagent-ci-signing:" + os.environ["ASC_KEY_P8"].strip()).encode()).hexdigest()
P12_PASS = SECRET[:32]


def log(msg):
    print(f"[signing] {msg}", flush=True)


def token():
    now = int(time.time())
    return jwt.encode(
        {"iss": ISSUER, "iat": now, "exp": now + 1100, "aud": "appstoreconnect-v1"},
        KEY,
        algorithm="ES256",
        headers={"kid": KEY_ID, "typ": "JWT"},
    )


def api(method, path, body=None):
    req = urllib.request.Request(
        API + path,
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": f"Bearer {token()}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, {"raw": raw.decode(errors="replace")}


def run(*cmd, **kw):
    return subprocess.run(cmd, check=True, capture_output=True, text=True, **kw)


def load_saved():
    blob = os.path.join(SIGNING_DIR, "signing.enc")
    if not os.path.exists(blob):
        log("inget sparat certifikat")
        return None
    try:
        out = os.path.join(OUT, "saved.tar")
        run("openssl", "enc", "-d", "-aes-256-cbc", "-pbkdf2", "-iter", "200000", "-in", blob, "-out", out, "-pass", f"pass:{SECRET}")
        run("tar", "-xf", out, "-C", OUT)
        meta = json.load(open(os.path.join(OUT, "meta.json")))
        log(f"sparat certifikat {meta['cert_id']}")
        return meta
    except Exception as e:  # nyckeln bytt → kan inte dekryptera
        log(f"kunde inte läsa sparat certifikat ({e})")
        return None


def cert_valid(cert_id):
    status, body = api("GET", f"/certificates/{cert_id}")
    if status != 200:
        log(f"certifikat {cert_id} finns inte längre ({status})")
        return False
    exp = body["data"]["attributes"].get("expirationDate", "")
    log(f"certifikat giltigt till {exp}")
    return exp > time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(time.time() + 7 * 86400))


def create_cert():
    key = os.path.join(OUT, "dist.key")
    csr = os.path.join(OUT, "dist.csr")
    run("openssl", "genrsa", "-out", key, "2048")
    run("openssl", "req", "-new", "-key", key, "-out", csr, "-subj", "/CN=Healthagent CI/O=Oskar Ostlind/C=SE")
    csr_b64 = open(csr).read()
    status, body = api(
        "POST",
        "/certificates",
        {"data": {"type": "certificates", "attributes": {"certificateType": "DISTRIBUTION", "csrContent": csr_b64}}},
    )
    if status not in (200, 201):
        log(f"kunde inte skapa certifikat: {status} {json.dumps(body)[:800]}")
        sys.exit(1)
    data = body["data"]
    cer = os.path.join(OUT, "dist.cer")
    open(cer, "wb").write(base64.b64decode(data["attributes"]["certificateContent"]))
    pem = os.path.join(OUT, "dist.pem")
    run("openssl", "x509", "-inform", "DER", "-in", cer, "-out", pem)
    p12 = os.path.join(OUT, "dist.p12")
    # -legacy: macOS `security import` läser inte OpenSSL 3:s standardkryptering av .p12.
    args = ["openssl", "pkcs12", "-export", "-inkey", key, "-in", pem, "-out", p12, "-passout", f"pass:{P12_PASS}", "-name", "Healthagent CI"]
    try:
        run(*args, "-legacy")
    except subprocess.CalledProcessError:
        run(*args)
    meta = {"cert_id": data["id"], "created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    json.dump(meta, open(os.path.join(OUT, "meta.json"), "w"))
    log(f"nytt certifikat {data['id']} ({data['attributes'].get('name')}, till {data['attributes'].get('expirationDate')})")
    # Spara krypterat för nästa körning.
    os.makedirs(SIGNING_DIR, exist_ok=True)
    tar = os.path.join(OUT, "new.tar")
    run("tar", "-cf", tar, "-C", OUT, "dist.p12", "meta.json")
    run("openssl", "enc", "-aes-256-cbc", "-pbkdf2", "-iter", "200000", "-salt", "-in", tar, "-out", os.path.join(SIGNING_DIR, "signing.enc"), "-pass", f"pass:{SECRET}")
    open(os.path.join(OUT, "SIGNING_CHANGED"), "w").write("1")
    return meta


def bundle_resource_id():
    """Hittar (eller skapar) bundle-id:t och ser till att HealthKit är påslaget."""
    status, body = api("GET", f"/bundleIds?filter[identifier]={BUNDLE_ID}&limit=5&include=bundleIdCapabilities")
    bid = None
    for b in body.get("data", []):
        if b["attributes"]["identifier"] == BUNDLE_ID:
            bid = b["id"]
    if not bid:
        status, body = api(
            "POST",
            "/bundleIds",
            {"data": {"type": "bundleIds", "attributes": {"identifier": BUNDLE_ID, "name": "Healthagent", "platform": "IOS"}}},
        )
        if status not in (200, 201):
            log(f"kunde inte skapa bundle-id: {status} {json.dumps(body)[:800]}")
            sys.exit(1)
        bid = body["data"]["id"]
        log(f"skapade bundle-id {BUNDLE_ID}")
    status, caps = api("GET", f"/bundleIds/{bid}/bundleIdCapabilities?limit=50")
    have = {c["attributes"].get("capabilityType") for c in caps.get("data", [])}
    log(f"capabilities: {sorted(x for x in have if x)}")
    if "APPLE_ID_AUTH" not in have:
        status, body = api(
            "POST",
            "/bundleIdCapabilities",
            {
                "data": {
                    "type": "bundleIdCapabilities",
                    "attributes": {
                        "capabilityType": "APPLE_ID_AUTH",
                        "settings": [{"key": "APPLE_ID_AUTH_APP_CONSENT", "options": [{"key": "PRIMARY_APP_CONSENT"}]}],
                    },
                    "relationships": {"bundleId": {"data": {"type": "bundleIds", "id": bid}}},
                }
            },
        )
        log(f"slog på APPLE_ID_AUTH: {status}" + ("" if status in (200, 201) else f" {json.dumps(body)[:600]}"))
    if "HEALTHKIT" not in have:
        status, body = api(
            "POST",
            "/bundleIdCapabilities",
            {
                "data": {
                    "type": "bundleIdCapabilities",
                    "attributes": {"capabilityType": "HEALTHKIT"},
                    "relationships": {"bundleId": {"data": {"type": "bundleIds", "id": bid}}},
                }
            },
        )
        log(f"slog på HEALTHKIT: {status}" + ("" if status in (200, 201) else f" {json.dumps(body)[:600]}"))
    return bid


def fresh_profile(cert_id):
    status, body = api("GET", f"/profiles?filter[name]={urllib.request.quote(PROFILE_NAME)}&limit=20")
    for p in body.get("data", []):
        api("DELETE", f"/profiles/{p['id']}")
        log(f"tog bort gammal profil {p['id']}")
    status, body = api(
        "POST",
        "/profiles",
        {
            "data": {
                "type": "profiles",
                "attributes": {"name": PROFILE_NAME, "profileType": "IOS_APP_STORE"},
                "relationships": {
                    "bundleId": {"data": {"type": "bundleIds", "id": bundle_resource_id()}},
                    "certificates": {"data": [{"type": "certificates", "id": cert_id}]},
                },
            }
        },
    )
    if status not in (200, 201):
        log(f"kunde inte skapa profil: {status} {json.dumps(body)[:800]}")
        sys.exit(1)
    attrs = body["data"]["attributes"]
    path = os.path.join(OUT, f"{attrs['uuid']}.mobileprovision")
    open(path, "wb").write(base64.b64decode(attrs["profileContent"]))
    log(f"profil {attrs['uuid']} skapad")
    return path, attrs["uuid"]


def revoke_orphans():
    """Återkallar certifikat som skapats av en körning som dog innan nyckeln sparades (REVOKE_CERTS=id,id)."""
    for cid in filter(None, os.environ.get("REVOKE_CERTS", "").split(",")):
        status, _ = api("DELETE", f"/certificates/{cid.strip()}")
        log(f"återkallade föräldralöst certifikat {cid}: {status}")


def main():
    os.makedirs(OUT, exist_ok=True)
    revoke_orphans()
    meta = load_saved()
    if not meta or not cert_valid(meta["cert_id"]):
        meta = create_cert()
    profile_path, uuid = fresh_profile(meta["cert_id"])
    print(f"::add-mask::{P12_PASS}")
    values = {
        "P12_PATH": os.path.join(OUT, "dist.p12"),
        "P12_PASS": P12_PASS,
        "PROFILE_PATH": profile_path,
        "PROFILE_UUID": uuid,
        "PROFILE_NAME": PROFILE_NAME,
    }
    # env-filen läses av samma steg (shell), GITHUB_ENV av kommande steg.
    targets = [os.path.join(OUT, "env")] + ([os.environ["GITHUB_ENV"]] if os.environ.get("GITHUB_ENV") else [])
    for t in targets:
        with open(t, "a") as f:
            for k, v in values.items():
                f.write(f"{k}={v}\n" if t != targets[0] else f"{k}='{v}'\n")


if __name__ == "__main__":
    main()
