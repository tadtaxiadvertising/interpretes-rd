"""Check a local Supabase REST endpoint without reading application rows.

The service-role key must be supplied by the operator through the environment.
Only loopback destinations are accepted so this diagnostic cannot query a
production Supabase project during local recovery work.
"""

import ipaddress
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request


def local_rest_url(raw_url: str) -> str:
    try:
        parsed = urllib.parse.urlsplit(raw_url)
    except ValueError:
        raise ValueError("SCHEMA_CHECK_URL is invalid") from None
    try:
        address = ipaddress.ip_address(parsed.hostname or "")
        is_loopback = address.is_loopback
    except ValueError:
        is_loopback = (parsed.hostname or "").lower() == "localhost"
    if not is_loopback or parsed.scheme not in {"http", "https"}:
        raise ValueError("SCHEMA_CHECK_URL must use a loopback host")
    if parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path not in {"", "/"}:
        raise ValueError("SCHEMA_CHECK_URL must be an origin only")
    return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, "/rest/v1/interpreters", "select=id&limit=0", ""))


def main() -> int:
    raw_url = os.environ.get("SCHEMA_CHECK_URL", "")
    token = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
    if not raw_url or not token:
        print("SCHEMA_CHECK_URL and SUPABASE_SERVICE_ROLE_KEY are required", file=sys.stderr)
        return 2
    try:
        url = local_rest_url(raw_url)
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 2

    request = urllib.request.Request(url, headers={
        "apikey": token,
        "Authorization": f"Bearer {token}",
        "Prefer": "count=exact",
    })
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            print(json.dumps({
                "status": response.status,
                "contentType": response.headers.get("Content-Type"),
                "contentRange": response.headers.get("Content-Range"),
            }))
            return 0 if response.status == 200 else 1
    except (urllib.error.URLError, TimeoutError):
        print("Local schema endpoint is unavailable", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
