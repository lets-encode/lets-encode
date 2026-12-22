"""Campaign name registry (slug registry) blueprint.

Owns exactly one thing: the mapping from a campaign's user-chosen name to the
forge repo id of its repository — the name is the campaign's address (/<name>
on this origin) and its repo name at once, while the repo id is the stable,
rename/transfer-proof reference the SPA resolves in the background. One SQLite
table (see slug_db.py); no campaign content, no analytics.

Mounted by app.py under /registry, on the same origin as the SPA (the Vite dev
proxy and the deployed reverse proxy pass the path through unchanged, see
README.md §6). Claiming and registering a name require the GitHub session — only logged-in users can create campaigns —
while the resolver is public, so logged-out visitors can browse campaigns.

A name is taken in two steps, because a campaign's setup takes a while and the
name has to be safe for the whole of it, while the repo id the name is stored
against only exists once the campaign does:

    POST /claim     holds the name the moment the organiser picks it, against a
                    claim token, for CLAIM_TTL_MINUTES. No repo id needed.
    POST /register  presents that token when the campaign is finished, turning
                    the claim into the live campaign.

So the two statuses say exactly one thing each: `pending` is a setup in
progress, `active` is a campaign that exists. A setup that is never finished
never becomes a campaign, and its name comes back.

A claim is a lease. Running out does not revoke the token — it only lets
someone else take the name — so a long setup loses the name only if somebody
actually wanted it. A claim nobody promotes occupies nothing once it has run
out; it is dropped on the next write and read as free before that, so no
sweeper is needed.

Route map (paths relative to the /registry mount):
    POST   /claim            → { name, claim_token? } → holds it: 201
                               { claim_token, expires_at }, also when the
                               login holds it under that token already;
                               409 if occupied, 422 invalid.
    DELETE /claim/<name>     → { claim_token } → gives the name back.
    POST   /register         → { name, repo_id, forge, claim_token } → stores
                               the mapping. 201, 200 (idempotent repeat),
                               409 with a reason: name_taken on collision,
                               repo_name when the repository has another
                               name, repo_taken when it is another name's
                               campaign; 422 invalid, 403 without push
                               permission on the repo, 404 unknown repo.
    GET    /api/slug/<name>  → public resolver: { name, status, forge,
                               repo_id } (forge/repo_id only when active).
    GET    /admin/slugs          → list everything (JSON).
    DELETE /admin/slugs/<name>   → tombstone a name (row kept, stays occupied).
    POST   /admin/slugs/<name>/free → remove a name's row, whatever its
                               status, so anyone may take the name.

A claim belongs to the login that made it: its token works only in that
login's session, and one login holds at most MAX_PENDING_CLAIMS at a time. A
repository is the campaign of one active name, the one it is named after.

Admin routes are gated by the ADMIN_TOKEN bearer check — a dev/local fallback
and defence in depth, not a production auth system. In production the reverse
proxy must enforce institutional auth for /registry/admin/ before requests
reach the broker (see README.md §6). The routes serve only when
ADMIN_TOKEN and ADMIN_ROUTES_ENABLED=1 are both set; otherwise they return 503
(fail closed).
"""

import re
import secrets
import sqlite3
from os import getenv, path

import requests
from flask import Blueprint, jsonify, request, session

try:
    from . import slug_validation as validation
    from .slug_db import RepoTaken, SlugExists, Store, in_minutes_iso, now_iso
except (
    ImportError
):  # run as top-level modules (flask --app app run, gunicorn app:app)
    import slug_validation as validation
    from slug_db import RepoTaken, SlugExists, Store, in_minutes_iso, now_iso

# How long a claimed name is held before anyone else may take it. It spans a
# whole campaign setup — from the name being chosen to the finished campaign
# being registered — including setups picked up again after a break, so it is
# generous. Presenting the claim's own token still works after this has passed,
# as long as nobody else has taken the name; a setup that is given up releases
# its name at once rather than waiting this out.
CLAIM_TTL_MINUTES = 24 * 60
# The claims one login may hold at a time: a setup holds one, and a few more
# cover setups started and not yet given up.
MAX_PENDING_CLAIMS = 10

# A claim token as the app or this module generates one.
CLAIM_TOKEN_RE = re.compile(r"[A-Za-z0-9_-]{32,64}")

GITHUB_API = "https://api.github.com"


def signed_in():
    """Whether the session belongs to a login: it holds the GitHub token and
    the login it was issued to."""
    return bool(session.get("githubToken")) and bool(session.get("userLogin"))


RATE_LIMIT_HEADERS = (
    "Retry-After",
    "X-RateLimit-Limit",
    "X-RateLimit-Remaining",
    "X-RateLimit-Reset",
    "X-RateLimit-Resource",
)
# The signals the app classifies by (src/lib/forge/github-rest/request.ts).
RATE_LIMIT_MESSAGE = re.compile(
    r"secondary rate limit|rate limit exceeded|abuse detection", re.IGNORECASE
)


