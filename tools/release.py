#!/usr/bin/env python3
"""Set the site's version in every place it is written, and stamp the release time.

    python3 tools/release.py 6.9.2

Updates index.html (the ?v= cache keys, the header label, data-version and data-updated on <html>)
and the README title. data-updated is the current time in Korea (+09:00); the ⚙ settings dialog shows
it as the last update, and compares data-version with the live site's to offer a newer version.
"""
import datetime
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent


def main():
    if len(sys.argv) != 2 or not re.fullmatch(r"\d+(\.\d+){1,3}", sys.argv[1]):
        sys.exit("usage: python3 tools/release.py 6.9.2")
    version = sys.argv[1]
    now = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9))).replace(microsecond=0)
    stamp = now.isoformat()

    index = ROOT / "index.html"
    html = index.read_text(encoding="utf-8")
    html, keys = re.subn(r'\?v=\d+(?:\.\d+){1,3}"', f'?v={version}"', html)
    html, labels = re.subn(r'<span class="version">V[\d.]+</span>', f'<span class="version">V{version}</span>', html)
    html, tags = re.subn(r'<html lang="ko"[^>]*>', f'<html lang="ko" data-version="{version}" data-updated="{stamp}">', html, count=1)
    if not (keys and labels == 1 and tags == 1):
        sys.exit(f"index.html did not match: {keys} cache keys, {labels} labels, {tags} html tags")
    index.write_text(html, encoding="utf-8")

    readme = ROOT / "README.md"
    text = readme.read_text(encoding="utf-8")
    text, titles = re.subn(r"^# Manga Tag Studio V[\d.]+", f"# Manga Tag Studio V{version}", text, count=1, flags=re.M)
    if titles != 1:
        sys.exit("README.md title did not match")
    readme.write_text(text, encoding="utf-8")
    print(f"V{version} · {stamp} · {keys} cache keys")


if __name__ == "__main__":
    main()
