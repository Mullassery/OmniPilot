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

"""Opening a session must not read the whole step and trace history."""

import sqlite3

import pytest

from omnipilot.data_engine.storage import StorageManager

READS = [
    ("SELECT * FROM steps WHERE session_id = ? ORDER BY step_number", "idx_steps_session"),
    ("SELECT * FROM traces WHERE step_id = ? ORDER BY timestamp", "idx_traces_step"),
    ("SELECT payload FROM traces WHERE step_id = ? AND type = 'llm_call'", "idx_traces_step"),
    ("SELECT payload FROM traces WHERE session_id = ? AND type = 'llm_call'", "idx_traces_session"),
]


def _plan(db_path, sql):
    with sqlite3.connect(db_path) as conn:
        return " ".join(row[3] for row in conn.execute(f"EXPLAIN QUERY PLAN {sql}", ("x",)))


@pytest.mark.parametrize(("sql", "index"), READS)
def test_session_reads_use_an_index(tmp_path, sql, index):
    StorageManager(tmp_path / "test.db", tmp_path / "traces")
    assert index in _plan(tmp_path / "test.db", sql)


def test_an_existing_database_gains_the_indexes(tmp_path):
    db_path = tmp_path / "test.db"
    StorageManager(db_path, tmp_path / "traces")
    with sqlite3.connect(db_path) as conn:
        for index in {index for _, index in READS}:
            conn.execute(f"DROP INDEX {index}")
    StorageManager(db_path, tmp_path / "traces")
    for sql, index in READS:
        assert index in _plan(db_path, sql)
