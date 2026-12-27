# Copyright 2026 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Make the unit tests independent of the machine they run on."""

import os

import pytest
from pydantic import SecretStr

from omnipilot.config import settings


@pytest.fixture(autouse=True)
def no_real_credentials(monkeypatch):
    """Give the Gemini client the key it insists on, never a real one."""
    monkeypatch.setenv("GOOGLE_API_KEY", "placeholder-for-tests")
    # The settings object is created on import, before this fixture runs.
    monkeypatch.setattr(settings, "GOOGLE_API_KEY", SecretStr("placeholder-for-tests"))


@pytest.fixture(autouse=True)
def plain_help_text(monkeypatch):
    """Typer colours its help on GitHub Actions, which splits the option names."""
    monkeypatch.setattr("typer.rich_utils.FORCE_TERMINAL", None)


@pytest.fixture
def adb_on_path(tmp_path, monkeypatch):
    """Put an ``adb`` that does nothing first on PATH.

    The code looks for ``adb`` before it reaches the calls that these tests replace.
    """
    name = "adb.bat" if os.name == "nt" else "adb"
    adb = tmp_path / "bin" / name
    adb.parent.mkdir()
    adb.write_text("@exit /b 1\n" if os.name == "nt" else "#!/bin/sh\nexit 1\n")
    adb.chmod(0o755)
    monkeypatch.setenv("PATH", f"{adb.parent}{os.pathsep}{os.environ['PATH']}")
