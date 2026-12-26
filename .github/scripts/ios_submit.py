#!/usr/bin/env python3
"""Submit an uploaded customer iPhone build for App Review through the App Store Connect API (owner 2026-12-26).

mode=check: reads and reports only. mode=submit: sets the encryption answer (standard HTTPS only), creates or reuses the
editable App Store version, attaches the build, writes "What's new" (apps/customer-app/store/whats_new.{ar,en}.txt) and
sends it for review. Never releases: Apple's own release setting for the version applies after approval.
Never prints the key or token."""
import json, os, sys, time, urllib.error, urllib.request

import jwt  # PyJWT[crypto]

API = "https://api.appstoreconnect.apple.com"
BUNDLE = os.environ["BUNDLE_ID"]
VERSION = os.environ["APP_VERSION"]
BUILD = os.environ["BUILD_NUMBER"]
MODE = os.environ.get("MODE", "check")
EDITABLE = {"PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED", "INVALID_BINARY"}


def token():
    now = int(time.time())
    return jwt.encode(
        {"iss": os.environ["ISSUER_ID"], "iat": now, "exp": now + 1100, "aud": "appstoreconnect-v1"},
        os.environ["PRIVATE_KEY"].replace("\\n", "\n"),
        algorithm="ES256",
        headers={"kid": os.environ["KEY_ID"], "typ": "JWT"},
    )


def call(method, path, body=None, ok_missing=False):
    req = urllib.request.Request(API + path, method=method, data=None if body is None else json.dumps(body).encode())
    req.add_header("Authorization", "Bearer " + token())
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")
        if ok_missing and e.code == 404:
            return None
        try:
            errs = json.loads(detail).get("errors", [])
            detail = "\n".join(f"  - {x.get('title')}: {x.get('detail')}" for x in errs) or detail
        except ValueError:
            pass
        print(f"::error::{method} {path.split('?')[0]} -> HTTP {e.code}\n{detail}")
        sys.exit(1)


def main():
    apps = call("GET", f"/v1/apps?filter[bundleId]={BUNDLE}")["data"]
    if not apps:
        sys.exit(f"::error::No app with bundle id {BUNDLE} in this Apple account (is the transfer complete?)")
    app = apps[0]
    print(f"app: {app['attributes']['name']} ({BUNDLE})")

    build = None
    for i in range(40):  # Apple processes an upload for 5-30 minutes
        found = call("GET", f"/v1/builds?filter[app]={app['id']}&filter[version]={BUILD}"
                            f"&filter[preReleaseVersion.version]={VERSION}&limit=1")["data"]
        if found:
            build = found[0]
            state = build["attributes"]["processingState"]
            print(f"build {VERSION} ({BUILD}): {state}, encryption answer: {build['attributes'].get('usesNonExemptEncryption')}")
            if state == "VALID":
                break
            if state in ("FAILED", "INVALID"):
                sys.exit(f"::error::Apple marked build {BUILD} as {state}")
        else:
            print(f"build {VERSION} ({BUILD}) not visible yet")
        if MODE != "submit":
            break
        time.sleep(45)
    if not build or build["attributes"]["processingState"] != "VALID":
        sys.exit(0 if MODE != "submit" else "::error::Build not processed yet; run again later")

    versions = call("GET", f"/v1/apps/{app['id']}/appStoreVersions?filter[platform]=IOS&limit=10")["data"]
    for v in versions[:4]:
        print(f"version {v['attributes']['versionString']}: {v['attributes'].get('appStoreState')}")
    editable = next((v for v in versions if v["attributes"].get("appStoreState") in EDITABLE), None)
    in_review = next((v for v in versions if v["attributes"].get("appStoreState") in ("WAITING_FOR_REVIEW", "IN_REVIEW")), None)
    if in_review:
        print(f"::warning::version {in_review['attributes']['versionString']} is already {in_review['attributes']['appStoreState']}")
    if MODE != "submit":
        print("check only: nothing changed")
        return

    if build["attributes"].get("usesNonExemptEncryption") is None:
        call("PATCH", f"/v1/builds/{build['id']}",
             {"data": {"type": "builds", "id": build["id"], "attributes": {"usesNonExemptEncryption": False}}})
        print("encryption answer set: standard HTTPS only (exempt)")

    if editable is None:
        editable = call("POST", "/v1/appStoreVersions", {"data": {"type": "appStoreVersions",
            "attributes": {"platform": "IOS", "versionString": VERSION},
            "relationships": {"app": {"data": {"type": "apps", "id": app["id"]}}}}})["data"]
        print(f"created version {VERSION}")
    elif editable["attributes"]["versionString"] != VERSION:
        call("PATCH", f"/v1/appStoreVersions/{editable['id']}", {"data": {"type": "appStoreVersions",
             "id": editable["id"], "attributes": {"versionString": VERSION}}})
        print(f"renamed editable version {editable['attributes']['versionString']} to {VERSION}")
    vid = editable["id"]

    call("PATCH", f"/v1/appStoreVersions/{vid}/relationships/build", {"data": {"type": "builds", "id": build["id"]}})
    print(f"attached build {BUILD}")

    notes = {lang: open(f"apps/customer-app/store/whats_new.{lang}.txt", encoding="utf-8").read().strip() for lang in ("ar", "en")}
    for loc in call("GET", f"/v1/appStoreVersions/{vid}/appStoreVersionLocalizations?limit=50")["data"]:
        locale = loc["attributes"]["locale"]
        call("PATCH", f"/v1/appStoreVersionLocalizations/{loc['id']}", {"data": {"type": "appStoreVersionLocalizations",
             "id": loc["id"], "attributes": {"whatsNew": notes["ar" if locale.startswith("ar") else "en"]}}})
        print(f"what's new written: {locale}")

    subs = call("GET", f"/v1/reviewSubmissions?filter[app]={app['id']}&filter[platform]=IOS"
                       f"&filter[state]=READY_FOR_REVIEW&limit=5")["data"]
    sub = subs[0] if subs else call("POST", "/v1/reviewSubmissions", {"data": {"type": "reviewSubmissions",
        "attributes": {"platform": "IOS"}, "relationships": {"app": {"data": {"type": "apps", "id": app["id"]}}}}})["data"]
    items = call("GET", f"/v1/reviewSubmissions/{sub['id']}/items?limit=20")["data"]
    if not items:
        call("POST", "/v1/reviewSubmissionItems", {"data": {"type": "reviewSubmissionItems", "relationships": {
            "reviewSubmission": {"data": {"type": "reviewSubmissions", "id": sub["id"]}},
            "appStoreVersion": {"data": {"type": "appStoreVersions", "id": vid}}}}})
    call("PATCH", f"/v1/reviewSubmissions/{sub['id']}", {"data": {"type": "reviewSubmissions", "id": sub["id"],
         "attributes": {"submitted": True}}})
    print(f"SUBMITTED {VERSION} ({BUILD}) for App Review")


main()
