import os
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

_session_dir = tempfile.TemporaryDirectory()
os.environ.setdefault("FLASK_ENV", "development")
os.environ.setdefault("FLASK_SECRET", "test-secret")
os.environ.setdefault("GITHUB_CLIENT_ID", "test-client")
os.environ.setdefault("GITHUB_CLIENT_SECRET", "test-client-secret")
os.environ.setdefault("SESSION_DIR", _session_dir.name)
os.environ.setdefault("DB_PATH", os.path.join(_session_dir.name, "import.db"))
os.environ.setdefault(
    "RELAY_DB_PATH", os.path.join(_session_dir.name, "relay.db")
)

from broker import app as broker  # noqa: E402
from broker import registry, slug_validation  # noqa: E402
from broker.slug_db import Store  # noqa: E402

ADMIN_TOKEN = "test-admin-token"
AUTH = {"Authorization": "Bearer " + ADMIN_TOKEN}


def github_repo_response(status=200, push=True, name=""):
    """A GET /repositories/<id> response as /register's ownership check sees it."""
    return SimpleNamespace(
        ok=200 <= status < 300,
        status_code=status,
        headers={},
        json=lambda: {"name": name, "permissions": {"push": push}},
    )


class RegistryTest(unittest.TestCase):
    def setUp(self):
        broker.app.config["TESTING"] = True
        # The suite's requests all arrive within a second, which would trip the
        # 20/s default limit; rate limiting is not under test here.
        broker.limiter.enabled = False
        self.addCleanup(lambda: setattr(broker.limiter, "enabled", True))
        self.client = broker.app.test_client()
        self._db_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self._db_dir.cleanup)
        # A fresh store per test; the routes read the module attribute.
        registry.store = Store(os.path.join(self._db_dir.name, "slugs.db"))
        os.environ["ADMIN_TOKEN"] = ADMIN_TOKEN
        os.environ["ADMIN_ROUTES_ENABLED"] = "1"
        # /register verifies push permission on the repo at GitHub; most tests
        # here are about the name lifecycle, so answer as a repo the caller
        # can push to. The ownership tests below change the return value.
        patcher = patch.object(
            registry.requests, "get", return_value=github_repo_response()
        )
        self.github_get = patcher.start()
        self.addCleanup(patcher.stop)
        self.authenticate()

    def authenticate(self, login="alice"):
        with self.client.session_transaction() as current:
            current["githubToken"] = "server-side-token"
            current["userLogin"] = login

    def log_out(self):
        with self.client.session_transaction() as current:
            current.clear()

    def register(
        self, name, repo_id=12345, forge="github", claim_token=None, github=None
    ):
        """The SPA registers a name against a created repo's (forge, id); the
        repository GitHub reports is named after it unless `github` says
        otherwise."""
        self.github_get.return_value = github or github_repo_response(name=name)
        return self.client.post(
            "/registry/register",
            json={
                "name": name,
                "repo_id": repo_id,
                "forge": forge,
                "claim_token": claim_token,
            },
        )

    def claim(self, name, **body):
        """The SPA holds a name before the repo it will belong to exists."""
        return self.client.post("/registry/claim", json={"name": name, **body})

    def lookup(self, name):
        return self.client.get("/registry/api/slug/" + name)

    def expire_claim(self, name):
        """Backdate a claim, standing in for CLAIM_TTL_MINUTES passing."""
        conn = sqlite3.connect(registry.store.db_path)
        try:
            with conn:
                conn.execute(
                    "UPDATE slugs SET expires_at = '2020-01-01T00:00:00+00:00'"
                    " WHERE name = ?",
                    (name,),
                )
        finally:
            conn.close()

    # ------------------------------------------------------------ happy path

    def test_register_then_resolve(self):
        r = self.register("lute-tablature", repo_id=987)
        self.assertEqual(r.status_code, 201)
        self.assertEqual(
            r.get_json(),
            {
                "name": "lute-tablature",
                "status": "active",
                "forge": "github",
                "repo_id": 987,
            },
        )
        self.assertEqual(
            self.lookup("lute-tablature").get_json(),
            {
                "name": "lute-tablature",
                "status": "active",
                "forge": "github",
                "repo_id": 987,
            },
        )

    def test_register_is_idempotent_for_same_repo(self):
        self.assertEqual(
            self.register("same-name", repo_id=42).status_code, 201
        )
        # A retry with the same repo id succeeds (200), not a collision.
        r = self.register("same-name", repo_id=42)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["repo_id"], 42)

    def test_register_collision_different_repo_is_409(self):
        self.assertEqual(self.register("hot-name", repo_id=1).status_code, 201)
        r = self.register("hot-name", repo_id=2)
        self.assertEqual(r.status_code, 409)
        self.assertIn("already taken", r.get_json()["error"])
        self.assertEqual(r.get_json()["reason"], "name_taken")

    # ---------------------------------------------------------------- claims

    def test_claim_then_register_needs_the_claims_own_token(self):
        r = self.claim("held-name")
        self.assertEqual(r.status_code, 201)
        body = r.get_json()
        self.assertEqual(body["status"], "pending")
        self.assertTrue(body["claim_token"])

        self.assertEqual(
            self.register(
                "held-name", repo_id=77, claim_token="not-it"
            ).status_code,
            409,
        )
        r = self.register(
            "held-name", repo_id=77, claim_token=body["claim_token"]
        )
        self.assertEqual(r.status_code, 201)
        self.assertEqual(
            self.lookup("held-name").get_json()["status"], "active"
        )

    def test_claimed_name_is_occupied_but_not_a_campaign(self):
        self.claim("mid-setup")
        self.assertEqual(
            self.lookup("mid-setup").get_json(),
            {
                "name": "mid-setup",
                "status": "pending",
                "forge": None,
                "repo_id": None,
            },
        )
        # Nobody else can claim or register it while the claim stands.
        self.assertEqual(self.claim("mid-setup").status_code, 409)
        self.assertEqual(self.register("mid-setup", repo_id=2).status_code, 409)

    def test_release_frees_a_claimed_name(self):
        token = self.claim("second-thoughts").get_json()["claim_token"]
        # The wrong token gives nothing away.
        r = self.client.delete(
            "/registry/claim/second-thoughts", json={"claim_token": "nope"}
        )
        self.assertEqual(r.status_code, 404)
        self.assertEqual(
            self.lookup("second-thoughts").get_json()["status"], "pending"
        )

        r = self.client.delete(
            "/registry/claim/second-thoughts", json={"claim_token": token}
        )
        self.assertEqual(r.status_code, 200)
        self.assertEqual(
            self.lookup("second-thoughts").get_json()["status"], "free"
        )
        self.assertEqual(self.claim("second-thoughts").status_code, 201)

    def test_a_claim_repeated_with_its_token_is_extended(self):
        token = "a" * 48
        first = self.claim("lost-answer", claim_token=token)
        self.assertEqual(first.get_json()["claim_token"], token)
        with patch.object(registry, "CLAIM_TTL_MINUTES", 48 * 60):
            again = self.claim("lost-answer", claim_token=token)
        self.assertEqual(again.status_code, 201)
        expires_at = again.get_json()["expires_at"]
        self.assertGreater(expires_at, first.get_json()["expires_at"])
        self.assertEqual(
            registry.store.get("lost-answer")["expires_at"], expires_at
        )

        # Under another token or for another login the name is taken.
        self.assertEqual(self.claim("lost-answer").status_code, 409)
        self.authenticate("mallory")
        self.assertEqual(
            self.claim("lost-answer", claim_token=token).status_code, 409
        )
        # So is a campaign's name under the token it was registered with.
        self.authenticate("alice")
        self.register("lost-answer", repo_id=4, claim_token=token)
        self.assertEqual(
            self.claim("lost-answer", claim_token=token).status_code, 409
        )

    def test_repeating_a_claim_does_not_count_against_the_limit(self):
        token = "a" * 48
        self.claim("repeated", claim_token=token)
        for i in range(registry.MAX_PENDING_CLAIMS - 1):
            self.claim(f"held-{i:02d}")
        self.assertEqual(self.claim("one-too-many").status_code, 429)
        self.assertEqual(
            self.claim("repeated", claim_token=token).status_code, 201
        )
        # Nor once it has run out and another claim has taken its place.
        self.expire_claim("repeated")
        self.assertEqual(self.claim("held-more").status_code, 201)
        self.assertEqual(
            self.claim("repeated", claim_token=token).status_code, 201
        )

    def test_simultaneous_claims_under_one_token_all_hold_the_name(self):
        expires_at = registry.in_minutes_iso(60)
        with ThreadPoolExecutor(8) as pool:
            held = list(
                pool.map(
                    lambda _: registry.store.create_pending(
                        "twice-sent", "a" * 48, expires_at, "alice", 1
                    ),
                    range(8),
                )
            )
        self.assertEqual(held, [True] * 8)

    def test_claim_refuses_a_malformed_token(self):
        for token in ("", "short", "a" * 65, "a" * 40 + "\n", 7, ["a" * 40]):
            with self.subTest(token=token):
                r = self.claim("fine-name", claim_token=token)
                self.assertEqual(r.status_code, 400)
        self.assertEqual(self.lookup("fine-name").get_json()["status"], "free")

    def test_expired_claim_occupies_nothing(self):
        self.claim("abandoned")
        self.expire_claim("abandoned")
        # Reported free, and free to take.
        self.assertEqual(self.lookup("abandoned").get_json()["status"], "free")
        self.assertEqual(self.claim("abandoned").status_code, 201)

    def test_running_out_does_not_revoke_the_claims_own_token(self):
        # A slow setup keeps the right to its name: the claim running out only
        # lets someone else take it, so an untaken name still activates after.
        token = self.claim("slow-setup").get_json()["claim_token"]
        self.expire_claim("slow-setup")
        r = self.register("slow-setup", repo_id=31, claim_token=token)
        self.assertEqual(r.status_code, 201)

    def test_taken_over_claim_can_no_longer_activate(self):
        token = self.claim("contested").get_json()["claim_token"]
        self.expire_claim("contested")
        self.assertEqual(
            self.claim("contested").status_code, 201
        )  # someone else takes it
        r = self.register("contested", repo_id=9, claim_token=token)
        self.assertEqual(r.status_code, 409)

    def test_claim_refuses_occupied_and_invalid_names(self):
        self.register("live-already", repo_id=3)
        self.assertEqual(self.claim("live-already").status_code, 409)
        self.assertEqual(self.claim("Bad--Name").status_code, 422)
        self.assertEqual(self.claim("admin").status_code, 422)

    # ----------------------------------------------------------- session gate

    def test_claim_register_and_release_require_the_session(self):
        token = self.claim("mine").get_json()["claim_token"]
        self.log_out()
        self.assertEqual(self.claim("logged-out").status_code, 401)
        self.assertEqual(
            self.register("logged-out", repo_id=8).status_code, 401
        )
        r = self.client.delete(
            "/registry/claim/mine", json={"claim_token": token}
        )
        self.assertEqual(r.status_code, 401)
        # The resolver stays public: logged-out visitors browse campaigns by name.
        self.assertEqual(self.lookup("mine").get_json()["status"], "pending")

    # ------------------------------------------------------------- api states

    def test_api_slug_reports_states(self):
        self.assertEqual(
            self.lookup("nope-yet").get_json(),
            {
                "name": "nope-yet",
                "status": "free",
                "forge": None,
                "repo_id": None,
            },
        )
        self.assertEqual(self.lookup("admin").get_json()["status"], "reserved")
        self.assertEqual(self.lookup("Bad--Name").status_code, 400)

    # -------------------------------------------------------------- ownership

    def test_register_verifies_push_permission_with_the_sessions_token(self):
        self.assertEqual(
            self.register("owned-name", repo_id=555).status_code, 201
        )
        url = self.github_get.call_args.args[0]
        self.assertEqual(url, "https://api.github.com/repositories/555")
        headers = self.github_get.call_args.kwargs["headers"]
        self.assertEqual(headers["Authorization"], "token server-side-token")

    def test_register_refuses_repos_the_caller_cannot_push_to(self):
        for label, github, forge, status, error in (
            (
                "no push permission",
                github_repo_response(push=False),
                "github",
                403,
                "push permission",
            ),
            (
                "unknown repo",
                github_repo_response(status=404),
                "github",
                404,
                None,
            ),
            ("non-github forge", github_repo_response(), "gitlab", 404, None),
        ):
            with self.subTest(label=label):
                self.github_get.reset_mock()
                r = self.register(
                    "not-mine", repo_id=666, forge=forge, github=github
                )
                self.assertEqual(r.status_code, status)
                if error:
                    self.assertIn(error, r.get_json()["error"])
                self.assertEqual(
                    self.lookup("not-mine").get_json()["status"], "free"
                )
                if forge != "github":
                    self.github_get.assert_not_called()

    def test_register_passes_on_an_ended_session_and_a_rate_limit(self):
        for status, headers, expected in (
            (401, {}, 401),
            (403, {"Retry-After": "60"}, 403),
            (429, {"X-RateLimit-Remaining": "0"}, 429),
            (403, {}, 502),
            (500, {}, 502),
        ):
            with self.subTest(status=status, headers=headers):
                github = github_repo_response(status=status)
                github.headers = headers
                github.json = lambda: {"message": "GitHub says no"}
                r = self.register("not-yet", github=github)
                self.assertEqual(r.status_code, expected)
                if expected == 502:
                    self.assertIn(str(status), r.get_json()["error"])
                    continue
                self.assertEqual(r.get_json(), {"message": "GitHub says no"})
                self.assertEqual(r.headers["X-Lets-Encode-Upstream"], "github")
                for name, value in headers.items():
                    self.assertEqual(r.headers[name], value)

    # ----------------------------------------------------- validation at HTTP

    def test_register_rejects_invalid_and_reserved_names(self):
        # test_app_origin_top_level_paths_are_unregistrable covers the names
        # the app origin serves; these are reserved names it does not list.
        for name, error in (
            ("ab", "3-40 characters"),
            ("Nope", "3-40 characters"),
            ("-abc", "3-40 characters"),
            ("abc-", "3-40 characters"),
            ("ab--cd", "3-40 characters"),
            ("my_name", "3-40 characters"),
            ("api", "reserved"),
            ("static", "reserved"),
            ("campaign", "reserved"),
        ):
            with self.subTest(name=name):
                r = self.register(name)
                self.assertEqual(r.status_code, 422)
                self.assertIn(error, r.get_json()["error"])

    def test_register_requires_an_integer_repo_id(self):
        r = self.client.post(
            "/registry/register", json={"name": "fine-name", "repo_id": "12"}
        )
        self.assertEqual(r.status_code, 422)

    def test_app_origin_top_level_paths_are_unregistrable(self):
        # A campaign lives at /<name> on the app's own origin, so every
        # top-level path the origin serves must never be claimable as a
        # campaign name: it must fail slug syntax or be reserved. Covers the
        # SvelteKit routes, the static root files, SvelteKit's own mounts, the
        # reverse-proxy / vite mounts (README.md §6, vite.config.js), and the
        # directories the build writes (ocr/, vite.config.js).
        root = Path(__file__).resolve().parent.parent
        names = {
            entry.name
            for entry in (root / "src" / "routes").iterdir()
            if entry.is_dir() and not entry.name.startswith("[")
        }
        names |= {entry.name for entry in (root / "static").iterdir()}
        names |= {"_app", "auth", "registry", "ocr"}
        for name in names:
            with self.subTest(name=name):
                self.assertIsNotNone(slug_validation.registration_error(name))

    def test_the_app_checks_names_with_the_same_pattern(self):
        # The app pre-checks a name as it is typed (campaign-handle.ts); its
        # pattern must be the registry's.
        root = Path(__file__).resolve().parent.parent
        source = (root / "src" / "lib" / "campaign-handle.ts").read_text()
        self.assertIn(
            "const SLUG_RE = /{}/;".format(slug_validation.SLUG_RE.pattern),
            source,
        )

    # ---------------------------------------------------- names and owners

    def test_register_requires_the_repository_to_carry_the_name(self):
        r = self.register(
            "my-campaign",
            repo_id=5,
            github=github_repo_response(name="something-else"),
        )
        self.assertEqual(r.status_code, 409)
        self.assertIn("something-else", r.get_json()["error"])
        self.assertEqual(r.get_json()["reason"], "repo_name")
        self.assertEqual(
            self.lookup("my-campaign").get_json()["status"], "free"
        )
        # Case does not matter: GitHub keeps a repository name's case.
        r = self.register(
            "my-campaign",
            repo_id=5,
            github=github_repo_response(name="My-Campaign"),
        )
        self.assertEqual(r.status_code, 201)

    def test_one_repository_is_the_campaign_of_one_name(self):
        self.assertEqual(
            self.register("first-name", repo_id=7).status_code, 201
        )
        # The repository renamed on GitHub still has its first name.
        r = self.register("second-name", repo_id=7)
        self.assertEqual(r.status_code, 409)
        self.assertIn("first-name", r.get_json()["error"])
        self.assertEqual(r.get_json()["reason"], "repo_taken")
        token = self.claim("third-name").get_json()["claim_token"]
        r = self.register("third-name", repo_id=7, claim_token=token)
        self.assertEqual(r.status_code, 409)
        self.assertEqual(
            self.lookup("third-name").get_json()["status"], "pending"
        )

    def test_a_claim_works_only_for_the_login_that_made_it(self):
        token = self.claim("alices-setup").get_json()["claim_token"]
        self.authenticate("mallory")
        r = self.client.delete(
            "/registry/claim/alices-setup", json={"claim_token": token}
        )
        self.assertEqual(r.status_code, 404)
        r = self.register("alices-setup", repo_id=11, claim_token=token)
        self.assertEqual(r.status_code, 409)
        self.authenticate("alice")
        r = self.register("alices-setup", repo_id=11, claim_token=token)
        self.assertEqual(r.status_code, 201)

    def test_one_login_holds_a_limited_number_of_claims(self):
        for i in range(registry.MAX_PENDING_CLAIMS):
            self.assertEqual(self.claim(f"held-{i:02d}").status_code, 201)
        r = self.claim("one-too-many")
        self.assertEqual(r.status_code, 429)
        self.assertEqual(r.get_json()["reason"], "too_many_claims")
        # Someone else may still claim.
        self.authenticate("bob")
        self.assertEqual(self.claim("bobs-name").status_code, 201)

    def test_admin_free_makes_a_name_available(self):
        self.assertEqual(
            self.client.post(
                "/registry/admin/slugs/nobody/free", headers=AUTH
            ).status_code,
            404,
        )
        self.register("squatted", repo_id=13)
        self.assertEqual(
            self.client.post("/registry/admin/slugs/squatted/free").status_code,
            401,
        )
        r = self.client.post(
            "/registry/admin/slugs/squatted/free", headers=AUTH
        )
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.lookup("squatted").get_json()["status"], "free")

    # ------------------------------------------------------------- tombstones

    def test_tombstone_prevents_reregistration(self):
        r = self.client.delete(
            "/registry/admin/slugs/never-existed", headers=AUTH
        )
        self.assertEqual(r.status_code, 404)

        self.register("doomed-name")
        r = self.client.delete(
            "/registry/admin/slugs/doomed-name",
            headers=AUTH,
            json={"notes": "abusive"},
        )
        self.assertEqual(r.status_code, 200)
        self.assertEqual(
            self.lookup("doomed-name").get_json()["status"], "tombstoned"
        )
        # A tombstoned name stays occupied: re-registration collides.
        self.assertEqual(
            self.register("doomed-name", repo_id=999).status_code, 409
        )

    # ------------------------------------------------------------------ admin

    def test_admin_requires_token(self):
        self.assertEqual(
            self.client.get("/registry/admin/slugs").status_code, 401
        )
        self.assertEqual(
            self.client.get(
                "/registry/admin/slugs",
                headers={"Authorization": "Bearer wrong"},
            ).status_code,
            401,
        )
        self.assertEqual(
            self.client.get("/registry/admin/slugs", headers=AUTH).status_code,
            200,
        )

    def test_admin_disabled_without_token_or_enable_flag(self):
        # ADMIN_TOKEN alone (e.g. set for CLI use) must not expose the routes.
        for var in ("ADMIN_TOKEN", "ADMIN_ROUTES_ENABLED"):
            with self.subTest(label=var):
                value = os.environ.pop(var)
                try:
                    r = self.client.get("/registry/admin/slugs", headers=AUTH)
                    self.assertEqual(r.status_code, 503)
                finally:
                    os.environ[var] = value

    def test_admin_list(self):
        self.register("one-name", repo_id=321)
        r = self.client.get("/registry/admin/slugs", headers=AUTH)
        self.assertEqual(r.status_code, 200)
        rows = r.get_json()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["name"], "one-name")
        self.assertEqual(rows[0]["status"], "active")
        self.assertEqual(rows[0]["repo_id"], 321)


if __name__ == "__main__":
    unittest.main()
