"""Download all PDFs listed in tools/manifest.json into tools/.cache/<test-id>/."""
import json
import sys
import time
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CACHE = ROOT / ".cache"


def fetch(url: str, dest: Path) -> None:
    if dest.exists() and dest.stat().st_size > 0:
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    # curl uses the system trust store (python.org builds often lack CA certs)
    data = subprocess.run(
        ["curl", "-sSfL", "--max-time", "180", "-A", "hpquiz-content-builder", url],
        check=True, capture_output=True,
    ).stdout
    if not data.startswith(b"%PDF"):
        raise RuntimeError(f"Not a PDF: {url}")
    dest.write_bytes(data)
    print(f"  downloaded {dest.relative_to(ROOT)} ({len(data) // 1024} kB)")
    time.sleep(0.3)


def main() -> int:
    manifest = json.loads((ROOT / "manifest.json").read_text())
    failures = []
    for t in manifest["tests"]:
        print(t["id"])
        d = CACHE / t["id"]
        jobs = [(p["url"], d / f"pass{p['n']}.pdf") for p in t["passes"]]
        jobs.append((t["facit"], d / "facit.pdf"))
        jobs += [(u, d / f"norm_{k}.pdf") for k, u in t["norm"].items()]
        for url, dest in jobs:
            try:
                fetch(url, dest)
            except Exception as e:  # keep going, report at the end
                failures.append((url, str(e)))
                print(f"  FAILED {url}: {e}")
    if failures:
        print(f"\n{len(failures)} failures")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
