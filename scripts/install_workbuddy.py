"""Install the current checkout's WorkBuddy connector for this Windows user."""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
import venv
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PORT = int(os.environ.get("MARKET_MCP_PORT", "8765"))
BASE = f"http://127.0.0.1:{PORT}/api"
BRIDGE_VERSION = "1.2.5"
RELEASE = "https://github.com/jinkaibao0529-web/sycm-cli/releases/download/v0.4.8/MarketWorkbench-Windows-v0.4.8.zip"
RELEASE_SHA256 = "84ca4dad6268df29d3ad2c8ac64f40516b6be7b98c4a339bfa35bcb6af2e7b9e"


def local_get(path):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(BASE + path, timeout=2) as reply:
        return json.load(reply)


def workbench_ready():
    try:
        return local_get("/health").get("app") == "sycm-market-local"
    except (OSError, ValueError, AttributeError):
        return False


def ensure_workbench():
    if workbench_ready():
        setup = local_get("/setup")
        if setup.get("extension_version") != BRIDGE_VERSION or local_get("/session").get("version") != "0.4.8":
            raise RuntimeError("An older MarketWorkbench is running. Close its window and run this installer again.")
        print("Chrome extension folder:", setup["extension_path"], flush=True)
        return
    try:
        local_get("/health")
    except urllib.error.URLError as exc:
        if isinstance(exc, urllib.error.HTTPError):
            raise RuntimeError("The selected port is occupied by another service.") from exc
    except ValueError as exc:
        raise RuntimeError("The selected port is occupied by another service.") from exc
    else:
        raise RuntimeError("The selected port is occupied by another service.")

    install = Path(os.environ["LOCALAPPDATA"]) / "SycmMarket" / "workbench-v0.4.8"
    app = install / "市场商品榜"
    exe = app / "MarketWorkbench.exe"
    if not exe.is_file():
        install.parent.mkdir(parents=True, exist_ok=True)
        print("Downloading the published MarketWorkbench Windows package...", flush=True)
        with tempfile.TemporaryDirectory(dir=install.parent) as folder:
            temp = Path(folder)
            archive = temp / "workbench.zip"
            with urllib.request.urlopen(RELEASE, timeout=60) as response, archive.open("wb") as destination:
                shutil.copyfileobj(response, destination)
            with archive.open("rb") as source:
                if hashlib.file_digest(source, "sha256").hexdigest() != RELEASE_SHA256:
                    raise RuntimeError("The Workbench download does not match the expected SHA-256.")
            extracted = temp / "extracted"
            with zipfile.ZipFile(archive) as source:
                for entry in source.infolist():
                    if not (extracted / entry.filename).resolve().is_relative_to(extracted.resolve()):
                        raise RuntimeError("Invalid file path in the Workbench ZIP.")
                source.extractall(extracted)
            extracted.rename(install)
    # Preserve the release install while including the latest observer from this checkout.
    for file in (ROOT / "extension" / "unpacked").iterdir():
        if file.is_file():
            shutil.copy2(file, app / "extension" / "unpacked" / file.name)
    subprocess.Popen([str(exe), "--no-browser"], cwd=app, creationflags=subprocess.CREATE_NO_WINDOW,
                     env={**os.environ, "MARKET_PORT": str(PORT)})
    for _ in range(25):
        if workbench_ready():
            print("Workbench started. Chrome extension folder:", app / "extension" / "unpacked")
            return
        time.sleep(1)
    raise RuntimeError("MarketWorkbench did not become ready on the selected port.")


def configuration(python):
    return {
        "type": "stdio",
        "command": str(python),
        "args": [str(ROOT / "market_web" / "mcp_server.py")],
        "env": {"PYTHONUTF8": "1", "MARKET_MCP_PORT": str(PORT)},
    }


def configure(path, entry):
    existing = path.read_text(encoding="utf-8-sig") if path.exists() else None
    data = json.loads(existing) if existing is not None else {}
    entries = data.setdefault("mcpServers", {})
    if entries.get("market-workbench") == entry:
        return
    entries["market-workbench"] = entry
    path.parent.mkdir(parents=True, exist_ok=True)
    if existing is not None:
        backup = path.with_name(path.name + f".backup-{time.time_ns()}")
        shutil.copy2(path, backup)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as tmp:
        temporary = Path(tmp.name)
        try:
            json.dump(data, tmp, ensure_ascii=False, indent=2)
            tmp.write("\n")
        except BaseException:
            tmp.close()
            temporary.unlink(missing_ok=True)
            raise
    try:
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


async def verify(entry):
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client

    params = StdioServerParameters(command=entry["command"], args=entry["args"],
                                  env={**os.environ, **entry["env"]})
    async with asyncio.timeout(30), stdio_client(params) as streams:
        async with ClientSession(*streams) as client:
            await client.initialize()
            result = await client.call_tool("list_accounts", {})
            if result.is_error:
                raise RuntimeError("list_accounts failed: " + " ".join(
                    part.text for part in result.content if hasattr(part, "text")))
            value = result.structured_content or json.loads(result.content[0].text)
            value = value.get("result", value)
            print("list_accounts OK. Saved accounts:", len(value["accounts"]),
                  "| browser status:", value.get("status", "unknown"))


def main():
    python = ROOT / ".mcp-venv" / "Scripts" / "python.exe"
    if sys.argv[1:] == ["--verify"]:
        asyncio.run(verify(configuration(python)))
        return
    if not python.is_file():
        venv.EnvBuilder(with_pip=True).create(python.parent.parent)
    subprocess.run([str(python), "-m", "pip", "install", "--disable-pip-version-check",
                    "-r", str(ROOT / "requirements-market-mcp.txt")], check=True)
    ensure_workbench()
    path = Path.home() / ".workbuddy" / "mcp.json"
    configure(path, configuration(python))
    print("market-workbench configured:", path, flush=True)
    subprocess.run([str(python), str(Path(__file__).resolve()), "--verify"], check=True)
    print("Restart WorkBuddy to load the connector. Approve it if WorkBuddy asks.")
    print("If accounts are empty, open Chrome with the bundled bridge and sign in to Sycm.")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"Installation or verification stopped: {error}", file=sys.stderr)
        sys.exit(1)
