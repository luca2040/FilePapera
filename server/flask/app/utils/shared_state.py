"""Data shared between the processes of the server, which can't be kept in memory"""

import fcntl
import hashlib
import json
import os
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator


def read_json(path: Path) -> dict:
    """Reads a file that another process could be replacing. In the folders that Docker on a
    Mac shares with the computer, during os.replace() the file doesn't exist for a moment"""
    for _ in range(2):
        try:
            return json.loads(path.read_text())
        except FileNotFoundError:
            time.sleep(0.002)
    return json.loads(path.read_text())


class SharedState:
    """A dictionary saved in a json file"""

    def __init__(self, path: str | Path):
        self._path = Path(path)
        # Not next to the file: with Docker on a Mac, locks don't work well in the folders
        # shared with the computer
        name = hashlib.sha256(str(self._path).encode()).hexdigest()[:16]
        self._lock_path = Path(tempfile.gettempdir()) / f"filepapera-{name}.lock"

    def read(self) -> dict:
        try:
            return read_json(self._path)
        except FileNotFoundError:
            return {}

    @contextmanager
    def update(self) -> Iterator[dict]:
        """Gives the data, and saves the changes made to it. Not reentrant."""
        with open(self._lock_path, "a") as lock_file:
            fcntl.flock(lock_file, fcntl.LOCK_EX)  # released when the file is closed

            data = self.read()
            before = json.dumps(data)
            yield data
            after = json.dumps(data)

            if after != before:
                tmp_path = self._path.with_name(self._path.name + ".tmp")
                tmp_path.write_text(after)
                os.replace(tmp_path, self._path)
