#!/usr/bin/env python3
"""Stage a pinned public npm source tree. No installation, scripts, redirects or auth."""
import argparse
import base64
import hashlib
import hmac
import http.client
import io
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import tarfile
import tempfile
import unicodedata
from urllib.parse import quote
import zlib

REGISTRY = "registry.npmjs.org"
MAX_DOWNLOAD = 16 * 1024 * 1024
MAX_EXPANDED = 64 * 1024 * 1024
MAX_FILE = 8 * 1024 * 1024
MAX_ENTRIES = 4096
MAX_MANIFEST = 1024 * 1024
NAME = re.compile(r"(?:@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*")
NUM = r"(?:0|[1-9][0-9]*)"
PRE = rf"(?:{NUM}|[0-9]*[A-Za-z-][A-Za-z0-9-]*)"
VERSION = re.compile(rf"{NUM}\.{NUM}\.{NUM}(?:-{PRE}(?:\.{PRE})*)?(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?")
ALLOWED = {".js", ".cjs", ".mjs", ".jsx", ".ts", ".cts", ".mts", ".tsx", ".json", ".yaml", ".yml"}
NOTICE = re.compile(r"(?:licen[cs]e|readme)(?:\.md|\.txt)?", re.I)


class Rejected(Exception):
    """Diagnostics are fixed messages. No raw metadata, URLs or file contents."""


def require(ok, reason):
    if not ok:
        raise Rejected(reason)


def identity(name, version):
    require(isinstance(name, str) and len(name) <= 214 and NAME.fullmatch(name)
            and ".." not in name, "Invalid public npm package name.")
    require(isinstance(version, str) and len(version) <= 256 and VERSION.fullmatch(version),
            "An exact semantic version is required.")
    return name, version


def manifest(data):
    def unique(pairs):
        obj = {}
        for key, value in pairs:
            require(key not in obj, "Duplicate JSON property.")
            obj[key] = value
        return obj
    require(len(data) <= MAX_MANIFEST, "Manifest exceeds limit.")
    obj = json.loads(data.decode("utf-8-sig"), object_pairs_hook=unique)
    require(isinstance(obj, dict), "Invalid package manifest.")
    return obj


def get(path, limit):
    # No HTTP client defaults inherited from npm, a proxy or a credential store.
    connection = http.client.HTTPSConnection(REGISTRY, timeout=20)
    try:
        connection.request("GET", path, headers={"Accept-Encoding": "identity"})
        response = connection.getresponse()
        require(response.status == 200 and response.getheader("Content-Encoding", "identity") == "identity",
                "Registry did not return a direct, unencoded HTTP 200.")
        content = response.read(limit + 1)
        require(len(content) <= limit, "Registry response exceeds limit.")
        return content
    finally:
        connection.close()


def pin(value):
    require(isinstance(value, str) and re.fullmatch(r"sha512-[A-Za-z0-9+/]{86}==", value),
            "A single SHA-512 integrity value is required.")
    return value