def github_refusal(upstream):
    """GitHub's answer to a request of the broker's own, passed on when it is
    an ended session (401) or a rate limit: with GitHub's status, message and
    rate-limit headers, and marked as GitHub's, so the app reads it as it
    reads any GitHub answer. None for any other answer."""
    status = upstream.status_code
    if status not in (401, 403, 429):
        return None
    try:
        body = upstream.json()
    except ValueError:
        body = None
    message = str(body.get("message") or "") if isinstance(body, dict) else ""
    if status == 403 and not (
        upstream.headers.get("X-RateLimit-Remaining") == "0"
        or upstream.headers.get("Retry-After", "").strip().isdecimal()
        or RATE_LIMIT_MESSAGE.search(message)
    ):
        return None
    response = jsonify(message=message or "GitHub refused the request")
    response.status_code = status
    for name in RATE_LIMIT_HEADERS:
        if name in upstream.headers:
            response.headers[name] = upstream.headers[name]
    response.headers["X-Lets-Encode-Upstream"] = "github"
    return response


# The slug database sits next to the session files in the (gitignored, never
# served) instance folder unless DB_PATH says otherwise. The entire registry
# state is this one file — back it up by copying it.
store = Store(
    getenv("DB_PATH")
    or path.join(path.dirname(path.abspath(__file__)), "instance", "slugs.db")
)

registry = Blueprint("registry", __name__)


def _occupying(row: sqlite3.Row | None) -> bool:
    """Whether a row still occupies its name. A claim that has run out does not:
    reads report the name as free, and the next write drops the row."""
    return row is not None and not (
        row["status"] == "pending" and row["expires_at"] < now_iso()
    )


@registry.post("/claim")
def claim():
    """Hold a name for the caller for the length of a campaign's setup, before
    there is a campaign to register it against. The returned token is the right
    to activate the name later (POST /register) or to give it back
    (DELETE /claim/<name>). The caller may name the token itself; repeating the
    request with it then extends the claim, so a claim whose answer was lost
    can be asked for again. Occupied name → 409, invalid name → 422, malformed
    token → 400."""
    if not signed_in():
        return jsonify(error="Authentication required"), 401
    body = request.get_json(silent=True) or {}
    name = str(body.get("name") or "").strip()
    error = validation.registration_error(name)
    if error is not None:
        return jsonify(error=error), 422
    claim_token = body.get("claim_token")
    if claim_token is None:
        claim_token = secrets.token_urlsafe(24)
    elif not (
        isinstance(claim_token, str) and CLAIM_TOKEN_RE.fullmatch(claim_token)
    ):
        return jsonify(error="claim_token is malformed"), 400
    login = session.get("userLogin", "")
    expires_at = in_minutes_iso(CLAIM_TTL_MINUTES)
    try:
        held = store.create_pending(
            name, claim_token, expires_at, login, MAX_PENDING_CLAIMS
        )
    except SlugExists:
        return jsonify(error="'{}' is already taken".format(name)), 409
    if not held:
        return (
            jsonify(
                error="You hold {} names for setups already; give one back"
                " first".format(MAX_PENDING_CLAIMS),
                reason="too_many_claims",
            ),
            429,
        )
    return (
        jsonify(
            name=name,
            status="pending",
            claim_token=claim_token,
            expires_at=expires_at,
        ),
        201,
    )


@registry.delete("/claim/<name>")
def release(name):
    """Give a claimed name back, so a campaign renamed before its repo exists
    does not leave its first name held. 404 if the name is not claimed under
    this token."""
    if not signed_in():
        return jsonify(error="Authentication required"), 401
    body = request.get_json(silent=True) or {}
    if not store.release(
        name, str(body.get("claim_token") or ""), session.get("userLogin", "")
    ):
        return jsonify(error="'{}' is not claimed by you".format(name)), 404
    return jsonify(name=name, status="free")


def _push_permission_error(forge, repo_id, name):
    """The repo-ownership gate for /register, as the error to return or None.
    The session's token must see the repository at GitHub and hold push
    permission on it, so a name cannot be registered against somebody else's
    repo (or a repo id picked at random), and the repository must be named
    after the campaign, so one repository cannot claim names it is not."""
    if forge != "github":
        return (
            jsonify(
                error="repository ownership can only be verified on github"
            ),
            404,
        )
    try:
        response = requests.get(
            "{}/repositories/{}".format(GITHUB_API, repo_id),
            headers={
                "Authorization": "token " + session["githubToken"],
                "Accept": "application/vnd.github+json",
            },
            timeout=(10, 60),
        )
    except requests.RequestException:
        return jsonify(error="could not verify the repository"), 502
    if response.status_code == 404:
        return (
            jsonify(error="no repository with id {}".format(repo_id)),
            404,
        )
    if not response.ok:
        return github_refusal(response) or (
            jsonify(
                error="could not verify the repository: GitHub answered {}".format(
                    response.status_code
                )
            ),
            502,
        )
    try:
        repository = response.json()
    except ValueError:
        return (
            jsonify(error="could not verify the repository: no JSON answer"),
            502,
        )
    permissions = repository.get("permissions") or {}
    if not permissions.get("push"):
        return (
            jsonify(
                error="push permission on repository {} is required".format(
                    repo_id
                )
            ),
            403,
        )
    repo_name = str(repository.get("name") or "")
    if repo_name.lower() != name:
        return (
            jsonify(
                error="repository {} is named '{}', not '{}'".format(
                    repo_id, repo_name, name
                ),
                reason="repo_name",
            ),
            409,
        )
    return None


