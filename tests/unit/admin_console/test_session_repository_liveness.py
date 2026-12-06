from unittest.mock import patch

from apps.admin_console.database.connection import db_session
from apps.admin_console.database.repositories.session_repository import SessionRepository


def _insert_running_session(db_path, session_id, pid):
    with db_session(db_path) as conn:
        conn.execute(
            "INSERT INTO sessions "
            "(session_id, initial_goal, start_time, status, device_info, pid) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (session_id, session_id, 1.0, "running", "{}", pid),
        )
        conn.commit()


def test_startup_cleanup_keeps_live_cross_process_session(tmp_path):
    db_path = tmp_path / "sessions.db"
    repository = SessionRepository(db_path)
    _insert_running_session(db_path, "live", 111)
    _insert_running_session(db_path, "dead", 222)

    with patch.object(repository, "process_is_alive", side_effect=lambda pid: pid == 111):
        assert repository.cleanup_orphans_on_startup() == 1

    assert repository.get_session_status("live") == "running"
    assert repository.get_session_status("dead") == "failed"


def test_session_list_harvest_rechecks_worker_liveness(tmp_path):
    db_path = tmp_path / "sessions.db"
    repository = SessionRepository(db_path)
    _insert_running_session(db_path, "external-live", 333)

    with patch.object(repository, "process_is_alive", return_value=True):
        assert repository.harvest_orphaned_sessions(["external-live"]) == 0

    assert repository.get_session_status("external-live") == "running"


def test_terminal_status_is_recorded_when_worker_died_before_creating_row(tmp_path):
    """A worker that exits during startup must still leave a terminal row.

    Otherwise GET /api/sessions/{id} stays 404 and SDK pollers wait for a
    task that already failed.
    """
    db_path = tmp_path / "sessions.db"
    repository = SessionRepository(db_path)

    assert repository.get_session_status("never-started") is None
    assert repository.record_terminal_status("never-started", "failed", 5.0) is True
    assert repository.get_session_status("never-started") == "failed"


def test_terminal_status_updates_an_existing_row_without_duplicating(tmp_path):
    db_path = tmp_path / "sessions.db"
    repository = SessionRepository(db_path)
    _insert_running_session(db_path, "running-task", 444)

    assert repository.record_terminal_status("running-task", "completed", 9.0) is True
    assert repository.get_session_status("running-task") == "completed"
    with db_session(db_path) as conn:
        count = conn.execute(
            "SELECT COUNT(*) FROM sessions WHERE session_id = ?", ("running-task",)
        ).fetchone()[0]
    assert count == 1
