#!/usr/bin/env python3
"""Engångsskript 2026-12-19: NextWatch 1.2.1 – skapa versionen, koppla build, skicka till granskning.
1.2.0 kraschar vid start (byggd med iOS 27-SDK utan UIScene). Körs av .github/workflows/nextwatch-hotfix.yml.
Miljö: BUNDLE_ID=com.nextwatch.app, VS, BUILD, CMD (status|prepare|submit|release)."""
import os, sys
from asc_store import api, check, log, problems, q, submit_for_review
from asc_swap_build import app_id, find_build, status, release

VS = os.environ["VS"]; BUILD = os.environ.get("BUILD", ""); CMD = os.environ["CMD"]
NOTES = {
    "sv": "Åtgärdar ett fel som gjorde att appen stängdes direkt vid start.",
    "en-US": "Fixes an issue that made the app close immediately on launch.",
    "en-GB": "Fixes an issue that made the app close immediately on launch.",
}

def prepare():
    aid = app_id()
    st, body = api("GET", f"/v1/apps/{aid}/appStoreVersions?filter[platform]=IOS&filter[versionString]={q(VS)}")
    if body.get("data"):
        vid = body["data"][0]["id"]; log(f"version {VS} finns redan")
    else:
        st, body = api("POST", "/v1/appStoreVersions", {"data": {"type": "appStoreVersions",
            "attributes": {"platform": "IOS", "versionString": VS, "releaseType": "AFTER_APPROVAL"},
            "relationships": {"app": {"data": {"type": "apps", "id": aid}}}}})
        if not check(f"skapa version {VS}", st, body): sys.exit(1)
        vid = body["data"]["id"]
    st, body = api("GET", f"/v1/appStoreVersions/{vid}/appStoreVersionLocalizations?limit=50")
    for loc in body.get("data", []):
        lang = loc["attributes"]["locale"]
        text = NOTES.get(lang) or NOTES["en-US"]
        st2, b2 = api("PATCH", f"/v1/appStoreVersionLocalizations/{loc['id']}", {"data": {
            "type": "appStoreVersionLocalizations", "id": loc["id"], "attributes": {"whatsNew": text}}})
        check(f"nyheter {lang}", st2, b2)
    build = BUILD
    if build == "auto":  # senaste uppladdade build för versionen
        import time
        for _ in range(40):
            st, b = api("GET", f"/v1/builds?filter[app]={aid}&filter[preReleaseVersion.version]={q(VS)}&sort=-uploadedDate&limit=1")
            if b.get("data"):
                build = b["data"][0]["attributes"]["version"]; log(f"senaste build för {VS}: {build}"); break
            log(f"ingen build för {VS} än"); time.sleep(30)
        else:
            sys.exit(f"ingen build för {VS}")
    if build:
        bid = find_build(aid, VS, build)
        st, body = api("PATCH", f"/v1/builds/{bid}", {"data": {"type": "builds", "id": bid, "attributes": {"usesNonExemptEncryption": False}}})
        check("exportregler", st, body, ok=(200, 201, 204, 409))
        st, body = api("PATCH", f"/v1/appStoreVersions/{vid}/relationships/build", {"data": {"type": "builds", "id": bid}})
        check(f"koppla build {build}", st, body)
    return aid, vid

if CMD == "status":
    status(VS)
elif CMD == "prepare":
    prepare(); status(VS)
elif CMD == "submit":
    aid, vid = prepare()
    if not problems:
        submit_for_review(aid, vid)
    status(VS)
elif CMD == "release":
    release(VS)
if problems:
    sys.exit("problem: " + ", ".join(problems))
