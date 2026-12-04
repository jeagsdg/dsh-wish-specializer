"""Build the standalone agent distribution from the same sources as DSH."""
import argparse
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
MEMBERS = (
    "LICENSE", "PORTABLE.md", "skills/wish-specializer/SKILL.md", "zcode/commands/wish.md",
    "skills/wish-advisor/SKILL.md", "zcode/commands/advisor.md", "zcode/task-rules.md", "zcode/session-start.mjs", "scripts/install-zcode.mjs",
    "lib/portable-advisor.js", "lib/portable.js", "lib/portable-cli.js", "lib/optimizer-protocol.js",
    "lib/ask-instruction.js", "lib/recurring-prompts.js", "mcp/server.js", "mcp/package.json",
    "mcp/package-lock.json", "mcp/integration.test.js",
    "test/zcode-session-start.test.mjs", "test/portable-advisor.test.mjs", "test/portable-core.test.mjs", "test/portable-cli.test.mjs",
)


def write_member(archive, name, data):
    entry = ZipInfo(name)
    entry.compress_type = ZIP_DEFLATED
    entry.create_system = 3
    entry.external_attr = (0o100755 if name == "lib/portable-cli.js" else 0o100644) << 16
    archive.writestr(entry, data)


def build(destination):
    manifest = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    package = {
        "name": "wish-specializer-portable", "private": True,
        "version": manifest["version"], "license": manifest["license"], "type": "module",
        "engines": {"node": ">=20"}, "exports": {".": "./lib/portable.js", "./advisor": "./lib/portable-advisor.js"},
        "bin": {"wish-specializer": "./lib/portable-cli.js"},
        "scripts": {"test": "node --test test/portable-core.test.mjs test/portable-cli.test.mjs test/portable-advisor.test.mjs test/zcode-session-start.test.mjs"},
    }
    destination.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=destination.parent, delete=False) as temp:
        staging = Path(temp.name)
    try:
        with ZipFile(staging, "w") as archive:
            write_member(archive, "package.json", (json.dumps(package, indent=2) + "\n").encode())
            for name in MEMBERS:
                write_member(archive, name, (ROOT / name).read_bytes())
        os.replace(staging, destination)
    finally:
        staging.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path, help="output .zip file")
    build(parser.parse_args().destination)
