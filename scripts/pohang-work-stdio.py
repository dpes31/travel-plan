"""Private stdio upstream for OpenAI Secure MCP Tunnel. Secrets come from the host."""
import http.cookiejar
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

share = os.environ["POHANG_PREVIEW_SHARE_URL"]
target = urllib.parse.urlsplit(share)
if (target.scheme != "https" or target.username or target.password or target.port
        or not re.fullmatch(r"travel-plan-[a-z0-9-]+-dpes31s-projects\.vercel\.app", target.hostname or "")):
    raise ValueError("Protected travel-plan Preview required")
origin = "https://" + target.netloc
endpoint = origin + "/api/pohang-work/"
key = os.environ["POHANG_PREVIEW_AI_KEY"]
if not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", key):
    raise ValueError("Invalid room key")


class PreviewRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        dest = urllib.parse.urlsplit(newurl)
        if req.get_header("Authorization") or (dest.scheme, dest.netloc) != ("https", target.netloc):
            raise ValueError("Unexpected Preview redirect")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


opener = urllib.request.build_opener(PreviewRedirect(), urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))


def join():
    with opener.open(share, timeout=15) as response:
        response.read(256)


def forward(raw):
    request = urllib.request.Request(endpoint, raw, method="POST", headers={
        "Authorization": "Bearer " + key, "Content-Type": "application/json", "Accept": "application/json"})
    with opener.open(request, timeout=25) as response:
        if response.status == 202:
            return None
        if response.headers.get_content_type() != "application/json":
            raise ValueError("Expected authenticated MCP response")
        return json.load(response)


def main():
    join()
    for line in sys.stdin.buffer:
        event = {}
        try:
            event = json.loads(line)
            try:
                response = forward(line)
            except urllib.error.HTTPError as error:
                if error.code not in (401, 403):
                    raise
                join()
                response = forward(line)
        except Exception:
            response = {"jsonrpc": "2.0", "id": event.get("id") if isinstance(event, dict) else None,
                        "error": {"code": -32603, "message": "Protected Preview unavailable"}}
        if response is not None:
            print(json.dumps(response, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
