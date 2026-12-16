"""Offline regression tests for the pinned npm intake boundary."""
import base64
import gzip
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import fetch_package as source

IDENTITY = {"name": "@demo/example", "version": "1.0.3-beta.1"}
SPEC = IDENTITY["name"] + "@" + IDENTITY["version"]
URL = "https://registry.npmjs.org/@demo/example/-/example-1.0.3-beta.1.tgz"


def sri(body):
    return "sha512-" + base64.b64encode(hashlib.sha512(body).digest()).decode()


def archive(*extra, package=IDENTITY):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w") as tar:
        manifest = json.dumps(package).encode() if isinstance(package, dict) else package
        for path, content in [("package/package.json", manifest), *extra]:
            entry = tarfile.TarInfo(path)
            if isinstance(content, tuple):
                entry.type, entry.linkname = content
                content = b""
            entry.size = len(content)
            entry.mode = 0o777
            tar.addfile(entry, io.BytesIO(content))
    return gzip.compress(data.getvalue())


def metadata(body, url=URL, identity=IDENTITY):
    return json.dumps({**identity, "dist": {"tarball": url, "integrity": sri(body)}}).encode()


class FetchTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.file = self.root / "payload.tgz"
        self.dest = self.root / "sources"

    def local(self, body):
        self.file.write_bytes(body)
        return source.materialize(str(self.file), self.dest, sri(body))

    def clean(self):
        self.assertFalse(self.dest.exists())
        self.assertFalse(list(self.root.glob(".npm-src-*")))

    def test_cli_stages_data_only_without_lifecycle_execution(self):
        payload = archive(
            ("package/dist/index.js", b"throw Error('must never import');"),
            ("package/docs/openapi.yaml", b"openapi: 3.0.3"),
            ("package/LICENSE", b"License text"),
            ("package/node_modules/sdk/index.js", b"dependency"),
            ("package/.git/config.json", b"{}"),
            ("package/dist/nested.zip", b"nested"),
            ("package/archive.tgz", archive()),
            ("package/.env", b"private"),
            package={**IDENTITY, "scripts": {"preinstall": "touch MARK", "postinstall": "touch MARK"}})
        self.file.write_bytes(payload)
        result = subprocess.run(
            [sys.executable, "-B", source.__file__, self.file, self.dest, "--integrity", sri(payload)],
            cwd=self.root, capture_output=True, timeout=5, check=True)
        self.assertEqual(json.loads(result.stdout), {**IDENTITY, "integrity": sri(payload)})
        self.assertEqual(result.stderr, b"")
        self.assertEqual({f.relative_to(self.dest).as_posix() for f in self.dest.rglob("*") if f.is_file()},
                         {"dist/index.js", "docs/openapi.yaml", "package.json", "LICENSE"})
        self.assertEqual((self.dest / "dist/index.js").stat().st_mode & 0o777, 0o600)
        self.assertFalse(list(self.root.rglob("MARK")))

    def test_versioned_registry_requires_canonical_paths(self):
        body = archive()
        with patch.object(source, "get", side_effect=[metadata(body), body]) as get:
            result = source.materialize(SPEC, self.dest, sri(body))
        self.assertEqual(result["integrity"], sri(body))
        self.assertEqual([x.args[0] for x in get.call_args_list],
                         ["/@demo%2Fexample/1.0.3-beta.1", "/@demo/example/-/example-1.0.3-beta.1.tgz"])

    def test_invalid_selectors_cannot_start_http(self):
        with patch.object(source, "get") as get:
            for spec in ["latest", "a@latest", "@org/pkg@~1.0.0", "a@1.2", "a@01.2.3", "a@1.2.3-00",
                         "file:pkg@1.2.3", "https://bad.invalid/x@1.0.0", "../x@1.0.0", "a@1.0.0\n"]:
                with self.subTest(spec=spec), self.assertRaises(source.Rejected):
                    source.materialize(spec, self.dest)
            get.assert_not_called()

    def test_local_archive_suffix_never_triggers_a_registry_lookup(self):
        with patch.object(source, "get") as get:
            with self.assertRaises(source.Rejected):
                source.materialize("demo@1.2.3-beta.tgz", self.dest)
            get.assert_not_called()

    def test_cli_errors_do_not_echo_inputs(self):
        for value in ["https://user:DO-NOT-ECHO@invalid.example", "--DO-NOT-ECHO"]:
            result = subprocess.run([sys.executable, "-B", source.__file__, value, self.dest],
                                    cwd=self.root, capture_output=True, timeout=5)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, b"")
            self.assertNotIn(b"DO-NOT-ECHO", result.stderr)
            self.clean()

    def test_redirect_is_never_followed(self):
        with patch.object(source.http.client, "HTTPSConnection") as factory:
            connection = factory.return_value
            response = connection.getresponse.return_value
            response.status = 302
            with self.assertRaises(source.Rejected):
                source.materialize(SPEC, self.dest)
            factory.assert_called_once_with("registry.npmjs.org", timeout=20)
            connection.request.assert_called_once_with(
                "GET", "/@demo%2Fexample/1.0.3-beta.1", headers={"Accept-Encoding": "identity"})
            response.read.assert_not_called()
            connection.close.assert_called_once()
            self.clean()

    def test_untrusted_distribution_and_owner_pin_conflicts(self):
        body = archive()
        for bad in [URL.replace("https:", "http:"), URL.replace("registry.", "user@registry."),
                    URL.replace(".org", ".org.evil.invalid"), URL + "?key=private", URL + "#part",
                    URL.replace("/-/", "/../")]:
            with self.subTest(url=bad), patch.object(source, "get", return_value=metadata(body, bad)) as get:
                with self.assertRaises(source.Rejected):
                    source.materialize(SPEC, self.dest)
                self.assertEqual(get.call_count, 1)
        with patch.object(source, "get", return_value=metadata(body)) as get:
            with self.assertRaisesRegex(source.Rejected, "pin mismatch"):
                source.materialize(SPEC, self.dest, sri(b"other"))
            self.assertEqual(get.call_count, 1)
        self.clean()

    def test_registry_and_archive_identity_must_both_match(self):
        for delta in [{"name": "other"}, {"version": "2.0.0"}]:
            bad = {**IDENTITY, **delta}
            body = archive(package=bad)
            for meta in [metadata(body, identity=bad), metadata(body)]:
                with patch.object(source, "get", side_effect=[meta, body]):
                    with self.assertRaisesRegex(source.Rejected, "identity mismatch"):
                        source.materialize(SPEC, self.dest)
                    self.clean()

    def test_integrity_is_checked_before_tar_parsing(self):
        self.file.write_bytes(b"not even a gzip stream")
        for value in [None, "sha1-x", "sha512-bad", sri(b"other")]:
            with self.assertRaises(source.Rejected):
                source.materialize(str(self.file), self.dest, value)
        with patch.object(source, "get", side_effect=[metadata(archive()), b"changed"]):
            with self.assertRaisesRegex(source.Rejected, "integrity mismatch"):
                source.materialize(SPEC, self.dest)
        self.clean()

    def test_invalid_paths_duplicates_and_links_leave_no_tree(self):
        for path in ["package/../traversed.js", "package//bad.js", "package/./bad.js", "package/C:/x.js",
                     "other/index.js", "/package/a", "package/..\\bad.js", "package/package.json",
                     "package/Package.json", "package/" + ("x" * 170) + "/../../bad.js"]:
            with self.subTest(path=path), self.assertRaises(source.Rejected):
                self.local(archive((path, b"text")))
            self.clean()
            self.assertFalse((self.root / "traversed.js").exists())
        for kind in [tarfile.SYMTYPE, tarfile.LNKTYPE, tarfile.FIFOTYPE, tarfile.CHRTYPE]:
            with self.subTest(kind=kind), self.assertRaises(source.Rejected):
                self.local(archive(("package/dist/link", (kind, "../x"))))
            self.clean()

    def test_manifest_and_tar_errors_fail_closed(self):
        for bad in [b'{"name":"bad","name":"good","version":"1.0.0"}', b"[]", {"name": "missing-version"}]:
            with self.assertRaises(source.Rejected):
                self.local(archive(package=bad))
            self.clean()
        body = archive()
        for corrupt in [body[:-3], body + body, gzip.compress(gzip.decompress(body) + b"hidden")]:
            with self.assertRaises(source.Rejected):
                self.local(corrupt)
            self.clean()

    def test_memory_and_inventory_limits(self):
        payload = archive(("package/big.js", b"z" * 8000))
        for key, limit in [("MAX_DOWNLOAD", 80), ("MAX_EXPANDED", 2048), ("MAX_ENTRIES", 1),
                           ("MAX_FILE", 600), ("MAX_MANIFEST", 16)]:
            with self.subTest(limit=key), patch.object(source, key, limit), self.assertRaises(source.Rejected):
                self.local(payload)
            self.clean()

    def test_existing_destination_and_symlinks_are_preserved(self):
        self.dest.mkdir()
        with self.assertRaises(source.Rejected):
            self.local(archive())
        self.dest.rmdir()
        self.dest.symlink_to(self.root / "missing", target_is_directory=True)
        with self.assertRaises(source.Rejected):
            self.local(archive())
        self.assertTrue(self.dest.is_symlink())
        self.assertFalse((self.root / "missing").exists())


if __name__ == "__main__":
    unittest.main()
