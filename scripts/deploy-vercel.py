#!/usr/bin/env python3
"""Deploy the Leash dashboard to Vercel via direct file upload (no git).

Flow (Vercel REST API):
  1. POST /v2/files per file (octet-stream, x-vercel-digest=sha1,
     x-vercel-size)
  2. POST /v13/deployments {name, files, projectSettings:{framework:null},
     target:"production"} — creates the project implicitly; Vercel's Node
     builder installs dashboard/package.json deps for api/state.js.
  3. Poll GET /v13/deployments/<id> until READY/ERROR.
  4. PATCH /v9/projects/<id> {"ssoProtection": null} (new projects get SSO
     protection ON; the site must be public), then verify production URL.

Auth: registered custom.vercel connection via dynamic_credentials
(token in Secure Vault; never printed here).
Production domain: leash-xenon231techs-projects.vercel.app
"""
import hashlib
import json
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

BASE = "https://api.vercel.com"
TEAM_ID = "team_tyAYJqnkNlm1Wn8MES9wYfHU"
SITE_DIR = "/home/hatch/workspace/stellar-allowance/dashboard"
FILES = ["index.html", "api/state.js", "api/policy.js", "api/payments.js", "api/reputation.js", "api/docs.js", "api/bazaar.js", "api/_leash.js", "package.json", "owner-core.js", "phase9-core.js", "vendor/stellar-sdk.min.js", "manifest.webmanifest", "sw.js", "icon.svg"]
PROJECT_NAME = "leash"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused, verify the endpoint")


def req_json(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(BASE + path, data=data, method=method)
    r.add_header("Accept", "application/json")
    if data is not None:
        r.add_header("Content-Type", "application/json")
    add_surrogate_to_request(r, "custom.vercel", allowed_hosts=["api.vercel.com"])
    try:
        with urllib.request.build_opener(NoRedirect()).open(r, timeout=120) as resp:
            return resp.status, read_json_response(resp)
    except urllib.error.HTTPError as e:
        print("HTTP", e.code, "on", method, path)
        print(e.read().decode()[:1500])
        raise


def upload_file(rel):
    full = f"{SITE_DIR}/{rel}"
    data = open(full, "rb").read()
    sha1 = hashlib.sha1(data).hexdigest()
    r = urllib.request.Request(
        f"{BASE}/v2/files?teamId={TEAM_ID}", data=data, method="POST"
    )
    r.add_header("Content-Type", "application/octet-stream")
    r.add_header("x-vercel-digest", sha1)
    r.add_header("x-vercel-size", str(len(data)))
    add_surrogate_to_request(r, "custom.vercel", allowed_hosts=["api.vercel.com"])
    try:
        with urllib.request.build_opener(NoRedirect()).open(r, timeout=120) as resp:
            print(f"upload {rel}: HTTP {resp.status} sha1={sha1} size={len(data)}")
    except urllib.error.HTTPError as e:
        print("HTTP", e.code, "uploading", rel)
        print(e.read().decode()[:1500])
        raise
    return {"file": rel, "sha": sha1, "size": len(data)}


def main():
    files = [upload_file(f) for f in FILES]
    body = {
        "name": PROJECT_NAME,
        "files": files,
        "projectSettings": {"framework": None},
        "target": "production",
    }
    status, dep = req_json(
        "POST",
        f"/v13/deployments?teamId={TEAM_ID}&skipAutoDetectionConfirmation=1",
        body,
    )
    print("create deployment: HTTP", status)
    dep_id = dep.get("id")
    project_id = dep.get("projectId")
    print("deployment id:", dep_id, "project id:", project_id)
    if not dep_id:
        print(json.dumps(dep, indent=2)[:2000])
        print("NO DEPLOYMENT ID — aborting")
        sys.exit(1)
    state = None
    url = None
    for _ in range(30):
        time.sleep(10)
        _, cur = req_json("GET", f"/v13/deployments/{dep_id}?teamId={TEAM_ID}")
        state = cur.get("readyState")
        url = cur.get("url")
        print("poll:", state, "url:", url)
        if state in ("READY", "ERROR", "CANCELED"):
            if state != "READY":
                print(json.dumps(cur, indent=2)[:3000])
            break
    if state != "READY":
        print("DEPLOYMENT NOT READY — aborting")
        sys.exit(1)
    if project_id:
        status, _ = req_json(
            "PATCH", f"/v9/projects/{project_id}?teamId={TEAM_ID}",
            {"ssoProtection": None},
        )
        print("SSO off PATCH: HTTP", status)
    prod = f"https://{PROJECT_NAME}-xenon231techs-projects.vercel.app/"
    # SSO-off can take a few seconds to propagate; retry briefly.
    for attempt in range(6):
        try:
            with urllib.request.urlopen(prod, timeout=30) as r:
                html = r.read().decode("utf-8", "replace")
                print("production GET", prod, "HTTP", r.status, "bytes", len(html))
                print("hero present:", "Put your AI agent on a leash" in html)
                break
        except Exception as e:
            print("production check attempt", attempt + 1, "failed:", e)
            time.sleep(10)
    print("DONE deployment", dep_id, "project", project_id, "prod", prod)


if __name__ == "__main__":
    main()