def fetch(spec, integrity):
    if spec.endswith(".tgz"):
        expected = pin(integrity)
        with os.fdopen(os.open(spec, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
            info = os.fstat(stream.fileno())
            require(stat.S_ISREG(info.st_mode) and info.st_size <= MAX_DOWNLOAD, "Invalid local archive.")
            data = stream.read(MAX_DOWNLOAD + 1)
        expected_id = None
    else:
        name, _, version = spec.rpartition("@")
        expected_id = identity(name, version)
        if integrity is not None:
            pin(integrity)
        meta = manifest(get("/" + quote(name, safe="@") + "/" + quote(version, safe=""), MAX_MANIFEST))
        require((meta.get("name"), meta.get("version")) == expected_id, "Registry identity mismatch.")
        dist = meta.get("dist")
        require(isinstance(dist, dict), "Missing registry distribution.")
        expected = pin(dist.get("integrity"))
        require(integrity is None or hmac.compare_digest(integrity, expected), "Registry pin mismatch.")
        # Construct the canonical tar path instead of following arbitrary metadata.
        path = "/" + name + "/-/" + name.split("/")[-1] + "-" + version + ".tgz"
        require(dist.get("tarball") == "https://" + REGISTRY + path, "Unexpected registry tarball URL.")
        data = get(path, MAX_DOWNLOAD)
    require(len(data) <= MAX_DOWNLOAD, "Archive exceeds limit.")
    actual = "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode("ascii")
    require(hmac.compare_digest(actual, expected), "Archive integrity mismatch.")
    return data, actual, expected_id


class BoundedHeader(tarfile.TarInfo):
    @classmethod
    def frombuf(cls, buf, encoding, errors):
        info = super().frombuf(buf, encoding, errors)
        regular = info.type in (tarfile.REGTYPE, tarfile.AREGTYPE)
        require(regular or info.type in (tarfile.DIRTYPE, tarfile.XHDTYPE, tarfile.GNUTYPE_LONGNAME),
                "Links or unsupported tar entry.")
        limit = MAX_FILE if regular else 8192
        require(0 <= info.size <= limit, "Oversize or malformed tar entry.")
        return info


def unpack(data, folder):
    decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
    raw = decoder.decompress(data, MAX_EXPANDED + 1)
    require(len(raw) <= MAX_EXPANDED and decoder.eof and not decoder.unused_data,
            "Incomplete, concatenated or oversized gzip stream.")
    paths = set()
    root_manifest = None
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:", tarinfo=BoundedHeader,
                      encoding="utf-8", errors="strict") as tar:
        for index, member in enumerate(tar):
            require(index < MAX_ENTRIES and len(member.name.encode()) <= 1024, "Archive inventory exceeds limit.")
            parts = member.name.split("/")
            require(parts[0] == "package" and 1 <= len(parts) <= 25 and
                    all(p and p not in (".", "..") and not p.endswith((" ", "."))
                        and not re.search(r"[\\:\x00-\x1f\x7f]", p) for p in parts), "Unsafe tar path.")
            key = unicodedata.normalize("NFC", member.name).casefold()
            require(key not in paths, "Duplicate tar path.")
            paths.add(key)
            require(member.sparse is None and 0 <= member.size <= MAX_FILE, "Invalid source size or sparse entry.")
            if member.isdir():
                require(member.size == 0, "Invalid directory.")
                continue
            require(len(parts) > 1 and member.type in (tarfile.REGTYPE, tarfile.AREGTYPE), "Invalid source file.")
            if any(part.casefold() in ("node_modules", ".git") for part in parts):
                continue
            if member.name == "package/package.json":
                require(member.size <= MAX_MANIFEST, "Oversized package.json.")
                root_manifest = folder / "package.json"
            path = folder.joinpath(*parts[1:])
            if path.suffix.casefold() not in ALLOWED and not NOTICE.fullmatch(path.name):
                continue
            # Copy plain data only. Ignore executable bits, owners, timestamps and archive permissions.
            with tar.extractfile(member) as source:
                body = source.read(MAX_FILE + 1)
            require(len(body) == member.size and b"\x00" not in body, "Invalid source data.")
            body.decode("utf-8")
            path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
            with path.open("xb") as output:
                os.fchmod(output.fileno(), 0o600)
                output.write(body)
        require(len(raw) >= tar.offset + 1024 and
                raw.count(b"\x00", tar.offset) == len(raw) - tar.offset,
                "Invalid tar end marker.")
    require(root_manifest is not None, "Missing package.json.")
    doc = manifest(root_manifest.read_bytes())
    return identity(doc.get("name"), doc.get("version"))


def materialize(spec, destination, integrity=None):
    target = Path(destination)
    require(target.name and ".." not in target.parts and target.parent.is_dir()
            and not os.path.lexists(target), "Use a new directory under an existing parent.")
    data, actual, expected_id = fetch(spec, integrity)
    staging = Path(tempfile.mkdtemp(prefix=".npm-src-", dir=target.parent))
    try:
        name, version = unpack(data, staging)
        require(expected_id is None or expected_id == (name, version), "Archive identity mismatch.")
        require(not os.path.lexists(target), "Destination already exists.")
        staging.rename(target)
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    return {"name": name, "version": version, "integrity": actual}


class Parser(argparse.ArgumentParser):
    def error(self, message):
        self.exit(2, "Invalid arguments. See --help.\n")


def main():
    parser = Parser(description=__doc__, allow_abbrev=False)
    parser.add_argument("source", help="name@version or a local .tgz file with --integrity")
    parser.add_argument("destination", help="new directory under an existing parent")
    parser.add_argument("--integrity", help="sha512-<base64 digest>")
    args = parser.parse_args()
    try:
        result = materialize(args.source, args.destination, args.integrity)
    except Rejected as exc:
        print(str(exc), file=sys.stderr)
        return 1
    except Exception:
        print("Package retrieval or archive validation failed.", file=sys.stderr)
        return 1
    print(json.dumps(result, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    sys.exit(main())
