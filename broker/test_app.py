import importlib
import io
import json
import logging
import os
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

_session_dir = tempfile.TemporaryDirectory()
os.environ["FLASK_ENV"] = "development"
os.environ["FLASK_SECRET"] = "test-secret"
os.environ["GITHUB_CLIENT_ID"] = "test-client"
os.environ["GITHUB_CLIENT_SECRET"] = "test-client-secret"
os.environ["SESSION_DIR"] = _session_dir.name
# Wrap the app in ProxyFix as the deployed broker is (one reverse proxy).
os.environ["PROXY_FIX_X_FOR"] = "1"
# Keep the registry's and the relays' import-time stores out of
# broker/instance/ during tests.
os.environ.setdefault("DB_PATH", os.path.join(_session_dir.name, "slugs.db"))
os.environ.setdefault(
    "RELAY_DB_PATH", os.path.join(_session_dir.name, "relay.db")
)

from broker import app as broker  # noqa: E402
from broker.registry import github_refusal  # noqa: E402
from flask.testing import FlaskClient  # noqa: E402


class ClosingClient(FlaskClient):
    """Reads and closes each response, as the server does once it is sent,
    which gives a relay request's slot back (in_relay_slot)."""

    def open(self, *args, **kwargs):
        kwargs.setdefault("buffered", True)
        return super().open(*args, **kwargs)


