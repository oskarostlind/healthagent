#!/usr/bin/env python3
"""
Fyller i App Store-uppgifterna för Healthagent via App Store Connect API (körs i CI där API-nyckeln finns).
Idempotent: kan köras om. Det som API:t inte stöder (integritetsetikett, åldersgräns, tillgänglighet,
själva inskickningen) görs i App Store Connect.

Miljö: ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH, BUNDLE_ID
Argument: asc_store.py <metadata.json> <skärmdumpsmapp>
"""
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

import jwt

API = "https://api.appstoreconnect.apple.com"
KEY_ID = os.environ["ASC_KEY_ID"]
ISSUER = os.environ["ASC_ISSUER_ID"]
KEY = open(os.environ["ASC_KEY_PATH"]).read()
BUNDLE_ID = os.environ.get("BUNDLE_ID", "se.oskarostlind.healthagent")
SHOT_TYPE = "APP_IPHONE_67"  # 6,7"/6,9"-platsen, 1290x2796
problems = []


def log(msg):
    print(f"[asc] {msg}", flush=True)


def token():
    now = int(time.time())
    return jwt.encode(
        {"iss": ISSUER, "iat": now, "exp": now + 1100, "aud": "appstoreconnect-v1"},
        KEY,
        algorithm="ES256",
        headers={"kid": KEY_ID, "typ": "JWT"},
    )


