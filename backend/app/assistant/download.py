"""Download of the AI program and the AI model, started from the Settings page. Works like the SAM models."""
from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
import shutil
import zipfile

import httpx

from app.assistant import catalog
from app.assistant.catalog import Build, FileRef
from app.services.google_account import make_http_client
from app.services.model_download import SPARE_BYTES, DownloadProblem, ModelDownloads

UNPACKED = 2.5  # an unpacked program is about this many times larger than its archives


def _only_https(request: httpx.Request) -> None:
    if request.url.scheme != "https":
        raise DownloadProblem("server")


def make_download_client() -> httpx.Client:
    """GitHub and Hugging Face answer with the address of another server of theirs."""
    client = make_http_client()
    client.follow_redirects = True
    client.event_hooks = {"request": [_only_https]}
    return client


class AssistantDownload(ModelDownloads):
    def __init__(self, on_ready: Callable[[str], None] = lambda _name: None, http: Callable[[], httpx.Client] = make_download_client,
                 **options) -> None:
        super().__init__(on_ready, http, **options)

    def fetch(self, build: Build) -> bool:
        """False when nothing was started: a download is running already."""
        files = catalog.missing(build)
        return self._begin(catalog.MODEL_ID, sum(ref.size for ref in files), lambda: self._get_all(build, files))

    def _get_all(self, build: Build, files: tuple[FileRef, ...]) -> None:
        work = catalog.root() / "downloads"
        work.mkdir(parents=True, exist_ok=True)
        archives = [ref for ref in files if ref is not catalog.MODEL]
        have = sum(path.stat().st_size for path in work.iterdir() if path.is_file())
        need = sum(ref.size for ref in files) + UNPACKED * sum(ref.size for ref in archives) - have
        if shutil.disk_usage(work).free < need + SPARE_BYTES:
            raise DownloadProblem("no_space")
        for ref in files:
            target = catalog.model_file() if ref is catalog.MODEL else work / ref.name
            if not target.is_file():
                target.parent.mkdir(parents=True, exist_ok=True)
                self._update(state="running")
                self._get_file(ref, work / f"{ref.name}.part", target)
            self._before += ref.size
            self._update(received=self._before)
        if archives:
            self._unpack(build, [work / ref.name for ref in archives])
        shutil.rmtree(work, ignore_errors=True)

    def _unpack(self, build: Build, archives: list[Path]) -> None:
        fresh = build.folder.with_name(f"{build.folder.name}.new")
        shutil.rmtree(fresh, ignore_errors=True)
        fresh.mkdir(parents=True)
        for archive in archives:
            unpack(archive, fresh)
        if not (fresh / build.exe.name).is_file():
            raise DownloadProblem("damaged")
        shutil.rmtree(build.folder, ignore_errors=True)
        fresh.replace(build.folder)


def unpack(archive: Path, folder: Path) -> None:
    """Only the plain files, all of them directly in `folder`, whatever paths the archive names."""
    with zipfile.ZipFile(archive) as packed:
        for item in packed.infolist():
            name = Path(item.filename).name
            if item.is_dir() or not name:
                continue
            with packed.open(item) as source, (folder / name).open("wb") as out:
                shutil.copyfileobj(source, out, 1024 * 1024)