class BrokerTest(unittest.TestCase):
    def setUp(self):
        broker.app.config["TESTING"] = True
        broker.app.test_client_class = ClosingClient
        self.addCleanup(setattr, broker.app, "test_client_class", None)
        self.client = broker.app.test_client()
        patcher = patch.object(broker, "relay_use", broker.RelayUse())
        patcher.start()
        self.addCleanup(patcher.stop)
        relay_dir = tempfile.TemporaryDirectory()
        self.addCleanup(relay_dir.cleanup)
        self.relay_store = broker.RelayStore(
            os.path.join(relay_dir.name, "relay.db")
        )
        patcher = patch.object(broker, "relay_store", self.relay_store)
        patcher.start()
        self.addCleanup(patcher.stop)
        # An HTTP request no test has patched fails the test instead of
        # reaching the network; 127.0.0.1 (a test's own server) is reached.
        send = broker.requests.adapters.HTTPAdapter.send

        def local_only(adapter, prepared, **options):
            if urlsplit(prepared.url).hostname != "127.0.0.1":
                raise AssertionError("unpatched request to " + prepared.url)
            return send(adapter, prepared, **options)

        patcher = patch.object(
            broker.requests.adapters.HTTPAdapter, "send", local_only
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    def without_rate_limits(self):
        patcher = patch.object(broker.limiter, "enabled", False)
        patcher.start()
        self.addCleanup(patcher.stop)

    def authenticate(self, login="alice"):
        with self.client.session_transaction() as current:
            current["githubToken"] = "server-side-token"
            current["userLogin"] = login

    def known_campaigns(self, *names):
        with self.client.session_transaction() as current:
            current["campaignRepos"] = {name: time.time() for name in names}

    def test_return_path_is_same_origin_and_auth_error_preserves_query(self):
        self.assertEqual(
            broker.safe_return_path("/campaign/my-campaign?view=table"),
            "/campaign/my-campaign?view=table",
        )
        for unsafe in (
            "https://evil.test/",
            "//evil.test/",
            "///evil.test/",
            "/\\evil.test/",
            "javascript:alert(1)",
        ):
            self.assertEqual(broker.safe_return_path(unsafe), "/campaigns")

        # A failed login comes back as a code, never as the error's text.
        declined = RuntimeError("the user declined <b>")
        declined.error = "access_denied"
        for error, code in (
            (declined, "denied"),
            (RuntimeError("x"), "failed"),
        ):
            with self.client.session_transaction() as current:
                current["return_to:s1"] = "/campaign/my-campaign?view=table"
            with patch.object(
                broker.github, "authorize_access_token", side_effect=error
            ):
                response = self.client.get("/authorize?state=s1")
            location = urlsplit(response.headers["Location"])
            self.assertEqual(location.path, "/campaign/my-campaign")
            self.assertEqual(
                parse_qs(location.query),
                {"view": ["table"], "auth_error": [code]},
            )

    def test_a_login_the_session_no_longer_knows_ends_in_the_app(self):
        # The session file is gone, as after PRELOGIN_S.
        response = self.client.get("/authorize?state=gone&code=x")
        location = urlsplit(response.headers["Location"])
        self.assertEqual(
            (location.path, parse_qs(location.query)),
            ("/campaigns", {"auth_error": ["state"]}),
        )
        self.assertGreaterEqual(
            broker.SessionFiles.PRELOGIN_S, broker.github.framework.expires_in
        )

    def test_login_uses_state_pkce_and_the_required_scopes(self):
        response = self.client.get("/login?return_to=/campaign")
        params = parse_qs(urlsplit(response.headers["Location"]).query)

        self.assertEqual(params["scope"], ["public_repo notifications"])
        self.assertEqual(params["code_challenge_method"], ["S256"])
        self.assertTrue(params["code_challenge"][0])
        self.assertTrue(params["state"][0])

    def test_login_is_rate_limited_per_network_and_overall(self):
        broker.limiter.reset()
        self.addCleanup(broker.limiter.reset)

        def login(address):
            response = self.client.get(
                "/login?return_to=/campaigns",
                headers={"X-Forwarded-For": address},
            )
            return urlsplit(response.headers["Location"])

        # Addresses of one IPv6 /64 network count together; past the limit
        # the browser is sent back to the app with a code it explains.
        sent = [login(f"2001:db8:1:2::{n:x}") for n in range(31)]
        self.assertEqual(
            {location.netloc for location in sent[:30]}, {"github.com"}
        )
        self.assertEqual(
            (sent[30].path, parse_qs(sent[30].query)),
            ("/campaigns", {"auth_error": ["busy"]}),
        )
        # Every client together has a ceiling as well.
        broker.limiter.reset()
        sent = [login(f"10.0.{n // 250}.{n % 250}") for n in range(301)]
        self.assertEqual(
            {location.netloc for location in sent[:300]}, {"github.com"}
        )
        self.assertEqual(parse_qs(sent[300].query), {"auth_error": ["busy"]})

    def test_rate_limits_key_ipv6_by_network(self):
        for address, key in (
            ("198.51.100.7", "198.51.100.7"),
            ("::ffff:198.51.100.7", "198.51.100.7"),
            ("2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"),
        ):
            with broker.app.test_request_context(
                "/login", environ_base={"REMOTE_ADDR": address}
            ):
                self.assertEqual(broker.client_network(), key, address)

    def test_a_session_without_a_token_is_kept_for_the_login_only(self):
        with tempfile.TemporaryDirectory() as directory:
            files = broker.SessionFiles(directory, "test-secret")
            files.set("pre", {"return_to": "/"}, timeout=43200)
            files.set("in", {"githubToken": "t"}, timeout=43200)

            def expires(key):
                with open(files._get_filename(key), "rb") as f:
                    return struct.unpack("I", f.read(4))[0] - time.time()

            self.assertLessEqual(expires("pre"), broker.SessionFiles.PRELOGIN_S)
            self.assertGreater(expires("in"), 43000)

    def test_session_files_are_removed_when_expired_and_not_for_their_number(
        self,
    ):
        with tempfile.TemporaryDirectory() as directory:
            files = broker.SessionFiles(directory, "test-secret")
            with patch("cachelib.file.time", return_value=time.time() - 86400):
                files.set("expired", {"userLogin": "a"}, timeout=3600)
            # More live files than a FileSystemCache threshold of 1000 keeps.
            for n in range(1001):
                files.set(f"live-{n}", {"userLogin": "b"}, timeout=3600)
            self.sweep(files)

            self.assertFalse(os.path.exists(files._get_filename("expired")))
            for n in range(1001):
                self.assertTrue(
                    os.path.exists(files._get_filename(f"live-{n}"))
                )

    def test_session_files_hold_the_token_encrypted(self):
        with tempfile.TemporaryDirectory() as directory:
            files = broker.SessionFiles(directory, "test-secret")
            files.set("in", {"githubToken": "gho_plain", "userLogin": "a"})
            with open(files._get_filename("in"), "rb") as f:
                self.assertNotIn(b"gho_plain", f.read())
            self.assertEqual(
                files.get("in"), {"githubToken": "gho_plain", "userLogin": "a"}
            )
            # Another key reads the session without its token.
            other = broker.SessionFiles(directory, "other-secret")
            self.assertEqual(other.get("in"), {})

    def sweep(self, files):
        """Remove expired files as the next due write does, to the end."""
        if files._sweep:
            files._sweep.join()
        files._next_sweep = 0
        files.set("next", {"userLogin": "c"}, timeout=3600)
        files._sweep.join()

    def session_files(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        return broker.SessionFiles(directory.name, "test-secret")

    def test_expired_sessions_have_their_tokens_revoked(self):
        files = self.session_files()
        with patch("cachelib.file.time", return_value=time.time() - 86400):
            files.set("expired", {"githubToken": "old"}, timeout=3600)
            files.set("no-token", {"userLogin": "a"}, timeout=3600)
        files.set("live", {"githubToken": "current"}, timeout=3600)
        # A file whose token GitHub did not revoke is tried again.
        with patch.object(
            broker, "revoke_github_token", return_value=False
        ) as revoke:
            self.sweep(files)
            revoke.assert_called_once_with("old")
            self.assertTrue(os.path.exists(files._get_filename("expired")))
            self.assertFalse(os.path.exists(files._get_filename("no-token")))
            revoke.return_value = True
            self.sweep(files)
            self.assertEqual(revoke.call_count, 2)
            self.assertFalse(os.path.exists(files._get_filename("expired")))
            self.sweep(files)
            self.assertEqual(revoke.call_count, 2)
        self.assertTrue(os.path.exists(files._get_filename("live")))

    def test_a_token_that_cannot_be_revoked_is_given_up_after_a_while(self):
        files = self.session_files()
        long_ago = time.time() - files.REVOKE_RETRY_S - 7200
        with patch("cachelib.file.time", return_value=long_ago):
            files.set("expired", {"githubToken": "old"}, timeout=3600)
        with patch.object(
            broker, "revoke_github_token", return_value=False
        ) as revoke:
            self.sweep(files)
        revoke.assert_called_once_with("old")
        self.assertFalse(os.path.exists(files._get_filename("expired")))

    def test_a_sweep_neither_blocks_a_write_nor_overlaps_another(self):
        files = self.session_files()
        with patch("cachelib.file.time", return_value=time.time() - 86400):
            files.set("expired", {"githubToken": "old"}, timeout=3600)
        files._sweep.join()
        started, go_on = threading.Event(), threading.Event()

        def slow_revoke(_token):
            started.set()
            return go_on.wait(10)

        with patch.object(
            broker, "revoke_github_token", side_effect=slow_revoke
        ) as revoke:
            files._next_sweep = 0
            files.set("one", {"userLogin": "a"})
            self.assertTrue(started.wait(10))
            running = files._sweep
            files._next_sweep = 0
            self.assertTrue(files.set("two", {"userLogin": "a"}))
            self.assertIs(files._sweep, running)
            go_on.set()
            running.join()
        revoke.assert_called_once_with("old")

    def test_a_session_written_during_the_sweep_is_kept(self):
        files = self.session_files()
        with patch("cachelib.file.time", return_value=time.time() - 86400):
            files.set("busy", {"githubToken": "old"}, timeout=3600)

        def written_meanwhile(_token):
            files.set("busy", {"githubToken": "new"}, timeout=3600)
            return True

        with patch.object(
            broker, "revoke_github_token", side_effect=written_meanwhile
        ):
            self.sweep(files)
        self.assertEqual(files.get("busy"), {"githubToken": "new"})

    def test_an_ended_session_is_not_written_back(self):
        files = self.session_files()
        files.set("s", {"githubToken": "t"}, timeout=3600)
        self.assertTrue(files.delete("s"))
        self.assertFalse(files.set("s", {"githubToken": "t"}, timeout=3600))
        self.assertIsNone(files.get("s"))
        # The mark is removed like any expired file, and revokes nothing.
        with patch.object(files, "ENDED_S", 1), patch(
            "cachelib.file.time", return_value=time.time() - 3600
        ):
            files.delete("s")
        with patch.object(broker, "revoke_github_token") as revoke:
            self.sweep(files)
        revoke.assert_not_called()
        self.assertFalse(os.path.exists(files._get_filename("s")))
        # A key without a session leaves no file.
        self.assertTrue(files.delete("never"))
        self.assertFalse(os.path.exists(files._get_filename("never")))

    def test_an_ended_session_stays_ended_under_concurrent_writes(self):
        files = self.session_files()
        for n in range(50):
            key = f"s{n}"
            files.set(key, {"githubToken": "t"}, timeout=3600)
            barrier = threading.Barrier(8)

            def write():
                barrier.wait()
                for _ in range(3):
                    files.set(key, {"githubToken": "t"}, timeout=3600)

            def end():
                barrier.wait()
                files.delete(key)

            threads = [threading.Thread(target=write) for _ in range(7)]
            threads.append(threading.Thread(target=end))
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
            self.assertIsNone(files.get(key))

    def test_a_request_running_at_logout_does_not_restore_the_session(self):
        self.without_rate_limits()
        self.authenticate()
        before = self.client.get_cookie("lets_encode_session").value
        late = broker.app.test_client()
        late.set_cookie("lets_encode_session", before)

        def log_out_meanwhile(_full_name):
            with patch.object(broker, "revoke_github_token"):
                self.client.post("/logout")
            return {
                "template_repository": {"full_name": broker.CAMPAIGN_TEMPLATE}
            }

        with patch.object(
            broker, "fetch_repository", side_effect=log_out_meanwhile
        ), patch.object(
            broker.requests,
            "request",
            return_value=SimpleNamespace(
                content=b"{}", status_code=201, raw=SimpleNamespace(headers={})
            ),
        ):
            response = late.post(
                "/proxy/api.github.com/repos/o/r/git/blobs", json={}
            )
        self.assertEqual(response.status_code, 201)
        # The answer sets no cookie: the browser may hold a new session's.
        self.assertNotIn("Set-Cookie", response.headers)
        self.assertEqual(
            late.get("/proxy/api.github.com/user").status_code, 401
        )

        # A login right after, in the browser that logged out and in one that
        # still sends the ended session's cookie.
        for client in (self.client, late):
            client.get("/login?return_to=/a")
            sid = client.get_cookie("lets_encode_session").value
            self.assertNotEqual(sid, before)
            self.log_in(client)
            with client.session_transaction() as current:
                self.assertEqual(current["githubToken"], "fresh-token")

    def log_in(self, client, login="alice"):
        user = SimpleNamespace(ok=True, json=lambda: {"login": login})
        with patch.object(
            broker.github,
            "authorize_access_token",
            return_value={"access_token": "fresh-token"},
        ), patch.object(broker.github, "get", return_value=user):
            return client.get("/authorize")

    def test_a_login_the_server_cannot_store_is_an_error(self):
        self.without_rate_limits()

        def failing(*_args, **_options):
            raise OSError("disk full")

        def error_of(response):
            return parse_qs(urlsplit(response.headers["Location"]).query)

        with patch("cachelib.file.tempfile.mkstemp", failing):
            response = self.client.get("/login?return_to=/a")
        self.assertEqual(urlsplit(response.headers["Location"]).path, "/a")
        self.assertEqual(error_of(response), {"auth_error": ["storage"]})

        # Also when the browser has a session already.
        self.authenticate()
        with patch("cachelib.file.tempfile.mkstemp", failing):
            response = self.client.get("/login?return_to=/a")
            self.assertEqual(error_of(response), {"auth_error": ["storage"]})
            with patch.object(broker, "revoke_github_token") as revoke:
                response = self.log_in(self.client)
        self.assertEqual(error_of(response), {"auth_error": ["storage"]})
        self.assertEqual(
            [call.args for call in revoke.call_args_list],
            [("server-side-token",), ("fresh-token",)],
        )
        self.assertIsNone(self.client.get_cookie("lets_encode_session"))

    @unittest.skipIf(os.geteuid() == 0, "root writes to any directory")
    def test_the_broker_does_not_start_without_writable_session_storage(self):
        with tempfile.TemporaryDirectory() as directory:
            os.chmod(directory, 0o500)
            started = subprocess.run(
                [sys.executable, "-c", "import broker.app"],
                env={**os.environ, "SESSION_DIR": directory},
                cwd=os.path.dirname(os.path.dirname(__file__)),
                capture_output=True,
                text=True,
            )
        self.assertEqual(started.returncode, 1)
        self.assertIn("Cannot write to session directory", started.stderr)

    def test_proxy_requires_authentication_and_rejects_other_hosts(self):
        self.assertEqual(
            self.client.get("/proxy/api.github.com/user").status_code, 401
        )
        self.authenticate()
        self.assertEqual(
            self.client.get("/proxy/api.github.com.evil.test/user").status_code,
            400,
        )

    def test_a_request_extends_the_session_lifetime(self):
        lifetime = int(broker.app.permanent_session_lifetime.total_seconds())
        upstream = SimpleNamespace(
            content=b'{"login":"alice"}',
            status_code=200,
            raw=SimpleNamespace(headers={"Content-Type": "application/json"}),
        )
        start = 1_800_000_000
        with patch.object(
            broker.github_session(), "request", return_value=upstream
        ):
            with patch("cachelib.file.time", return_value=start):
                self.authenticate()
            with patch("cachelib.file.time", return_value=start + 3600):
                self.client.get("/proxy/api.github.com/user")
            # Past the lifetime counted from login, within it counted from
            # the last request.
            with patch(
                "cachelib.file.time", return_value=start + lifetime + 60
            ):
                kept = self.client.get("/proxy/api.github.com/user")
            with patch(
                "cachelib.file.time",
                return_value=start + 2 * lifetime + 3600,
            ):
                ended = self.client.get("/proxy/api.github.com/user")

        self.assertEqual(kept.status_code, 200)
        self.assertEqual(ended.status_code, 401)

    def test_proxy_replaces_identity_headers_and_filters_the_response(self):
        self.authenticate()
        upstream = SimpleNamespace(
            content=b'{"login":"alice"}',
            status_code=200,
            raw=SimpleNamespace(
                headers={
                    "ETag": '"user-v1"',
                    "Cache-Control": "private",
                    "Set-Cookie": "upstream=bad; Path=/",
                    "Content-Type": "application/json",
                    "X-RateLimit-Resource": "core",
                    "X-RateLimit-Limit": "5000",
                    "X-RateLimit-Remaining": "4998",
                    "X-GitHub-Request-Id": "request-1",
                }
            ),
        )

        with patch.object(
            broker.github_session(), "request", return_value=upstream
        ) as request_upstream:
            with self.assertLogs(broker.app.logger.name, level="INFO") as logs:
                response = self.client.get(
                    "/proxy/api.github.com/user?detail=full",
                    headers={
                        "Authorization": "Bearer browser-token",
                        "If-None-Match": '"user-v0"',
                        "X-GitHub-Api-Version": "2022-11-28",
                        "X-HTTP-Method-Override": "DELETE",
                    },
                )

        method, url = request_upstream.call_args.args
        options = request_upstream.call_args.kwargs
        self.assertEqual(
            (method, url), ("GET", "https://api.github.com/user?detail=full")
        )
        self.assertEqual(
            options["headers"]["Authorization"], "token server-side-token"
        )
        # Only the headers the app's calls carry go upstream.
        self.assertEqual(
            {
                k: v
                for k, v in options["headers"].items()
                if k != "Authorization"
            },
            {
                "If-None-Match": '"user-v0"',
                "X-GitHub-Api-Version": "2022-11-28",
            },
        )
        self.assertFalse(options["allow_redirects"])
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.assertEqual(response.headers["ETag"], '"user-v1"')
        self.assertEqual(response.headers["X-Lets-Encode-Upstream"], "github")
        self.assertNotIn("upstream=bad", response.headers.getlist("Set-Cookie"))
        event = logs.output[0]
        self.assertIn('"endpoint":"/user"', event)
        self.assertIn('"remaining":"4998"', event)
        self.assertIn('"request_id":"request-1"', event)

    def test_proxy_relays_only_the_endpoints_the_app_calls(self):
        # More requests than the proxy's rate limit admits in a second.
        patcher = patch.object(broker.limiter, "enabled", False)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.authenticate()
        self.known_campaigns("o/r", "alice/r")
        upstream = SimpleNamespace(
            content=b"{}", status_code=200, raw=SimpleNamespace(headers={})
        )
        relayed = [
            ("GET", "user"),
            ("GET", "user/123"),
            ("GET", "repositories/42"),
            ("GET", "search/repositories?q=topic:t"),
            ("GET", "repos/o/r"),
            ("GET", "repos/o/r/contents/"),
            ("GET", "repos/o/r/contents/sources/a%20b.mei?ref=T1"),
            ("GET", "repos/o/r/branches/wip-T1"),
            ("GET", "repos/o/r/compare/main...fork:T1"),
            ("GET", "repos/o/r/commits/abc"),
            ("GET", "repos/o/r/git/commits/abc"),
            ("GET", "repos/o/r/git/ref/heads/main"),
            ("GET", "repos/o/r/collaborators/alice/permission"),
            ("GET", "repos/o/r/pulls?state=open"),
            ("GET", "repos/o/r/pulls/7"),
            ("GET", "repos/o/r/pulls/7/files?page=2"),
            ("GET", "repos/o/r/issues/7/comments?per_page=100"),
            ("GET", "repos/o/r/actions/workflows/caller.yml/runs?event=push"),
            ("GET", "repos/o/r/actions/runs/9"),
            ("GET", "repos/o/r/actions/runs/9/jobs"),
            ("GET", "repos/o/r/subscription"),
            ("GET", "repos/o/r/actions/policies"),
            (
                "POST",
                "repos/o/r/actions/policies",
                {
                    "name": "Allow campaign automation events",
                    "enforcement": "active",
                    "rules": [
                        {
                            "type": "restrict_action_events",
                            "parameters": {
                                "allowed_events": [
                                    "pull_request_target",
                                    "schedule",
                                    "workflow_dispatch",
                                ]
                            },
                        }
                    ],
                },
            ),
            ("POST", f"repos/{broker.CAMPAIGN_TEMPLATE}/generate"),
            ("POST", "repos/o/r/forks"),
            ("POST", "repos/alice/r/merge-upstream"),
            ("POST", "repos/o/r/pulls"),
            ("POST", "repos/o/r/issues/7/comments"),
            ("POST", "repos/o/r/git/blobs"),
            ("POST", "repos/o/r/git/trees"),
            ("POST", "repos/o/r/git/commits"),
            (
                "POST",
                "repos/o/r/git/refs",
                {"ref": "refs/heads/T1", "sha": "a"},
            ),
            (
                "POST",
                "repos/o/r/actions/workflows/caller.yml/dispatches",
                {"ref": "main"},
            ),
            ("PATCH", "repos/o/r/pulls/7"),
            ("PATCH", "repos/o/r/git/refs/heads/T1", {"sha": "a"}),
            ("PUT", "repos/o/r/topics"),
            ("PUT", "repos/o/r/subscription"),
            ("DELETE", "repos/o/r/git/refs/heads/wip/T1"),
            (
                "POST",
                "graphql",
                {
                    "query": "query($o: String!) { repository(owner: $o, name: $o) { id } }",
                    "variables": {"o": "o"},
                },
            ),
        ]
        refused = [
            ("DELETE", "repos/o/r"),
            ("PATCH", "repos/o/r"),
            ("POST", "user/repos"),
            ("PUT", "repos/o/r/collaborators/mallory"),
            ("POST", "repos/o/r/keys"),
            ("POST", "repos/o/r/hooks"),
            ("PUT", "repos/o/r/actions/permissions/workflow"),
            ("PUT", "repos/o/r/contents/x.mei"),
            ("DELETE", "repos/o/r/git/refs/tags/v1"),
            ("GET", "user/emails"),
            ("POST", "gists"),
            # Writes whose body does more than the app's own.
            (
                "PATCH",
                "repos/o/r/git/refs/heads/main",
                {"sha": "a", "force": True},
            ),
            ("POST", "repos/o/r/git/refs", {"ref": "refs/tags/v1", "sha": "a"}),
            (
                "POST",
                "repos/o/r/actions/workflows/caller.yml/dispatches",
                {"ref": "main", "inputs": {"x": "1"}},
            ),
            (
                "POST",
                "repos/o/r/actions/policies",
                {
                    "name": "Allow all events",
                    "enforcement": "active",
                    "rules": [
                        {
                            "type": "restrict_action_events",
                            "parameters": {
                                "allowed_events": [
                                    "pull_request_target",
                                    "schedule",
                                    "workflow_dispatch",
                                    "push",
                                ]
                            },
                        }
                    ],
                },
            ),
            (
                "POST",
                "repos/o/r/actions/policies",
                {"name": "No rules", "enforcement": "disabled", "rules": []},
            ),
            ("DELETE", "repos/o/r/actions/policies/1"),
            # GraphQL documents that write, or bodies that are not one query.
            (
                "POST",
                "graphql",
                {"query": "mutation { addStar(input: {}) { x } }"},
            ),
            (
                "POST",
                "graphql",
                {"query": "{ viewer { id } } mutation M { x }"},
            ),
            ("POST", "graphql", {"query": "{ viewer { id } }", "extra": 1}),
            ("POST", "graphql", ["{ viewer { id } }"]),
            (
                "POST",
                "graphql?query=mutation%20M%20%7B%20x%20%7D",
                {"query": "{ a }"},
            ),
        ]
        with patch.object(
            broker.github_session(), "request", return_value=upstream
        ) as request_upstream, patch.object(
            broker.requests, "request", request_upstream
        ):
            for method, path, *body in relayed:
                response = self.client.open(
                    f"/proxy/api.github.com/{path}",
                    method=method,
                    json=body[0] if body else None,
                )
                self.assertEqual(response.status_code, 200, (method, path))
            self.assertEqual(request_upstream.call_count, len(relayed))
            request_upstream.reset_mock()
            with self.assertLogs(broker.app.logger.name, level="WARNING"):
                for method, path, *body in refused:
                    response = self.client.open(
                        f"/proxy/api.github.com/{path}",
                        method=method,
                        json=body[0] if body else None,
                    )
                    self.assertEqual(response.status_code, 403, (method, path))
                    self.assertEqual(response.get_json()["source"], "broker")
            request_upstream.assert_not_called()

    def test_proxy_forwards_the_graphql_query_it_checked(self):
        self.authenticate()
        upstream = SimpleNamespace(
            content=b"{}", status_code=200, raw=SimpleNamespace(headers={})
        )
        with patch.object(
            broker.requests, "request", return_value=upstream
        ) as request_upstream:
            response = self.client.post(
                "/proxy/api.github.com/graphql",
                data='{"query": "mutation { x }", "query": "{ viewer { id } }"}',
            )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            json.loads(request_upstream.call_args.kwargs["data"]),
            {"query": "{ viewer { id } }"},
        )

    def test_proxy_forwards_the_actions_policy_it_checked(self):
        self.authenticate()
        self.known_campaigns("o/r")
        upstream = SimpleNamespace(
            content=b"{}", status_code=201, raw=SimpleNamespace(headers={})
        )
        rules = json.dumps(
            [
                {
                    "type": "restrict_action_events",
                    "parameters": {
                        "allowed_events": [
                            "pull_request_target",
                            "schedule",
                            "workflow_dispatch",
                        ]
                    },
                }
            ]
        )
        with patch.object(
            broker.requests, "request", return_value=upstream
        ) as request_upstream:
            response = self.client.post(
                "/proxy/api.github.com/repos/o/r/actions/policies",
                data='{"name": "p", "enforcement": "active", "rules": [], "rules": %s}'
                % rules,
            )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(
            json.loads(request_upstream.call_args.kwargs["data"]),
            {"name": "p", "enforcement": "active", "rules": json.loads(rules)},
        )

    def test_proxy_writes_only_to_campaign_repositories(self):
        self.authenticate()
        template = {"full_name": broker.CAMPAIGN_TEMPLATE}
        repositories = {
            "o/campaign": {"template_repository": template},
            "alice/campaign": {
                "fork": True,
                "parent": {"full_name": "o/campaign"},
            },
            "alice/project": {"template_repository": None},
            "alice/fork-of-project": {
                "fork": True,
                "parent": {"full_name": "alice/project"},
            },
        }

        def lookup(_method, url, **_options):
            name = url.split("/repos/", 1)[1]
            body = repositories.get(name)
            return SimpleNamespace(
                ok=body is not None,
                status_code=200 if body is not None else 404,
                json=lambda: body,
                content=b"{}",
                raw=SimpleNamespace(headers={}),
            )

        upstream = SimpleNamespace(
            content=b'{"full_name":"alice/new-campaign"}',
            status_code=201,
            raw=SimpleNamespace(headers={}),
            json=lambda: {"full_name": "alice/new-campaign"},
        )
        with patch.object(
            broker.github_session(), "request", side_effect=lookup
        ) as lookups, patch.object(
            broker.requests, "request", return_value=upstream
        ) as request_upstream:
            for name in ("o/campaign", "alice/campaign"):
                response = self.client.post(
                    f"/proxy/api.github.com/repos/{name}/git/blobs", json={}
                )
                self.assertEqual(response.status_code, 201, name)
            # A repository found to be a campaign is not looked up again.
            looked_up = lookups.call_count
            self.client.post(
                "/proxy/api.github.com/repos/o/campaign/git/blobs", json={}
            )
            self.assertEqual(lookups.call_count, looked_up)
            # A read is relayed with no lookup.
            self.client.get("/proxy/api.github.com/repos/alice/project")
            self.assertEqual(lookups.call_count, looked_up + 1)
            request_upstream.reset_mock()

            with self.assertLogs(broker.app.logger.name, level="WARNING"):
                for method, path in (
                    ("POST", "repos/alice/project/git/blobs"),
                    ("PATCH", "repos/alice/project/git/refs/heads/main"),
                    ("POST", "repos/alice/fork-of-project/pulls"),
                    ("POST", "repos/missing/repo/issues/1/comments"),
                    ("POST", "repos/alice/project/generate"),
                    ("PUT", "repos/alice/project/topics"),
                ):
                    response = self.client.open(
                        f"/proxy/api.github.com/{path}",
                        method=method,
                        json={"sha": "a"},
                    )
                    self.assertEqual(response.status_code, 403, path)
                    self.assertEqual(
                        response.get_json()["error"],
                        "Writes go to campaign repositories only",
                    )
            request_upstream.assert_not_called()

            # A repository /generate created takes writes without a lookup.
            looked_up = lookups.call_count
            created = self.client.post(
                f"/proxy/api.github.com/repos/{broker.CAMPAIGN_TEMPLATE}/generate",
                json={"owner": "alice", "name": "new-campaign"},
            )
            self.assertEqual(created.status_code, 201)
            response = self.client.put(
                "/proxy/api.github.com/repos/alice/New-Campaign/topics", json={}
            )
            self.assertEqual(response.status_code, 201)
            self.assertEqual(lookups.call_count, looked_up)

    def test_proxy_maps_a_failed_campaign_lookup(self):
        self.authenticate()
        with patch.object(
            broker.github_session(),
            "request",
            side_effect=broker.requests.Timeout,
        ), patch.object(broker.requests, "request") as request_upstream:
            response = self.client.post(
                "/proxy/api.github.com/repos/o/r/git/blobs", json={}
            )
        self.assertEqual(response.status_code, 504)
        request_upstream.assert_not_called()

    def test_proxy_passes_on_github_failures_of_the_campaign_lookup(self):
        self.without_rate_limits()
        self.authenticate()
        for status, headers, expected in (
            (401, {}, 401),
            (
                403,
                {"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": "99"},
                403,
            ),
            # A secondary rate limit leaves the hourly quota.
            (403, {"X-RateLimit-Remaining": "9", "Retry-After": "60"}, 403),
            (429, {}, 429),
            (403, {"X-RateLimit-Remaining": "9"}, 502),
            (500, {}, 502),
        ):
            failed = SimpleNamespace(
                ok=False,
                status_code=status,
                headers=headers,
                json=lambda: {"message": "GitHub says no"},
            )
            with patch.object(
                broker.github_session(), "request", return_value=failed
            ), patch.object(broker.requests, "request") as request_upstream:
                response = self.client.post(
                    "/proxy/api.github.com/repos/o/r/git/blobs", json={}
                )
            self.assertEqual(response.status_code, expected, status)
            self.assertNotEqual(
                (response.get_json() or {}).get("error"),
                "Writes go to campaign repositories only",
            )
            if expected != 502:
                for name, value in headers.items():
                    self.assertEqual(response.headers[name], value)
            if expected != 502:
                self.assertEqual(
                    response.headers.get("X-Lets-Encode-Upstream"),
                    "github",
                    status,
                )
            request_upstream.assert_not_called()

    def test_a_rate_limit_is_recognised_by_its_message(self):
        for message, passed_on in (
            ("You have exceeded a secondary rate limit.", True),
            ("API rate limit exceeded for user ID 1.", True),
            ("You have triggered an abuse detection mechanism.", True),
            ("Resource not accessible by integration", False),
        ):
            with broker.app.test_request_context():
                response = github_refusal(
                    SimpleNamespace(
                        status_code=403,
                        headers={},
                        json=lambda: {"message": message},
                    )
                )
                self.assertEqual(response is not None, passed_on, message)

    def test_proxy_refuses_dot_segments(self):
        self.authenticate()
        with patch.object(broker.requests, "request") as upstream:
            for path in (
                "repos/o/r/git/refs/heads/x/%2e%2e/%2e%2e/tags/v1",
                "repos/o/r/contents/./a",
            ):
                response = self.client.delete(f"/proxy/api.github.com/{path}")
                self.assertEqual(response.status_code, 400, path)
            upstream.assert_not_called()

    def test_proxy_keeps_reserved_characters_in_the_path(self):
        self.authenticate()
        upstream = SimpleNamespace(
            content=b"{}", status_code=200, raw=SimpleNamespace(headers={})
        )
        with patch.object(
            broker.github_session(), "request", return_value=upstream
        ) as request_upstream:
            self.client.get(
                "/proxy/api.github.com/repos/o/r/contents/a%25b%3Fc%23d%20e.mei?ref=main"
            )
        self.assertEqual(
            request_upstream.call_args.args[1],
            "https://api.github.com/repos/o/r/contents/a%25b%3Fc%23d%20e.mei?ref=main",
        )

    def test_request_bodies_over_the_limit_are_rejected(self):
        self.authenticate()
        self.known_campaigns("o/r")
        path = "/proxy/api.github.com/repos/o/r/git/blobs"
        with patch.dict(broker.app.config, {"MAX_CONTENT_LENGTH": 16}):
            with patch.object(broker.requests, "request") as request_upstream:
                declared = self.client.post(path, data=b"x" * 17)
                chunked = self.client.post(
                    path,
                    input_stream=io.BytesIO(b"x" * 17),
                    environ_overrides={"wsgi.input_terminated": True},
                )
        for response in (declared, chunked):
            self.assertEqual(response.status_code, 413)
            self.assertEqual(response.get_json()["source"], "broker")
        request_upstream.assert_not_called()

    def test_broker_rate_limit_is_labeled_separately(self):
        with broker.app.test_request_context("/proxy/api.github.com/user"):
            with self.assertLogs(broker.app.logger.name, level="WARNING"):
                response = broker.broker_rate_limited(None)
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers["X-Lets-Encode-Upstream"], "broker")
        self.assertEqual(response.get_json()["source"], "broker")

    def test_proxy_follows_a_renamed_repository_after_the_same_checks(self):
        self.authenticate()

        def redirect(location):
            return SimpleNamespace(
                content=b"",
                status_code=301,
                raw=SimpleNamespace(headers={"Location": location}),
            )

        ok = SimpleNamespace(
            content=b"{}", status_code=200, raw=SimpleNamespace(headers={})
        )
        lookup = SimpleNamespace(
            ok=True, status_code=200, json=lambda: {"full_name": "o/new-name"}
        )
        moved = "https://api.github.com/repositories/42"

        def github(*answers):
            """The repository lookup's answer for `moved`, else `answers`."""
            pending = list(answers)
            return lambda _method, url, **_options: (
                lookup if url == moved else pending.pop(0)
            )

        with patch.object(
            broker.github_session(),
            "request",
            side_effect=github(redirect(moved + "/contents/a.csv?ref=abc"), ok),
        ) as request_upstream:
            response = self.client.get(
                "/proxy/api.github.com/repos/o/old-name/contents/a.csv?ref=abc"
            )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            request_upstream.call_args_list[1].args, ("GET", moved)
        )
        self.assertEqual(
            request_upstream.call_args.args,
            (
                "GET",
                "https://api.github.com/repos/o/new-name/contents/a.csv?ref=abc",
            ),
        )

        # The current name's endpoint is checked like any other.
        with patch.object(
            broker.github_session(),
            "request",
            side_effect=github(redirect(moved + "/hooks")),
        ) as request_upstream:
            with self.assertLogs(broker.app.logger.name, level="WARNING"):
                response = self.client.get(
                    "/proxy/api.github.com/repos/o/old-name"
                )
        self.assertEqual(response.status_code, 403)
        # The redirected request and the lookup; /hooks is not requested.
        self.assertEqual(request_upstream.call_count, 2)

        # A redirect anywhere else is not followed.
        with patch.object(
            broker.github_session(),
            "request",
            side_effect=[redirect("https://evil.test/repos/o/r")],
        ) as request_upstream:
            response = self.client.get("/proxy/api.github.com/repos/o/old-name")
        self.assertEqual(response.status_code, 502)
        self.assertEqual(request_upstream.call_count, 1)

    def test_proxy_maps_upstream_timeouts(self):
        self.authenticate()
        with patch.object(
            broker.github_session(),
            "request",
            side_effect=broker.requests.Timeout,
        ):
            response = self.client.get("/proxy/api.github.com/user")
        self.assertEqual(response.status_code, 504)
        self.assertEqual(
            response.get_json(), {"error": "Upstream request timed out"}
        )

    def test_proxy_sends_each_users_token_and_the_session_keeps_none(self):
        self.without_rate_limits()
        github = broker.github_session()
        sent = []

        def answer(prepared, **_options):
            sent.append(prepared)
            upstream = broker.requests.Response()
            upstream.status_code = 200
            upstream._content = b"{}"
            upstream.raw = SimpleNamespace(headers={})
            return upstream

        with patch.object(
            github.get_adapter("https://api.github.com/"),
            "send",
            side_effect=answer,
        ):
            for token in ("token-a", "token-b"):
                with self.client.session_transaction() as current:
                    current["githubToken"] = token
                    current["userLogin"] = "alice"
                self.assertEqual(
                    self.client.get("/proxy/api.github.com/user").status_code,
                    200,
                )
        self.assertEqual(
            [prepared.headers["Authorization"] for prepared in sent],
            ["token token-a", "token token-b"],
        )
        self.assertNotIn("Authorization", github.headers)
        self.assertIsNone(github.auth)

    def test_github_session_sends_no_cookie_an_upstream_set(self):
        received = []

        class Upstream(BaseHTTPRequestHandler):
            def do_GET(self):
                received.append(self.headers.get("Cookie"))
                self.send_response(200)
                self.send_header("Set-Cookie", "upstream=1; Path=/")
                self.send_header("Content-Length", "0")
                self.end_headers()

            def log_message(self, *_args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Upstream)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        url = "http://127.0.0.1:{}/".format(server.server_address[1])

        # A plain session sends the cookie back, the GitHub session does not.
        with broker.requests.Session() as plain:
            plain.get(url, timeout=5)
            plain.get(url, timeout=5)
        github = broker.github_session()
        github.get(url, timeout=5)
        github.get(url, timeout=5)
        self.assertEqual(received, [None, "upstream=1", None, None])
        self.assertEqual(len(github.cookies), 0)

    def test_a_get_whose_pooled_connection_fails_is_sent_once_more(self):
        self.without_rate_limits()
        self.authenticate()
        ok = SimpleNamespace(
            content=b"{}", status_code=200, raw=SimpleNamespace(headers={})
        )
        adapter = broker.github_session().get_adapter("https://api.github.com/")
        with patch.object(
            adapter, "send", side_effect=broker.requests.ConnectionError
        ) as pooled, patch.object(
            broker.requests, "request", return_value=ok
        ) as fresh:
            response = self.client.get("/proxy/api.github.com/user")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(pooled.call_count, 1)
        self.assertEqual(fresh.call_count, 1)
        self.assertEqual(
            fresh.call_args.args, ("GET", "https://api.github.com/user")
        )
        self.assertEqual(fresh.call_args.kwargs["timeout"], (10, 60))
        self.assertFalse(fresh.call_args.kwargs["allow_redirects"])
        self.assertEqual(
            fresh.call_args.kwargs["headers"]["Authorization"],
            "token server-side-token",
        )

    def test_a_get_that_times_out_is_not_sent_again(self):
        self.without_rate_limits()
        self.authenticate()
        adapter = broker.github_session().get_adapter("https://api.github.com/")
        for timeout in (
            broker.requests.ConnectTimeout,
            broker.requests.ReadTimeout,
        ):
            with patch.object(
                adapter, "send", side_effect=timeout
            ) as pooled, patch.object(broker.requests, "request") as fresh:
                response = self.client.get("/proxy/api.github.com/user")
            self.assertEqual(response.status_code, 504, timeout)
            self.assertEqual(pooled.call_count, 1, timeout)
            fresh.assert_not_called()

    def test_writes_are_sent_once_on_a_new_connection(self):
        self.without_rate_limits()
        self.authenticate()
        self.known_campaigns("o/r")
        ok = SimpleNamespace(
            content=b"{}", status_code=200, raw=SimpleNamespace(headers={})
        )
        with patch.object(
            broker.github_session(), "request"
        ) as pooled, patch.object(
            broker.requests, "request", return_value=ok
        ) as fresh:
            self.client.post(
                "/proxy/api.github.com/graphql",
                json={"query": "{ viewer { id } }"},
            )
            self.client.delete(
                "/proxy/api.github.com/repos/o/r/git/refs/heads/x"
            )
            fresh.reset_mock(return_value=True)
            fresh.side_effect = broker.requests.ConnectionError
            failed = self.client.delete(
                "/proxy/api.github.com/repos/o/r/git/refs/heads/x"
            )
        pooled.assert_not_called()
        self.assertEqual(failed.status_code, 502)
        self.assertEqual(fresh.call_count, 1)

    def test_github_session_pool_covers_every_thread_of_a_worker(self):
        with patch.dict(os.environ, {"PORT": "1"}):
            config = importlib.import_module("broker.gunicorn_config")
        adapter = broker.github_session().get_adapter("https://api.github.com/")
        self.assertGreaterEqual(
            adapter.poolmanager.connection_pool_kw["maxsize"], config.threads
        )

    def test_github_session_is_created_once_per_process(self):
        github_proxy = sys.modules["broker.github_proxy"]
        github = broker.github_session()
        self.assertIs(broker.github_session(), github)
        with patch.object(github_proxy, "getpid", return_value=-1):
            self.assertIsNot(broker.github_session(), github)
        self.assertIsNot(broker.github_session(), github)

    @staticmethod
    def iiif_response(
        content=b"{}",
        content_type="application/json",
        status=200,
        headers=None,
        read1=None,
    ):
        """An upstream answer whose body arrives in one read; `read1`
        replaces the network read."""
        pending = [content]
        return SimpleNamespace(
            status_code=status,
            is_redirect=False,
            is_permanent_redirect=False,
            headers={"content-type": content_type, **(headers or {})},
            raw=SimpleNamespace(
                read1=read1
                or (
                    lambda _size, decode_content=None: (
                        pending.pop() if pending else b""
                    )
                )
            ),
            close=lambda: None,
        )

    def iiif_get(self, url, upstream, public=True):
        """GET /iiif with the target's address check and upstream fetch stubbed.

        `public` is the resolves_to_public_address return value, or a list of
        per-hop values. Returns (response, upstream_mock)."""
        resolves = (
            {"side_effect": public}
            if isinstance(public, list)
            else {"return_value": public}
        )
        with patch.object(broker, "resolves_to_public_address", **resolves):
            with patch.object(
                broker.requests, "get", return_value=upstream
            ) as upstream_mock:
                response = self.client.get("/iiif?url=" + url)
        return response, upstream_mock

    def assert_relay_safety_headers(self, response):
        self.assertEqual(response.headers["Content-Disposition"], "attachment")
        self.assertEqual(response.headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(response.headers["Content-Security-Policy"], "sandbox")

    def test_iiif_requires_authentication_and_a_url(self):
        self.assertEqual(
            self.client.get("/iiif?url=https://ex.test/m").status_code, 401
        )
        self.authenticate()
        self.assertEqual(self.client.get("/iiif").status_code, 400)

    def test_iiif_rejects_non_https_and_unroutable_hosts(self):
        self.authenticate()
        # A plain-http target never reaches DNS resolution.
        response = self.client.get("/iiif?url=http://ex.test/m")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(
            response.get_json()["error"], "Only https URLs are allowed"
        )

        # Anything resolving to a private/loopback address is refused, so the
        # relay cannot be steered at the broker's own network.
        for address in (
            "127.0.0.1",
            "169.254.169.254",
            "10.0.0.5",
            "::1",
            "100.64.0.1",
            "64:ff9b::a9fe:a9fe",
        ):
            with patch.object(
                broker.socket,
                "getaddrinfo",
                return_value=[(None, None, None, None, (address, 0))],
            ):
                with patch.object(broker.requests, "get") as upstream:
                    response = self.client.get("/iiif?url=https://ex.test/m")
                self.assertEqual(response.status_code, 400, address)
                upstream.assert_not_called()

    def test_relays_answer_fetch_requests_only(self):
        self.authenticate()
        for path in ("/iiif?url=https://ex.test/p.jpg", "/omr/blob?url=x"):
            with patch.object(broker.requests, "get") as upstream:
                response = self.client.get(
                    path, headers={"Sec-Fetch-Dest": "image"}
                )
            self.assertEqual(response.status_code, 403, path)
            upstream.assert_not_called()
        response, _ = self.iiif_get(
            "https://ex.test/p.jpg", self.iiif_response(b"x", "image/jpeg")
        )
        self.assertEqual(response.status_code, 200)

    def test_iiif_relays_without_credentials_and_caps_the_body(self):
        self.authenticate()
        response, upstream = self.iiif_get(
            "https://ex.test/manifest", self.iiif_response(b'{"ok":1}')
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data, b'{"ok":1}')
        self.assertEqual(response.headers["X-Lets-Encode-Upstream"], "iiif")
        self.assert_relay_safety_headers(response)
        # The session's GitHub token must never be attached to a third party.
        self.assertNotIn("Authorization", upstream.call_args.kwargs["headers"])
        self.assertFalse(upstream.call_args.kwargs["allow_redirects"])

        response, _ = self.iiif_get(
            "https://ex.test/big.jpg",
            self.iiif_response(
                b"x" * (broker.IIIF_MAX_BYTES + 1), "image/jpeg"
            ),
        )
        self.assertEqual(response.status_code, 413)

    def test_iiif_relays_the_body_undecoded_with_its_coding(self):
        self.authenticate()
        response, upstream = self.iiif_get(
            "https://ex.test/manifest",
            self.iiif_response(
                b"\x1f\x8b gzip bytes", headers={"content-encoding": "gzip"}
            ),
        )
        self.assertEqual(response.data, b"\x1f\x8b gzip bytes")
        self.assertEqual(response.headers["Content-Encoding"], "gzip")
        self.assertEqual(
            upstream.call_args.kwargs["headers"]["accept-encoding"], "identity"
        )

    def test_iiif_counts_bytes_per_login_and_refuses_past_the_allowance(self):
        self.assertTrue(broker.app.logger.isEnabledFor(logging.INFO))
        self.authenticate()
        with patch.dict(
            broker.DAILY_ALLOWANCES, {"iiif_bytes": ("IIIF downloads", 10)}
        ):
            with self.assertLogs(broker.app.logger.name, level="INFO") as logs:
                for _ in range(2):
                    response, _ = self.iiif_get(
                        "https://ex.test/p.jpg",
                        self.iiif_response(b"x" * 8, "image/jpeg"),
                    )
                    self.assertEqual(response.status_code, 200)
            self.assertEqual(self.relay_store.used("alice", "iiif_bytes"), 16)
            self.assertEqual(
                json.loads(logs.output[0].split("relay_use ", 1)[1]),
                {
                    "source": "broker",
                    "user": "alice",
                    "kind": "iiif_bytes",
                    "amount": 8,
                    "host": "ex.test",
                },
            )

            # The request that passed the allowance was completed; the next
            # is refused before anything is fetched.
            response, upstream = self.iiif_get(
                "https://ex.test/p.jpg", self.iiif_response(b"x", "image/jpeg")
            )
            self.assertEqual(response.status_code, 429)
            self.assertEqual(response.headers["X-Lets-Encode-Limit"], "daily")
            self.assertEqual(
                response.headers["X-Lets-Encode-Upstream"], "broker"
            )
            self.assertGreater(int(response.headers["Retry-After"]), 0)
            upstream.assert_not_called()

            # Another login has an allowance of its own.
            self.authenticate("bob")
            response, _ = self.iiif_get(
                "https://ex.test/p.jpg", self.iiif_response(b"x", "image/jpeg")
            )
            self.assertEqual(response.status_code, 200)

    def test_relays_cap_requests_in_flight_per_worker_and_login(self):
        self.authenticate()
        for held in (
            {"alice": broker.RELAY_SLOTS_PER_LOGIN},
            {"bob": broker.RELAY_SLOTS},
        ):
            with patch.dict(broker.relay_use.slots, held, clear=True):
                response, upstream = self.iiif_get(
                    "https://ex.test/m", self.iiif_response()
                )
                self.assertEqual(broker.relay_use.slots, held)
            self.assertEqual(response.status_code, 429, held)
            self.assertEqual(
                response.headers["X-Lets-Encode-Upstream"], "broker"
            )
            upstream.assert_not_called()

        # A request holds its slot while it reads and gives it back after.
        seen = []

        def read1(_size, decode_content=None):
            seen.append(dict(broker.relay_use.slots))
            return b""

        response, _ = self.iiif_get(
            "https://ex.test/m", self.iiif_response(read1=read1)
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(seen, [{"alice": 1}])
        self.assertEqual(broker.relay_use.slots, {})

    def test_relays_hold_their_slot_until_the_answer_is_sent(self):
        self.authenticate()
        with patch.object(
            broker, "resolves_to_public_address", return_value=True
        ):
            with patch.object(
                broker.requests,
                "get",
                return_value=self.iiif_response(b"body", "image/jpeg"),
            ):
                response = self.client.get(
                    "/iiif?url=https://ex.test/p.jpg", buffered=False
                )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(broker.relay_use.slots, {"alice": 1})
        self.assertEqual(broker.relay_use.buffered, 4)
        response.close()
        self.assertEqual(broker.relay_use.slots, {})
        self.assertEqual(broker.relay_use.buffered, 0)

    def test_relays_answer_429_past_the_buffer_budget(self):
        self.authenticate()
        with patch.object(broker, "RELAY_BUFFER_BYTES", 3):
            response, _ = self.iiif_get(
                "https://ex.test/p.jpg",
                self.iiif_response(b"body", "image/jpeg"),
            )
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers["X-Lets-Encode-Upstream"], "broker")
        self.assertEqual(broker.relay_use.buffered, 0)

    def test_relays_answer_504_past_their_deadline(self):
        self.authenticate()
        now = [0.0]

        def slow_read1(_size, decode_content=None):
            # Each read returns data, but takes longer than the whole deadline.
            now[0] += broker.RELAY_DEADLINE_S + 1
            return b"x"

        with patch.object(broker.time, "monotonic", lambda: now[0]):
            response, _ = self.iiif_get(
                "https://ex.test/big.jpg",
                self.iiif_response(content_type="image/jpeg", read1=slow_read1),
            )
        self.assertEqual(response.status_code, 504)
        self.assertEqual(broker.relay_use.slots, {})

        def timed_out_read1(_size, decode_content=None):
            raise broker.urllib3.exceptions.ReadTimeoutError(
                None, None, "timed out"
            )

        response, _ = self.iiif_get(
            "https://ex.test/big.jpg",
            self.iiif_response(
                content_type="image/jpeg", read1=timed_out_read1
            ),
        )
        self.assertEqual(response.status_code, 504)

    def test_iiif_rejects_unexpected_content_and_revalidates_redirects(self):
        self.authenticate()
        response, _ = self.iiif_get(
            "https://ex.test/page", self.iiif_response(b"<html>", "text/html")
        )
        self.assertEqual(response.status_code, 415)

        # A source's error page is passed on as its status, marked as the
        # source's, without its body.
        response, _ = self.iiif_get(
            "https://ex.test/page",
            self.iiif_response(
                b"<html>busy</html>",
                "text/html",
                status=429,
                headers={"retry-after": "30"},
            ),
        )
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers["X-Lets-Encode-Upstream"], "iiif")
        self.assertEqual(response.headers["Retry-After"], "30")
        self.assertNotIn(b"busy", response.data)

        # A redirect to a private address must be caught on the second hop.
        redirect = SimpleNamespace(
            status_code=302,
            is_redirect=True,
            is_permanent_redirect=False,
            headers={"location": "https://internal.test/secret"},
            close=lambda: None,
        )
        response, _ = self.iiif_get(
            "https://ex.test/m", redirect, public=[True, False]
        )
        self.assertEqual(response.status_code, 400)

    def test_omr_api_is_gated_configured_and_allowlisted(self):
        self.assertEqual(self.client.get("/omr/api/pipelines").status_code, 401)
        self.authenticate()
        with patch.object(broker, "MUSIBOT_TOKEN", None):
            response = self.client.get("/omr/api/pipelines")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.get_json()["source"], "musibot")

        with patch.object(broker, "MUSIBOT_TOKEN", "musibot-token"):
            # The page listing and any unlisted endpoint are refused before
            # anything reaches the service.
            with patch.object(broker.requests, "request") as upstream:
                self.assertEqual(
                    self.client.get("/omr/api/musicorpus-pages").status_code,
                    404,
                )
                self.assertEqual(
                    self.client.post("/omr/api/public-sessions").status_code,
                    404,
                )
                self.assertEqual(
                    self.client.get(
                        "/omr/api/musicorpus-pages/abc/pipeline-executions"
                    ).status_code,
                    404,
                )
                upstream.assert_not_called()

            self.relay_store.add_page("p1", "alice")
            relayed = self.omr_response({"execution_id": 7}, 201)
            with patch.object(
                broker.requests, "request", return_value=relayed
            ) as upstream:
                response = self.client.post(
                    "/omr/api/musicorpus-pages/p1/pipeline-executions",
                    data=b'{"pipeline_name":"mzk-staff"}',
                    content_type="application/json",
                )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.get_json()["execution_id"], 7)
        self.assertEqual(response.headers["X-Lets-Encode-Upstream"], "musibot")
        self.assert_relay_safety_headers(response)
        method, url = upstream.call_args.args
        self.assertEqual(
            (method, url),
            (
                "POST",
                f"{broker.MUSIBOT_URL}/musicorpus-pages/p1/pipeline-executions",
            ),
        )
        headers = upstream.call_args.kwargs["headers"]
        # The Musibot token goes upstream; the session's GitHub token never does.
        self.assertEqual(headers["Authorization"], "Bearer musibot-token")
        self.assertEqual(
            upstream.call_args.kwargs["data"], b'{"pipeline_name":"mzk-staff"}'
        )

    @staticmethod
    def omr_response(body, status=200):
        """A Musibot API answer with a JSON body."""
        return SimpleNamespace(
            status_code=status,
            ok=status < 400,
            content=json.dumps(body).encode(),
            headers={"content-type": "application/json"},
            json=lambda: body,
        )

    def omr_call(self, method, path, body=None, status=200):
        """One /omr/api call, the service answering `body` with `status`.
        Returns (response, upstream_mock)."""
        with patch.object(broker, "MUSIBOT_TOKEN", "musibot-token"):
            with patch.object(
                broker.requests,
                "request",
                return_value=self.omr_response(body or {}, status),
            ) as upstream:
                response = self.client.open(
                    f"/omr/api/{path}",
                    method=method,
                    json={} if method == "POST" else None,
                )
        return response, upstream

    def test_omr_pages_and_runs_are_relayed_only_to_their_creator(self):
        self.authenticate()
        created, _ = self.omr_call(
            "POST", "musicorpus-pages", {"page_id": "p1"}, 201
        )
        self.assertEqual(created.status_code, 201)
        started, _ = self.omr_call(
            "POST",
            "musicorpus-pages/p1/pipeline-executions",
            {"execution_id": 7, "state": "running"},
            201,
        )
        self.assertEqual(started.status_code, 201)
        for method, path in (
            ("GET", "musicorpus-pages/p1/files"),
            ("POST", "musicorpus-pages/p1/file-urls"),
            ("GET", "musicorpus-pages/p1/pipeline-executions/7"),
            ("DELETE", "musicorpus-pages/p1"),
        ):
            response, upstream = self.omr_call(method, path)
            self.assertEqual(response.status_code, 200, path)
            upstream.assert_called_once()
        self.assertEqual(self.relay_store.used("alice", "omr_runs"), 1)
        # The deleted page's record went with it.
        self.assertIsNone(self.relay_store.page_creator("p1"))

        # An execution not started on the page through the relay, and every
        # call on another login's page, are refused before anything reaches
        # the service.
        response, upstream = self.omr_call(
            "GET", "musicorpus-pages/p1/pipeline-executions/8"
        )
        self.assertEqual(response.status_code, 404)
        upstream.assert_not_called()
        self.authenticate("bob")
        for method, path in (
            ("GET", "musicorpus-pages/p1/files"),
            ("POST", "musicorpus-pages/p1/file-urls"),
            ("POST", "musicorpus-pages/p1/pipeline-executions"),
            ("GET", "musicorpus-pages/p1/pipeline-executions/7"),
            ("DELETE", "musicorpus-pages/p1"),
        ):
            response, upstream = self.omr_call(method, path)
            self.assertEqual(response.status_code, 404, path)
            upstream.assert_not_called()

    def test_omr_runs_are_refused_past_the_daily_allowance(self):
        self.authenticate()
        self.omr_call("POST", "musicorpus-pages", {"page_id": "p1"}, 201)
        self.relay_store.add(
            "alice", "omr_runs", broker.DAILY_ALLOWANCES["omr_runs"][1]
        )
        response, upstream = self.omr_call(
            "POST",
            "musicorpus-pages/p1/pipeline-executions",
            {"execution_id": 7},
            201,
        )
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers["X-Lets-Encode-Limit"], "daily")
        self.assertEqual(response.headers["X-Lets-Encode-Upstream"], "broker")
        self.assertIn("OMR runs", response.get_json()["error"])
        upstream.assert_not_called()

    def test_omr_blob_is_restricted_to_the_service_host_and_capped(self):
        self.assertEqual(
            self.client.get("/omr/blob?url=https://x.test/f").status_code, 401
        )
        self.authenticate()
        for url in (
            "https://evil.test/f",
            f"http://{broker.MUSIBOT_HOST}/f",
            "",
        ):
            with patch.object(broker.requests, "get") as upstream:
                self.assertEqual(
                    self.client.get(f"/omr/blob?url={url}").status_code,
                    400,
                    url,
                )
                upstream.assert_not_called()

        signed = f"https://{broker.MUSIBOT_HOST}/bucket/p1/image.jpg?X-Amz-Signature=abc"
        with patch.object(
            broker.requests,
            "put",
            return_value=SimpleNamespace(
                ok=True, status_code=200, close=lambda: None
            ),
        ) as upstream:
            response = self.client.put(
                f"/omr/blob?url={signed}",
                data=b"jpeg",
                content_type="image/jpeg",
            )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(upstream.call_args.args[0], signed)
        self.assertEqual(upstream.call_args.kwargs["data"], b"jpeg")
        self.assertEqual(
            upstream.call_args.kwargs["headers"]["Content-Type"], "image/jpeg"
        )

        with patch.object(broker.requests, "put") as upstream:
            response = self.client.put(
                f"/omr/blob?url={signed}",
                data=b"x" * (broker.OMR_MAX_BYTES + 1),
                content_type="image/jpeg",
            )
            self.assertEqual(response.status_code, 413)
            upstream.assert_not_called()

        downloaded = self.iiif_response(b"<score-partwise/>", "application/xml")
        with patch.object(
            broker.requests, "get", return_value=downloaded
        ) as upstream:
            response = self.client.get(f"/omr/blob?url={signed}")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data, b"<score-partwise/>")
        # Untyped whatever the store says, so a file never runs as a script.
        self.assertEqual(
            response.headers["Content-Type"], "application/octet-stream"
        )
        self.assert_relay_safety_headers(response)
        self.assertNotIn(
            "Authorization", upstream.call_args.kwargs.get("headers", {})
        )
        # Both directions count against the login's daily allowance.
        self.assertEqual(
            self.relay_store.used("alice", "omr_bytes"),
            len(b"jpeg") + len(b"<score-partwise/>"),
        )
        self.relay_store.add(
            "alice", "omr_bytes", broker.DAILY_ALLOWANCES["omr_bytes"][1]
        )
        with patch.object(broker.requests, "get") as upstream:
            response = self.client.get(f"/omr/blob?url={signed}")
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers["X-Lets-Encode-Limit"], "daily")
        upstream.assert_not_called()

    def test_cross_origin_writes_are_rejected(self):
        # reject_cross_origin_writes runs before any route: a POST whose Origin
        # names another host is refused even without a session.
        response = self.client.post(
            "/logout", headers={"Origin": "https://evil.test"}
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(
            response.get_json(), {"error": "cross-origin request rejected"}
        )
        # The same write from the request's own origin passes the guard.
        response = self.client.post(
            "/logout", headers={"Origin": "http://localhost"}
        )
        self.assertEqual(response.status_code, 200)

    def test_proxied_write_matches_origin_against_forwarded_host(self):
        # Apache forwards with Host set to the broker's loopback address and
        # the public host in X-Forwarded-Host.
        public = "lets-encode.example"
        response = self.client.post(
            "/logout",
            base_url="http://127.0.0.1",
            headers={
                "Origin": f"https://{public}",
                "X-Forwarded-Host": public,
                "X-Forwarded-Proto": "https",
                "X-Forwarded-For": "203.0.113.5",
            },
        )
        self.assertEqual(response.status_code, 200)

    def test_authorize_rotates_the_session_id(self):
        # A session ID fixed before login must not survive into the
        # authenticated session (see app.session_interface.regenerate).
        self.client.get("/login?return_to=/")
        before = self.client.get_cookie("lets_encode_session").value

        token = {"access_token": "fresh-token"}
        user = SimpleNamespace(ok=True, json=lambda: {"login": "alice"})
        with patch.object(
            broker.github, "authorize_access_token", return_value=token
        ):
            with patch.object(broker.github, "get", return_value=user):
                self.client.get("/authorize")

        after = self.client.get_cookie("lets_encode_session").value
        self.assertNotEqual(before, after)
        with self.client.session_transaction() as current:
            self.assertEqual(current["githubToken"], "fresh-token")

    def test_two_logins_started_at_once_each_return_where_they_started(self):
        def state_of(response):
            query = parse_qs(urlsplit(response.headers["Location"]).query)
            return query["state"][0]

        first = state_of(self.client.get("/login?return_to=/a"))
        second = state_of(self.client.get("/login?return_to=/b"))
        token = {"access_token": "fresh-token"}
        user = SimpleNamespace(ok=True, json=lambda: {"login": "alice"})
        with patch.object(
            broker.github, "authorize_access_token", return_value=token
        ):
            with patch.object(broker.github, "get", return_value=user):
                response = self.client.get(f"/authorize?state={first}")
        self.assertEqual(urlsplit(response.headers["Location"]).path, "/a")
        with patch.object(
            broker.github, "authorize_access_token", return_value=token
        ):
            with patch.object(broker.github, "get", return_value=user):
                response = self.client.get(f"/authorize?state={second}")
        self.assertEqual(urlsplit(response.headers["Location"]).path, "/b")

    def test_a_login_revokes_the_token_it_replaces(self):
        self.without_rate_limits()
        self.authenticate()
        with patch.object(broker, "revoke_github_token") as revoke:
            self.log_in(self.client)
            revoke.assert_called_once_with("server-side-token")
            # GitHub issued the token the session holds already.
            self.log_in(self.client)
            revoke.assert_called_once()
            self.log_in(self.client, login="")
            revoke.assert_called_once()

    def test_a_login_github_does_not_name_is_refused(self):
        self.client.get("/login?return_to=/a")
        with patch.object(broker, "revoke_github_token") as revoke:
            response = self.log_in(self.client, login="")
        revoke.assert_called_once_with("fresh-token")
        location = urlsplit(response.headers["Location"])
        self.assertEqual(parse_qs(location.query), {"auth_error": ["user"]})
        with self.client.session_transaction() as current:
            self.assertNotIn("githubToken", current)

    def test_a_login_whose_user_lookup_fails_ends_as_a_login_error(self):
        self.client.get("/login?return_to=/a")
        token = {"access_token": "fresh-token"}
        with patch.object(
            broker.github, "authorize_access_token", return_value=token
        ):
            with patch.object(
                broker.github,
                "get",
                side_effect=broker.requests.ConnectionError("down"),
            ), patch.object(broker, "revoke_github_token") as revoke:
                response = self.client.get("/authorize")
        revoke.assert_called_once_with("fresh-token")
        location = urlsplit(response.headers["Location"])
        self.assertEqual(parse_qs(location.query), {"auth_error": ["user"]})

    def test_a_campaign_repo_is_looked_up_again_after_a_while(self):
        with broker.app.test_request_context():
            broker.session["githubToken"] = "server-side-token"
            broker.session["campaignRepos"] = {
                "o/fresh": time.time(),
                "o/stale": time.time() - broker.CAMPAIGN_REPO_CHECK_S - 1,
            }
            with patch.object(
                broker, "fetch_repository", return_value=None
            ) as lookup:
                self.assertTrue(broker.campaign_repository("o/fresh"))
                lookup.assert_not_called()
                self.assertFalse(broker.campaign_repository("o/stale"))
                lookup.assert_called_once_with("o/stale")

    def test_logout_revokes_then_clears_the_session(self):
        self.authenticate()
        with patch.object(broker, "revoke_github_token") as revoke:
            response = self.client.post("/logout")
        revoke.assert_called_once_with("server-side-token")
        self.assertEqual(response.get_json(), {"ok": True})
        with self.client.session_transaction() as current:
            self.assertNotIn("githubToken", current)
            self.assertNotIn("userLogin", current)

    def test_a_revoke_github_refuses_is_logged(self):
        for status, logged in ((204, False), (404, False), (401, True)):
            with patch.object(
                broker.requests,
                "delete",
                return_value=SimpleNamespace(status_code=status),
            ), self.assertLogs(broker.app.logger, "WARNING") as logs:
                broker.app.logger.warning("marker")
                self.assertEqual(
                    broker.revoke_github_token("token"), not logged
                )
            revoke_lines = [r for r in logs.output if "revoke_failed" in r]
            self.assertEqual(bool(revoke_lines), logged, status)
        with patch.object(
            broker.requests,
            "delete",
            side_effect=broker.requests.ConnectionError("down"),
        ):
            self.assertFalse(broker.revoke_github_token("token"))
        # Without a client to revoke with, a later attempt changes nothing.
        with patch.dict(os.environ, {"GITHUB_CLIENT_SECRET": ""}):
            self.assertTrue(broker.revoke_github_token("token"))


if __name__ == "__main__":
    unittest.main()