def api(method, path, body=None):
    url = path if path.startswith("http") else API + path
    req = urllib.request.Request(
        url,
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": f"Bearer {token()}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, {"raw": raw.decode(errors="replace")}


def check(what, status, body, ok=(200, 201, 204)):
    if status in ok:
        log(f"OK   {what}")
        return True
    msg = json.dumps(body.get("errors", body), ensure_ascii=False)[:700]
    log(f"FEL  {what}: {status} {msg}")
    problems.append(what)
    return False


def q(s):
    return urllib.parse.quote(s, safe="")


def main():
    meta = json.load(open(sys.argv[1]))
    shots_dir = sys.argv[2]
    loc = meta["locale"]

    # App
    st, body = api("GET", f"/v1/apps?filter[bundleId]={q(BUNDLE_ID)}")
    app = body["data"][0]
    app_id = app["id"]
    log(f"app {app_id} ({app['attributes'].get('name')}), primärt språk {app['attributes'].get('primaryLocale')}")

    st, body = api("PATCH", f"/v1/apps/{app_id}", {
        "data": {"type": "apps", "id": app_id, "attributes": {"contentRightsDeclaration": "DOES_NOT_USE_THIRD_PARTY_CONTENT"}}
    })
    check("innehållsrättigheter", st, body)

    # App info (kategori + namn/underrubrik/integritet)
    st, body = api("GET", f"/v1/apps/{app_id}/appInfos")
    infos = body.get("data", [])
    info = next((i for i in infos if i["attributes"].get("appStoreState", i["attributes"].get("state")) not in ("READY_FOR_SALE", "READY_FOR_DISTRIBUTION")), infos[0])
    info_id = info["id"]
    st, body = api("PATCH", f"/v1/appInfos/{info_id}", {
        "data": {"type": "appInfos", "id": info_id, "relationships": {
            "primaryCategory": {"data": {"type": "appCategories", "id": meta["primaryCategory"]}}}}
    })
    check("kategori", st, body)

    st, body = api("GET", f"/v1/appInfos/{info_id}/appInfoLocalizations")
    il = next((l for l in body.get("data", []) if l["attributes"]["locale"].startswith(loc)), None)
    attrs = {"name": meta["name"], "subtitle": meta["subtitle"], "privacyPolicyUrl": meta["privacyPolicyUrl"]}
    if il:
        st, body = api("PATCH", f"/v1/appInfoLocalizations/{il['id']}", {"data": {"type": "appInfoLocalizations", "id": il["id"], "attributes": attrs}})
    else:
        st, body = api("POST", "/v1/appInfoLocalizations", {"data": {"type": "appInfoLocalizations", "attributes": {"locale": loc, **attrs},
                                                                      "relationships": {"appInfo": {"data": {"type": "appInfos", "id": info_id}}}}})
    check("namn/underrubrik/integritetspolicy", st, body)

    # Version
    st, body = api("GET", f"/v1/apps/{app_id}/appStoreVersions?filter[platform]=IOS&limit=10")
    versions = body.get("data", [])
    editable = ("PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED", "INVALID_BINARY")
    ver = next((v for v in versions if v["attributes"].get("appStoreState", v["attributes"].get("appVersionState")) in editable), None)
    if not ver:
        log(f"ingen redigerbar version: {[(v['attributes'].get('versionString'), v['attributes'].get('appStoreState')) for v in versions]}")
        sys.exit(1)
    vid = ver["id"]
    log(f"version {ver['attributes'].get('versionString')} ({ver['attributes'].get('appStoreState')})")
    st, body = api("PATCH", f"/v1/appStoreVersions/{vid}", {"data": {"type": "appStoreVersions", "id": vid, "attributes": {
        "copyright": meta["copyright"], "releaseType": "AFTER_APPROVAL"}}})
    check("copyright/release", st, body)

    st, body = api("GET", f"/v1/appStoreVersions/{vid}/appStoreVersionLocalizations")
    vl = next((l for l in body.get("data", []) if l["attributes"]["locale"].startswith(loc)), None)
    vattrs = {k: meta[k] for k in ("description", "keywords", "supportUrl", "marketingUrl", "promotionalText")}
    if vl:
        st, body = api("PATCH", f"/v1/appStoreVersionLocalizations/{vl['id']}", {"data": {"type": "appStoreVersionLocalizations", "id": vl["id"], "attributes": vattrs}})
        vl_id = vl["id"]
    else:
        st, body = api("POST", "/v1/appStoreVersionLocalizations", {"data": {"type": "appStoreVersionLocalizations", "attributes": {"locale": loc, **vattrs},
                                                                            "relationships": {"appStoreVersion": {"data": {"type": "appStoreVersions", "id": vid}}}}})
        vl_id = body.get("data", {}).get("id")
    check("beskrivning/nyckelord/URL:er", st, body)

    # Granskningsuppgifter
    rv = meta["review"]
    st, body = api("GET", f"/v1/appStoreVersions/{vid}/appStoreReviewDetail")
    if st == 200 and body.get("data"):
        rid = body["data"]["id"]
        st, body = api("PATCH", f"/v1/appStoreReviewDetails/{rid}", {"data": {"type": "appStoreReviewDetails", "id": rid, "attributes": rv}})
    else:
        st, body = api("POST", "/v1/appStoreReviewDetails", {"data": {"type": "appStoreReviewDetails", "attributes": rv,
                                                                      "relationships": {"appStoreVersion": {"data": {"type": "appStoreVersions", "id": vid}}}}})
    check("granskningskontakt/anteckningar", st, body)

    # Senaste giltiga build
    st, body = api("GET", f"/v1/builds?filter[app]={app_id}&filter[processingState]=VALID&sort=-uploadedDate&limit=1")
    if body.get("data"):
        b = body["data"][0]
        st2, body2 = api("PATCH", f"/v1/appStoreVersions/{vid}/relationships/build", {"data": {"type": "builds", "id": b["id"]}})
        check(f"build {b['attributes'].get('version')} kopplad", st2, body2)
    else:
        log("ingen giltig build ännu")
        problems.append("build")

    # Pris: gratis
    st, body = api("GET", f"/v1/apps/{app_id}/appPriceSchedule?include=manualPrices")
    has_price = st == 200 and body.get("included")
    if has_price:
        log("OK   pris redan satt")
    else:
        st, body = api("GET", f"/v1/apps/{app_id}/appPricePoints?filter[territory]=USA&limit=200")
        free = next((p for p in body.get("data", []) if float(p["attributes"].get("customerPrice") or 0) == 0.0), None)
        if free:
            st, body = api("POST", "/v1/appPriceSchedules", {
                "data": {"type": "appPriceSchedules", "relationships": {
                    "app": {"data": {"type": "apps", "id": app_id}},
                    "baseTerritory": {"data": {"type": "territories", "id": "USA"}},
                    "manualPrices": {"data": [{"type": "appPrices", "id": "${price}"}]}}},
                "included": [{"type": "appPrices", "id": "${price}", "attributes": {"startDate": None},
                              "relationships": {"appPricePoint": {"data": {"type": "appPricePoints", "id": free["id"]}}}}],
            })
            check("pris: gratis", st, body)
        else:
            log("hittade ingen gratis prispunkt")
            problems.append("pris")

    # Skärmdumpar
    files = sorted(f for f in os.listdir(shots_dir) if f.endswith(".png")) if os.path.isdir(shots_dir) else []
    if not files or not vl_id:
        log("inga skärmdumpar att ladda upp")
    else:
        st, body = api("GET", f"/v1/appStoreVersionLocalizations/{vl_id}/appScreenshotSets")
        sset = next((s for s in body.get("data", []) if s["attributes"]["screenshotDisplayType"] == SHOT_TYPE), None)
        if not sset:
            st, body = api("POST", "/v1/appScreenshotSets", {"data": {"type": "appScreenshotSets", "attributes": {"screenshotDisplayType": SHOT_TYPE},
                                                                      "relationships": {"appStoreVersionLocalization": {"data": {"type": "appStoreVersionLocalizations", "id": vl_id}}}}})
            check("skärmdumpsuppsättning", st, body)
            sset = body.get("data")
        set_id = sset["id"]
        st, body = api("GET", f"/v1/appScreenshotSets/{set_id}/appScreenshots")
        for old in body.get("data", []):
            api("DELETE", f"/v1/appScreenshots/{old['id']}")
        for fname in files:
            data = open(os.path.join(shots_dir, fname), "rb").read()
            st, body = api("POST", "/v1/appScreenshots", {"data": {"type": "appScreenshots", "attributes": {"fileName": fname, "fileSize": len(data)},
                                                                   "relationships": {"appScreenshotSet": {"data": {"type": "appScreenshotSets", "id": set_id}}}}})
            if not check(f"reservera {fname}", st, body):
                continue
            shot = body["data"]
            for op in shot["attributes"]["uploadOperations"]:
                chunk = data[op["offset"]: op["offset"] + op["length"]]
                req = urllib.request.Request(op["url"], method=op["method"], data=chunk,
                                             headers={h["name"]: h["value"] for h in op.get("requestHeaders", [])})
                with urllib.request.urlopen(req, timeout=120) as r:
                    r.read()
            st, body = api("PATCH", f"/v1/appScreenshots/{shot['id']}", {"data": {"type": "appScreenshots", "id": shot["id"], "attributes": {
                "uploaded": True, "sourceFileChecksum": hashlib.md5(data).hexdigest()}}})
            check(f"ladda upp {fname}", st, body)

    log("klart" + (f" – problem: {', '.join(problems)}" if problems else " utan fel"))


if __name__ == "__main__":
    main()
