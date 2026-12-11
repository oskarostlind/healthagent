#!/usr/bin/env python3
"""
Byter build på en App Store-version som ligger i granskning, via App Store Connect API.

  asc_swap_build.py status <version>            – visar läget (ändrar inget)
  asc_swap_build.py swap <version> <build>      – drar tillbaka granskningen, kopplar ny build, skickar in igen
  asc_swap_build.py release <version>           – släpper en godkänd version (Pending Developer Release)
  asc_swap_build.py submit <version>            – skickar in en förberedd version till granskning

Manuell release behålls (releaseType ändras inte).
Miljö: ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH, BUNDLE_ID
"""
import json
import sys
import time

from asc_store import api, check, log, problems, q, submit_for_review, BUNDLE_ID

IN_REVIEW = ("WAITING_FOR_REVIEW", "IN_REVIEW")


def app_id():
    st, body = api("GET", f"/v1/apps?filter[bundleId]={q(BUNDLE_ID)}")
    return body["data"][0]["id"]


def version(aid, vs):
    st, body = api("GET", f"/v1/apps/{aid}/appStoreVersions?filter[platform]=IOS&filter[versionString]={q(vs)}&include=build")
    if not body.get("data"):
        sys.exit(f"hittar ingen version {vs}")
    v = body["data"][0]
    a = v["attributes"]
    state = a.get("appStoreState") or a.get("appVersionState")
    builds = {b["id"]: b["attributes"].get("version") for b in body.get("included", []) if b["type"] == "builds"}
    rel = (v.get("relationships", {}).get("build", {}) or {}).get("data") or {}
    return v["id"], state, a.get("releaseType"), builds.get(rel.get("id"))


def find_build(aid, vs, number, wait_s=1800):
    deadline = time.time() + wait_s
    while True:
        st, body = api("GET", f"/v1/builds?filter[app]={aid}&filter[version]={q(str(number))}&filter[preReleaseVersion.version]={q(vs)}&limit=5")
        data = body.get("data", [])
        if data:
            b = data[0]
            ps = b["attributes"].get("processingState")
            log(f"build {number}: {ps}")
            if ps == "VALID":
                return b["id"]
            if ps in ("FAILED", "INVALID"):
                sys.exit(f"build {number} är {ps}")
        else:
            log(f"build {number} finns inte än")
        if time.time() > deadline:
            sys.exit(f"build {number} blev inte klar i tid")
        time.sleep(30)


def submissions(aid):
    st, body = api("GET", f"/v1/reviewSubmissions?filter[app]={aid}&filter[platform]=IOS&include=items&limit=20")
    return body.get("data", [])


def status(vs):
    aid = app_id()
    vid, state, rt, b = version(aid, vs)
    log(f"version {vs}: {state}, build {b}, release {rt}")
    for s in submissions(aid):
        log(f"granskning {s['id'][:8]}: {s['attributes'].get('state')} (inskickad {s['attributes'].get('submittedDate')})")
    st, body = api("GET", f"/v1/builds?filter[app]={aid}&filter[preReleaseVersion.version]={q(vs)}&sort=-uploadedDate&limit=5")
    for x in body.get("data", []):
        log(f"build {x['attributes'].get('version')}: {x['attributes'].get('processingState')} ({x['attributes'].get('uploadedDate')})")


def swap(vs, number):
    aid = app_id()
    bid = find_build(aid, vs, number)
    vid, state, rt, cur = version(aid, vs)
    log(f"version {vs}: {state}, build {cur}, release {rt}")
    if str(cur) == str(number) and state in IN_REVIEW:
        log("OK   build är redan kopplad och i granskning")
        return

    if state in IN_REVIEW:
        for s in submissions(aid):
            if s["attributes"].get("state") in ("WAITING_FOR_REVIEW", "IN_REVIEW"):
                st, body = api("PATCH", f"/v1/reviewSubmissions/{s['id']}",
                               {"data": {"type": "reviewSubmissions", "id": s["id"], "attributes": {"canceled": True}}})
                check(f"dra tillbaka granskning {s['id'][:8]}", st, body)
        deadline = time.time() + 900
        while True:
            _, state, _, _ = version(aid, vs)
            log(f"väntar på att versionen blir redigerbar: {state}")
            if state not in IN_REVIEW and state != "WAITING_FOR_REVIEW_SUBMISSION":
                break
            if time.time() > deadline:
                sys.exit("versionen blev inte redigerbar i tid")
            time.sleep(20)

    st, body = api("PATCH", f"/v1/appStoreVersions/{vid}/relationships/build", {"data": {"type": "builds", "id": bid}})
    if not check(f"koppla build {number}", st, body):
        sys.exit(1)

    # Vänta tills tidigare granskning är helt avslutad innan en ny skapas
    for _ in range(30):
        busy = [s for s in submissions(aid) if s["attributes"].get("state") in ("CANCELING", "COMPLETING")]
        if not busy:
            break
        time.sleep(20)
    submit_for_review(aid, vid)
    vid, state, rt, cur = version(aid, vs)
    log(f"RESULTAT version {vs}: {state}, build {cur}, release {rt}")


def release(vs):
    aid = app_id()
    vid, state, rt, cur = version(aid, vs)
    log(f"version {vs}: {state}, build {cur}")
    if state != "PENDING_DEVELOPER_RELEASE":
        sys.exit(f"kan inte släppas i läget {state}")
    st, body = api("POST", "/v1/appStoreVersionReleaseRequests",
                   {"data": {"type": "appStoreVersionReleaseRequests", "relationships": {"appStoreVersion": {"data": {"type": "appStoreVersions", "id": vid}}}}})
    check("släpp version", st, body)


if __name__ == "__main__":
    cmd, vs = sys.argv[1], sys.argv[2]
    if cmd == "status":
        status(vs)
    elif cmd == "swap":
        swap(vs, sys.argv[3])
    elif cmd == "release":
        release(vs)
    elif cmd == "submit":
        aid = app_id(); submit_for_review(aid, version(aid, vs)[0])
    else:
        sys.exit("okänt kommando")
    if problems:
        sys.exit("problem: " + ", ".join(problems))