@registry.post("/register")
def register():
    """Register a name once the campaign exists, passing the chosen name, its
    repo's numeric id, the forge (which qualifies the id so different forges'
    ids never collide) and the token the name was claimed under. The session's
    GitHub token must show push permission on the repo (403 otherwise; an
    unknown repo or a non-github forge is 404). Activating an
    own claim works even after the claim has run out, as long as nobody else
    has taken the name since. Idempotent: a repeat with the same
    (forge, repo_id) succeeds (200). A different repo on an occupied name is a
    genuine collision (409). Invalid name → 422."""
    if not signed_in():
        return jsonify(error="Authentication required"), 401
    body = request.get_json(silent=True) or {}
    name = str(body.get("name") or "").strip()
    error = validation.registration_error(name)
    if error is not None:
        return jsonify(error=error), 422
    repo_id = body.get("repo_id")
    if not isinstance(repo_id, int) or isinstance(repo_id, bool):
        return jsonify(error="repo_id must be an integer"), 422
    forge = str(body.get("forge") or "github")
    claim_token = body.get("claim_token") or None
    denied = _push_permission_error(forge, repo_id, name)
    if denied:
        return denied
    active = {
        "name": name,
        "status": "active",
        "forge": forge,
        "repo_id": repo_id,
    }
    # One active name per repository: a repeat is idempotent, another name is
    # a collision.
    current = store.active_name_of(forge, repo_id)
    if current == name:
        return jsonify(**active)
    if current is not None:
        return (
            jsonify(
                error="repository {} is the campaign '{}' already".format(
                    repo_id, current
                ),
                reason="repo_taken",
            ),
            409,
        )
    if store.activate(
        name, forge, repo_id, claim_token, session.get("userLogin", "")
    ):
        return jsonify(**active), 201
    # No claim of ours to activate: the name must be free — either never
    # claimed, or claimed by someone who let it run out.
    store.drop_expired_claim(name)
    try:
        store.create_active(name, forge, repo_id)
    except SlugExists:
        return (
            jsonify(
                error="'{}' is already taken".format(name), reason="name_taken"
            ),
            409,
        )
    except RepoTaken:
        return (
            jsonify(
                error="repository {} is another campaign already".format(
                    repo_id
                ),
                reason="repo_taken",
            ),
            409,
        )
    return jsonify(**active), 201


@registry.get("/api/slug/<name>")
def api_slug(name):
    """Public resolver: report a name's state and, when it is a live campaign,
    its forge + repo id. Malformed names are 400; every other state (free /
    pending / active / reserved / tombstoned) is 200 with a `status`."""
    if validation.syntax_error(name):
        return jsonify(error=validation.ERR_SYNTAX), 400
    row = store.get(name)
    if not _occupying(row):
        status = "reserved" if validation.registration_error(name) else "free"
        return jsonify(name=name, status=status, forge=None, repo_id=None)
    active = row["status"] == "active"
    return jsonify(
        name=name,
        status=row["status"],
        forge=row["forge"] if active else None,
        repo_id=row["repo_id"] if active else None,
    )


def _admin_error():
    """The admin gate, as the error to return or None. Reads the environment
    per request, and fails closed (503) unless ADMIN_TOKEN and
    ADMIN_ROUTES_ENABLED=1 are BOTH set — a token set for CLI use alone must
    not expose the routes."""
    admin_token = getenv("ADMIN_TOKEN")
    if not admin_token or getenv("ADMIN_ROUTES_ENABLED") != "1":
        return jsonify(error="admin interface disabled"), 503
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not secrets.compare_digest(
        token.strip(), admin_token
    ):
        return jsonify(error="invalid admin token"), 401
    return None


@registry.get("/admin/slugs")
def admin_list():
    denied = _admin_error()
    if denied:
        return denied
    return jsonify([dict(row) for row in store.list_all()])


@registry.post("/admin/slugs/<name>/free")
def admin_free(name):
    """Free a name, whatever its status, by removing its row: for a name held
    by someone who should not have it. A tombstone keeps a name occupied."""
    denied = _admin_error()
    if denied:
        return denied
    if not store.delete(name):
        return jsonify(error="'{}' does not exist".format(name)), 404
    return jsonify(name=name, status="free")


@registry.delete("/admin/slugs/<name>")
def admin_delete(name):
    """Tombstone a slug. The row is kept so the name cannot be re-registered."""
    denied = _admin_error()
    if denied:
        return denied
    body = request.get_json(silent=True) or {}
    if not store.tombstone(name, body.get("notes")):
        return jsonify(error="'{}' does not exist".format(name)), 404
    return jsonify(name=name, status="tombstoned")
